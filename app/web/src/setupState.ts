// 설치·로그인 단추의 상태. 화면 맨 위(App)에서 한 번 읽어 모든 화면이 같이 쓴다. 규칙은 순수 함수(test/setupview.test.ts)
import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, type SetupInfo, type SetupTool } from './api';
import { aiName, statusText, type Ai, type Ais } from './ais';
import { serial } from './live';
import type { LimitGate } from '../../server/chatTypes';

export type SetupAi = 'claude' | 'codex';
export interface Setup {
  info: SetupInfo | null;                             // null = 아직 모른다
  opened: SetupTool | null;                           // 방금 보이는 창을 열어 준 것
  error: { tool: SetupTool; text: string } | null;    // 누른 것이 안 됐다
  settling: boolean;                                  // 설치가 끝난 뒤 첫 확인이 아직 안 끝났다
  said: string;                                       // 화면 읽기에 알릴 말(바뀔 때만 읽는다)
  install(tool: SetupTool): void;
  cancel(): void;
  login(ai: SetupAi): void;
}
const CANNOT: SetupInfo = { canRun: false, git: true, job: null };
export const NO_SETUP: Setup = { info: CANNOT, opened: null, error: null, settling: false, said: '', install() {}, cancel() {}, login() {} };
export const SetupContext = createContext<Setup>(NO_SETUP);

const POLL_MS = 1000;
export const isSetupAi = (id: string): id is SetupAi => id === 'claude' || id === 'codex';
// 이 AI 를 단추로 깔거나 로그인할 수 있나
export const hasButtons = (s: Setup, id: string): id is SetupAi => !!s.info?.canRun && isSetupAi(id);
export const jobOf = (s: Setup, id: string) => (s.info?.job?.tool === id ? s.info.job : null);
// 설치하는 동안과 그 뒤 첫 확인 동안의 말. 그때가 아니면 null
export const workText = (s: Setup, id: string): string | null => (jobOf(s, id)?.state === 'running' ? '설치하는 중…' : s.settling && jobOf(s, id) ? '확인하는 중…' : null);
// 첫 화면·설정·새 세션이 같이 쓰는 상태 글
export const aiState = (s: Setup, ai: Ai, checking: boolean, gate: LimitGate, limit: { label: string; pct: number } | null): string => workText(s, ai.id) ?? statusText(ai, checking, gate, limit);
export const isRunning = (s: Setup) => s.info?.job?.state === 'running';

// 첫 화면에서 지금 눌러야 할 것. 되는 AI 가 있으면 폴더, 없으면 준비에 가장 가까운 AI. 확인·설치하는 동안은 없다([]).
// 똑같이 가까우면 둘 다다: 하나만 돋보이면 구독이 없는 쪽으로 이끌 수 있다. 하다가 안 된 것이 있으면 그것
export function nextStep(list: Ai[], s: Setup): 'folder' | SetupAi[] {
  if (list.some((a) => a.info && !a.info.problem)) return 'folder';
  if (!s.info || isRunning(s) || s.settling || !list.every((a) => a.info)) return [];
  for (const p of ['login', 'old-version', 'not-installed']) {
    const near = list.filter((a) => a.info?.problem === p).map((a) => a.id).filter((id): id is SetupAi => hasButtons(s, id));
    const failed = near.filter((id) => jobOf(s, id)?.state === 'failed');
    if (near.length) return failed.length ? failed : near;
  }
  return 'folder';
}

export function elapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000)), min = Math.floor(sec / 60);
  return min ? `${min}분 ${sec % 60}초` : `${sec}초`;
}

// 창으로 돌아오면 다시 확인한다(다른 창에서 로그인하거나 깔고 왔을 수 있다).
// 한 번 돌아와도 focus 와 visibilitychange 가 같이 오고, 이 훅을 쓰는 곳도 여럿이다 → 모아서 한 번
let backTimer: ReturnType<typeof setTimeout> | undefined;
export function useBackCheck(on: boolean, recheck: () => void) {
  useEffect(() => {
    if (!on) return;
    const back = () => { if (document.hidden) return; clearTimeout(backTimer); backTimer = setTimeout(recheck, 50); };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, [on, recheck]);
}

export function useSetup(ais: Ais): Setup {
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [opened, setOpened] = useState<SetupTool | null>(null);
  const [error, setError] = useState<Setup['error']>(null);
  const [after, setAfter] = useState<'want' | Ai[] | null>(null); // 설치가 끝났다 → 새로 확인해야 한다('want') → 첫 확인이 도는 중(그 확인을 시작할 때의 목록)
  const [said, setSaid] = useState('');
  const { checking, recheck, list, of } = ais;

  // 못 읽으면 전에 읽은 것을 그대로 둔다
  const read = useMemo(() => serial(async () => { try { setInfo(await api.setup()); } catch { setInfo((cur) => cur ?? CANNOT); } }), []);
  // 확인이 끝날 때마다: 그때 서버가 PATH 를 새로 읽어서 git 도 달라졌을 수 있다
  useEffect(() => { if (!checking) void read(); }, [checking, read]);
  useEffect(() => { void read(); }, [read]);

  const job = info?.job ?? null, state = job?.state ?? null;
  useEffect(() => {
    if (state !== 'running') return;
    const t = setInterval(() => { void read(); }, POLL_MS);
    return () => clearInterval(t);
  }, [state, read]);

  // 끝나는 순간을 본다. 그리기 전에 정해서 "안 깔림"과 단추가 잠깐 다시 보이지 않게 한다
  const was = useRef<typeof state>(null);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = state;
    if (!job || before === state) return;
    const name = aiName(job.tool, 'Codex');
    if (state === 'running') setSaid(`${name} 설치를 시작했다. 몇 분 걸릴 수 있다`);
    if (before !== 'running') return;
    setSaid(state === 'ok' ? `${name} 설치가 끝났다` : state === 'cancelled' ? `${name} 설치를 취소했다` : `${name}를 설치하지 못했다. ${job.message ?? ''}`);
    setAfter('want');
  }, [state, job]);
  // 도는 확인은 설치 전의 상태를 봤을 수 있다 → 끝난 뒤에 새로
  const first = after !== null && after !== 'want' && checking && list === after; // 목록이 바뀌면 첫 확인은 끝났다(이어서 한 번 더 도는 중이어도)
  useEffect(() => {
    if (after === 'want') { if (!checking) { setAfter(list); recheck(); } } else if (after && !first) setAfter(null);
  }, [after, first, checking, list, recheck]);

  const openedAi = opened && opened !== 'git' ? ais.of(opened) : null;
  const ready = !!openedAi?.info && !openedAi.info.problem;
  const again = useRef(false);                        // 준비됨인데 다시 로그인하러 갔다: 돌아와서 확인이 한 번 끝날 때까지 안내를 둔다
  const needed = !!openedAi?.info?.problem;
  useEffect(() => {
    if (needed) again.current = false;                // 누른 뒤에 끝난 확인이 풀린 것을 봤다: 준비됨이 되면 바로 끝이다
    if (!ready || checking) return;
    if (again.current) { again.current = false; return; }
    setSaid(`${openedAi!.name} 준비됨`); setOpened(null);
  }, [ready, needed, checking]);
  useBackCheck(opened !== null, recheck);

  const run = useCallback(async (tool: SetupTool, f: () => Promise<unknown>) => {
    setError(null); setOpened(null);
    try { await f(); } catch (e: any) { setError({ tool, text: e.message }); void read(); }
  }, [read]);
  const install = useCallback((tool: SetupTool) => { void run(tool, async () => { const r = await api.setupInstall(tool); setInfo(r); if (tool === 'git') setOpened('git'); }); }, [run]);
  const ofNow = useRef(of);
  ofNow.current = of;
  const login = useCallback((ai: SetupAi) => { void run(ai, async () => { await api.setupLogin(ai); const { info: cur } = ofNow.current(ai); again.current = !!cur && !cur.problem; setOpened(ai); }); }, [run]);
  const tool = job?.tool ?? null;
  const cancel = useCallback(() => { if (tool) void run(tool, async () => { await api.setupCancel(); await read(); }); }, [run, read, tool]);

  const settling = after === 'want' || first;
  return useMemo(() => ({ info, opened, error, settling, said, install, cancel, login }), [info, opened, error, settling, said, install, cancel, login]);
}
