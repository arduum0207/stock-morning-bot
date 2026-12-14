/**
 * 네트워크 없이 도는 회귀 테스트:  npm test
 * 렌더러·DART 분류/원문 추출·뉴스 제목 필터·상태 기준 시각.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBrief, validateBrief, takeWarnings } from '../src/render';
import { classify, extractFacts } from '../src/collect/dart';
import { titleNames, titleHasName } from '../src/collect/naver-news';
import { makeContext } from '../src/collect/context';
import { prevBusinessDay, kstDate } from '../src/state';
import type { Collected, WatchTicker } from '../src/types';

const watch: WatchTicker[] = [
  { ticker: '005930', name: '삼성전자', market: 'KR' },
  { ticker: '000660', name: 'SK하이닉스', market: 'KR' },
  { ticker: 'ORCL', name: '오라클', market: 'US' },
];

function fixture(): Collected {
  return {
    generatedAt: '2026-12-14T22:00:00.000Z', // KST 12-15 07:00
    news: [
      { id: 'n1', ticker: '005930', market: 'KR', source: 'naver', title: '삼성전자 "HBM4" & 양산', url: 'https://www.hankyung.com/a?x=1&y=2', publishedAt: '2026-12-14T21:00:00.000Z' },
    ],
    filings: [
      { id: 'f1', ticker: '005930', market: 'KR', source: 'dart', formType: '단일판매ㆍ공급계약체결', title: '삼성전자 단일판매ㆍ공급계약체결', url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=1', filedAt: '2026-12-14', isNew: true, priority: 1, category: '공급계약', details: ['계약금액(원) | 1,000,000,000', '3. 계약상대 | ACME'] },
      { id: 'f2', ticker: '005930', market: 'KR', source: 'dart', formType: '기타', title: '삼성전자 기타', url: 'https://dart.fss.or.kr/x', filedAt: '2026-12-14', isNew: true, priority: 3, category: null },
    ],
    earnings: [
      { id: 'k1', ticker: '005930', market: 'KR', eventDate: null, period: '2026.12', epsEstimated: 15236, revenueEstimated: 2200773, operatingProfitEstimated: 1290364, targetPrice: 460952, unit: '억원',
        prev: { asOf: '2026-12-14', period: '2026.12', targetPrice: 450000, epsEstimated: 15236, operatingProfitEstimated: 1300000, revenueEstimated: 2200773 } },
      { id: 'k2', ticker: 'ORCL', market: 'US', eventDate: '2026-09-10', epsEstimated: 1.2, epsActual: 1.3, surprisePercent: 8.3 },
      { id: 'k3', ticker: 'ORCL', market: 'US', eventDate: '2026-12-16', epsEstimated: 1.5 },
    ],
    research: [
      { id: 'r1', ticker: '000660', researchId: 2, broker: '키움증권', title: '목표가 상향', date: '2026-12-14', url: 'https://m.stock.naver.com/research/company/2', opinion: 'Buy', goalPrice: 4_000_000, prevGoalPrice: 3_600_000, goalChange: 'up', isNew: true },
      { id: 'r2', ticker: '000660', researchId: 1, broker: '하나증권', title: '옛 리포트', date: '2026-10-29', url: 'https://m.stock.naver.com/research/company/1', goalPrice: 3_600_000, isNew: false },
    ],
    market: {
      news: [{ id: 'm1', scope: 'macro', source: 'naver', title: '금리 <동결>', url: 'https://example.com/m1', publishedAt: '2026-12-14T20:00:00.000Z' }],
      indices: [
        { name: 'S&P 500', symbol: '^GSPC', source: 'fmp', price: 7095.53, change: 29.36, changePercent: 0.42 },
        { name: '코스피', symbol: 'KOSPI', source: 'naver', price: 5131.24, change: -66.92, changePercent: -1.32 },
        { name: '장단기 금리차(10Y-2Y)', symbol: 'T10Y2Y', source: 'fred', price: -0.12, change: -0.02, changePercent: null, unit: '%p', asOf: '2026-12-10' },
      ],
      economicEvents: [
        { id: 'e1', date: '2026-12-16', time: '22:30', country: '미국', event: 'CPI', importance: 'high', consensus: '0.3%' },
        { id: 'e2', date: '2026-12-15', time: null, country: '일본', event: 'Minor', importance: 'low' },
      ],
      majorEarnings: [
        { id: 'x1', symbol: 'MU', name: 'Micron', eventDate: '2026-12-14', reported: true, epsActual: 3.1, epsEstimated: 2.9, surprisePercent: 6.9 },
        { id: 'x2', symbol: 'NEG', name: 'Loss Co', eventDate: '2026-12-14', reported: true, epsActual: -0.12, epsEstimated: -0.67, surprisePercent: null },
        { id: 'x3', symbol: 'COST', name: 'Costco', eventDate: '2026-12-18', reported: false, epsEstimated: 6.48, epsLastYear: 5.87, when: '장마감 후' },
      ],
    },
    meta: { newsSince: '2026-12-13T21:00:00.000Z', newSinceDate: '2026-12-14', stateSource: 'none' },
  };
}

test('render: ref 해석·이스케이프·자동 블록', () => {
  const brief = validateBrief({
    signal: '테스트 <b>한 줄</b>',
    market: {
      headlines: [{ ref: 'm1', summary: '금리 동결', why: '→ 성장주', impact: 'pos' }],
      earnings: [{ ref: 'x1', why: 'HBM 수요 확인 → 삼성전자' }, { ref: 'x2' }, { ref: 'x3' }],
    },
    tickers: [
      { ticker: '005930', items: [{ ref: 'n1', summary: '요약 <script>x</script>', impact: 'pos', watch: '감시' }] },
      { ticker: '000660', items: [{ ref: 'nope', summary: 'x' }] },
    ],
  });
  const html = renderBrief(brief, fixture(), watch);
  const warns = takeWarnings();

  // 이스케이프: 에이전트 텍스트·수집 제목 모두
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('테스트 &lt;b&gt;한 줄&lt;/b&gt;'));
  assert.ok(html.includes('금리 &lt;동결&gt;'));
  assert.ok(html.includes('href="https://www.hankyung.com/a?x=1&amp;y=2"'));
  // 제목 링크는 copy-links 가 찾는 a.title
  assert.ok(html.includes('<a class="title" href="https://example.com/m1"'));
  // 지표 순서: 코스피가 S&P 보다 먼저, 금리차 역전 + FRED 기준일
  assert.ok(html.indexOf('코스피') < html.indexOf('S&amp;P 500'));
  assert.ok(html.includes('역전'));
  assert.ok(html.includes('(12-10 기준)'));
  // 경제지표 자동 선택: low 는 빠진다
  assert.ok(html.includes('CPI') && !html.includes('Minor'));
  // 실적: 의미 줄, 적자 기업 방향, 전년비
  assert.ok(html.includes('HBM 수요 확인'));
  assert.ok(html.includes('적자폭 축소(상회)'));
  assert.ok(html.includes('(+10%)'));
  // KR 컨센서스 변화량
  assert.ok(html.includes('▲10,952원'));
  assert.ok(html.includes('▼9,636억'), '영업이익 감소 표시'); // 130.0조 → 129.0조
  // 새 리포트(목표가 상향) 자동 표시, 옛 리포트는 안 나옴
  assert.ok(html.includes('목표가 상향') && html.includes('▲11.1% · 직전 3,600,000원'));
  assert.ok(!html.includes('옛 리포트'));
  // 새 핵심 공시는 카드로 + 원문 항목, priority 3 은 생략
  assert.ok(html.includes('계약상대 | ACME'));
  assert.ok(!html.includes('삼성전자 기타'));
  // US: 석 달 전 결과는 안 보이고, 임박한 일정은 보인다
  assert.ok(!html.includes('09-10'));
  assert.ok(html.includes('실적 발표 예정 내일'));
  assert.ok(html.includes('감시포인트: 감시'));
  // 잘못된 ref 는 경고만
  assert.ok(warns.some((w) => w.includes('"nope"')));
});

test('render: 에이전트가 고른 공시는 자동 블록에서 중복되지 않는다', () => {
  const html = renderBrief(
    { signal: 's', tickers: [{ ticker: '005930', items: [{ ref: 'f1', summary: '대형 공급계약', impact: 'pos' }] }] },
    fixture(),
    watch
  );
  takeWarnings();
  assert.equal(html.split('삼성전자 단일판매ㆍ공급계약체결').length - 1, 1);
});

test('validateBrief: signal 필수', () => {
  assert.throws(() => validateBrief({}));
  assert.throws(() => validateBrief({ signal: 'x', tickers: {} }));
});

test('dart classify', () => {
  assert.deepEqual(classify('단일판매ㆍ공급계약체결'), { category: '공급계약', priority: 1 });
  assert.equal(classify('[기재정정]연결재무제표기준영업(잠정)실적(공정공시)').category, '잠정실적');
  assert.equal(classify('주요사항보고서(자기주식처분결정)').category, '자사주');
  assert.equal(classify('분기보고서 (2026.09)').priority, 2);
  assert.equal(classify('대규모기업집단현황공시').priority, 3);
});

test('dart extractFacts: 공급계약·잠정실적 표', () => {
  const doc = `<html><head><style>.x{}</style></head><body>
    <table><tr><td>1. 체결계약명</td><td>LNG운반선 4척</td></tr>
    <tr><td>2. 계약내역</td><td>계약금액(원)</td><td>1,234,000,000,000</td></tr>
    <tr><td>3. 계약상대</td><td>Asia&amp;Co</td></tr>
    <tr><td>13. 기타 투자판단과 관련한 중요사항</td><td>매출액 어쩌고</td></tr></table>
    <p>(단위 : 억원, %)</p>
    <table><tr><td>구분</td><td>당해실적</td><td>전기실적</td><td>전기대비증감율</td></tr>
    <tr><td>매출액</td><td>당해실적</td><td>100</td><td>90</td></tr>
    <tr><td>당기순이익</td><td>당해실적</td></tr></table>
    <p>13. 기타 투자판단과 관련한 중요사항 - 상기 계약금액은 환율 적용분입니다.</p></body></html>`;
  const { details, excerpt } = extractFacts(doc);
  assert.ok(details.includes('1. 체결계약명 | LNG운반선 4척'));
  assert.ok(details.some((d) => d.includes('1,234,000,000,000')));
  assert.ok(details.includes('3. 계약상대 | Asia&Co'));
  assert.ok(details.some((d) => d.startsWith('[열]') && d.includes('(단위: 억원)')));
  assert.ok(details.includes('매출액 | 당해실적 | 100 | 90'));
  assert.ok(!details.some((d) => d.startsWith('당기순이익')), '값 없는 행은 버림');
  assert.ok(!details.some((d) => d.includes('기타 투자판단')));
  assert.ok(excerpt?.includes('환율'));
});

test('naver 제목 필터: 영문 접두 별칭', () => {
  const hynix = titleNames({ ticker: '000660', name: 'SK하이닉스', market: 'KR' });
  assert.ok(titleHasName('하이닉스, HBM 증설', hynix));
  assert.ok(titleHasName('SK 하이닉스 신고가', hynix));
  assert.ok(!titleHasName('반도체 업황 개선', hynix));
  const lg = titleNames({ ticker: '066570', name: 'LG전자', market: 'KR' });
  assert.deepEqual(lg, ['lg전자'], '"전자" 처럼 짧은 별칭은 안 만든다');
  const custom = titleNames({ ticker: '005930', name: '삼성전자', market: 'KR', aliases: ['삼전'] });
  assert.ok(titleHasName('삼전 52주 신고가', custom));
});

test('상태 기준 시각', () => {
  assert.equal(prevBusinessDay('2026-12-14'), '2026-12-11'); // 월 → 금
  assert.equal(prevBusinessDay('2026-12-15'), '2026-12-14');
  const now = new Date('2026-12-14T22:00:00Z'); // KST 화 07:00
  assert.equal(kstDate(now), '2026-12-15');
  // 상태 없음 → 직전 영업일 06:00 KST
  assert.equal(makeContext({}, now).newsSince.toISOString(), '2026-12-13T21:00:00.000Z');
  // 지난 실행 있음 → 그 30분 전
  assert.equal(makeContext({ lastRunAt: '2026-12-13T22:00:00Z' }, now).newsSince.toISOString(), '2026-12-13T21:30:00.000Z');
  // 너무 오래됐으면 4일로 제한
  assert.equal(makeContext({ lastRunAt: '2026-11-01T00:00:00Z' }, now).newsSince.toISOString(), '2026-12-10T22:00:00.000Z');
  assert.equal(makeContext({}, now).newSinceDate, '2026-12-14');
});
