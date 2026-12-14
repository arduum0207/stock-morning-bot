/**
 * 수집 1회분의 공용 컨텍스트 — run.ts 가 지난 상태(state.ts)를 읽어 채우고, 수집기가 읽는다.
 * 수집기 시그니처(tickers, watchlist)를 안 바꾸려고 모듈 변수로 둔다.
 */
import type { BriefState } from '../state';
import type { ConsensusSnapshot } from '../types';
import { defaultSince, kstDate, prevBusinessDay } from '../state';

export interface RunContext {
  /** KR 뉴스는 이 시각 이후 것만 남긴다. */
  newsSince: Date;
  /** 이 KST 날짜(YYYY-MM-DD) 이후 접수된 공시·리포트를 "새 것"으로 본다 (직전 영업일). */
  newSinceDate: string;
  prev: BriefState;
}

/** 지난 실행이 너무 오래됐으면(휴가 등) 이만큼만 거슬러 본다. */
const MAX_LOOKBACK_MS = 4 * 86_400_000;
/** 지난 실행 직전 기사가 늦게 색인되는 경우를 위한 겹침. */
const OVERLAP_MS = 30 * 60_000;

let current: RunContext = makeContext({});

export function makeContext(prev: BriefState, now: Date = new Date()): RunContext {
  let since = defaultSince(now);
  const last = prev.lastRunAt ? Date.parse(prev.lastRunAt) : NaN;
  if (Number.isFinite(last) && last < now.getTime()) since = new Date(last - OVERLAP_MS);
  if (now.getTime() - since.getTime() > MAX_LOOKBACK_MS) since = new Date(now.getTime() - MAX_LOOKBACK_MS);
  return { newsSince: since, newSinceDate: prevBusinessDay(kstDate(now)), prev };
}

export function setContext(c: RunContext): void {
  current = c;
}

export function ctx(): RunContext {
  return current;
}

/**
 * 비교 기준 컨센서스 = 오늘 이전 날짜의 마지막 스냅샷.
 * 같은 날 두 번 돌려도 "어제 대비"가 0 으로 바뀌지 않게 consensusBase(그날의 비교 기준)를 쓴다.
 */
export function prevConsensus(ticker: string): ConsensusSnapshot | null {
  const today = kstDate();
  const last = current.prev.consensus?.[ticker];
  if (last && last.asOf < today) return last;
  const base = current.prev.consensusBase?.[ticker];
  return base && base.asOf < today ? base : null;
}
