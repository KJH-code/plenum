import { createHandler, listen } from './app.ts';
import { configDir } from './config.ts';
import { createAppKey } from './key.ts';
import { removeServerFile, writeServerFile } from './serverfile.ts';
import { cleanupOrphans } from './proc.ts';

// 이 신호를 받으면 node 는 디버거(127.0.0.1:9229)를 연다. 그러면 AI 가 돌리는 명령이 거기로 들어와 열쇠를 읽을 수 있다. Windows 에는 이 신호가 없다
if (process.platform !== 'win32') process.on('SIGUSR1', () => {});

const cfgDir = configDir();
// 지난 실행이 강제로 꺼지며 남긴 채팅·도우미 프로세스(claude, codex-acp 등)
try {
  const n = await cleanupOrphans(cfgDir);
  if (n) console.log(`Plenum: 지난 실행이 남긴 AI 프로세스 ${n}개를 정리했다`);
} catch (e: any) { console.error(`Plenum: 고아 프로세스 정리 실패: ${e && e.message ? e.message : e}`); }

const start = process.env.PLENUM_PORT ? Number(process.env.PLENUM_PORT) : 4317;
const key = createAppKey(cfgDir);
const handler = createHandler({ cfgDir, key });
const { chats, helpers, providers, orchestra } = handler;
// 지난 실행이 하던 맡긴 일: 합치다 만 것을 돌려놓고, 돌던 일의 변경을 거둔다. 그 일의 프로세스는 위에서 끝냈다
try { await orchestra.recover(); } catch (e: any) { console.error(`Plenum: 지난번에 맡긴 일을 읽지 못했다: ${e && e.message ? e.message : e}`); }
const { server, port } = await listen(handler, start);
// 훅 스크립트가 지금 포트를 읽는 파일. 끝날 때 내가 쓴 것만 지운다
writeServerFile(cfgDir, port);
process.on('exit', () => removeServerFile(cfgDir));
// 테스트·스크립트가 이 줄에서 실제 포트와 열쇠를 읽는다. 열쇠를 찍는 곳은 여기 하나다
console.log(`Plenum: http://127.0.0.1:${port}/?k=${key.value}  (설정 ${cfgDir})`);

// 끌 때 채팅 claude(와 Codex 등 어댑터·도우미)를 고아로 남기지 않는다. Windows 콘솔 창 닫기는 node 에서 SIGHUP.
// Windows 는 창을 닫으면 몇 초 뒤 프로세스를 강제로 끝내므로 SIGHUP 은 3초 안에 정리한다.
// 두 번째 신호면 기다리지 않고 트리째 죽이고 끝낸다.
let stopping = false;
async function shutdown(sig: string) {
  if (stopping) { console.log(`Plenum: ${sig} 다시 받음 — 채팅 claude 를 바로 끝낸다`); chats.killAllNow(); helpers.killNow(); providers.killNow(); process.exit(1); }
  stopping = true;
  console.log(`Plenum: ${sig} 받음 — 채팅 claude 를 정리하고 끈다`);
  // 맡긴 일이 먼저 손을 떼야 새 채팅이 안 뜬다. 상한을 나눠 쓴다
  const cap = sig === 'SIGHUP' ? 3000 : 10000, end = Date.now() + cap;
  const talk = async () => { await orchestra.shutdown(cap / 3).catch(() => {}); await chats.shutdownAll(end - Date.now()); };
  try { await Promise.all([talk(), helpers.shutdown(), providers.shutdown()]); } catch { /* 무시 */ }
  console.log('Plenum: 정리 끝, 서버를 끈다');
  server.closeAllConnections?.();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { void shutdown(sig); });
