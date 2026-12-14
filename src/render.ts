/**
 * 브리핑 HTML 렌더러 — 에이전트가 쓴 짧은 out/brief.json + 수집 결과 out/collected.json → HTML.
 *
 *   npm run render                         # out/brief.json → out/brief-<KST날짜>.html
 *   npm run render -- out/brief.json out/collected.json
 *
 * 왜: 예전엔 에이전트가 HTML 전체(스타일·표·URL·제목)를 직접 써서 출력 토큰이 많이 들었다.
 * 이제 에이전트는 "무엇을 고르고 어떻게 해석했나"(요약·태그·왜 중요한지)만 JSON 으로 쓰고,
 * 지표 스트립·경제지표 표·실적 표·컨센서스·리포트·새 공시·URL·제목·날짜는 전부 코드가 그린다.
 * brief.json 스키마는 아래 BriefInput (ROUTINE.md 4단계에 예시).
 *
 * 마지막 줄에 만든 HTML 경로를 출력한다. 잘못된 ref 는 경고만 하고 건너뛴다(브리핑은 나간다).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  Collected,
  EarningsEvent,
  EconomicEvent,
  Filing,
  IndexQuote,
  MajorEarnings,
  ResearchReport,
  WatchTicker,
} from './types';
import { kstDate } from './state';

// ── brief.json 스키마 ───────────────────────────────────────────

export type Impact = 'pos' | 'neg' | 'neu';

export interface BriefItem {
  /** collected.json 의 id (n12·f3·r2·m5 …). 있으면 제목·URL·출처·날짜를 거기서 가져온다. */
  ref?: string;
  /** ref 가 없을 때(웹검색으로 찾은 기사) 직접 적는다. */
  url?: string;
  title?: string;
  source?: string;
  date?: string;
  /** 한국어 1~2문장 요약 (필수) */
  summary: string;
  /** 왜 중요한지 / 보유 종목 연결 한 줄 (→ 로 시작할 필요 없음) */
  why?: string;
  impact?: Impact;
  tags?: string[];
  /** 강조(노란 테두리) */
  relevant?: boolean;
  /** 관련 감시포인트 (watchPoints 중 하나) */
  watch?: string;
}

export interface BriefInput {
  /** 오늘의 한 줄 (필수) */
  signal: string;
  /** 텔레그램 요약 한 줄 (parse_mode=HTML). 있으면 out/telegram.txt 로도 저장. */
  telegram?: string;
  market?: {
    /** 지표 스트립 아래 한 줄 코멘트 (예: 금리차 역전, 유가 급등 원인) */
    note?: string;
    headlines?: BriefItem[];
    /** 고른 경제지표. 생략하면 importance 순 상위 5개를 자동으로. */
    econ?: Array<{ ref: string; note?: string }>;
    /** 고른 대형주 실적 + 의미 한 줄. 생략하면 발표 4·예정 4개를 자동으로(의미 줄 없이). */
    earnings?: Array<{ ref: string; why?: string }>;
  };
  tickers?: Array<{
    ticker: string;
    /** 종목 한 줄 코멘트 (실적·컨센 해석 등) */
    note?: string;
    items?: BriefItem[];
  }>;
}

// ── 유틸 ────────────────────────────────────────────────────

const warnings: string[] = [];
const warn = (m: string) => warnings.push(m);

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const nf = (n: number, d = 2) =>
  n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const int = (n: number) => Math.round(n).toLocaleString('en-US');
const cls = (n: number | null | undefined) => (n == null || n === 0 ? 'flat' : n > 0 ? 'up' : 'down');
const sign = (n: number) => (n > 0 ? '+' : n < 0 ? '-' : '±');

function safeUrl(u: string | undefined | null): string | null {
  return u && /^https?:\/\//i.test(u) ? u : null;
}

/** ISO → KST "MM-DD HH:mm" (시각 없으면 MM-DD) */
function kstShort(iso: string | undefined | null): string {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso.slice(5);
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const k = new Date(t + 9 * 3_600_000).toISOString();
  return `${k.slice(5, 10)} ${k.slice(11, 16)}`;
}

/** 억원 → "12.3조" / "4,560억" */
function eok(n: number | null | undefined): string {
  if (n == null) return '—';
  return Math.abs(n) >= 10_000 ? `${nf(n / 10_000, 1)}조` : `${int(n)}억`;
}

function relDay(ymd: string, today: string): string {
  const d = (Date.parse(ymd) - Date.parse(today)) / 86_400_000;
  if (d === 0) return '오늘';
  if (d === -1) return '어제';
  if (d === 1) return '내일';
  return ymd.slice(5);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function sourceLabel(src: string, url: string): string {
  if (src === 'naver') return hostOf(url) || '네이버뉴스';
  if (src.startsWith('gnews:')) return src.slice(6);
  if (src.startsWith('finnhub:')) return src.slice(8);
  if (src === 'rss:yahoo') return 'Yahoo Finance';
  if (src === 'sec') return 'SEC EDGAR';
  if (src === 'dart') return 'DART';
  return src;
}

// ── ref 해석 ─────────────────────────────────────────────────

interface Resolved {
  title: string;
  url: string | null;
  source: string;
  date: string;
  kind: 'news' | 'filing' | 'research' | 'market';
  filing?: Filing;
  research?: ResearchReport;
}

function buildIndex(c: Collected): Map<string, Resolved> {
  const m = new Map<string, Resolved>();
  for (const n of c.news) {
    if (n.id) m.set(n.id, { title: n.title, url: n.url, source: sourceLabel(n.source, n.url), date: n.publishedAt, kind: 'news' });
  }
  for (const f of c.filings) {
    if (f.id) m.set(f.id, { title: f.title, url: f.url, source: sourceLabel(f.source, f.url), date: f.filedAt, kind: 'filing', filing: f });
  }
  for (const r of c.research ?? []) {
    if (r.id) m.set(r.id, { title: `[${r.broker}] ${r.title}`, url: r.url, source: '네이버 리서치', date: r.date, kind: 'research', research: r });
  }
  for (const n of c.market.news) {
    if (n.id) m.set(n.id, { title: n.title, url: n.url, source: sourceLabel(n.source, n.url), date: n.publishedAt, kind: 'market' });
  }
  return m;
}

// ── 조각 렌더러 ───────────────────────────────────────────────

const IMPACT_TAG: Record<Impact, string> = {
  pos: '<span class="tag pos">긍정</span>',
  neg: '<span class="tag neg">부정</span>',
  neu: '<span class="tag">중립</span>',
};

function filingDetails(f: Filing, max = 5): string {
  const lines = (f.details ?? []).slice(0, max).map((d) => `<li>${esc(d)}</li>`).join('');
  const ex = f.excerpt ? `<li class="ex">${esc(f.excerpt.slice(0, 200))}${f.excerpt.length > 200 ? '…' : ''}</li>` : '';
  return lines || ex ? `<ul class="facts">${lines}${ex}</ul>` : '';
}

function goalText(r: ResearchReport): string {
  if (!r.goalPrice) return '목표가 —';
  const g = `목표가 <b>${int(r.goalPrice)}원</b>`;
  if ((r.goalChange === 'up' || r.goalChange === 'down') && r.prevGoalPrice) {
    const p = ((r.goalPrice - r.prevGoalPrice) / r.prevGoalPrice) * 100;
    const arrow = r.goalChange === 'up' ? '▲' : '▼';
    return `${g} <span class="${r.goalChange === 'up' ? 'up' : 'down'}">(${arrow}${nf(Math.abs(p), 1)}% · 직전 ${int(r.prevGoalPrice)}원)</span>`;
  }
  if (r.goalChange === 'same') return `${g} <span class="flat">(유지)</span>`;
  return g;
}

function card(item: BriefItem, idx: Map<string, Resolved>, where: string): string {
  let r: Resolved | undefined;
  if (item.ref) {
    r = idx.get(item.ref);
    if (!r) warn(`${where}: ref "${item.ref}" 가 collected.json 에 없음`);
  }
  const title = r?.title ?? item.title;
  const url = safeUrl(r?.url ?? item.url);
  if (!title || !item.summary) {
    warn(`${where}: 제목(ref/title) 또는 summary 없음 — 건너뜀`);
    return '';
  }
  const tags: string[] = [];
  if (r?.kind === 'filing') tags.push(`<span class="tag filing">공시 · ${esc(r.source)}</span>`);
  if (r?.kind === 'research') tags.push('<span class="tag report">리포트</span>');
  if (r?.filing?.category) tags.push(`<span class="tag">${esc(r.filing.category)}</span>`);
  if (item.impact && IMPACT_TAG[item.impact]) tags.push(IMPACT_TAG[item.impact]);
  for (const t of item.tags ?? []) tags.push(`<span class="tag">${esc(t)}</span>`);

  const head = url
    ? `<a class="title" href="${esc(url)}" target="_blank" rel="noopener">${esc(title)}</a>`
    : `<span class="title">${esc(title)}</span>`;
  const why = item.why ? ` <strong>→ ${esc(item.why.replace(/^\s*→\s*/, ''))}</strong>` : '';
  const watch = item.watch ? `<div class="watch">⚠️ 감시포인트: ${esc(item.watch)}</div>` : '';
  const extra =
    r?.filing ? filingDetails(r.filing) :
    r?.research ? `<div class="meta">${goalText(r.research)}${r.research.opinion ? ` · ${esc(r.research.opinion)}` : ''}</div>` : '';
  const src = item.source ?? r?.source ?? (url ? hostOf(url) : '');
  const date = kstShort(item.date ?? r?.date);
  return `
    <div class="card${item.relevant ? ' relevant' : ''}">
      ${tags.length ? `<div class="tags">${tags.join('')}</div>` : ''}
      ${head}
      <p class="summary">${esc(item.summary)}${why}</p>
      ${watch}${extra}
      <div class="meta">${esc([src, date].filter(Boolean).join(' · '))}</div>
    </div>`;
}

const STRIP_ORDER = ['코스피', '코스닥', '원/달러', '미국 국채 10년', 'S&P 500', '나스닥', '다우', 'WTI 유가', '브렌트유', '국제 금', 'VIX', '장단기 금리차(10Y-2Y)', '미국 국채 2년', '달러인덱스', '비트코인'];

function quote(q: IndexQuote, today: string): string {
  const u = q.unit ?? '';
  const pre = u === '$' ? '$' : '';
  const post = u === '$' ? '' : u;
  const v = `${pre}${nf(q.price, q.price >= 1000 ? 2 : u === '%' || u === '%p' ? 3 : 2)}${esc(post)}`;
  let d = '';
  if (q.change != null) {
    const pct = q.changePercent != null ? ` (${sign(q.changePercent)}${nf(Math.abs(q.changePercent))}%)` : '';
    d = `${sign(q.change)}${nf(Math.abs(q.change), u === '%' || u === '%p' ? 3 : 2)}${pct}`;
  }
  const asOf = q.asOf && q.source === 'fred' && q.asOf.slice(0, 10) < today ? ` <span class="flat">(${q.asOf.slice(5, 10)} 기준)</span>` : '';
  const inverted = q.symbol === 'T10Y2Y' && q.price < 0 ? ' <span class="tag neg">역전</span>' : '';
  return `<div class="q"><div class="k">${esc(q.name)}${inverted}</div><div class="v">${v}</div><div class="d ${cls(q.changePercent ?? q.change)}">${d}${asOf}</div></div>`;
}

function econRow(e: EconomicEvent, today: string, note?: string): string {
  const when = `${relDay(e.date, today)}${e.time ? ` ${e.time}` : ''}`;
  const imp = e.importance === 'high' ? ' <span class="imp">●</span>' : '';
  const row = `<tr><td>${esc(when)}</td><td>${esc(e.country)}</td><td>${esc(e.event)}${imp}</td><td class="num">${esc(e.actual ?? '—')}</td><td class="num">${esc(e.consensus ?? '—')}</td><td class="num">${esc(e.previous ?? '—')}</td></tr>`;
  return note ? `${row}<tr><td class="why" colspan="6">${esc(note)}</td></tr>` : row;
}

function epsCell(n: number | null | undefined): string {
  return n == null ? '—' : `${n < 0 ? '-' : ''}$${nf(Math.abs(n))}`;
}

function surpriseCell(e: { epsActual?: number | null; epsEstimated?: number | null; surprisePercent?: number | null }): string {
  if (e.epsActual == null) return '<td class="num flat">미집계</td>';
  if (e.surprisePercent != null) {
    return `<td class="num ${cls(e.surprisePercent)}">${sign(e.surprisePercent)}${nf(Math.abs(e.surprisePercent), 1)}%</td>`;
  }
  if (e.epsEstimated == null) return '<td class="num">—</td>';
  // 적자 예상 기업: 덜 마이너스면 상회
  const better = e.epsActual > e.epsEstimated;
  const same = e.epsActual === e.epsEstimated;
  const txt = same ? '부합' : e.epsActual < 0 ? (better ? '적자폭 축소(상회)' : '적자폭 확대') : better ? '흑자 전환(상회)' : '하회';
  return `<td class="num ${same ? 'flat' : better ? 'up' : 'down'}">${txt}</td>`;
}

function majorTables(list: Array<{ e: MajorEarnings; why?: string }>): string {
  const done = list.filter((x) => x.e.reported);
  const next = list.filter((x) => !x.e.reported);
  let h = '';
  if (done.length) {
    h += `<div class="section-head sub">🏛 주요 기업 실적 — 나온 결과</div><table class="cal">
      <tr><th>일자</th><th>기업</th><th class="num">실제</th><th class="num">컨센</th><th class="num">서프라이즈</th></tr>`;
    for (const { e, why } of done) {
      h += `<tr><td>${esc(e.eventDate.slice(5))}</td><td><strong>${esc(e.name)}</strong> (${esc(e.symbol)})</td><td class="num">${epsCell(e.epsActual)}</td><td class="num">${epsCell(e.epsEstimated)}</td>${surpriseCell(e)}</tr>`;
      if (why) h += `<tr><td class="why" colspan="5">${esc(why)}</td></tr>`;
    }
    h += '</table>';
  }
  if (next.length) {
    h += `<div class="section-head sub">🗓 주요 기업 실적 — 예정</div><table class="cal">
      <tr><th>일자</th><th>기업</th><th>시점</th><th class="num">EPS 컨센</th><th class="num">작년 동기</th></tr>`;
    for (const { e, why } of next) {
      let ly = '—';
      if (e.epsLastYear != null) {
        ly = epsCell(e.epsLastYear);
        if (e.epsEstimated != null && e.epsLastYear > 0) {
          const g = ((e.epsEstimated - e.epsLastYear) / e.epsLastYear) * 100;
          ly += ` <span class="${cls(g)}">(${sign(g)}${nf(Math.abs(g), 0)}%)</span>`;
        }
      }
      h += `<tr><td>${esc(e.eventDate.slice(5))}</td><td><strong>${esc(e.name)}</strong> (${esc(e.symbol)})</td><td>${esc(e.when ?? '—')}</td><td class="num">${epsCell(e.epsEstimated)}</td><td class="num">${ly}</td></tr>`;
      if (why) h += `<tr><td class="why" colspan="5">${esc(why)}</td></tr>`;
    }
    h += '</table>';
  }
  return h;
}

function delta(cur: number | null | undefined, prev: number | null | undefined, fmt: (n: number) => string): string {
  if (cur == null || prev == null) return '';
  const d = cur - prev;
  if (d === 0) return ' <span class="flat">(변동 없음)</span>';
  const p = prev !== 0 ? ` ${sign(d)}${nf(Math.abs((d / Math.abs(prev)) * 100), 1)}%` : '';
  return ` <span class="${cls(d)}">(${d > 0 ? '▲' : '▼'}${fmt(Math.abs(d))}${p})</span>`;
}

function krConsensus(e: EarningsEvent): string {
  const p = e.prev;
  const samePeriod = p && p.period === e.period;
  const parts: string[] = [];
  if (e.targetPrice != null) {
    parts.push(`목표가 컨센 <b>${int(e.targetPrice)}원</b>${delta(e.targetPrice, p?.targetPrice, (n) => `${int(n)}원`)}`);
  }
  const per = e.period ? `${e.period} ` : '';
  const pp = samePeriod ? p : null;
  if (e.operatingProfitEstimated != null) {
    parts.push(`${esc(per)}영업이익 ${eok(e.operatingProfitEstimated)}${delta(e.operatingProfitEstimated, pp?.operatingProfitEstimated, eok)}`);
  }
  if (e.revenueEstimated != null) parts.push(`매출 ${eok(e.revenueEstimated)}${delta(e.revenueEstimated, pp?.revenueEstimated, eok)}`);
  if (e.epsEstimated != null) parts.push(`EPS ${int(e.epsEstimated)}원${delta(e.epsEstimated, pp?.epsEstimated, (n) => `${int(n)}원`)}`);
  if (!parts.length) return '';
  const base = p ? `<span class="flat"> · 비교: ${esc(p.asOf.slice(5))}</span>` : '<span class="flat"> · 변화량은 다음 실행부터</span>';
  return `<div class="cons">📊 ${parts.join(' · ')}${base}</div>`;
}

function usEarnings(e: EarningsEvent, today: string): string {
  if (e.epsActual != null) {
    // 지난 분기 결과는 발표 직후 며칠만 보여준다 (안 그러면 석 달 내내 같은 줄이 뜬다)
    if (!e.eventDate || (Date.parse(today) - Date.parse(e.eventDate)) / 86_400_000 > 4) return '';
    const s = e.surprisePercent != null ? ` (${sign(e.surprisePercent)}${nf(Math.abs(e.surprisePercent), 1)}%)` : '';
    return `<div class="cons">📊 실적 발표${e.eventDate ? ` ${esc(e.eventDate.slice(5))}` : ''}: EPS ${epsCell(e.epsActual)} vs 컨센 ${epsCell(e.epsEstimated)}${s}</div>`;
  }
  if (e.eventDate && e.eventDate >= today) {
    const days = (Date.parse(e.eventDate) - Date.parse(today)) / 86_400_000;
    if (days > 14) return '';
    const rev = e.revenueEstimated ? ` · 매출 컨센 $${nf(e.revenueEstimated / 1e9, 2)}B` : '';
    return `<div class="cons">🗓 실적 발표 예정 ${esc(relDay(e.eventDate, today))}${e.eventDate !== today ? ` (${esc(e.eventDate.slice(5))})` : ''}: EPS 컨센 ${epsCell(e.epsEstimated)}${rev}</div>`;
  }
  return '';
}

function researchTable(list: ResearchReport[]): string {
  if (!list.length) return '';
  const rows = list
    .map((r) => `<li><a class="title" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a>
      <div class="rmeta">${esc(r.date.slice(5))} · ${esc(r.broker)}${r.opinion ? ` · ${esc(r.opinion)}` : ''} · ${goalText(r)}</div></li>`)
    .join('');
  return `<div class="reports"><div class="mini-head">🆕 새 리포트</div><ul>${rows}</ul></div>`;
}

function newFilings(list: Filing[]): string {
  if (!list.length) return '';
  const items = list
    .map((f) => `
      <div class="card${f.priority === 1 ? ' relevant' : ''}">
        <div class="tags"><span class="tag filing">새 공시 · DART</span>${f.category ? `<span class="tag">${esc(f.category)}</span>` : ''}</div>
        <a class="title" href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.title)}</a>
        ${filingDetails(f)}
        <div class="meta">DART · ${esc(f.filedAt.slice(5))}</div>
      </div>`)
    .join('');
  return items;
}

// ── 본체 ───────────────────────────────────────────────────

const CSS = `
  :root { --up:#d23f31; --down:#1f6fd6; --ink:#1a1a1a; --sub:#6b7280; --line:#e5e7eb; --bg:#f6f7f9; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink);
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans KR",sans-serif; line-height:1.55; }
  .wrap { max-width:680px; margin:0 auto; padding:20px 16px 48px; }
  header { padding:8px 4px 16px; border-bottom:2px solid var(--ink); margin-bottom:18px; }
  header h1 { font-size:22px; margin:0 0 4px; letter-spacing:-0.3px; }
  header .date { color:var(--sub); font-size:13px; }
  .signal { background:#fff; border:1px solid var(--line); border-left:4px solid var(--ink);
    border-radius:8px; padding:12px 14px; margin-bottom:22px; font-size:14px; }
  .section-head { font-size:13px; font-weight:700; color:var(--sub); letter-spacing:0.4px; margin:0 0 10px; padding-left:2px; }
  .section-head.sub { margin-top:16px; }
  .market { margin-bottom:28px; }
  .strip { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:10px; }
  .strip .q { flex:1 1 30%; min-width:100px; background:#fff; border:1px solid var(--line); border-radius:8px; padding:8px 10px; }
  .strip .q .k { font-size:11.5px; color:var(--sub); }
  .strip .q .v { font-size:15px; font-weight:700; }
  .strip .q .d { font-size:11.5px; }
  .note { font-size:13px; color:#374151; margin:0 0 14px; padding-left:2px; }
  .up { color:var(--up); } .down { color:var(--down); } .flat { color:var(--sub); }
  .cal { width:100%; border-collapse:collapse; background:#fff; border:1px solid var(--line);
    border-radius:10px; overflow:hidden; font-size:12.5px; margin-bottom:10px; }
  .cal th, .cal td { text-align:left; padding:7px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
  .cal th { background:#f0f2f5; color:var(--sub); font-weight:600; font-size:11.5px; }
  .cal tr:last-child td { border-bottom:none; }
  .cal td.num, .cal th.num { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
  .cal td.why { color:#374151; font-size:12px; background:#fafbfc; padding:2px 10px 8px; }
  .imp { color:var(--up); font-size:9px; vertical-align:2px; }
  .ticker-group { margin-bottom:26px; }
  .ticker-head { display:flex; align-items:baseline; gap:8px; margin:0 0 10px; }
  .ticker-head .name { font-size:17px; font-weight:700; }
  .ticker-head .code { font-size:12px; color:var(--sub); }
  .tnote { font-size:13px; color:#374151; margin:0 0 9px; }
  .cons { background:#fff; border:1px dashed var(--line); border-radius:8px; padding:8px 12px; font-size:12.5px; margin-bottom:9px; }
  .mini-head { font-size:12px; font-weight:700; color:var(--sub); margin:0 0 6px; }
  .reports { background:#fff; border:1px solid var(--line); border-radius:10px; padding:10px 14px; margin-bottom:9px; }
  .reports ul { list-style:none; margin:0; padding:0; }
  .reports li { padding:6px 0; border-top:1px solid var(--line); }
  .reports li:first-child { border-top:none; padding-top:0; }
  .reports a.title { color:var(--ink); font-weight:600; font-size:14px; text-decoration:none; }
  .reports .rmeta { font-size:12px; color:#374151; margin-top:2px; }
  .card { background:#fff; border:1px solid var(--line); border-radius:10px; padding:13px 15px; margin-bottom:9px; }
  .card.relevant { border-color:#f0c000; border-left:4px solid #f0c000; }
  .tags { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:7px; }
  .tag { font-size:11px; padding:2px 8px; border-radius:999px; background:#eef1f5; color:#4b5563; }
  .tag.pos { background:#fde8e6; color:var(--up); }
  .tag.neg { background:#e6effb; color:var(--down); }
  .tag.filing { background:#ece6fb; color:#6b46c1; }
  .tag.report { background:#e7f6ec; color:#15803d; }
  .card a.title, .card span.title { color:var(--ink); font-weight:600; font-size:15px; text-decoration:none; }
  .card a.title:hover { text-decoration:underline; }
  .card .summary { color:#374151; font-size:13.5px; margin:6px 0 0; }
  .card .watch { font-size:12.5px; color:#92400e; background:#fef3c7; border-radius:6px; padding:4px 8px; margin-top:7px; }
  .facts { margin:7px 0 0; padding-left:18px; font-size:12px; color:#374151; }
  .facts li { margin:1px 0; word-break:break-all; }
  .facts li.ex { color:var(--sub); list-style:none; margin-left:-18px; }
  .card .meta { color:var(--sub); font-size:11.5px; margin-top:7px; }
  footer { color:var(--sub); font-size:11.5px; text-align:center; margin-top:30px; padding-top:14px; border-top:1px solid var(--line); }
`;

const DOW = ['일', '월', '화', '수', '목', '금', '토'];

export function renderBrief(brief: BriefInput, c: Collected, watch: WatchTicker[]): string {
  const today = kstDate(new Date(c.generatedAt));
  const idx = buildIndex(c);
  const used = new Set<string>();
  const markUsed = (items?: BriefItem[]) => items?.forEach((i) => i.ref && used.add(i.ref));

  // ── 시장 ──
  const strip = [...c.market.indices]
    .sort((a, b) => {
      const ia = STRIP_ORDER.indexOf(a.name);
      const ib = STRIP_ORDER.indexOf(b.name);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    })
    .map((q) => quote(q, today))
    .join('');

  markUsed(brief.market?.headlines);
  const headlines = (brief.market?.headlines ?? []).map((h, i) => card(h, idx, `market.headlines[${i}]`)).join('');

  const econById = new Map(c.market.economicEvents.map((e) => [e.id, e]));
  let econRows = '';
  if (brief.market?.econ) {
    for (const x of brief.market.econ) {
      const e = econById.get(x.ref);
      if (!e) warn(`market.econ: ref "${x.ref}" 없음`);
      else econRows += econRow(e, today, x.note);
    }
  } else {
    const rank = { high: 0, medium: 1, low: 2 };
    econRows = [...c.market.economicEvents]
      .filter((e) => e.importance !== 'low')
      .sort((a, b) => rank[a.importance] - rank[b.importance])
      .slice(0, 5)
      .map((e) => econRow(e, today))
      .join('');
  }
  const econ = econRows
    ? `<div class="section-head sub">📅 주요 경제지표 <span style="font-weight:400">(한국시간 · ●=중요)</span></div>
       <table class="cal"><tr><th>일시</th><th>국가</th><th>지표</th><th class="num">실제</th><th class="num">예상</th><th class="num">이전</th></tr>${econRows}</table>`
    : '';

  const majById = new Map(c.market.majorEarnings.map((e) => [e.id, e]));
  let majors: Array<{ e: MajorEarnings; why?: string }>;
  if (brief.market?.earnings) {
    majors = [];
    for (const x of brief.market.earnings) {
      const e = majById.get(x.ref);
      if (!e) warn(`market.earnings: ref "${x.ref}" 없음`);
      else majors.push({ e, why: x.why });
    }
  } else {
    majors = [
      ...c.market.majorEarnings.filter((e) => e.reported).slice(0, 4),
      ...c.market.majorEarnings.filter((e) => !e.reported).slice(0, 4),
    ].map((e) => ({ e }));
  }

  const marketHtml =
    strip || headlines || econ || majors.length
      ? `<div class="market">
    <div class="section-head">🌐 오늘의 시장</div>
    ${strip ? `<div class="strip">${strip}</div>` : ''}
    ${brief.market?.note ? `<p class="note">${esc(brief.market.note)}</p>` : ''}
    ${headlines}
    ${econ}
    ${majorTables(majors)}
  </div>`
      : '';

  // ── 종목 ──
  const briefByTicker = new Map<string, NonNullable<BriefInput['tickers']>[number]>();
  for (const t of brief.tickers ?? []) {
    if (!watch.some((w) => w.ticker === t.ticker)) warn(`tickers: "${t.ticker}" 는 watchlist 에 없음 — 건너뜀`);
    briefByTicker.set(t.ticker, t);
    markUsed(t.items);
  }

  const quiet: string[] = [];
  let tickerHtml = '';
  for (const w of watch) {
    const b = briefByTicker.get(w.ticker);
    const parts: string[] = [];
    if (b?.note) parts.push(`<p class="tnote">${esc(b.note)}</p>`);

    for (const e of c.earnings.filter((x) => x.ticker === w.ticker)) {
      parts.push(w.market === 'KR' ? krConsensus(e) : usEarnings(e, today));
    }
    if (w.market === 'KR') {
      const newReports = (c.research ?? []).filter((r) => r.ticker === w.ticker && r.isNew && !used.has(r.id ?? ''));
      parts.push(researchTable(newReports));
    }
    const cards = (b?.items ?? []).map((it, i) => card(it, idx, `tickers[${w.ticker}].items[${i}]`)).join('');
    // 새 공시 중 에이전트가 카드로 다루지 않은 것: 핵심(priority 1)은 카드로, 나머지는 생략
    const autoFilings = c.filings.filter(
      (f) => f.ticker === w.ticker && f.isNew && f.priority === 1 && !used.has(f.id ?? '')
    );
    parts.push(newFilings(autoFilings));
    parts.push(cards);

    const body = parts.filter(Boolean).join('\n');
    if (!body.trim()) {
      quiet.push(w.name);
      continue;
    }
    tickerHtml += `
  <div class="ticker-group">
    <div class="ticker-head"><span class="name">${esc(w.name)}</span><span class="code">${esc(w.ticker)} · ${w.market}</span></div>
    ${body}
  </div>`;
  }

  const d = new Date(`${today}T00:00:00Z`);
  const since = c.meta ? `KR 뉴스 ${kstShort(c.meta.newsSince)} 이후 · 새 공시/리포트 ${c.meta.newSinceDate.slice(5)} 이후` : '';
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>오늘의 종목 브리핑 · ${today}</title>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>📈 오늘의 종목 브리핑</h1>
    <div class="date">${today} (${DOW[d.getUTCDay()]}) · 보유·관심 종목 ${watch.length}개</div>
  </header>

  <div class="signal"><strong>오늘의 한 줄</strong> — ${esc(brief.signal)}</div>
  ${marketHtml}
  ${tickerHtml}
  <footer>
    ${quiet.length ? `특이사항 없음: ${esc(quiet.join(', '))}<br>` : ''}
    ${esc(since)}<br>
    stock-morning-bot · 출처 링크는 각 기사·공시의 원문으로 연결됩니다.
  </footer>
</div>
</body>
</html>
`;
}

/** brief.json 최소 검증 — 치명적인 것만 throw, 나머지는 경고. */
export function validateBrief(x: unknown): BriefInput {
  if (!x || typeof x !== 'object') throw new Error('brief.json 이 객체가 아님');
  const b = x as BriefInput;
  if (typeof b.signal !== 'string' || !b.signal.trim()) throw new Error('brief.json: "signal"(오늘의 한 줄) 이 필요함');
  if (b.tickers && !Array.isArray(b.tickers)) throw new Error('brief.json: "tickers" 는 배열이어야 함');
  if (b.market?.headlines && !Array.isArray(b.market.headlines)) throw new Error('brief.json: "market.headlines" 는 배열이어야 함');
  for (const t of b.tickers ?? []) {
    if (!t || typeof t.ticker !== 'string') throw new Error('brief.json: tickers[].ticker 가 필요함');
    if (t.items && !Array.isArray(t.items)) throw new Error(`brief.json: tickers[${t.ticker}].items 는 배열이어야 함`);
  }
  return b;
}

export function takeWarnings(): string[] {
  return warnings.splice(0);
}

// ── CLI ────────────────────────────────────────────────────

async function main() {
  const briefPath = process.argv[2] || join(process.env.OUT_DIR || 'out', 'brief.json');
  const collectedPath = process.argv[3] || join(process.env.OUT_DIR || 'out', 'collected.json');
  const { loadWatchlist } = await import('./config');

  let brief: BriefInput;
  try {
    brief = validateBrief(JSON.parse(readFileSync(briefPath, 'utf8')));
  } catch (e) {
    console.error(`❌ ${briefPath} 읽기/검증 실패: ${(e as Error).message}`);
    process.exit(1);
  }
  const collected = JSON.parse(readFileSync(collectedPath, 'utf8')) as Collected;
  collected.research ??= [];
  const wl = await loadWatchlist();

  const html = renderBrief(brief, collected, wl.tickers);
  const out = join(dirname(collectedPath), `brief-${kstDate(new Date(collected.generatedAt))}.html`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  const tgPath = join(dirname(collectedPath), 'telegram.txt');
  if (brief.telegram?.trim()) writeFileSync(tgPath, brief.telegram.trim() + '\n');
  else rmSync(tgPath, { force: true }); // 지난 실행의 요약이 남아 잘못 나가지 않게

  for (const w of takeWarnings()) console.warn(`⚠️ ${w}`);
  console.log(`✅ ${out} (${Math.round(html.length / 1024)}KB)`);
  console.log(out);
}

if (process.argv[1] && /render\.ts$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error('❌ render 실패:', (e as Error).message);
    process.exit(1);
  });
}
