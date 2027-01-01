// 본문: 새 세션 화면과 대화. 주소가 무엇을 보일지 정하고, 이미 보이는 대화면 다시 그리지 않는다
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, type ChatInfo, type ClaudeCaps, type Project, type TerminalResult } from './api';
import { AiPicker } from './AiPick';
import { choicesOf, CLAUDE, pickAi, saveAi, savedAi, saveChoice, savedChoice } from './ais';
import { Chat, effortName, modelName, type Target } from './Chat';
import { GitBadges, ProjectNotices } from './common';
import { sidOf, type Live } from './live';
import { href, planRoute, replaceRoute, type Plan, type ProjectRoute } from './route';

// ── 터미널로 열기 확인창 ─────────────────────────────────
function TerminalDialog({ projectId, sid, chatLive, runs, onClose, onDone }: { projectId: string; sid: string; chatLive: boolean; runs: number; onClose(): void; onDone(): void }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<TerminalResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  const win = typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent);
  useEffect(() => { first.current?.focus(); }, [res]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  const go = async () => {
    setBusy(true); setErr(null);
    try { setRes(await api.terminal(projectId, sid)); }
    catch (e: any) {
      setErr(e.message);
      if (e instanceof ApiError && e.data && Array.isArray(e.data.display)) setRes(e.data as TerminalResult);
    } finally { setBusy(false); onDone(); }
  };
  const copy = async () => {
    if (!res) return;
    try { await navigator.clipboard.writeText(res.display.join('\n')); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <div className="dialog-backdrop" role="presentation">
      <div className="dialog narrow" role="dialog" aria-modal="true" aria-labelledby="term-title" data-testid="terminal-dialog">
        <div className="dhead"><h1 id="term-title">터미널로 열기</h1></div>
        <div className="dbody">
          {!res && (
            <span>
              같은 세션을 {win ? 'Windows Terminal' : '터미널'}에서 이어서 연다.
              {chatLive && <> 기록이 섞이지 않게 <b>채팅 쪽은 먼저 끝낸다.</b></>}
              {runs > 0 && <> <b>맡긴 일 {runs}개도 멈춘다.</b> 그때까지 바꾼 것은 남는다.</>}
            </span>
          )}
          {busy && chatLive && <p className="hint" role="status">채팅을 끝내는 중…</p>}
          {res && (
            <>
              {res.closedChat && <span className="muted">채팅을 끝냈다.</span>}
              {res.launched ? <span>{res.via === 'wt' ? 'Windows Terminal' : '터미널'}을 열었다.</span>
                : res.via === 'manual' ? <span>이 두 줄을 터미널에 붙여 넣는다.</span> : null}
              <pre className="cmd" data-testid="terminal-lines">{res.display.join('\n')}</pre>
              {!res.launched && <div><button type="button" className="btn small" onClick={copy}>{copied ? '복사함' : '복사'}</button></div>}
            </>
          )}
          <span className="hint">처음 여는 폴더면 터미널에 "이 폴더를 믿나요" 창이 먼저 뜬다.</span>
          {err && <p className="error" role="alert">{err}</p>}
        </div>
        <div className="dfoot">
          {res ? (
            <button ref={first} type="button" className="btn" onClick={onClose}>닫기</button>
          ) : (
            <>
              <button ref={first} type="button" className="btn" disabled={busy} onClick={onClose}>취소</button>
              <button type="button" className="btn primary" disabled={busy} onClick={go}>{chatLive ? '채팅 끝내고 터미널로' : '터미널로'}</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// 지금 보이는 대화. 새 채팅이 시작되면 chatId 만 채운다(key 가 그대로라 화면이 이어진다).
// chats: 여는 데 쓴 채팅 목록. 왼쪽 목록이 아직 안 왔을 때만 쓴다
interface Mounted { key: number; pid: string; target: Target; chatId: string | null; chats: ChatInfo[] }
let keys = 0;
const mounted = (pid: string, target: Target, chats: ChatInfo[] = []): Mounted => ({ key: ++keys, pid, target, chats, chatId: target.kind === 'chat' ? target.chatId : null });

function alreadyShown(m: Mounted, r: ProjectRoute): boolean {
  if (r.view === 'new') return m.target.kind === 'new' && !m.chatId;   // 프로젝트만 바꾸면 쓰던 글을 그대로 둔다
  if (m.pid !== r.id) return false;
  if (r.view === 'chat') return m.chatId === r.chatId;
  return r.view === 'session' && !m.chatId && m.target.kind === 'past' && m.target.sid === r.sid;
}

export function ProjectPage({ route, projects, live, hasKit, menu }: { route: ProjectRoute; projects: Project[]; live: Live; hasKit: boolean; menu: ReactNode }) {
  const [m, setM] = useState<Mounted | null>(null);
  const mRef = useRef<Mounted | null>(null);
  const show = (next: Mounted) => { mRef.current = next; setM(next); };
  const [caps, setCaps] = useState<ClaudeCaps | null>(null);
  const { ais } = live;
  const [saved, setSaved] = useState(savedAi);
  const picked = pickAi(ais.list, saved).id;
  const [choices, setChoices] = useState<Record<string, { model: string; effort: string }>>({}); // 이번에 고른 것. 없으면 저장된 값
  const [term, setTerm] = useState<{ pid: string; sid: string; chatLive: boolean; runs: number } | null>(null);
  const known = projects.some((p) => p.id === route.id);
  const [helpers, setHelpers] = useState<number | null>(null);   // 등록한 맡길 AI 수. 모르면 아무 말도 하지 않는다
  useEffect(() => { api.helpers().then((r) => setHelpers(r.workers.length)).catch(() => {}); }, []);

  // 다시 확인해서 claude 를 찾았으면 기능도 다시 본다
  const claudeOk = !ais.of(CLAUDE).info?.problem;
  useEffect(() => { api.caps().then(setCaps).catch(() => setCaps(null)); }, [claudeOk]);

  useLayoutEffect(() => {
    if (!known) return;
    const cur = mRef.current;
    if (cur && alreadyShown(cur, route)) {
      if (cur.pid !== route.id) show({ ...cur, pid: route.id });
      return;
    }
    let stale = false;
    const open = (chats?: ChatInfo[]) => show(mounted(route.id, route.view === 'chat' ? { kind: 'chat', chatId: route.chatId } : route.view === 'session' ? { kind: 'past', sid: route.sid } : { kind: 'new' }, chats));
    // 왼쪽 목록은 기록이 많으면 오래 걸린다. 아직 안 왔으면 이 프로젝트의 채팅만 서버에 묻는다(새 세션은 물을 것도 없다)
    const listed = live.sessionsOf(route.id)?.chats;
    const plan: Plan = listed || route.view === 'new' ? planRoute(route, listed ?? [], sidOf) : { do: 'check' };
    if (plan.do === 'show') open();
    else if (plan.do === 'go') replaceRoute(plan.hash);
    else {
      // 목록은 10초마다라 방금 생긴 채팅이 없을 수 있다. 서버에 물어보고 정한다
      api.chats(route.id).then((chats) => {
        if (stale) return;
        const p2 = planRoute(route, chats, sidOf, true);
        if (p2.do === 'go') replaceRoute(p2.hash); else open(chats);
      }).catch(() => { if (!stale) open(); });
    }
    return () => { stale = true; };
  }, [route, known]);   // 늦게 온 목록으로는 다시 열지 않는다

  const newKey = m && m.target.kind === 'new' && !m.chatId ? m.key : null;
  useEffect(() => { if (newKey !== null) document.getElementById('composer')?.focus(); }, [newKey]);

  const wantOf = (ai: string) => choices[ai] ?? { model: savedChoice('model', ai), effort: savedChoice('effort', ai) };
  const choicesFor = (ai: string) => choicesOf(ais.of(ai), wantOf(ai), !!caps?.effort);   // --effort 가 없는 claude 에는 저장된 값도 보내지 않는다
  const choose = (ai: string, what: 'model' | 'effort', v: string) => { setChoices((c) => ({ ...c, [ai]: { ...wantOf(ai), [what]: v } })); saveChoice(what, ai, v); };
  const newOptions = (ai: string) => { const { model, effort } = choicesFor(ai); return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }; };

  if (!known) {
    return (
      <main className="pmain">
        <div className="bar-top only-menu">{menu}</div>
        <div className="blank"><h1>목록에 없는 프로젝트다</h1><p className="muted">목록에서 뺐거나 주소가 틀렸다.</p><a className="btn" href={href.home}>새 세션으로</a></div>
      </main>
    );
  }
  const p = m && projects.find((x) => x.id === m.pid);
  if (!m || !p) return <main className="pmain"><div className="bar-top only-menu">{menu}</div><p className="hint side-note">불러오는 중…</p></main>;

  const group = live.sessionsOf(p.id);
  const chats = group?.chats ?? m.chats;
  const openTerminal = async (sid: string) => {
    let cs = chats;
    try { cs = await api.chats(p.id); } catch { /* 목록을 못 읽으면 가진 것으로 */ }
    const chat = cs.find((c) => c.sessionId === sid && c.state !== 'ended');
    setTerm({ pid: p.id, sid, chatLive: !!chat, runs: chat?.runs?.active ?? 0 });
  };
  // 보내는 사이에 다른 세션으로 옮겨 갔으면 주소를 건드리지 않는다
  const here = () => mRef.current?.key === m.key;

  const options = (ai: string) => {
    const c = choicesFor(ai), claude = ai === CLAUDE;
    return (
      <div className="c-opts" data-caps={claude && !caps ? 'loading' : c.efforts.length ? 'effort' : 'no-effort'}>
        {!claude && <span className="c-model">{ais.of(ai).name}</span>}
        <label htmlFor="new-model" className="sr-only">모델</label>
        <select id="new-model" title="모델" className="c-select" value={c.model} onChange={(e) => choose(ai, 'model', e.target.value)}>
          <option value="">기본 모델</option>
          {c.models.map((x) => <option key={x.id} value={x.id}>{x.label ?? modelName(x.id)}</option>)}
        </select>
        {c.efforts.length > 0 && (
          <>
            <label htmlFor="new-effort" className="sr-only">노력도</label>
            <select id="new-effort" title="노력도" className="c-select" value={c.effort} onChange={(e) => choose(ai, 'effort', e.target.value)}>
              <option value="">기본 노력도</option>
              {c.efforts.map((x) => <option key={x} value={x}>{effortName(x)}</option>)}
            </select>
          </>
        )}
      </div>
    );
  };

  return (
    <>
      <Chat key={m.key} projectId={p.id} projectPath={p.path} projectName={p.name} hasKit={hasKit} target={m.target} sessions={group?.sessions ?? []} chats={chats} listing={live.loading} limits={live.limits} aiLimits={live.aiLimits} ais={ais} serverDown={live.down} picked={picked}
        newOptions={newOptions} onLimits={live.setLimits} onAiLimits={live.setAiLimits} onChanged={live.refresh} onTick={live.onTick} onTerminal={(sid) => { void openTerminal(sid); }}
        onStarted={(c) => {
          if (!here()) return;
          show({ ...mRef.current!, pid: c.projectId, chatId: c.chatId });
          replaceRoute(href.chat(c.projectId, c.chatId));
        }}
        onOpenChat={(chatId) => {
          if (!here()) return;
          show(mounted(p.id, { kind: 'chat', chatId }));
          replaceRoute(href.chat(p.id, chatId));
        }}
        menu={menu} options={options}
        newHead={(
          <div className="new-head">
            <h1 id="ai-title">누구한테 맡길까?</h1>
            {p.detection.exists && p.detection.git !== 'none' && <GitBadges p={p} />}{/* 그 밖의 배지는 아래 안내가 같은 말을 한다 */}
            <label htmlFor="new-project" className="sr-only">프로젝트</label>
            <select id="new-project" className="input pick" value={p.id} onChange={(e) => replaceRoute(href.newSession(e.target.value))}>
              {projects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            <AiPicker ais={ais} picked={picked} limits={live.limits} aiLimits={live.aiLimits} onPick={(id) => { setSaved(id); saveAi(id); }} />
          </div>
        )}
        newFoot={(
          <>
            <ProjectNotices p={p} claude={picked === CLAUDE} hasKit={hasKit} />
            {helpers === 0 && <p className="hint r-invite" data-testid="helper-invite">다른 AI에게 일을 나눠 맡기려면 <a href={href.settings('helpers')}>맡길 AI를 추가한다</a></p>}
          </>
        )} />
      {term && <TerminalDialog projectId={term.pid} sid={term.sid} chatLive={term.chatLive} runs={term.runs} onClose={() => setTerm(null)} onDone={live.refresh} />}
    </>
  );
}
