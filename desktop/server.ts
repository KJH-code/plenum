// Electron utilityProcess 안에서 도는 서버. 열쇠는 부모(메인)에게 메시지로만 넘긴다. 찍은 글은 메인이 plenum.log 에 쓴다
import { configDir } from '../app/server/config.ts';
import { startServer } from '../app/server/start.ts';
import type { FromServer, ToServer } from './lib.ts';

// 디버거가 열리면 AI 가 돌리는 명령이 들어와 열쇠를 읽을 수 있다(app/server/main.ts 와 같다)
if (process.platform !== 'win32') process.on('SIGUSR1', () => {});

const say = (m: FromServer) => process.parentPort.postMessage(m);
try {
  // 포트가 바뀌면 화면이 기억한 것(localStorage)이 안 보인다 → 늘 같은 번호부터 찾는다
  const run = await startServer({ cfgDir: configDir(), port: process.env.PLENUM_PORT ? Number(process.env.PLENUM_PORT) : 4317, keepKey: false });
  process.parentPort.on('message', async ({ data }: { data: ToServer }) => {
    if (data.type === 'busy') say({ type: 'busy', busy: run.busy() });
    if (data.type === 'stop') { await run.stop(data.capMs); process.exit(0); }
    if (data.type === 'kill') { run.killNow(); process.exit(1); }
  });
  say({ type: 'ready', port: run.port, pair: run.pair });
} catch (e: any) {
  console.error(e?.stack ?? e);
  say({ type: 'failed', message: String(e?.message ?? e) });
  setTimeout(() => process.exit(1), 500); // 메시지가 나갈 틈
}
