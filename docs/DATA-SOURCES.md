# 데이터 소스 현황

수집기가 어떤 소스를 왜 쓰는지, 무료로 뭐가 되고 뭐가 안 되는지 정리한 문서.
전부 **실제로 호출해서 확인한 결과**다(실측 2026-08 · 갱신 2026-09). 소스를 추가·교체할 때 여기부터 보면 된다.

## 지금 쓰는 소스

| 수집기 | 소스 | 키 | 비고 |
|---|---|---|---|
| `dart` | DART OpenAPI `list.json` + `document.xml` | `DART_API_KEY` | KR 공시 + 새·핵심 공시 원문 숫자 |
| `naver-news` | 네이버 검색 API | `NAVER_CLIENT_ID/SECRET` | KR 종목 뉴스 (100건×최대 4쪽) |
| `naver-earnings` | m.stock.naver.com | 불필요 | KR 실적 컨센서스·목표가 컨센 |
| `naver-research` | m.stock.naver.com `integration` + `api/research/company/{id}` | 불필요 | KR 증권사 리포트·목표가 |
| `sec` | SEC EDGAR | 불필요(UA 필요) | US 공시 |
| `rss` | Yahoo Finance RSS | 불필요 | US 종목 뉴스 |
| `google-news` | Google News RSS 검색 | 불필요 | US 종목 뉴스 보강 — 애널리스트 목표가·소형주 |
| `fmp` | FMP stable/earnings | `FMP_API_KEY` | 무료 티어는 대부분 402 → `nasdaq` 이 실질 담당 |
| `nasdaq` | api.nasdaq.com | 불필요(브라우저 UA) | US 실적 일정 + **발표된 결과** + 대형주 실적 |
| `market-news` | 네이버 키워드 검색 + Yahoo 시장 RSS | 네이버 키 | 매크로·정책·산업 뉴스 |
| `market-index` | 네이버 + FMP | FMP 키(일부) | 지수·환율·금리·유가·금 |
| `econ-calendar` | api.nasdaq.com | 불필요 | 경제지표 캘린더 |
| `fred` | FRED | `FRED_API_KEY` | 달러인덱스·미국채2년·장단기 금리차 |
| `finnhub-news` | Finnhub `news?category=general` | `FINNHUB_API_KEY` | Reuters·CNBC 글로벌 헤드라인 |

### 키 한도 (무료 티어)

| 서비스 | 한도 | 우리 사용량 |
|---|---|---|
| FRED | 120 req/min, **일일 한도 없음**, 유료 티어 자체가 없음 | 아침 3콜 |
| Finnhub | 60 calls/min, 일일 캡 명시 없음 | 아침 1콜 |
| 네이버 검색 | 일 25,000회 | 아침 30콜 안팎 (KR 종목당 최대 4쪽 + 시장 키워드) |
| DART | 일 20,000회 | 아침 종목당 1콜 + 원문 최대 6콜 (+ corpCode 1콜, 캐시되면 0) |

다른 프로젝트와 키를 공유해도 무방한 수준. 단, 상시 폴링하는 프로젝트와 같은 키를 쓰면
같은 분(minute)에 겹쳐 429 가 날 수 있다.

## 함정 — Nasdaq 경제지표 캘린더

`econ-calendar.ts` 주석에도 적어뒀지만 중요하니 한 번 더. **표기가 이름과 다르다.**

1. **응답의 `gmt` 필드는 GMT 가 아니라 미 동부시간(ET)이다.**
   - 주간 신규실업수당 08:30, EIA 원유재고 10:30 — 둘 다 ET 고정 발표 시각
   - 일본 BoJ Core CPI 01:00 = 14:00 JST / 한국 금통위 21:00 = 익일 10:00 KST
   - GMT 로 읽고 KST 로 환산하면 9시간이 어긋난다.
2. **`date` 파라미터는 이벤트 날짜 + 1 이다.**
   - `date=토요일` → 금요일 지표 23건(시카고 PMI·미시간 소비자심리)
   - `date=일요일` → 토요일 이벤트 1건(잭슨홀)
   - D일 지표를 받으려면 D+1 로 요청해야 한다.
3. 중요도 필드가 없다. CPI 든 국채 입찰이든 같은 무게로 온다 → 이벤트 이름·국가로
   `importance` 를 우리가 매긴다.

## 함정 — Nasdaq 실적 캘린더는 날짜에 따라 다른 필드를 준다

같은 `/api/calendar/earnings?date=` 인데 **예정일과 지난 날짜의 응답 스키마가 다르다.**

| 날짜 | 오는 필드 | 안 오는 필드 |
|---|---|---|
| 예정 | `epsForecast`, `lastYearEPS`, `lastYearRptDt` | `eps`, `surprise` (키 자체가 없음) |
| 지난 | `eps`(실제), `surprise`(%) | `lastYearEPS` |

→ 미래만 조회하면 발표가 끝나는 순간 그 종목이 목록에서 사라진다. `nasdaq.ts` 가
직전 2영업일을 함께 훑는 이유다. 전년비(YoY)는 **예정 건에서만** 공짜로 얻을 수 있다.

KST 아침에 도는 루틴은 UTC 로 아직 전날이라, "오늘" 로 요청한 날이 곧 방금 장이 끝난 날이다.
그날 장마감 후 발표분은 이미 `eps` 가 차서 온다 → 발표 여부는 날짜가 아니라 `eps` 유무로 판정한다.

## 함정 — 적자 기업의 서프라이즈 %

컨센이 음수면 `(실제-컨센)/컨센` 이 부호까지 뒤집혀 **정반대로 읽힌다.**

```
NBIS   컨센 -$0.67 → 실제 -$0.12   (적자폭을 크게 줄인 호실적)
공식대로 → -82%                     ("82% 미스" 로 읽힘)
BLSM   컨센 -$0.84 → 실제 -$8.75   → -941%  (실제 의미는 "적자폭 10배")
```

→ `common.ts` 의 `surprisePct()` 가 **컨센 0 이하면 null** 을 준다. 그땐 EPS 절대값과
방향(덜 마이너스면 상회)으로 말해야 한다. watchlist 의 NBIS·MVIS·INVZ·AEVA 가 여기 해당.

## 함정 — FRED 는 실시간이 아니다

시리즈마다 갱신이 다르다. 유가(`DCOILWTICO`)는 **최대 일주일** 밀린다.
실측: FRED 가 8/18자 $86.48 을 줄 때 실제 WTI 는 $83.14 였다(4% 차이).

→ 유가·금·VIX 는 FRED 에서 빼고 실시간 소스로 대체했다. 남은 FRED 항목도
`asOf`(관측일)를 함께 넘겨 브리핑에 "8/21 기준" 을 찍게 한다.

## 네이버 시장지표 코드

`m.stock.naver.com/front-api/marketIndex/productDetail?category=<cat>&reutersCode=<code>`

| category | code | 항목 |
|---|---|---|
| `exchange` | `FX_USDKRW` | 원/달러 |
| `bond` | `US10YT=RR` | 미국 국채 10년 |
| `energy` | `CLcv1` | WTI |
| `energy` | `LCOcv1` | 브렌트유 |
| `metals` | `GCcv1` | 국제 금 |

지수는 `m.stock.naver.com/api/index/<KOSPI|KOSDAQ>/basic`.
category 전체 목록은 잘못된 값을 넣으면 에러 메시지가 알려준다
(`major|exchange|exchangeWorld|bond|standardInterest|domesticInterest|energy|metals|agricultural|environmental|transport`).
코드를 모를 땐 해당 네이버 페이지 HTML 에서 `"reutersCode"` 를 grep 하면 나온다.

## 함정 — Yahoo 종목 RSS 는 소형주에서 몇 주씩 멈춘다

실측 2026-10-16, AEVA: Yahoo RSS 15건 중 최신이 10/14 일정 공지 1건, 나머지는 9월 이전이고
절반은 Ouster(경쟁사) 기사였다. 같은 기간 실제로 있던 **Goldman 목표가 $20→$15 하향(10/6)** 은 없었다.
애널리스트 의견 변경은 TheFly·MarketBeat·Moomoo 등에만 실려서 Yahoo RSS 로는 원래 안 들어온다.

- Finnhub `company-news` 무료: 같은 Yahoo 기사 4건만 돌려줌 → 대안 아님
- FMP `news/stock` · `grades`: 무료 티어 402
- **Google News RSS 검색**: 키 없이 위 기사들이 다 잡힘 → `google-news.ts` 로 보강

`google-news.ts` 메모:
- 검색어는 영문 회사명(`enName`, SEC 등록명에서 자동) + `NASDAQ:/NYSE:티커`. 티커 단독은 동음이의어가
  섞인다(AEVA = 호주 전기차협회).
- MarketBeat 13F 보유변동 기사("X LLC Buys N Shares of ...")가 대형주는 하루 수십 건이라 제목으로 거른다.
- 링크는 `news.google.com` 리다이렉트 URL 이라 Yahoo 와 URL 이 달라서, `run.ts` 가 제목으로 한 번 더 중복 제거한다.
- 회사명이 흔한 단어면(Oracle → Oracle Park 등) 잡음이 섞인다. 거슬리면 watchlist 에 `enName` 을 직접 적는다.

## FMP 무료 티어에서 열리는 심볼

되는 것: `^GSPC` `^IXIC` `^DJI` `^VIX` `BTCUSD`
막힌 것(402): `^KS11` `^TNX` `CL=F` `GC=F` `KRW=X` `DX-Y.NYB` `DXY`, ETF(`USO` `GLD` `UUP`),
그리고 `economic-calendar` · `news/general-latest` 엔드포인트 전체.

## 시도했지만 안 된 것들

| 소스 | 결과 |
|---|---|
| CNBC RSS | 403 (WAF 차단) |
| Stooq CSV | 프록시에서 연결 실패 |
| 공공데이터포털(apis.data.go.kr) | 프록시에서 연결 실패 |
| DBnomics FRED 미러 | 시리즈 구조가 달라 관측치를 못 꺼냄 |
| Yahoo `query1` 차트 API | 429 (`query2` 는 되지만 불안정) |
| FRED 금 시세 | `GOLDPMGBD228NLBM` 폐기됨 |

## 남은 구멍

- **달러인덱스 실시간**: 무료로 못 찾았다. FRED(주 단위 갱신)로 버티는 중.
  FMP·네이버 모두 없음. 필요하면 Finnhub 로 `UUP`(달러 ETF) 등락률을 대용으로 쓸 수는 있다.
- **필라델피아 반도체 지수(SOX)**: 네이버가 `.SOX` 를 갖고 있지만
  해외지수 엔드포인트를 아직 못 찾았다. 보유 종목 구성상 붙이면 값어치가 있다.
- **경제지표 중요도**: 우리가 이름으로 매기는 방식이라 완벽하지 않다.
  FMP Starter(월 $25 안팎)를 쓰면 등급 포함 캘린더가 열린다.

## 함정 — 네이버 종목 뉴스 (2026-12 실측)

- `sort=date` 100건이 대형주는 **몇 시간치**밖에 안 된다(삼성전자: 200건 전부가 당일분). 예전 15건으로는
  아침 브리핑이 "새벽 기사 몇 개"만 봤다 → 100건 × 최대 4쪽, 지난 실행 시각보다 오래된 기사가 나오면 멈춘다.
- 검색은 본문 매칭이라 **제목에 종목명이 없는 기사가 85~95%** 였다(시황·테마·타 종목 기사). 제목 필터 필수.
  `SK하이닉스` → `하이닉스` 처럼 영문 접두를 뗀 별칭은 자동, 그 밖의 약칭은 watchlist 의 `aliases`.

## 함정 — DART 공시 목록

- 대형주는 `임원ㆍ주요주주특정증권등소유상황보고서` 가 **2주에 60건 이상**이다(삼성전자 실측). 예전
  `page_count=20` 으로는 유상증자·타법인 취득 같은 핵심 공시가 목록 밖으로 밀려났다 → 100건 받고 그 보고서는 버린다.
- `list.json` 에 거래소 공시(단일판매ㆍ공급계약·잠정실적·조회공시)도 함께 온다. 구조화 API 는 주요사항보고서
  일부에만 있어서, 금액·상대방·잠정실적 숫자는 `document.xml`(ZIP 안 HTML/XML 1개)을 표 단위로 파싱해 뽑는다
  (OpenDartReader `document()` 와 같은 엔드포인트). 원문은 `charset=euc-kr` 라고 써 있어도 실제는 UTF-8 인 경우가 많다.
- `corpCode.xml`(압축 1.5MB+)은 프록시에서 **중간에 끊기는 일이 잦다** → 한 번 찾은 고유번호는 `bot-state` 에 캐시.

## 네이버 리서치 (리포트·목표가)

- `finance.naver.com/research/…` 목록 페이지는 네트워크 정책상 막혀 있다. 대신
  `m.stock.naver.com/api/stock/{code}/integration` 의 `researches`(종목별 최신 5건)와
  `m.stock.naver.com/api/research/company/{id}` 의 `goalPrice`·`opinion`·`priceAtWriteDate` 를 쓴다.
- 목표가 변경은 "같은 증권사의 직전 리포트" 대비로 판단한다. 최신 5건 밖의 과거 리포트는 `bot-state` 에 쌓아 둔 것으로 비교.
