/**
 * CLI: 다음 실행용 상태(out/state-next.json)를 확정 저장한다.
 *   npm run save-state
 * `npm run send` 가 성공하면 자동으로 저장되므로, 보통은 텍스트만 보낸 날(재료 0건)에만 쓴다.
 * 이미 저장된 상태면 아무것도 안 한다. 실패해도 exit 0 — 브리핑은 이미 나갔다.
 */
import { config } from 'dotenv';
config();

import { saveState } from './state';

try {
  console.log(`🗂 ${saveState()}`);
} catch (e) {
  console.warn('⚠️ 상태 저장 실패:', (e as Error).message);
}
