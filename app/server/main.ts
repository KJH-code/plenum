import { configDir } from './config.ts';
import { startServer } from './start.ts';

// 이 신호를 받으면 node 는 디버거(127.0.0.1:9229)를 연다. 그러면 AI 가 돌리는 명령이 거기로 들어와 열쇠를 읽을 수 있다. Windows 에는 이 신호가 없다
if (process.platform !== 'win32') process.on('SIGUSR1', () => {});

const cfgDir = configDir();
const run = await startServer({ cfgDir, port: process.env.PLENUM_PORT ? Number(process.env.PLENUM_PORT) : 4317, keepKey: true });
// 테스트·스크립트가 이 줄에서 실제 포트와 열쇠를 읽는다. 열쇠를 찍는 곳은 여기 하나다
console.log(`Plenum: http://127.0.0.1:${run.port}/?k=${run.key}  (설정 ${cfgDir})`);

// 끌 때 채팅 claude(와 Codex 등 어댑터·도우미)를 고아로 남기지 않는다. Windows 콘솔 창 닫기는 node 에서 SIGHUP.
// Windows 는 창을 닫으면 몇 초 뒤 프로세스를 강제로 끝내므로 SIGHUP 은 3초 안에 정리한다.
// 두 번째 신호면 기다리지 않고 트리째 죽이고 끝낸다.
let stopping = false;
async function shutdown(sig: string) {
  if (stopping) { console.log(`Plenum: ${sig} 다시 받음 — 채팅 claude 를 바로 끝낸다`); run.killNow(); process.exit(1); }
  stopping = true;
  console.log(`Plenum: ${sig} 받음 — 채팅 claude 를 정리하고 끈다`);
  await run.stop(sig === 'SIGHUP' ? 3000 : 10000);
  process.exit(0);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { void shutdown(sig); });
