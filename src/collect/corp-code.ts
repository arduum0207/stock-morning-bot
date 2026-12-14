/**
 * DART 고유번호(corp_code) 자동 해석 — cik.ts(US)의 KR 판.
 * https://opendart.fss.or.kr/api/corpCode.xml?crtfc_key=KEY
 *   → CORPCODE.xml 한 개가 든 ZIP (전체 기업 매핑, 단일 호출)
 *
 * watchlist 의 KR 종목 중 dartCorpCode 가 비어있는 항목을 종목코드로 찾아 채운다(in-place).
 * 텔레그램 `/add 삼성전자` 로 넣은 종목은 종목코드(005930)만 들어오는데,
 * DART 공시 조회는 종목코드가 아니라 고유번호(00126380)를 요구한다 — 그 간극을 여기서 메운다.
 */
import type { WatchTicker } from '../types';
import { fetchBuffer, log } from './common';
import { unzipFirstXml } from './zip';

/** CORPCODE.xml → { 종목코드 → 고유번호 }. 비상장(stock_code 공백)은 버린다. */
function parseCorpMap(xml: string): Map<string, string> {
  const map = new Map<string, string>();
  const listRe = /<list>([\s\S]*?)<\/list>/g;
  let m: RegExpExecArray | null;
  while ((m = listRe.exec(xml)) !== null) {
    const body = m[1];
    const corp = /<corp_code>([^<]*)<\/corp_code>/.exec(body)?.[1]?.trim();
    const stock = /<stock_code>([^<]*)<\/stock_code>/.exec(body)?.[1]?.trim();
    if (corp && stock) map.set(stock, corp);
  }
  return map;
}

export async function resolveCorpCode(tickers: WatchTicker[]): Promise<void> {
  const need = tickers.filter((t) => t.market === 'KR' && !t.dartCorpCode);
  if (need.length === 0) return;

  const key = process.env.DART_API_KEY;
  if (!key) {
    log('corpCode', 'DART_API_KEY 없음 — skip (KR 공시는 어차피 수집 안 됨)');
    return;
  }

  try {
    const buf = await fetchBuffer(
      `https://opendart.fss.or.kr/api/corpCode.xml?crtfc_key=${key}`,
      { timeoutMs: 30_000 } // 압축 1MB 남짓 — 기본 15초로는 빠듯할 수 있다
    );
    // 키가 틀리면 ZIP 대신 <result><status>020</status>... XML 이 온다.
    if (buf.length < 4 || buf.readUInt16BE(0) !== 0x504b) {
      const status = /<status>([^<]*)<\/status>/.exec(buf.toString('utf8').slice(0, 500))?.[1];
      throw new Error(`ZIP 이 아닌 응답 (DART status=${status ?? '?'})`);
    }

    const map = parseCorpMap(unzipFirstXml(buf).toString('utf8'));
    for (const t of need) {
      const corp = map.get(t.ticker);
      if (corp) t.dartCorpCode = corp;
    }
    const ok = need.filter((t) => t.dartCorpCode).length;
    log('corpCode', `KR 고유번호 자동 해석 ${ok}/${need.length} (전체 매핑 ${map.size}종목)`);
    for (const t of need.filter((x) => !x.dartCorpCode)) {
      log('corpCode', `${t.name}(${t.ticker}) 매칭 실패 — 상장 종목이 맞는지 확인 필요`);
    }
  } catch (e) {
    log('corpCode', `해석 실패(KR 공시 일부 누락 가능): ${(e as Error).message}`);
  }
}
