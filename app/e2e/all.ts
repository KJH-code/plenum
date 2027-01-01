// 브라우저 흐름을 차례로 자식 프로세스로 돌린다. 하나라도 실패하면 종료 코드 1 (나머지도 끝까지 돌려 한 번에 보인다).
// 쓰는 법: npm run e2e [-- <kit 레포 경로>]   경로를 주면 flows.ts 를 그 레포로 한 번 더 돌린다
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { APP } from '../test/helpers.ts';

const kit = process.argv[2];
const runs = [['setup.ts'], ['flows.ts'], ...(kit ? [['flows.ts', path.resolve(kit)]] : []), ['chat.ts'], ['cards.ts'], ['codex.ts'], ['runsfix.ts'], ['workers.ts'], ['key.ts']];
const failed: string[] = [];
for (const [file, ...args] of runs) {
  const name = [file, ...args].join(' ');
  console.log(`\n── ${name}`);
  const r = spawnSync(process.execPath, ['--import', 'tsx', path.join('e2e', file), ...args], { cwd: APP, stdio: 'inherit' });
  if (r.status !== 0) { failed.push(name); console.error(`실패: ${name} (${r.error?.message ?? r.signal ?? `종료 코드 ${r.status}`})`); }
}
console.log(failed.length ? `\n실패 ${failed.length}개: ${failed.join(', ')}` : `\n${runs.length}개 모두 통과`);
process.exit(failed.length ? 1 : 0);
