// 서버 켜기와 끄기. 브라우저용(main.ts)과 데스크톱용(desktop/server.ts)이 같이 쓴다. 신호·주소 줄 찍기·프로세스 끝내기는 부른 쪽이 한다.
import { createHandler, listen } from './app.ts';
import { getInstall } from './install.ts';
import { createAppKey, pairOf, type Pair } from './key.ts';
import { isSaving } from './kitsave.ts';
import { cleanupOrphans } from './proc.ts';
import { removeServerFile, writeServerFile } from './serverfile.ts';

export interface StartOptions {
  cfgDir: string;
  env?: NodeJS.ProcessEnv;                 // 테스트만 준다. 없으면 process.env (설치 단추가 방금 깐 프로그램의 폴더를 거기에 더한다. 사본을 주면 안 된다)
  port: number;                            // 쓰는 중이면 다음 빈 포트
  keepKey: boolean;                        // true: 열쇠 해시를 keys.json 에 남겨 다시 켜도 들어왔던 브라우저가 그대로 된다. false: 디스크를 안 쓴다
}
// chats: 답하는 중이거나 카드로 기다리는 채팅, runs: 도는 맡긴 일, other: kit 저장·설치본 반영·AI 설치·레포 받기·맡긴 일 합치기와 되돌리기
export interface Busy { chats: number; runs: number; other: boolean }
export interface Running {
  port: number; key: string; pair: Pair;
  busy(): Busy;
  stop(capMs: number): Promise<void>;      // 채팅·도우미·받던 레포를 정리하고 서버를 닫는다
  killNow(): void;                         // 기다리지 않고 트리째 죽인다
}

const why = (e: any) => (e && e.message ? e.message : e);
const WORKING = new Set(['starting', 'running', 'waiting']);

// 지금 도는 채팅과 맡긴 일을 센다. 매니저의 목록은 프로젝트마다라 프로젝트를 지운 채팅이 빠진다 → 이벤트에서 번호를 모은다
export function trackBusy({ chats, orchestra, setup, clones }: Pick<ReturnType<typeof createHandler>, 'chats' | 'orchestra' | 'setup' | 'clones'>, other: () => boolean): () => Busy {
  const chatIds = new Set<string>(), runIds = new Set<string>();
  chats.onEvent((chat, ev) => {
    if (!chat.worker) chatIds.add(chat.chatId); // 맡긴 일의 채팅은 runs 로 센다
    if (ev.type === 'run') runIds.add(ev.run.id);
  });
  const count = (ids: Set<string>, stateOf: (id: string) => string | undefined) => {
    let n = 0;
    for (const id of ids) if (WORKING.has(stateOf(id) ?? '')) n++;
    return n;
  };
  return () => ({ chats: count(chatIds, (id) => chats.get(id)?.state), runs: count(runIds, (id) => orchestra.get(id)?.state), other: other() || setup.busy() || clones.busy() || orchestra.moving() });
}

export async function startServer({ cfgDir, env, port: from, keepKey }: StartOptions): Promise<Running> {
  // 지난 실행이 강제로 꺼지며 남긴 채팅·도우미 프로세스(claude, codex-acp 등)
  try {
    const n = await cleanupOrphans(cfgDir);
    if (n) console.log(`Plenum: 지난 실행이 남긴 AI 프로세스 ${n}개를 정리했다`);
  } catch (e) { console.error(`Plenum: 고아 프로세스 정리 실패: ${why(e)}`); }

  const key = createAppKey(keepKey ? cfgDir : null);
  const handler = createHandler({ cfgDir, env, key });
  const { chats, helpers, providers, orchestra, setup, clones } = handler;
  const busy = trackBusy(handler, () => isSaving() || getInstall().status === 'running');
  // 지난 실행이 하던 맡긴 일: 합치다 만 것을 돌려놓고, 돌던 일의 변경을 거둔다. 그 일의 프로세스는 위에서 끝냈다
  try { await orchestra.recover(); } catch (e) { console.error(`Plenum: 지난번에 맡긴 일을 읽지 못했다: ${why(e)}`); }
  const { server, port } = await listen(handler, from);
  // 훅 스크립트가 지금 포트를 읽는 파일. 끝날 때 내가 쓴 것만 지운다
  writeServerFile(cfgDir, port);
  process.on('exit', () => removeServerFile(cfgDir));

  return {
    port, key: key.value, pair: pairOf(key.value), busy,
    async stop(cap) {
      // 맡긴 일이 먼저 손을 떼야 새 채팅이 안 뜬다. 상한을 나눠 쓴다
      const end = Date.now() + cap;
      const talk = async () => { await orchestra.shutdown(cap / 3).catch(() => {}); await chats.shutdownAll(end - Date.now()); };
      try { await Promise.all([talk(), helpers.shutdown(), providers.shutdown(), setup.shutdown(), clones.shutdown(cap)]); } catch { /* 무시 */ }
      console.log('Plenum: 정리 끝, 서버를 끈다');
      server.closeAllConnections?.();
      await new Promise<void>((r) => { server.close(() => r()); setTimeout(r, 2000); });
    },
    killNow() { chats.killAllNow(); helpers.killNow(); providers.killNow(); setup.killNow(); clones.killNow(); },
  };
}
