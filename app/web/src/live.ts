// 왼쪽 목록이 쓰는 데이터: 프로젝트, 모든 세션(10초마다·채팅이 바뀔 때·창으로 돌아올 때), 작동 중(2초마다), 한도
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type ActiveSession, type Limits, type Project, type ProjectActivity, type ProjectSessions } from './api';

export const ACTIVITY_MS = 2000;
export const SESSIONS_MS = 10000;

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
  for (const g of groups) for (const c of g.chats) if (c.sessionId && sids.get(c.chatId) !== c.sessionId) { sids.set(c.chatId, c.sessionId); changed = true; }
  if (!changed) return;
  for (const k of sids.keys()) { if (sids.size <= MAX_SIDS) break; sids.delete(k); }
  try { localStorage.setItem(SIDS, JSON.stringify([...sids])); } catch { /* 저장 못 해도 동작 */ }
}

export interface Live {
  projects: Project[] | null;
  error: string | null;                        // 프로젝트 목록을 못 읽었을 때
  ready: boolean;                              // 세션과 작동 중을 한 번씩 읽었다
  sessionsOf(id: string): ProjectSessions | null;
  activityOf(id: string): ActiveSession[];
  limits: Limits | null;
  setLimits(l: Limits): void;
  refresh(): void;                             // 세션·작동 중
  refreshProjects(): void;
  dropProject(id: string): void;               // 목록에서 뺀 프로젝트를 다시 읽기 전에 바로 지운다
}

export function useLive(): Live {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<ProjectSessions[] | null>(null);
  const [activity, setActivity] = useState<ProjectActivity[] | null>(null);
  const [limits, setLimits] = useState<Limits | null>(null);
  const last = useRef({ groups: '', activity: '', shape: '' });
  const projectIds = useRef<string | null>(null);

  // 같은 내용이면 다시 그리지 않는다(2초마다 긴 대화를 다시 그리지 않게)
  const load = useMemo(() => {
    const projectsNow = serial(async () => {
      try { const ps = await api.projects(); projectIds.current = ps.map((p) => p.id).join(); setProjects(ps); setError(null); } catch (e: any) { setError(e.message); }
    });
    const sessions = serial(async () => {
      try {
        const { projects: g } = await api.allSessions();
        rememberSids(g);
        if (projectIds.current !== null && projectIds.current !== g.map((p) => p.projectId).join()) void projectsNow(); // 다른 창에서 프로젝트를 더하거나 뺐다
        const s = JSON.stringify(g);
        if (s !== last.current.groups) { last.current.groups = s; setGroups(g); }
      } catch { setGroups((cur) => cur ?? []); }
    });
    const active = serial(async () => {
      try {
        const { projects: a } = await api.allActivity();
        const s = JSON.stringify(a);
        if (s !== last.current.activity) { last.current.activity = s; setActivity(a); }
        // 세션이 생기거나 끝나거나 상태가 바뀌면 목록도 바로 다시 읽는다
        const shape = JSON.stringify(a.map((p) => p.sessions.map((x) => [x.sessionId, x.chatId, x.state])));
        if (shape !== last.current.shape) { const first = last.current.shape === ''; last.current.shape = shape; if (!first) void sessions(); }
      } catch { setActivity((cur) => cur ?? []); }
    });
    return { projects: projectsNow, sessions, active };
  }, []);

  useEffect(() => {
    void load.projects();
    api.limits().then((r) => setLimits((cur) => cur ?? r.limits)).catch(() => {});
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
    return () => { stopped = true; stop(); document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); };
  }, [load]);

  const refresh = useCallback(() => { void load.sessions(); void load.active(); }, [load]);
  const refreshProjects = useCallback(() => { void load.projects(); refresh(); }, [load, refresh]);
  const dropProject = useCallback((id: string) => { setProjects((ps) => ps?.filter((p) => p.id !== id) ?? null); }, []);
  return {
    projects, error, ready: groups !== null && activity !== null,
    sessionsOf: (id) => groups?.find((g) => g.projectId === id) ?? null,
    activityOf: (id) => activity?.find((g) => g.projectId === id)?.sessions ?? [],
    limits, setLimits, refresh, refreshProjects, dropProject,
  };
}
