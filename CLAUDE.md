# stock-morning-bot

보유·관심 종목의 **뉴스·공시·실적**을 매일 아침 **텔레그램으로** 보내주는 봇.
Claude Code 의 **예약 루틴(클라우드)** 으로 돌아가며, 비용은 각자 **구독 사용량**에서 차감된다(종량 API 아님).

## 동작 한눈에
0. `npm run gate` → KST 주말(토·일)이면 `SKIP` — 그날은 아무것도 안 한다
1. `npm run collect` → 수집기들이 watchlist.json 종목의 데이터를 모아 `out/collected.json` 저장 (LLM 미사용, 항목마다 짧은 id)
2. **예약 에이전트(=너, 구독)** 가 `out/collected.json` 을 읽어 고르고 요약·해석한 것만 **짧은 `out/brief.json`** 으로 쓴다 (HTML 직접 작성 X — 출력 토큰 절약)
3. `npm run render` → `src/render.ts` 가 brief.json + collected.json 으로 자체완결형 HTML 생성 (지표·표·컨센서스·리포트·새 공시·링크는 코드가 그림)
4. `npm run send out/brief-<날짜>.html "<캡션>"` → 텔레그램 전송 + 다음 실행용 상태를 `bot-state` 브랜치에 저장

매일 따를 구체 절차는 **ROUTINE.md** 에 있다.

## Commands
- `npm run gate` — 오늘 돌릴 날인지 판정 (KST 토·일이면 마지막 줄 SKIP, 평일이면 RUN)
- `npm run commands` — 텔레그램 `/add`·`/remove`·`/list` 수거 → watchlist.json 갱신 (마지막 줄 CHANGED/NOCHANGE)
- `npm run collect` — 데이터 수집 → `out/collected.json` (+ 다음 상태 초안 `out/state-next.json`)
- `npm run render [brief.json]` — brief.json → `out/brief-<KST날짜>.html` (+ `out/telegram.txt`)
- `npm run send <html> [caption]` — HTML을 텔레그램으로 전송 (성공 시 상태 저장)
- `npm run send-text -- --file out/telegram.txt` — 요약 한 줄 전송
- `npm run save-state` — 상태 저장만 (텍스트만 보낸 날)
- `npm test` — 네트워크 없는 회귀 테스트 (렌더러·DART 추출·뉴스 필터·기준 시각)
- `npm run typecheck` — 타입 체크
- 드라이런: `STATE_PUSH=0 npm run collect && npm run render` (텔레그램·브랜치 push 없음)

## 안전 규칙 (중요)
- **요약·HTML 생성은 에이전트(구독)가 직접 한다.** `ANTHROPIC_API_KEY` 등으로 외부 LLM API를 호출하지 말 것 — 그건 종량 과금이다. 예약 루틴 자체가 구독으로 도는 게 이 프로젝트의 핵심.
- 시크릿(토큰·API 키)은 **Cloud Environment 환경변수**로만 주입. 레포에 키를 커밋하지 않는다.
- 수집기는 외부 API가 없으면(해당 env 미설정) 조용히 skip 한다 — 일부 소스만 있어도 동작한다.
- 실행 간 상태(지난 실행 시각·전날 컨센서스·리포트 목표가·DART 고유번호 캐시)는 **`bot-state` 브랜치의 state.json** 에 있다(`src/state.ts`). master 에 커밋하지 않는다. 테스트할 땐 `STATE_PUSH=0`.
- `collected.json` 의 `market` 필드는 **종목과 무관한 시장 전체 재료**(뉴스·지수·경제지표·대형주 실적)다. 브리핑 맨 앞 "오늘의 시장" 섹션이 여기서 나온다.

## 구조
```
src/
  types.ts            공통 타입
  gate.ts             주말(KST) 실행 게이트 — RUN/SKIP
  config.ts           watchlist.json 로드·검증
  collect/
    common.ts         fetch 유틸
    context.ts        수집 1회분 기준 시각(지난 실행·직전 영업일)·지난 상태
    dart.ts           KR 공시 (DART 목록 + 새·핵심 공시 원문에서 금액·상대방·잠정실적 추출)
    zip.ts            최소 ZIP 해제 (DART corpCode·document)
    naver-news.ts     KR 뉴스 (네이버 · 100건×4쪽 · 제목 종목명 필터 · 지난 실행 이후)
    naver-earnings.ts KR 실적 컨센서스·목표가 컨센 (+전날 대비)
    naver-research.ts KR 증권사 리포트·목표가 (네이버 리서치 · 새 리포트·목표가 변경)
    sec.ts            US 공시 (SEC EDGAR)
    fmp.ts            US 실적 (FMP — 무료 티어는 일부 종목만)
    nasdaq.ts         US 실적 일정 + 발표된 결과 (Nasdaq, 키 불필요 — FMP 공백 보완)
    rss.ts            US 뉴스 (Yahoo RSS)
    google-news.ts    US 뉴스 보강 (Google News RSS — 애널리스트 목표가·소형주, 키 불필요)
    market-news.ts    시장 전체 뉴스 (네이버 매크로 키워드 + Yahoo 시장 RSS)
    market-index.ts   지수·환율·금리·유가·금 (네이버 + FMP, 실시간)
    econ-calendar.ts  경제지표 캘린더 (Nasdaq, 키 불필요 · 중요도 등급은 우리가 매김)
    fred.ts           달러인덱스·미국채2년·장단기 금리차 (FRED, 지연 있음)
    finnhub-news.ts   글로벌 금융 뉴스 (Finnhub — Reuters·CNBC)
    cik.ts            US ticker→CIK·영문명 자동 해석
    run.ts            오케스트레이터 → out/collected.json
  state.ts            실행 간 상태 (bot-state 브랜치) · KST 날짜 유틸
  render.ts           brief.json + collected.json → HTML (BriefInput 스키마)
  telegram.ts         sendDocument / sendMessage
  send.ts             CLI 발송
templates/sample-brief.html   예전 HTML 스타일 레퍼런스 (지금은 render.ts 가 그림)
test/brief.test.ts            회귀 테스트
watchlist.json        종목 리스트 (각자 자기 포크에서 편집)
ROUTINE.md            예약 에이전트의 매일 절차
docs/DATA-SOURCES.md  소스별 무료 티어 실측 결과·함정 정리 (소스 손대기 전에 읽을 것)
README.md             셋업 가이드(친구 배포용)
```

## Stack
TypeScript + tsx (Node 20+, 내장 fetch/FormData). 런타임 의존성은 dotenv 뿐.
