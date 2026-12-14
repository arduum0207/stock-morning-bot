/**
 * 수집 오케스트레이터.
 *   1. watchlist.json 로드
 *   2. 공시용 식별자 자동 해석 (US: CIK, KR: DART 고유번호)
 *   3. 수집기 병렬 실행 (서로 독립, 일부 실패 허용)
 *   4. 병합·중복제거 후 out/collected.json 저장 (항목마다 짧은 id 부여 → brief.json 이 참조)
 *   5. 다음 실행용 상태를 out/state-next.json 에 준비 (send 성공 시 확정 — state.ts)
 *
 * LLM 미사용. 순수 데이터 수집만 한다. 요약·HTML 생성은 예약 에이전트(구독)가 한다.
 * 로컬 테스트: `.env` 작성 후 `npm run collect`
 */
import { config } from 'dotenv';
config();

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadWatchlist } from '../config';
import { resolveCik } from './cik';
import { resolveCorpCode } from './corp-code';
import type { Collected, Collector, ConsensusSnapshot, MarketNewsItem } from '../types';
import { loadState, kstDate, NEXT_PATH } from '../state';
import type { BriefState, ReportSnap } from '../state';
import { makeContext, setContext, prevConsensus } from './context';
import naverResearch from './naver-research';
import dart from './dart';
import sec from './sec';
import naverNews from './naver-news';
import naverEarnings from './naver-earnings';
import fmp from './fmp';
import nasdaq from './nasdaq';
import rss from './rss';
import googleNews from './google-news';
import marketNews from './market-news';
import marketIndex from './market-index';
import econCalendar from './econ-calendar';
import fred from './fred';
import finnhubNews from './finnhub-news';

const OUT_DIR = process.env.OUT_DIR || 'out';

function dedupe<T>(arr: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const x of arr) {
    const k = key(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

async function main() {
  const wl = await loadWatchlist();
  const tickers = wl.tickers;
  console.log(
    `📋 대상 ${tickers.length}종목 (KR ${tickers.filter((t) => t.market === 'KR').length} / US ${tickers.filter((t) => t.market === 'US').length})`
  );
  if (tickers.length === 0) {
    console.log('watchlist 비어있음 — 종료');
    return;
  }

  // 지난 실행 상태 → "지난 실행 이후 뉴스", "새 공시/리포트", "컨센서스 변화" 기준
  const { state: prev, source } = loadState();
  const context = makeContext(prev);
  setContext(context);
  console.log(
    `🕒 상태: ${source}${prev.lastRunAt ? ` (지난 실행 ${prev.lastRunAt})` : ''} → ` +
      `KR 뉴스 ${context.newsSince.toISOString()} 이후 · 새 공시/리포트 ${context.newSinceDate} 이후`
  );
  // DART 고유번호는 한 번 찾으면 state 에 캐시 (corpCode.xml 다운로드가 자주 끊긴다)
  for (const t of tickers) {
    if (t.market === 'KR' && !t.dartCorpCode && prev.corpCodes?.[t.ticker]) t.dartCorpCode = prev.corpCodes[t.ticker];
  }

  // 공시 조회용 식별자 자동 해석 — watchlist 에 손으로 안 적어도 공시가 수집되게.
  // (US: ticker→CIK, KR: 종목코드→DART 고유번호). 서로 독립이라 병렬.
  await Promise.all([resolveCik(tickers), resolveCorpCode(tickers)]);

  const collectors: Record<string, Collector> = {
    dart,
    sec,
    naverNews,
    naverEarnings,
    naverResearch,
    fmp,
    nasdaq,
    rss,
    // rss 뒤에 둬야 같은 기사가 겹칠 때 원문 URL(Yahoo)이 남는다
    googleNews,
    // 종목과 무관한 시장 전체 재료 (브리핑 맨 앞 "오늘의 시장" 섹션)
    marketNews,
    marketIndex,
    econCalendar,
    fred,
    finnhubNews,
  };
  const entries = Object.entries(collectors);
  const settled = await Promise.allSettled(entries.map(([, fn]) => fn(tickers, wl)));

  const merged: Collected = {
    generatedAt: new Date().toISOString(),
    news: [],
    filings: [],
    earnings: [],
    research: [],
    market: { news: [], indices: [], economicEvents: [], majorEarnings: [] },
    meta: {
      newsSince: context.newsSince.toISOString(),
      newSinceDate: context.newSinceDate,
      stateSource: source,
    },
  };
  settled.forEach((r, i) => {
    const name = entries[i][0];
    if (r.status === 'fulfilled') {
      merged.news.push(...(r.value.news ?? []));
      merged.filings.push(...(r.value.filings ?? []));
      merged.earnings.push(...(r.value.earnings ?? []));
      merged.research.push(...(r.value.research ?? []));
      const m = r.value.market;
      if (m) {
        merged.market.news.push(...(m.news ?? []));
        merged.market.indices.push(...(m.indices ?? []));
        merged.market.economicEvents.push(...(m.economicEvents ?? []));
        merged.market.majorEarnings.push(...(m.majorEarnings ?? []));
      }
    } else {
      console.error(`⚠️ ${name} 수집기 실패: ${r.reason}`);
    }
  });

  merged.news = dedupe(merged.news, (n) => n.url);
  // Yahoo 와 Google News 가 같은 기사를 다른 URL 로 준다 — 제목으로 한 번 더 거른다.
  merged.news = dedupe(merged.news, (n) => `${n.ticker}|${n.title.toLowerCase().replace(/[^a-z0-9가-힣]/g, '')}`);
  merged.filings = dedupe(merged.filings, (f) => f.url);
  // 같은 실적을 두 소스(FMP·Nasdaq)가 함께 주는 경우가 있다.
  merged.earnings = dedupe(merged.earnings, (e) => `${e.ticker}|${e.eventDate ?? e.period ?? ''}`);
  // 시장 뉴스는 여러 키워드에 같은 기사가 걸린다 — URL 로 1건만 남긴다.
  merged.market.news = dedupe(merged.market.news, (n: MarketNewsItem) => n.url);
  // 같은 지표의 MoM/YoY 가 이름까지 똑같이 오는 경우가 있다(PCE·주택착공 등).
  // 값까지 키에 넣어야 그 둘이 살아남는다 — 진짜 중복은 값도 같으므로 그대로 걸러진다.
  merged.market.economicEvents = dedupe(
    merged.market.economicEvents,
    (e) => `${e.date}|${e.country}|${e.event}|${e.actual ?? ''}|${e.consensus ?? ''}`
  );
  merged.market.majorEarnings = dedupe(merged.market.majorEarnings, (e) => `${e.symbol}|${e.eventDate}`);

  merged.research = dedupe(merged.research, (r) => String(r.researchId));

  // 짧은 참조 id — 에이전트는 brief.json 에서 URL·제목을 다시 쓰지 않고 이 id 만 적는다(출력 토큰 절약).
  merged.news.forEach((x, i) => (x.id = `n${i + 1}`));
  merged.filings.forEach((x, i) => (x.id = `f${i + 1}`));
  merged.research.forEach((x, i) => (x.id = `r${i + 1}`));
  merged.earnings.forEach((x, i) => (x.id = `k${i + 1}`));
  merged.market.news.forEach((x, i) => (x.id = `m${i + 1}`));
  merged.market.economicEvents.forEach((x, i) => (x.id = `e${i + 1}`));
  merged.market.majorEarnings.forEach((x, i) => (x.id = `x${i + 1}`));

  await mkdir(OUT_DIR, { recursive: true });
  const outPath = path.join(OUT_DIR, 'collected.json');
  await writeFile(outPath, JSON.stringify(merged, null, 2), 'utf8');

  // 다음 실행용 상태 (발송 성공 시 send.ts / save-state 가 확정)
  const today = kstDate();
  const next: BriefState = {
    lastRunAt: merged.generatedAt,
    consensus: { ...(prev.consensus ?? {}) },
    consensusBase: {},
    reports: {},
    corpCodes: { ...(prev.corpCodes ?? {}) },
  };
  for (const t of tickers) {
    if (t.market === 'KR' && t.dartCorpCode) next.corpCodes![t.ticker] = t.dartCorpCode;
  }
  for (const e of merged.earnings.filter((x) => x.market === 'KR')) {
    const snap: ConsensusSnapshot = {
      asOf: today,
      period: e.period ?? null,
      targetPrice: e.targetPrice ?? null,
      epsEstimated: e.epsEstimated ?? null,
      operatingProfitEstimated: e.operatingProfitEstimated ?? null,
      revenueEstimated: e.revenueEstimated ?? null,
    };
    const base = prevConsensus(e.ticker);
    if (base) next.consensusBase![e.ticker] = base;
    next.consensus![e.ticker] = snap;
  }
  for (const t of tickers.filter((x) => x.market === 'KR')) {
    const now: ReportSnap[] = merged.research
      .filter((r) => r.ticker === t.ticker)
      .map((r) => ({
        researchId: r.researchId,
        broker: r.broker,
        date: r.date,
        goalPrice: r.goalPrice ?? null,
        opinion: r.opinion ?? null,
      }));
    const all = dedupe([...now, ...(prev.reports?.[t.ticker] ?? [])], (r) => String(r.researchId));
    all.sort((a, b) => b.date.localeCompare(a.date) || b.researchId - a.researchId);
    if (all.length) next.reports![t.ticker] = all.slice(0, 30);
  }
  await writeFile(NEXT_PATH, JSON.stringify(next, null, 2), 'utf8');

  console.log(
    `🧺 수집 합계 — 뉴스 ${merged.news.length} / 공시 ${merged.filings.length} ` +
      `(새 ${merged.filings.filter((f) => f.isNew).length}) / 실적 ${merged.earnings.length} / ` +
      `리포트 ${merged.research.length} (새 ${merged.research.filter((r) => r.isNew).length})`
  );
  console.log(
    `🌐 시장 — 뉴스 ${merged.market.news.length} / 지표 ${merged.market.indices.length} / ` +
      `경제지표 ${merged.market.economicEvents.length} / 대형주실적 ${merged.market.majorEarnings.length}`
  );
  console.log(`✅ 저장: ${outPath}`);
}

main().catch((e) => {
  console.error('❌ run 예외:', e);
  process.exit(1);
});
