/**
 * DART OpenAPI — 국내(KR) 공시 수집.
 *   GET /api/list.json      공시 목록 (최근 14일)
 *   GET /api/document.xml   공시 원문 (ZIP 안에 XML/HTML 1개) — 새·핵심 공시 몇 건만
 * dartCorpCode 가 있는(또는 corp-code.ts 가 자동 해석한) KR 종목만 대상.
 *
 * 개선점:
 *  - 대형주는 "임원ㆍ주요주주특정증권등소유상황보고서" 가 하루 수십 건이라 예전(page_count=20)엔
 *    중요한 공시가 목록 밖으로 밀려났다 → 100건 받고 그런 잡음 공시는 버린다.
 *  - 직전 영업일 이후 접수분을 isNew 로 표시하고, 종류별 priority(1 핵심/2 보통/3 기타)를 매겨
 *    새 공시 → 중요도 순으로 정렬한다.
 *  - 새 공시 중 priority 1 인 몇 건만 원문을 받아 금액·상대방·잠정실적 숫자를 details 로 뽑는다.
 *    (OpenDartReader 의 document() 와 같은 엔드포인트. 구조화 API 가 없는 거래소 공시도 원문은 된다)
 */
import type { WatchTicker, Filing, CollectResult, Collector } from '../types';
import { fetchJson, fetchBuffer, ymd8ToIso, daysAgo, isoDate, log } from './common';
import { ctx } from './context';
import { unzipFirstXml } from './zip';

interface DartListResp {
  status: string;
  message: string;
  list?: Array<{
    corp_code: string;
    corp_name: string;
    report_nm: string;
    rcept_no: string;
    rcept_dt: string; // YYYYMMDD
    flr_nm?: string;
    rm?: string;
  }>;
}

/** 원문까지 받아 숫자를 뽑을 최대 공시 수 (전 종목 합계). */
const MAX_DETAIL = 6;
/** 종목당 collected.json 에 남길 최대 공시 수. */
const PER_TICKER = 15;

/** 아예 버리는 잡음 공시. 대형주는 임원 소유보고가 하루 수십 건이다. */
const NOISE = [/임원ㆍ?주요주주특정증권등소유상황보고서/, /특정증권등소유상황보고서/];

/** [정규식, 분류 라벨, 중요도]. 위에서부터 먼저 맞는 것을 쓴다. */
const RULES: Array<[RegExp, string, 1 | 2 | 3]> = [
  [/단일판매ㆍ?공급계약|공급계약체결/, '공급계약', 1],
  [/영업\(잠정\)실적|잠정실적|매출액또는손익구조/, '잠정실적', 1],
  [/유상증자|무상증자|감자결정/, '증자·감자', 1],
  [/전환사채|신주인수권부사채|교환사채|조건부자본증권/, '사채발행', 1],
  [/자기주식|자사주/, '자사주', 1],
  [/합병|분할|영업양수|영업양도|자산양수|자산양도|주식교환|주식이전/, '합병·분할·양수도', 1],
  [/타법인주식및출자증권(취득|처분)/, '지분 취득·처분', 1],
  [/유형자산(취득|처분)|신규시설투자/, '시설투자·자산', 1],
  [/최대주주변경/, '최대주주 변경', 1],
  [/현금ㆍ?현물배당|배당결정/, '배당', 1],
  [/조회공시|풍문또는보도|해명/, '조회공시·해명', 1],
  [/소송|회생|파산|부도|횡령|배임|거래정지|상장폐지|불성실공시|생산중단|영업정지|관리종목/, '리스크', 1],
  [/주요사항보고서/, '주요사항보고', 1],
  [/사업보고서|반기보고서|분기보고서/, '정기보고서', 2],
  [/기업설명회|IR/, 'IR', 2],
  [/공정공시|장래사업|경영계획/, '공정공시', 2],
  [/증권신고서|투자설명서|증권발행실적/, '증권발행', 2],
  [/대량보유|최대주주등소유주식변동/, '지분변동', 2],
];

export function classify(reportNm: string): { category: string | null; priority: 1 | 2 | 3 } {
  const s = reportNm.replace(/\s+/g, '');
  for (const [re, category, priority] of RULES) if (re.test(s)) return { category, priority };
  return { category: null, priority: 3 };
}

// ── 원문 파싱 ────────────────────────────────────────────────

function decodeDoc(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('euc-kr').decode(buf); // 옛 공시 일부
    } catch {
      return buf.toString('utf8');
    }
  }
}

function cellText(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 표 → 행(셀 배열) 목록. DART 원문은 HTML(td/th) 또는 DART XML(TD/TE/TU/TH) 둘 다 온다. */
export function docRows(doc: string): string[][] {
  const body = doc.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
  const rows: string[][] = [];
  for (const tr of body.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? []) {
    const cells: string[] = [];
    for (const m of tr.matchAll(/<(td|th|te|tu)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      const c = cellText(m[2]);
      if (c && c !== '-') cells.push(c);
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

/** 표에서 뽑을 항목명. 행의 첫 칸(또는 둘째 칸)이 이걸 포함하면 그 행을 통째로 핵심 항목으로 낸다. */
const FACT_LABELS = [
  // 공급계약
  '체결계약명', '계약금액', '최근매출액', '매출액대비', '계약상대', '판매ㆍ공급지역', '공급지역', '시작일', '종료일', '계약(수주)일자',
  // 잠정실적 — 행 전체(당해·전기·증감)를 낸다
  '매출액', '영업이익', '법인세비용차감전', '당기순이익', '지배기업',
  // 지분·자산·증자·사채·자사주·배당
  '회사명', '취득금액', '처분금액', '취득예정금액', '처분예정금액', '자기자본대비', '취득목적', '처분목적',
  '신주의 종류와 수', '증자방식', '발행가액', '사채의 권면', '전환가액', '취득예정주식', '취득방법',
  '1주당 배당금', '시가배당율', '배당금총액', '투자금액', '투자목적', '변경 후 최대주주',
];

/** 값이 숫자가 아니어도 의미 있는 항목. */
const TEXT_LABELS = /계약명|계약상대|공급지역|회사명|목적|방법|최대주주|증자방식|종류/;

/** 잠정실적 표의 열 머리(당해실적·전기실적…)도 같이 내야 숫자가 뭔지 안다. */
const HEADER_HINT = /당해|전기|전년|증감|누계|당기/;

export function extractFacts(doc: string, max = 10): { details: string[]; excerpt: string | null } {
  const rows = docRows(doc);
  const details: string[] = [];
  const seen = new Set<string>();
  let header: string | null = null;
  for (const r of rows) {
    if (!header && r.filter((c) => HEADER_HINT.test(c)).length >= 2) {
      header = r.join(' | ');
    }
    const head = r.slice(0, 2).join(' ').replace(/\s+/g, '');
    if (r.length < 2 || /기타투자판단/.test(head)) continue;
    if (!FACT_LABELS.some((l) => head.includes(l.replace(/\s+/g, '')))) continue;
    // 숫자 항목인데 값이 비어 있는 행(예: "당기순이익 | 당해실적")은 버린다. 텍스트 항목(상대방·목적 등)은 그대로.
    if (!/\d/.test(r.slice(1).join('')) && !TEXT_LABELS.test(head)) continue;
    const line = r.join(' | ').slice(0, 180);
    if (seen.has(line)) continue;
    seen.add(line);
    details.push(line);
    if (details.length >= max) break;
  }
  const text = cellText(doc.replace(/<style[\s\S]*?<\/style>/gi, ''));
  if (header && details.some((d) => /^(매출액|영업이익|당기순이익)/.test(d))) {
    // 잠정실적은 단위(조원·억원·백만원)를 모르면 숫자가 무의미하다
    const unit = text.match(/단위\s*[:：]\s*([가-힣A-Za-z$]+)/)?.[1];
    details.unshift(`[열] ${header.slice(0, 160)}${unit ? ` (단위: ${unit})` : ''}`);
  }

  const m = text.match(/기타\s*투자판단[^ ]*\s*관련한?\s*중요사항\s*([\s\S]{20,})/);
  const excerpt = m ? m[1].slice(0, 300).trim() : null;
  return { details, excerpt };
}

async function fetchDetails(key: string, f: Filing & { rceptNo: string }): Promise<void> {
  const buf = await fetchBuffer(
    `https://opendart.fss.or.kr/api/document.xml?crtfc_key=${key}&rcept_no=${f.rceptNo}`,
    { timeoutMs: 20_000 }
  );
  if (buf.length < 4 || buf.readUInt16BE(0) !== 0x504b) {
    const status = /<status>([^<]*)<\/status>/.exec(buf.toString('utf8').slice(0, 500))?.[1];
    throw new Error(`ZIP 아님 (status=${status ?? '?'})`);
  }
  const { details, excerpt } = extractFacts(decodeDoc(unzipFirstXml(buf)));
  f.details = details.length ? details : null;
  f.excerpt = excerpt;
}

const dart: Collector = async (tickers: WatchTicker[]): Promise<CollectResult> => {
  const key = process.env.DART_API_KEY;
  if (!key) {
    log('dart', 'DART_API_KEY 없음 — skip');
    return {};
  }
  const targets = tickers.filter((t) => t.market === 'KR' && t.dartCorpCode);
  if (targets.length === 0) {
    log('dart', 'dartCorpCode 가 있는 KR 종목 없음 — skip (뉴스는 네이버로 수집됨)');
    return {};
  }

  const bgn = isoDate(daysAgo(14)).replace(/-/g, '');
  const newSince = ctx().newSinceDate; // YYYY-MM-DD (직전 영업일)
  const filings: Array<Filing & { rceptNo: string }> = [];
  let noise = 0;

  for (const t of targets) {
    try {
      const url =
        `https://opendart.fss.or.kr/api/list.json?crtfc_key=${key}` +
        `&corp_code=${t.dartCorpCode}&bgn_de=${bgn}&page_count=100`;
      const data = await fetchJson<DartListResp>(url);
      if (data.status !== '000' || !data.list) continue; // 013 = 조회 데이터 없음
      const mine: Array<Filing & { rceptNo: string }> = [];
      for (const item of data.list) {
        const nm = item.report_nm.replace(/\s+/g, ' ').trim();
        if (NOISE.some((re) => re.test(nm.replace(/\s+/g, '')))) {
          noise++;
          continue;
        }
        const filedAt = ymd8ToIso(item.rcept_dt);
        const { category, priority } = classify(nm);
        mine.push({
          ticker: t.ticker,
          market: 'KR',
          source: 'dart',
          formType: nm,
          title: `${item.corp_name} ${nm}`,
          url: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${item.rcept_no}`,
          filedAt,
          isNew: filedAt >= newSince,
          priority,
          category,
          rceptNo: item.rcept_no,
        });
      }
      // 새 공시 먼저 → 중요도 → 최신순
      mine.sort(
        (a, b) =>
          Number(b.isNew) - Number(a.isNew) ||
          (a.priority ?? 3) - (b.priority ?? 3) ||
          b.rceptNo.localeCompare(a.rceptNo)
      );
      filings.push(...mine.slice(0, PER_TICKER));
    } catch (e) {
      log('dart', `${t.ticker} 실패: ${(e as Error).message}`);
    }
  }

  // 새·핵심 공시 몇 건만 원문에서 숫자 추출 (정기보고서는 원문이 수 MB라 제외됨: priority 2)
  const detailTargets = filings.filter((f) => f.isNew && f.priority === 1).slice(0, MAX_DETAIL);
  for (const f of detailTargets) {
    try {
      await fetchDetails(key, f);
    } catch (e) {
      log('dart', `원문 추출 실패 ${f.title}: ${(e as Error).message}`);
    }
  }

  const out: Filing[] = filings.map(({ rceptNo: _r, ...f }) => f);
  log(
    'dart',
    `공시 ${out.length}건 (새 공시 ${out.filter((f) => f.isNew).length}, 핵심 ${out.filter((f) => f.priority === 1).length}, ` +
      `원문추출 ${detailTargets.filter((f) => f.details).length}/${detailTargets.length}, 잡음 제외 ${noise})`
  );
  return { filings: out };
};

export default dart;
