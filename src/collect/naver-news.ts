/**
 * 네이버 검색 API — 국내(KR) 종목 뉴스 수집.
 * https://openapi.naver.com/v1/search/news.json
 * 종목명으로 검색. X-Naver-Client-Id/Secret 헤더 필요.
 *
 * 최신성 확보:
 *  1. 최신순(sort=date) 100건씩 최대 PAGES 페이지 — 대형주는 100건이 몇 시간치라 15건으로는 하루를 못 덮는다.
 *  2. **제목에 종목명(별칭)이 있는 기사만** — 본문에 이름만 스친 시황·테마 기사를 걸러낸다.
 *  3. **지난 실행 이후 기사만** (context.newsSince) — 어제 브리핑에 이미 나온 기사는 뺀다.
 *  4. 종목당 최대 PER_TICKER 건 (collected.json 이 커지면 에이전트 입력 토큰이 는다).
 */
import type { WatchTicker, NewsItem, CollectResult, Collector } from '../types';
import { fetchJson, toIso, log } from './common';
import { ctx } from './context';

const DISPLAY = 100; // 네이버 최대값
const PAGES = 4; // 최대 400건 — 대형주는 이래야 하루치를 덮는다 (일 25,000회 한도 대비 미미)
const PER_TICKER = 30;

/** 제목 매칭용 이름 후보. aliases 가 없으면 이름 + 영문 접두(SK·HD·LG…)를 뗀 이름. */
export function titleNames(t: WatchTicker): string[] {
  const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  const names = new Set<string>([norm(t.name)]);
  for (const a of t.aliases ?? []) if (a.trim()) names.add(norm(a));
  if (!t.aliases?.length) {
    const stripped = t.name.replace(/^[A-Za-z]+/, '');
    if (stripped !== t.name && stripped.length >= 3) names.add(norm(stripped));
  }
  return [...names];
}

export function titleHasName(title: string, names: string[]): boolean {
  const s = title.replace(/\s+/g, '').toLowerCase();
  return names.some((n) => s.includes(n));
}

interface NaverNewsResp {
  items?: Array<{
    title: string;
    originallink: string;
    link: string;
    description: string;
    pubDate: string; // RFC822
  }>;
}

function stripTags(s: string): string {
  return s
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .trim();
}

const naverNews: Collector = async (tickers: WatchTicker[]): Promise<CollectResult> => {
  const id = process.env.NAVER_CLIENT_ID;
  const secret = process.env.NAVER_CLIENT_SECRET;
  if (!id || !secret) {
    log('naver', 'NAVER_CLIENT_ID/SECRET 없음 — skip');
    return {};
  }
  const targets = tickers.filter((t) => t.market === 'KR');
  if (targets.length === 0) return {};

  const since = ctx().newsSince.getTime();
  const news: NewsItem[] = [];
  for (const t of targets) {
    const names = titleNames(t);
    let raw = 0;
    let offTitle = 0;
    let old = 0;
    const mine: NewsItem[] = [];
    try {
      for (let page = 0; page < PAGES; page++) {
        const url =
          `https://openapi.naver.com/v1/search/news.json` +
          `?query=${encodeURIComponent(t.name)}&display=${DISPLAY}&start=${page * DISPLAY + 1}&sort=date`;
        const data = await fetchJson<NaverNewsResp>(url, {
          headers: { 'X-Naver-Client-Id': id, 'X-Naver-Client-Secret': secret },
        });
        const items = data.items ?? [];
        raw += items.length;
        let reachedOld = false;
        for (const item of items) {
          const link = item.originallink || item.link;
          if (!link) continue;
          const publishedAt = toIso(item.pubDate);
          const ts = Date.parse(publishedAt);
          if (Number.isFinite(ts) && ts < since) {
            old++;
            reachedOld = true;
            continue;
          }
          const title = stripTags(item.title);
          if (!titleHasName(title, names)) {
            offTitle++;
            continue;
          }
          mine.push({
            ticker: t.ticker,
            market: 'KR',
            source: 'naver',
            title,
            url: link,
            publishedAt,
            summary: stripTags(item.description) || null,
          });
        }
        // 최신순이라 기준 시각보다 오래된 기사가 나오면 다음 페이지는 볼 필요 없다.
        if (reachedOld || items.length < DISPLAY) break;
      }
    } catch (e) {
      log('naver', `${t.name} 실패: ${(e as Error).message}`);
    }
    news.push(...mine.slice(0, PER_TICKER));
    log(
      'naver',
      `${t.name}: 원본 ${raw} → 제목매칭·신규 ${mine.length}건 (제목불일치 ${offTitle}, 지난실행 이전 ${old})` +
        (mine.length > PER_TICKER ? ` → 상위 ${PER_TICKER}건만` : '')
    );
  }

  log('naver', `뉴스 ${news.length}건 수집 (기준: ${ctx().newsSince.toISOString()} 이후)`);
  return { news };
};

export default naverNews;
