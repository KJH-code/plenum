import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouse } from 'react';
import { api, noKey, type Project, type Versions } from './api';
import { AddProject } from './AddProject';
import { desktop } from './desktop';
import { Close } from './icons';
import { sidOf, useLive } from './live';
import { ProjectPage } from './Project';
import { DocDialog, type ProjectHost } from './ProjectMenu';
import { href, parse, replaceRoute, useRoute } from './route';
import type { Picked } from './sessionList';
import { SessionSide } from './SessionSide';
import { SettingsPage } from './Settings';
import { StartPage } from './Setup';
import { SetupContext, useSetup } from './setupState';
import type { Drafts } from './WorkerEdit';

const LAST = 'plenum.project.last';
const lastProject = () => { try { return localStorage.getItem(LAST); } catch { return null; } };
const NARROW = '(max-width: 899px)';

// 열쇠가 없으면 안내만 그린다. 본 화면이 사라지면서 되풀이하던 요청과 이벤트 연결도 멈춘다
export function App() {
  return useSyncExternalStore(noKey.watch, noKey.get) ? <NoKey /> : <Main />;
}

function NoKey() {
  return (
    <main className="shell" data-testid="no-key">
      <div className="blank">
        <h1>이 브라우저는 아직 연결되지 않았다</h1>
        {desktop ? <p className="muted">Plenum을 껐다 켠다.</p> : (
          <>
            <p className="muted">Plenum을 켠 창에 나온 주소(<code>?k=</code>가 붙은 것)를 한 번 열면 다음부터는 그냥 열린다.</p>
            <p className="muted">그 주소는 처음 연 뒤 10분만 통한다. 지났으면 Plenum을 껐다 켠다. 새 주소가 나온다.</p>
          </>
        )}
        <button type="button" className="btn primary big" onClick={() => window.location.reload()}>다시 확인</button>
      </div>
    </main>
  );
}

function Main() {
  const route = useRoute();
  const live = useLive();
  const { projects, refreshProjects, dropProject } = live;
  const setup = useSetup(live.ais);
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
  const listBtn = useRef<HTMLButtonElement | null>(null);
  // 닫힌 뒤 초점이 갈 곳. 본문의 inert 가 풀린 뒤에 옮긴다(아래 effect)
  const focusTo = useRef<'button' | 'composer' | null>(null);
  // 닫으면서 화면이 바뀌면 "목록" 버튼이 새로 그려져 초점이 사라진다 → 새 버튼에 다시 준다. 다른 곳을 만지면 그만둔다
  const keepBtn = useRef(false);
  const closeList = useCallback((to: 'button' | 'composer' | null = 'button') => { focusTo.current = to; setListOpen(false); }, []);
  const setListBtn = useCallback((el: HTMLButtonElement | null) => {
    listBtn.current = el;
    if (el && keepBtn.current && document.activeElement === document.body) el.focus();
  }, []);
  useEffect(() => { setListOpen(false); }, [route]);
  useEffect(() => {
    if (body.current) body.current.inert = listOpen;
    if (!listOpen) {
      const to = focusTo.current;
      focusTo.current = null;
      const composer = to === 'composer' ? document.getElementById('composer') : null;
      if (composer) composer.focus();
      else if (to) { keepBtn.current = to === 'button'; listBtn.current?.focus(); }
      return;
    }
    keepBtn.current = false;
    side.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeList(); };
    const mq = window.matchMedia(NARROW);
    const wide = () => { if (!mq.matches) closeList(null); };
    window.addEventListener('keydown', onKey);
    mq.addEventListener('change', wide);
    return () => { window.removeEventListener('keydown', onKey); mq.removeEventListener('change', wide); };
  }, [listOpen, closeList]);
  // 목록 안의 링크를 누르면 지금 주소와 같아도 닫는다(주소가 그대로면 route 가 안 바뀐다)
  const onSideClick = (e: ReactMouse) => {
    const a = (e.target as Element).closest?.('a[href^="#"]');
    if (!listOpen || !a || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const to = parse(a.getAttribute('href')!);
    closeList(to.page === 'home' || (to.page === 'project' && to.view === 'new') ? 'composer' : 'button');
  };
  const menu = (
    <button ref={setListBtn} type="button" className="btn ghost list-btn" aria-expanded={listOpen} aria-controls="side" onClick={() => setListOpen(true)}>목록</button>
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
        projects={projects} host={host} onAdd={() => setAdding(true)} menu={menu} ais={live.ais} limits={live.limits} aiLimits={live.aiLimits} />
    );
  } else if (projects?.length === 0) {
    main = <StartPage ais={live.ais} menu={menu} onAdd={() => setAdding(true)} onAdded={(p) => { window.location.hash = href.newSession(p.id); refreshProjects(); }} />;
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
    <SetupContext.Provider value={setup}>
    <div className="shell" onPointerDownCapture={() => { keepBtn.current = false; }} onFocusCapture={(e) => { if ((e.target as Element) !== listBtn.current) keepBtn.current = false; }}>
      <nav id="side" ref={side} className={`side${listOpen ? ' open' : ''}`} aria-label="세션" onClick={onSideClick}>
        <SessionSide live={live} picked={picked} pickedProject={pid} newHref={current ? href.newSession(current.id) : href.home}
          onNew={route.page === 'project' && route.view === 'new'} inSettings={route.page === 'settings'} versions={versions} host={host} />
      </nav>
      {listOpen && <div className="scrim" role="presentation" onClick={() => closeList()} />}
      <div ref={body} className="body">{main}</div>
      <div className="sr-only" aria-live="polite" data-testid="setup-live">{setup.said}</div>
      {adding && <AddProject hasKit={!!versions?.source} onClose={closeAdd} onAdded={() => { setAdding(false); refreshProjects(); }} />}
      {doc && <DocDialog name={doc.name} text={doc.text} onClose={closeDoc} />}
      {toast && (
        <div className={`toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
          <span>{toast.text}</span>
          <button type="button" className="icon-btn" aria-label="알림 닫기" onClick={() => setToast(null)}><Close /></button>
        </div>
      )}
    </div>
    </SetupContext.Provider>
  );
}
