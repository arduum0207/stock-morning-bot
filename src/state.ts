/**
 * 실행 간 상태 — "지난 실행 이후 뉴스", "전날 컨센서스 대비 변화", "새 리포트" 판정에 쓴다.
 *
 * 클라우드 루틴은 매일 새 clone 이라 파일이 휘발한다. 그래서 상태를 **별도 브랜치(bot-state)** 에
 * 커밋해 둔다(gh-pages 를 올리는 publish.ts 와 같은 방식, 같은 git 자격증명). master 히스토리는 안 더럽힌다.
 * 로컬 모드에선 `.brief-state.json` 파일도 같이 쓴다 — 둘 다 있으면 더 최근 것을 쓴다.
 *
 * 흐름:
 *   collect  → loadState() 로 지난 상태를 읽고, 이번 결과로 out/state-next.json 을 만든다
 *   send     → 발송 성공 직후 saveState() 가 state-next 를 확정한다 (실패해도 발송엔 영향 없음)
 *   save-state → 텍스트만 보낸 날 등 send 를 안 거친 경우용 (같은 내용이면 아무것도 안 함)
 *
 * 환경변수:
 *   STATE_BRANCH  기본 "bot-state"
 *   STATE_PUSH=0  브랜치에 push 하지 않음(테스트·드라이런용). 로컬 파일만 쓴다.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConsensusSnapshot } from './types';

export interface ReportSnap {
  researchId: number;
  broker: string;
  date: string;
  goalPrice: number | null;
  opinion: string | null;
}

export interface BriefState {
  /** 마지막으로 브리핑을 보낸(=수집한) 시각, ISO. */
  lastRunAt?: string;
  /** ticker → 직전 컨센서스 */
  consensus?: Record<string, ConsensusSnapshot>;
  /** ticker → 오늘의 비교 기준(= 오늘 이전 마지막 스냅샷). 같은 날 재실행 대비용. */
  consensusBase?: Record<string, ConsensusSnapshot>;
  /** KR 종목코드 → DART 고유번호 캐시. corpCode.xml(수 MB) 다운로드가 자주 끊겨서 한 번 찾으면 기억한다. */
  corpCodes?: Record<string, string>;
  /** ticker → 최근 리포트(최대 30건). 같은 증권사 직전 목표가를 찾는 데 쓴다. */
  reports?: Record<string, ReportSnap[]>;
}

const BRANCH = process.env.STATE_BRANCH || 'bot-state';
const FILE = 'state.json';
const LOCAL = '.brief-state.json';
export const OUT_DIR = process.env.OUT_DIR || 'out';
export const NEXT_PATH = join(OUT_DIR, 'state-next.json');

const git = (args: string[], cwd?: string) =>
  execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }).toString();

function parse(raw: string | null): BriefState | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as BriefState;
    return s && typeof s === 'object' ? s : null;
  } catch {
    return null;
  }
}

function readBranch(): BriefState | null {
  try {
    git(['fetch', '-q', 'origin', BRANCH]);
    return parse(git(['show', `FETCH_HEAD:${FILE}`]));
  } catch {
    return null; // 브랜치 없음(첫 실행) / 네트워크 문제 → 상태 없이 진행
  }
}

function readLocal(): BriefState | null {
  try {
    return parse(readFileSync(LOCAL, 'utf8'));
  } catch {
    return null;
  }
}

/** 지난 상태 로드. 실패해도 throw 하지 않는다 — 상태가 없으면 "직전 영업일 기준"으로 동작. */
export function loadState(): { state: BriefState; source: 'branch' | 'local' | 'none' } {
  const b = process.env.STATE_PUSH === '0' ? null : readBranch();
  const l = readLocal();
  const t = (s: BriefState | null) => (s?.lastRunAt ? Date.parse(s.lastRunAt) || 0 : -1);
  if (b && t(b) >= t(l)) return { state: b, source: 'branch' };
  if (l) return { state: l, source: 'local' };
  if (b) return { state: b, source: 'branch' };
  return { state: {}, source: 'none' };
}

/**
 * out/state-next.json 을 확정 저장한다. 로컬 파일은 항상, 브랜치는 STATE_PUSH!=0 일 때.
 * 이미 같은 lastRunAt 이 저장돼 있으면 아무것도 안 한다(send 와 save-state 를 둘 다 불러도 안전).
 */
export function saveState(): string {
  if (!existsSync(NEXT_PATH)) return `상태 저장 건너뜀 — ${NEXT_PATH} 없음 (collect 를 먼저 돌려야 함)`;
  const raw = readFileSync(NEXT_PATH, 'utf8');
  const next = parse(raw);
  if (!next?.lastRunAt) return '상태 저장 건너뜀 — state-next 형식 오류';

  const local = readLocal();
  if (local?.lastRunAt !== next.lastRunAt) writeFileSync(LOCAL, raw);
  if (process.env.STATE_PUSH === '0') return `상태 저장(로컬만): ${LOCAL}`;

  const remote = readBranch();
  if (remote?.lastRunAt === next.lastRunAt) return '상태 이미 저장됨';

  const wt = mkdtempSync(join(tmpdir(), 'state-'));
  rmSync(wt, { recursive: true, force: true });
  let hasBranch = true;
  try {
    git(['fetch', '-q', 'origin', BRANCH]);
  } catch {
    hasBranch = false;
  }
  try {
    if (hasBranch) {
      git(['worktree', 'add', '-q', '--detach', wt, 'FETCH_HEAD']);
    } else {
      git(['worktree', 'add', '-q', '--detach', wt]);
      git(['checkout', '-q', '--orphan', `${BRANCH}-tmp-${Date.now()}`], wt);
      git(['rm', '-rq', '--cached', '.'], wt);
      git(['clean', '-fdxq'], wt);
    }
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, FILE), raw);
    git(['add', FILE], wt);
    git(
      ['-c', 'user.name=stock-morning-bot', '-c', 'user.email=bot@users.noreply.github.com',
        'commit', '-qm', `state: ${next.lastRunAt}`],
      wt
    );
    git(['push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`], wt);
  } finally {
    try {
      git(['worktree', 'remove', '--force', wt]);
    } catch {
      if (existsSync(wt)) rmSync(wt, { recursive: true, force: true });
    }
  }
  return `상태 저장: origin/${BRANCH} (${next.lastRunAt})`;
}

// ── KST 날짜 유틸 ──────────────────────────────────────────────

const KST_MS = 9 * 3_600_000;

/** Date → KST 기준 YYYY-MM-DD */
export function kstDate(d: Date = new Date()): string {
  return new Date(d.getTime() + KST_MS).toISOString().slice(0, 10);
}

/** KST 날짜(YYYY-MM-DD)의 직전 평일(월~금). 공휴일은 모른다. */
export function prevBusinessDay(kstYmd: string): string {
  const d = new Date(`${kstYmd}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() - 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

/** 상태가 없을 때의 뉴스 기준 시각: 직전 영업일 06:00 KST. */
export function defaultSince(now: Date = new Date()): Date {
  return new Date(`${prevBusinessDay(kstDate(now))}T06:00:00+09:00`);
}
