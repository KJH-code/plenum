// 왼쪽 목록이 쓰는 데이터: 프로젝트, 모든 세션(10초마다·채팅이 바뀔 때·창으로 돌아올 때), 작동 중(2초마다), 한도
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ServerDownError, type ActiveSession, type Limits, type Project, type ProjectActivity, type ProjectSessions, type ProviderLimits } from './api';
import { useAis, type AiLimits, type Ais } from './ais';
import { drafts } from './drafts';
import { newerLimits } from './Limits';
import { takeUnsent } from './unsent';

export const ACTIVITY_MS = 2000;
export const SESSIONS_MS = 10000;
export const AGAIN_MS = 1000;  // 서버가 아직 받고 있는 AI 의 세션 목록(loading)은 잠깐 뒤 다시 부른다
export const AGAIN_MAX = 10;   // 그래도 안 오면 보통 간격으로 돌아간다
export const DOWN_AFTER = 2;   // 이만큼 잇달아 연결에 실패하면 서버가 꺼진 것으로 본다

// 앞 요청이 끝난 뒤에만 다음을 보낸다. 도는 동안 또 부르면 끝난 뒤 한 번 더
export function serial(run: () => Promise<void>): () => Promise<void> {
  let busy: Promise<void> | null = null;
  let again = false;
  return () => {
    if (busy) { again = true; return busy; }
    busy = (async () => {
      try { do { again = false; try { await run(); } catch { /* run 이 처리한다 */ } } while (again); } finally { busy = null; }
    })();
    return busy;
  };
}

// 채팅 ID → 세션 ID. 서버를 다시 켜서 채팅이 없어져도 주소의 채팅을 그 세션으로 열 수 있게 남긴다
const SIDS = 'plenum.chat.sessions';
const MAX_SIDS = 200;
const sids = new Map<string, string>((() => {
  try {
    const v = JSON.parse(localStorage.getItem(SIDS) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string') : [];
  } catch { return []; }
})() as [string, string][]);
export const sidOf = (chatId: string): string | null => sids.get(chatId) ?? null;
function rememberSids(groups: ProjectSessions[]) {
  let changed = false;
  for (const g of groups) for (const c of g.chats) {
    if (!c.sessionId) continue;
    drafts.link(c.chatId, c.sessionId);   // 지난 세션 화면과 채팅 화면이 같은 글을 쓰게
    if (sids.get(c.chatId) !== c.sessionId) { sids.set(c.chatId, c.sessionId); changed = true; }
  }
  if (!changed) return;
  for (const k of sids.keys()) { if (sids.size <= MAX_SIDS) break; sids.delete(k); }
  try { localStorage.setItem(SIDS, JSON.stringify([...sids])); } catch { /* 저장 못 해도 동작 */ }
}

export interface Live {
  projects: Project[] | null;
  error: string | null;                        // 프로젝트 목록을 못 읽었을 때
  ready: boolean;                              // 세션 목록을 한 번은 읽었다
  down: boolean;                               // 서버에 연결이 안 된다
  unsure: boolean;                             // 서버가 꺼진 뒤로 목록을 다시 못 읽었다 → 줄의 상태를 모른다
  listError: string | null;                    // 서버는 살아 있는데 목록을 못 읽었다
  sessionsOf(id: string): ProjectSessions | null;
  activityOf(id: string): ActiveSession[];
  loading: boolean;                            // 어느 AI 의 세션 목록을 아직 받는 중이다
  limits: Limits | null;
  setLimits(l: Limits): void;
  aiLimits: AiLimits;                          // Claude 가 아닌 AI 의 한도
  setAiLimits(id: string, l: ProviderLimits): void;
  ais: Ais;
  refresh(): void;                             // 세션·작동 중
  refreshProjects(): void;
  onTick(f: () => void): () => void;           // 2초마다(작동 중을 읽을 때, 서버가 답했을 때만) 같이 부른다
  dropProject(id: string): void;               // 목록에서 뺀 프로젝트를 다시 읽기 전에 바로 지운다
}

export function useLive(): Live {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<ProjectSessions[] | null>(null);
  const [activity, setActivity] = useState<ProjectActivity[] | null>(null);
  const [limits, putLimits] = useState<Limits | null>(null);
  const setLimits = useCallback((l: Limits | null) => putLimits((cur) => newerLimits(cur, l)), []);
  const [aiLimits, putAiLimits] = useState<AiLimits>({});
  const setAiLimits = useCallback((id: string, l: ProviderLimits) => putAiLimits((cur) => (newerLimits(cur[id] ?? null, l) === cur[id] ? cur : { ...cur, [id]: l })), []);
  const [loading, setLoading] = useState(false);
  const again = useRef<{ n: number; timer?: ReturnType<typeof setTimeout> }>({ n: 0 });
  const [down, setDown] = useState(false);
  const [unsure, setUnsure] = useState(false);
  const [errors, setErrors] = useState<{ sessions: string | null; activity: string | null }>({ sessions: null, activity: null });
  const last = useRef({ groups: '', activity: '', shape: '' });
  const projectIds = useRef<string | null>(null);
  const ticks = useRef(new Set<() => void>());
  const onTick = useCallback((f: () => void) => { ticks.current.add(f); return () => { ticks.current.delete(f); }; }, []);

  // 같은 내용이면 다시 그리지 않는다(2초마다 긴 대화를 다시 그리지 않게)
  const load = useMemo(() => {
    const note = (k: 'sessions' | 'activity', msg: string | null) => setErrors((e) => (e[k] === msg ? e : { ...e, [k]: msg }));
    // 연결 실패는 2초마다 도는 쪽(작동 중)으로만 센다. 어느 쪽이든 답이 오면 살아 있다
    let fails = 0;
    const alive = () => { fails = 0; setDown(false); };
    const projectsNow = serial(async () => {
      try { const ps = await api.projects(); projectIds.current = ps.map((p) => p.id).join(); setProjects(ps); setError(null); } catch (e: any) { setError(e.message); }
    });
    const limitsNow = serial(async () => {
      try { const r = await api.limits(); setLimits(r.limits); for (const [id, l] of Object.entries(r.providers ?? {})) setAiLimits(id, l); } catch { /* 다음에 */ }
    });
    const sessions = serial(async () => {
      try {
        const { projects: g, loading: waiting } = await api.allSessions();
        const more = !!waiting?.length;
        setLoading(more);
        clearTimeout(again.current.timer);
        if (!more) again.current.n = 0;
        else if (again.current.n < AGAIN_MAX && !document.hidden) { again.current.n++; again.current.timer = setTimeout(() => { void sessions(); }, AGAIN_MS); }
        void limitsNow();   // 한도는 채팅 밖에서도 바뀐다(서버가 세션 목록과 함께 새로 받는다)
        alive(); setUnsure(false); note('sessions', null);
        rememberSids(g);
        for (const p of g) for (const u of p.unsent ?? []) void takeUnsent(u).catch(() => { /* 다음 목록에서 다시 */ });
        if (projectIds.current !== null && projectIds.current !== g.map((p) => p.projectId).join()) void projectsNow(); // 다른 창에서 프로젝트를 더하거나 뺐다
        const s = JSON.stringify(g);
        if (s !== last.current.groups) { last.current.groups = s; setGroups(g); }
      } catch (e: any) {
        if (e instanceof ServerDownError) return;
        alive(); note('sessions', `세션 목록을 못 읽었다: ${e.message}`);   // 전에 읽은 목록은 그대로 둔다
      }
    });
    const active = serial(async () => {
      try {
        const { projects: a } = await api.allActivity();
        if (fails >= DOWN_AFTER) void sessions();   // 다시 이어졌다
        alive(); note('activity', null);
        for (const f of [...ticks.current]) f();
        const s = JSON.stringify(a);
        if (s !== last.current.activity) { last.current.activity = s; setActivity(a); }
        // 세션이 생기거나 끝나거나 상태가 바뀌면 목록도 바로 다시 읽는다
        const shape = JSON.stringify(a.map((p) => p.sessions.map((x) => [x.sessionId, x.chatId, x.state])));
        if (shape !== last.current.shape) { const first = last.current.shape === ''; last.current.shape = shape; if (!first) void sessions(); }
      } catch (e: any) {
        if (e instanceof ServerDownError) { if (++fails >= DOWN_AFTER) { setDown(true); setUnsure(true); } return; }
        // 옛 상태를 지금 것처럼 보이지 않게 지운다. 그동안은 채팅 목록의 상태를 쓴다
        alive(); note('activity', `도는 세션을 못 읽었다: ${e.message}`); last.current.activity = ''; setActivity(null);
      }
    });
    return { projects: projectsNow, sessions, active, limits: limitsNow };
  }, [setLimits, setAiLimits]);

  useEffect(() => {
    void load.projects();
    void load.limits();
    let stopped = false;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const loop = (run: () => Promise<void>, every: number, slot: number) => {
      const tick = async () => {
        await run();
        if (!stopped && !document.hidden) { clearTimeout(timers[slot]); timers[slot] = setTimeout(tick, every); }
      };
      return () => { clearTimeout(timers[slot]); void tick(); };
    };
    const start = [
      loop(load.active, ACTIVITY_MS, 0),
      loop(async () => { if (projectIds.current === null) void load.projects(); await load.sessions(); }, SESSIONS_MS, 1),
    ];
    const stop = () => { timers.forEach(clearTimeout); timers = []; };
    const startAll = () => start.forEach((f) => f());
    const back = () => { if (document.hidden) stop(); else { startAll(); void load.projects(); } };
    startAll();
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => { stopped = true; stop(); clearTimeout(again.current.timer); document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); };
  }, [load]);

  const refresh = useCallback(() => { void load.sessions(); void load.active(); }, [load]);
  const refreshProjects = useCallback(() => { void load.projects(); refresh(); }, [load, refresh]);
  const ais = useAis(() => { again.current.n = 0; void load.sessions(); });   // 방금 로그인했으면 그 AI 의 지난 세션도 생긴다
  const dropProject = useCallback((id: string) => { setProjects((ps) => ps?.filter((p) => p.id !== id) ?? null); }, []);
  return {
    projects, error, ready: groups !== null, down, unsure, listError: down ? null : errors.sessions ?? errors.activity,
    sessionsOf: (id) => groups?.find((g) => g.projectId === id) ?? null,
    activityOf: (id) => activity?.find((g) => g.projectId === id)?.sessions ?? [],
    loading, limits, setLimits, aiLimits, setAiLimits, ais, refresh, refreshProjects, onTick, dropProject,
  };
}
