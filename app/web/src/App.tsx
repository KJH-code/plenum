import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Project, type Versions } from './api';
import { AddProject } from './AddProject';
import { Close } from './icons';
import { sidOf, useLive } from './live';
import { ProjectPage } from './Project';
import { DocDialog, type ProjectHost } from './ProjectMenu';
import { href, replaceRoute, useRoute } from './route';
import type { Picked } from './sessionList';
import { SessionSide } from './SessionSide';
import { SettingsPage } from './Settings';
import type { Drafts } from './WorkerEdit';

const LAST = 'plenum.project.last';
const lastProject = () => { try { return localStorage.getItem(LAST); } catch { return null; } };
const NARROW = '(max-width: 899px)';

export function App() {
  const route = useRoute();
  const live = useLive();
  const { projects, refreshProjects, dropProject } = live;
  const [versions, setVersions] = useState<Versions | null>(null);
  const [adding, setAdding] = useState(false);
  const [doc, setDoc] = useState<{ name: string; text: string } | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const refreshVersions = useCallback(() => {
    api.versions().then(setVersions).catch(() => setVersions(null));
  }, []);
  useEffect(refreshVersions, [refreshVersions]);
  useEffect(() => {
    if (toast?.kind !== 'ok') return;   // 실패는 닫을 때까지 남긴다
    const t = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast]);

  // 워커 초안: 브라우저 메모리에만. 하나라도 남아 있으면 새로고침·닫기 때 묻는다
  const [drafts, setDrafts] = useState<Drafts>({});
  const unsaved = Object.keys(drafts).length;
  useEffect(() => {
    if (unsaved === 0) return;
    const onBefore = (e: BeforeUnloadEvent) => {
      const msg = `저장 안 한 변경 ${unsaved}개`; // 브라우저는 이 문구를 안 보여 줄 수 있다
      e.preventDefault();
      e.returnValue = msg;
      return msg;
    };
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [unsaved]);

  // #/ → 마지막에 쓴 프로젝트의 새 세션
  const pid = route.page === 'project' ? route.id : null;
  const current = projects?.find((p) => p.id === (pid ?? lastProject())) ?? projects?.[0] ?? null;
  useEffect(() => { if (pid && projects?.some((p) => p.id === pid)) { try { localStorage.setItem(LAST, pid); } catch { /* 저장 못 해도 동작 */ } } }, [pid, projects]);
  useEffect(() => { if (route.page === 'home' && current) replaceRoute(href.newSession(current.id)); }, [route, current]);

  // ── 좁은 화면: 목록이 겹쳐서 열린다 ──
  const [listOpen, setListOpen] = useState(false);
  const side = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const openedBy = useRef<HTMLElement | null>(null);
  const closeList = useCallback((focus = true) => {
    setListOpen(false);
    if (focus) requestAnimationFrame(() => { if (openedBy.current?.isConnected) openedBy.current.focus(); });
  }, []);
  useEffect(() => { setListOpen(false); }, [route]);
  useEffect(() => {
    if (body.current) body.current.inert = listOpen;
    if (!listOpen) return;
    side.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeList(); };
    const mq = window.matchMedia(NARROW);
    const wide = () => { if (!mq.matches) closeList(false); };
    window.addEventListener('keydown', onKey);
    mq.addEventListener('change', wide);
    return () => { window.removeEventListener('keydown', onKey); mq.removeEventListener('change', wide); };
  }, [listOpen, closeList]);
  const menu = (
    <button type="button" className="btn ghost list-btn" aria-expanded={listOpen} aria-controls="side" onClick={(e) => { openedBy.current = e.currentTarget; setListOpen(true); }}>목록</button>
  );

  const pidRef = useRef(pid);
  pidRef.current = pid;
  const host: ProjectHost = useMemo(() => ({
    say: (kind, text) => setToast({ kind, text }),
    showDoc: (p: Project, text) => { setListOpen(false); setDoc({ name: p.name, text }); },
    removed: (p: Project) => { dropProject(p.id); if (pidRef.current === p.id) window.location.hash = href.home; refreshProjects(); },
  }), [refreshProjects, dropProject]);
  const closeDoc = useCallback(() => setDoc(null), []);
  const closeAdd = useCallback(() => setAdding(false), []);

  const picked: Picked | null = route.page !== 'project' ? null
    : route.view === 'chat' ? { chatId: route.chatId, sid: sidOf(route.chatId) }
      : route.view === 'session' ? { chatId: null, sid: route.sid } : null;

  let main;
  if (route.page === 'settings') {
    main = (
      <SettingsPage cat={route.cat} onChanged={refreshVersions} versions={versions} refreshVersions={refreshVersions} drafts={drafts} setDrafts={setDrafts}
        projects={projects} host={host} onAdd={() => setAdding(true)} menu={menu} />
    );
  } else if (projects?.length === 0) {
    main = (
      <main className="pmain">
        <div className="bar-top only-menu">{menu}</div>
        <div className="blank">
          <h1>어떤 폴더에서 일할까?</h1>
          <p className="muted">내 컴퓨터의 폴더나 GitHub 레포를 추가하면 바로 시작할 수 있다.</p>
          <button type="button" className="btn primary big" onClick={() => setAdding(true)}>프로젝트 추가</button>
        </div>
      </main>
    );
  } else if (projects && route.page === 'project') {
    main = <ProjectPage route={route} projects={projects} live={live} hasKit={!!versions?.source} menu={menu} />;
  } else {
    main = (
      <main className="pmain">
        <div className="bar-top only-menu">{menu}</div>
        <div className="blank">{live.error ? <p className="error" role="alert">{live.error}</p> : <p className="hint">불러오는 중…</p>}</div>
      </main>
    );
  }

  return (
    <div className="shell">
      <nav id="side" ref={side} className={`side${listOpen ? ' open' : ''}`} aria-label="세션">
        <SessionSide live={live} picked={picked} pickedProject={pid} newHref={current ? href.newSession(current.id) : href.home}
          onNew={route.page === 'project' && route.view === 'new'} inSettings={route.page === 'settings'} versions={versions} host={host} />
      </nav>
      {listOpen && <div className="scrim" role="presentation" onClick={() => closeList()} />}
      <div ref={body} className="body">{main}</div>
      {adding && <AddProject onClose={closeAdd} onAdded={() => { setAdding(false); refreshProjects(); }} />}
      {doc && <DocDialog name={doc.name} text={doc.text} onClose={closeDoc} />}
      {toast && (
        <div className={`toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
          <span>{toast.text}</span>
          <button type="button" className="icon-btn" aria-label="알림 닫기" onClick={() => setToast(null)}><Close /></button>
        </div>
      )}
    </div>
  );
}
