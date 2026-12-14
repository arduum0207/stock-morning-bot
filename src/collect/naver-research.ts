/**
 * 네이버 리서치(종목분석) — 국내(KR) 증권사 리포트·목표가. 키 불필요.
 *   GET https://m.stock.naver.com/api/stock/{code}/integration
 *     → researches[] : 그 종목의 최신 리포트 5건 (id·증권사·제목·작성일)
 *   GET https://m.stock.naver.com/api/research/company/{id}
 *     → researchContent.goalPrice / opinion / priceAtWriteDate (리포트별 목표가·의견)
 *
 * - 지난 실행 이후(또는 직전 영업일 이후) 나온 리포트 → isNew
 * - 같은 증권사의 직전 목표가와 비교 → goalChange(up/down/same). 직전 값은 이번 목록의
 *   더 오래된 리포트, 없으면 state.json 에 쌓아 둔 과거 리포트에서 찾는다.
 * - 이미 본 리포트의 목표가는 state 에 있으므로 상세 API 를 다시 부르지 않는다.
 * (finance.naver.com 의 리서치 목록 페이지는 네트워크 정책상 막혀 있어 m.stock API 를 쓴다)
 */
import type { WatchTicker, ResearchReport, CollectResult, Collector } from '../types';
import type { ReportSnap } from '../state';
import { fetchJson, log } from './common';
import { ctx } from './context';

const UA = { 'User-Agent': 'Mozilla/5.0' };

interface Integration {
  researches?: Array<{ id: number; bnm?: string; tit?: string; wdt?: string }> | null;
}
interface Detail {
  researchContent?: {
    goalPrice?: string | null;
    opinion?: string | null;
    priceAtWriteDate?: string | null;
    writeDate?: string | null;
  } | null;
}

function num(v: string | null | undefined): number | null {
  if (!v) return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

const naverResearch: Collector = async (tickers: WatchTicker[]): Promise<CollectResult> => {
  const targets = tickers.filter((t) => t.market === 'KR');
  if (targets.length === 0) return {};
  const { prev, newSinceDate } = ctx();
  const research: ResearchReport[] = [];

  for (const t of targets) {
    try {
      const integ = await fetchJson<Integration>(
        `https://m.stock.naver.com/api/stock/${t.ticker}/integration`,
        { headers: UA }
      );
      const known = new Map<number, ReportSnap>(
        (prev.reports?.[t.ticker] ?? []).map((r) => [r.researchId, r])
      );
      const firstRun = !prev.reports?.[t.ticker];
      const list = (integ.researches ?? []).filter((r) => r && r.id);
      const mine: ResearchReport[] = [];
      for (const r of list) {
        const date = r.wdt && /^\d{8}$/.test(r.wdt) ? `${r.wdt.slice(0, 4)}-${r.wdt.slice(4, 6)}-${r.wdt.slice(6, 8)}` : '';
        let goal: number | null = null;
        let opinion: string | null = null;
        let priceAtWrite: number | null = null;
        const k = known.get(r.id);
        if (k) {
          goal = k.goalPrice;
          opinion = k.opinion;
        } else {
          try {
            const d = await fetchJson<Detail>(`https://m.stock.naver.com/api/research/company/${r.id}`, {
              headers: UA,
            });
            goal = num(d.researchContent?.goalPrice);
            opinion = d.researchContent?.opinion?.trim() || null;
            priceAtWrite = num(d.researchContent?.priceAtWriteDate);
          } catch (e) {
            log('research', `${t.name} 리포트 ${r.id} 상세 실패: ${(e as Error).message}`);
          }
        }
        mine.push({
          ticker: t.ticker,
          researchId: r.id,
          broker: (r.bnm ?? '').trim(),
          title: (r.tit ?? '').trim(),
          date,
          url: `https://m.stock.naver.com/research/company/${r.id}`,
          opinion,
          goalPrice: goal,
          priceAtWrite,
          // 첫 실행엔 본 적이 없으니 날짜로만, 이후엔 "처음 보는 + 최근" 리포트만 새 것
          isNew: date >= newSinceDate && (firstRun || !k),
        });
      }

      // 같은 증권사의 직전 목표가 (이번 목록 + 과거 state 를 합쳐 날짜순)
      const history: ReportSnap[] = [
        ...(prev.reports?.[t.ticker] ?? []),
        ...mine.map((m) => ({
          researchId: m.researchId,
          broker: m.broker,
          date: m.date,
          goalPrice: m.goalPrice ?? null,
          opinion: m.opinion ?? null,
        })),
      ];
      for (const m of mine) {
        const older = history
          .filter((h) => h.broker === m.broker && h.researchId !== m.researchId && h.goalPrice &&
            (h.date < m.date || (h.date === m.date && h.researchId < m.researchId)))
          .sort((a, b) => b.date.localeCompare(a.date) || b.researchId - a.researchId)[0];
        m.prevGoalPrice = older?.goalPrice ?? null;
        m.goalChange =
          m.goalPrice && m.prevGoalPrice
            ? m.goalPrice > m.prevGoalPrice ? 'up' : m.goalPrice < m.prevGoalPrice ? 'down' : 'same'
            : null;
      }
      research.push(...mine);
    } catch (e) {
      log('research', `${t.name} 실패: ${(e as Error).message}`);
    }
  }

  log('research', `KR 리포트 ${research.length}건 (새 리포트 ${research.filter((r) => r.isNew).length})`);
  return { research };
};

export default naverResearch;
