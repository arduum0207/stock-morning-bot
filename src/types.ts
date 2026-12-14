/** 공통 타입 정의. 수집기·발송·설정이 모두 이 타입을 공유한다. */

export type Market = 'KR' | 'US';

/** watchlist.json 의 종목 1개 */
export interface WatchTicker {
  ticker: string;
  name: string;
  market: Market;
  /** KR 공시(DART)용. 없으면 해당 종목은 DART 공시 수집을 건너뛴다(뉴스는 종목명으로 수집됨). */
  dartCorpCode?: string;
  /** US 공시(SEC)용. 비워두면 ticker로 자동 해석(resolveCik)된다. */
  secCik?: string;
  /**
   * 영문 회사명 (US 뉴스 검색어용). 비워두면 SEC 등록명으로 자동 채워진다(resolveCik).
   * 자동 이름이 이상하게 검색될 때만 손으로 적는다. 예: "Aeva Technologies"
   */
  enName?: string;
  /**
   * KR 뉴스 제목 필터용 별칭. 네이버 검색은 본문에만 이름이 나오는 기사까지 잔뜩 주므로
   * **제목에 종목명(또는 별칭)이 있는 기사만** 남긴다. 예: SK하이닉스 → ["하이닉스"]
   * 비워두면 이름 그대로 + 영문 접두(SK·HD·LG 등)를 뗀 이름을 자동으로 쓴다.
   */
  aliases?: string[];
}

export interface Watchlist {
  tickers: WatchTicker[];
  /**
   * 시장 개요(브리핑 맨 앞 섹션)용 설정. 없으면 기본값으로 동작한다.
   * keywords: KR 매크로 뉴스를 검색할 키워드 (네이버 뉴스 API).
   */
  market?: {
    keywords?: string[];
  };
}

export interface NewsItem {
  /** collected.json 안에서의 짧은 참조 ID (예 "n12"). brief.json 이 이걸로 기사를 가리킨다. */
  id?: string;
  ticker: string;
  market: Market;
  source: string;
  title: string;
  url: string;
  publishedAt: string;
  summary?: string | null;
}

export interface Filing {
  /** 참조 ID (예 "f3"). */
  id?: string;
  ticker: string;
  market: Market;
  source: string;
  formType: string;
  title: string;
  url: string;
  filedAt: string;
  /** KR: 직전 영업일 이후 접수된 "새 공시"면 true. */
  isNew?: boolean;
  /** KR: 중요도 1(핵심: 주요사항·공급계약·잠정실적 등) / 2(정기·IR 등) / 3(기타). 낮을수록 중요. */
  priority?: 1 | 2 | 3;
  /** KR: 공시 분류 라벨 (예 "공급계약", "잠정실적"). */
  category?: string | null;
  /** KR: DART 원문에서 뽑은 핵심 항목 ("계약금액(원): 1,234,000,000" 같은 줄). 새·핵심 공시 몇 건만. */
  details?: string[] | null;
  /** KR: 원문의 "기타 투자판단 관련 중요사항" 앞부분. */
  excerpt?: string | null;
}

/** 증권사 리포트 1건 (KR, 네이버 리서치 종목분석). */
export interface ResearchReport {
  id?: string;
  ticker: string;
  /** 네이버 리서치 ID (숫자). */
  researchId: number;
  broker: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  url: string;
  opinion?: string | null;
  /** 목표가(원). 리포트에 없으면 null. */
  goalPrice?: number | null;
  /** 같은 증권사의 직전 목표가(원). 모르면 null. */
  prevGoalPrice?: number | null;
  /** 직전 대비 목표가 변화: up/down/same, 직전을 모르면 null. */
  goalChange?: 'up' | 'down' | 'same' | null;
  /** 작성일 기준 주가(원). */
  priceAtWrite?: number | null;
  /** 지난 실행 이후(또는 직전 영업일 이후) 새로 나온 리포트면 true. */
  isNew: boolean;
}

/** 전날 저장해 둔 KR 컨센서스 스냅샷. 변화량 표시에 쓴다. */
export interface ConsensusSnapshot {
  /** 스냅샷을 찍은 날(KST, YYYY-MM-DD). */
  asOf: string;
  period?: string | null;
  targetPrice?: number | null;
  epsEstimated?: number | null;
  operatingProfitEstimated?: number | null;
  revenueEstimated?: number | null;
}

export interface EarningsEvent {
  id?: string;
  ticker: string;
  market: Market;
  /** US: 실제 발표(예정)일. KR: null — 네이버가 정확한 실적일을 주지 않음(추정 분기만). */
  eventDate: string | null;
  /** 추정 대상 기간 라벨. KR 컨센서스 분기 예: "2026.06". US는 보통 미사용. */
  period?: string | null;
  epsEstimated?: number | null;
  epsActual?: number | null;
  /**
   * 컨센서스 대비 서프라이즈 %. `epsActual` 이 있을 때만 채워진다.
   * 컨센이 0 이하(적자 예상)면 %가 -941% 같은 값으로 튀어 오해를 부르므로 null 이다 —
   * 그 경우엔 EPS 절대값 차이로 말해야 한다.
   */
  surprisePercent?: number | null;
  revenueEstimated?: number | null;
  revenueActual?: number | null;
  // ── KR 전용(네이버 컨센서스). 있으면 채워짐 ──
  currency?: 'USD' | 'KRW' | null;
  /** KR 매출/이익 단위 표기(예: "억원"). US는 USD 절대값이라 미사용. */
  unit?: string | null;
  operatingProfitEstimated?: number | null;
  /** 목표주가 컨센서스(KR, 원). */
  targetPrice?: number | null;
  /** KR: 직전 실행 때 저장한 컨센서스. 변화량 = 지금 값 - 이 값. 첫 실행이면 null. */
  prev?: ConsensusSnapshot | null;
}

// ─────────────────────────────────────────────────────────────
// 시장 개요(Market Overview) — 특정 종목이 아니라 시장 전체에 대한 재료.
// 브리핑 맨 앞의 "오늘의 시장" 섹션을 만들 때 쓴다.
// ─────────────────────────────────────────────────────────────

/** 시장 뉴스의 성격. 에이전트가 섹션을 나눌 때 힌트로 쓴다. */
export type MarketScope =
  | 'macro' // 금리·물가·고용·환율 등 매크로
  | 'policy' // 정책·규제·정치(관세, 수출통제, 선거 등)
  | 'industry' // 산업 생태계(반도체·AI·에너지 등 업황)
  | 'global'; // 그 밖의 세계적으로 중요한 뉴스

export interface MarketNewsItem {
  id?: string;
  scope: MarketScope;
  source: string;
  title: string;
  url: string;
  publishedAt: string;
  summary?: string | null;
  /** 어떤 검색어/피드에서 걸렸는지 (큐레이션 힌트). */
  keyword?: string | null;
}

/** 지수·환율·금리 등 시세 한 줄. */
export interface IndexQuote {
  /** 표시용 한국어 이름 (예: "코스피", "S&P 500"). */
  name: string;
  symbol: string;
  source: string;
  price: number;
  change: number | null;
  changePercent: number | null;
  /** 값의 단위. 지수는 null, 환율은 "원", 금리는 "%". */
  unit?: string | null;
  asOf?: string | null;
}

/**
 * 경제지표의 시장 파급력 등급. 무료 소스(Nasdaq)는 등급을 주지 않아서
 * 우리가 이벤트 이름·국가로 매긴다. 에이전트는 high 부터 훑으면 된다.
 */
export type Importance = 'high' | 'medium' | 'low';

/** 경제지표 발표 일정·결과 (미국 CPI, 한국 수출 등). */
export interface EconomicEvent {
  id?: string;
  /** KST 기준 발표 날짜. (소스는 ET 기준이라 수집기가 변환해 넣는다) */
  date: string;
  /** KST 기준 시각 "21:30". 시각 없는(하루 종일) 이벤트는 null. */
  time?: string | null;
  country: string;
  event: string;
  importance: Importance;
  actual?: string | null;
  consensus?: string | null;
  previous?: string | null;
}

/**
 * 보유 종목이 아니어도 시장 전체에 영향을 주는 대형주 실적.
 * **앞으로의 일정(reported=false)과 이미 나온 결과(reported=true)가 함께 들어있다.**
 * 발표가 끝난 건을 목록에서 지워 버리면 "어제 그래서 어떻게 나왔는데?" 를 영영 말 못 한다.
 */
export interface MajorEarnings {
  id?: string;
  symbol: string;
  name: string;
  eventDate: string;
  /** "장전" | "장마감 후" | null */
  when?: string | null;
  /** 시가총액(USD). 정렬·필터용. */
  marketCap?: number | null;
  epsEstimated?: number | null;
  /** true = 이미 발표된 결과, false = 앞으로의 일정. */
  reported: boolean;
  /** 실제 EPS. reported 여도 집계가 늦으면 null 일 수 있다. */
  epsActual?: number | null;
  /** 컨센 대비 서프라이즈 %. 적자 예상이면 null (EarningsEvent 와 같은 규칙). */
  surprisePercent?: number | null;
  /** 작년 같은 분기의 EPS. 전년비(YoY) 를 말할 때 쓴다. 예정 건에만 온다. */
  epsLastYear?: number | null;
}

export interface MarketOverview {
  news: MarketNewsItem[];
  indices: IndexQuote[];
  economicEvents: EconomicEvent[];
  majorEarnings: MajorEarnings[];
}

/** 수집 결과 산출물 (out/collected.json). 에이전트가 이걸 읽어 HTML을 만든다. */
export interface Collected {
  generatedAt: string;
  news: NewsItem[];
  filings: Filing[];
  earnings: EarningsEvent[];
  /** KR 증권사 리포트 (네이버 리서치). */
  research: ResearchReport[];
  /** 종목과 무관한 시장 전체 재료. 브리핑 맨 앞 섹션에 쓴다. */
  market: MarketOverview;
  /** 이번 수집의 기준 시각들. */
  meta?: {
    /** KR 뉴스를 이 시각 이후 것만 남겼다 (= 지난 실행 시각, 없으면 직전 영업일 아침). */
    newsSince: string;
    /** 이 날짜(KST) 이후 접수된 공시·리포트를 "새 것"으로 표시했다 (= 직전 영업일). */
    newSinceDate: string;
    /** 지난 상태를 어디서 읽었나: branch / local / none */
    stateSource: string;
  };
}

export type CollectResult = Partial<Pick<Collected, 'news' | 'filings' | 'earnings' | 'research'>> & {
  market?: Partial<MarketOverview>;
};

/** 수집기. 대부분 종목 목록만 쓰지만, 시장 수집기는 watchlist 의 market 설정도 본다. */
export type Collector = (
  tickers: WatchTicker[],
  watchlist?: Watchlist
) => Promise<CollectResult>;
