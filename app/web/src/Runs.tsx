// 대화 오른쪽 "맡긴 일": 이 대화의 AI 가 다른 AI 에게 맡긴 일의 진행·카드·합치기 (말과 규칙은 runlist.ts)
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import './runpanel.css';
import { api, ApiError, type Change, type CardReply, type RunAsk, type RunInfo } from './api';
import type { Ais } from './ais';
import { ChangesView, Clip, Line, Mark, PermissionCard, QuestionCard, UnknownCard } from './Cards';
import { AiMark } from './common';
import { Close } from './icons';
import { Markdown } from './Markdown';
import { askId, canDo, problemOf, discardAsk, FILES_OPEN, isActive, leftText, lineOf, mergeText, opText, stateText, summary } from './runlist';

const WIDE = '(min-width: 1200px)';
export function useWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE), on = () => setWide(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return wide;
}

export type RunAct = 'stop' | 'merge' | 'byHand' | 'undo' | 'open' | 'discard' | 'allow' | 'deny';
// errs: 그 일의 상태가 바뀌면 지난 오류다(state 가 다르면 보이지 않는다)
export interface RunActs { busy: Record<string, RunAct>; errs: Record<string, { text: string; state: RunInfo['state'] }>; act(run: RunInfo, what: RunAct): Promise<void> }
// 누른 단추의 답 기다리기. 칸을 닫았다 열어도 남게 대화 화면이 들고 있는다.
// onRun: 답으로 받은 새 모습(누를 때의 before 와 함께). onGone: 지웠다. onStale: 화면이 옛것이었다 → 목록을 다시 읽는다(missing: 서버에 없는 일이라고 했다)
export function useRunActs(onRun: (before: RunInfo, got: RunInfo) => void, onGone: (id: string) => void, onStale: (id: string, missing: boolean) => Promise<void>): RunActs {
  const [busy, setBusy] = useState<Record<string, RunAct>>({});
  const [errs, setErrs] = useState<RunActs['errs']>({});
  const doing = useRef(new Set<string>());   // 그려지기 전에 두 번 눌러도 한 번만
  const cb = useRef({ onRun, onGone, onStale });
  cb.current = { onRun, onGone, onStale };
  const act = useCallback(async (run: RunInfo, what: RunAct) => {
    const { id } = run;
    if (doing.current.has(id)) return;
    const drop = <T,>(m: Record<string, T>): Record<string, T> => { const { [id]: _, ...rest } = m; return rest; };
    const ask = what === 'discard' ? discardAsk(run) : null;
    if (ask && !window.confirm(ask)) return;
    doing.current.add(id);
    setBusy((b) => ({ ...b, [id]: what }));
    setErrs(drop);
    try {
      if (what === 'discard') {
        try { await api.runDiscard(id, ask !== null); } catch (e) {
          // 화면이 모르는 사이 안 합친 것이 생겼다. 물어보고 다시
          if (!(e instanceof ApiError) || e.reason !== 'unmerged') throw e;
          if (!window.confirm(discardAsk(run, true)!)) { await cb.current.onStale(id, false); return; }
          await api.runDiscard(id, true);
        }
        cb.current.onGone(id);
      } else {
        const r = what === 'stop' ? await api.runStop(id) : what === 'merge' ? await api.runMerge(id) : what === 'undo' ? await api.runUndo(id)
          : what === 'byHand' ? await api.runByHand(id) : what === 'open' ? await api.runOpen(id) : await api.runReply(id, run.ask!.requestId, what);
        cb.current.onRun(run, r.run);
      }
    } catch (e: any) {
      // 다른 창에서 먼저 했다. 사실을 보인 다음에 이유를 말한다
      if (e instanceof ApiError && (e.status === 404 || e.status === 409)) await cb.current.onStale(id, e.status === 404);
      setErrs((m) => ({ ...m, [id]: { text: e?.message || String(e), state: run.state } }));
    } finally { doing.current.delete(id); setBusy(drop); }
  }, []);
  return { busy, errs, act };
}

const clockText = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// 1초마다 이 글자만 다시 그린다
function Clock({ from }: { from: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <> · {clockText(now - from)}</>;
}

// 펼칠 때만 그린다(긴 글이 많아도 닫혀 있으면 공짜)
function Fold({ label, testid, children }: { label: string; testid: string; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="r-fold" data-testid={testid} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{label}</summary>
      {open && children()}
    </details>
  );
}
const Text = ({ label, text }: { label: string; text: string }) => <Clip tag="div" className="r-text" label={label}><Markdown text={text} /></Clip>;

function Files({ run }: { run: RunInfo }) {
  const [all, setAll] = useState(false);
  const files = run.changes!.files, more = files.length - FILES_OPEN;
  return (
    <>
      <ul className="r-files" aria-label="바뀐 파일">
        {(all ? files : files.slice(0, FILES_OPEN)).map((f, i) => (
          <li key={i}><span className="mono">{f.from ? `${f.from} → ` : ''}{f.path}</span><span className={`r-op ${f.op}`}>{opText(f)}</span></li>
        ))}
      </ul>
      {more > 0 && <button type="button" className="btn ghost small r-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? '접기' : `파일 ${more}개 더 보기`}</button>}
    </>
  );
}

// 합쳐도 안 들어오는, 복사본에만 남은 파일. 이름은 앞 20개만 온다
function Left({ run, text }: { run: RunInfo; text: string }) {
  const [all, setAll] = useState(false);
  const files = run.changes!.left?.files ?? [], more = files.length - FILES_OPEN, rest = run.changes!.leftover - files.length;
  return (
    <div className="r-left" data-testid="run-left">
      <p className="hint">{text}</p>
      {files.length > 0 && <ul className="r-files" aria-label="복사본에만 있는 파일">{(all ? files : files.slice(0, FILES_OPEN)).map((f) => <li key={f}><span className="mono">{f}</span></li>)}</ul>}
      {(all || more <= 0) && files.length > 0 && rest > 0 && <p className="hint">그 밖에 {rest}개</p>}
      {more > 0 && <button type="button" className="btn ghost small r-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? '접기' : `파일 ${more}개 더 보기`}</button>}
    </div>
  );
}
// 말 속의 `단추 이름`을 굵게
const Words = ({ text }: { text: string }) => <>{text.split('`').map((t, i) => (i % 2 ? <b key={i}>{t}</b> : t))}</>;

// Plenum 이 묻는 카드: 합칠까 · 복사본을 못 만드니 바로 쓰게 할까
function AskCard({ run, ask, busy, act }: { run: RunInfo; ask: RunAsk; busy: boolean; act: RunActs['act'] }) {
  const [full, setFull] = useState<{ of: string; changes: Change[]; more: number } | null>(null);
  const [state, setState] = useState<{ loading: boolean; err: string | null }>({ loading: false, err: null });
  const { changes, more } = full?.of === ask.requestId ? full : ask;
  const loadAll = async () => {
    setState({ loading: true, err: null });
    try { setFull({ of: ask.requestId, ...await api.runChanges(run.id) }); setState({ loading: false, err: null }); } catch (e: any) { setState({ loading: false, err: e.message }); }
  };
  const merge = ask.kind === 'merge';
  return (
    <div role="group" aria-label={merge ? '합치기 확인' : '바로 쓰기 확인'} className="c-card" data-open="" data-testid="run-ask" data-kind={ask.kind}>
      <span className="c-title">{merge ? '네 폴더에 합칠까?' : '이 폴더에 바로 쓰게 할까?'}</span>
      {merge ? changes.length > 0 && <ChangesView changes={changes} />
        : <Line level="warn">복사본을 만들 수 없다(git이 없음). 바로 쓰게 하면 이 AI가 묻지 않고 네 파일을 고친다</Line>}
      {merge && more > 0 && (
        <div className="c-line warn"><Mark kind="warn" /><span>파일 {more}개는 여기에 다 못 보였다</span>{!full && <button type="button" className="btn small" disabled={state.loading} onClick={loadAll}>{state.loading ? '불러오는 중…' : '마저 보기'}</button>}</div>
      )}
      {state.err && <Line level="error">{state.err}</Line>}
      <div className="c-acts">
        <button type="button" className="btn primary" disabled={busy} onClick={() => void act(run, 'allow')}>{merge ? '합치기' : '바로 쓰게 하기'}</button>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => void act(run, 'deny')}>{merge ? '합치지 않기' : '하지 않기'}</button>
      </div>
    </div>
  );
}

// AI 가 묻는 카드. 답한 뒤 새 소식이 올 때까지 같은 카드에 또 답하지 못하게 한다
function AiCard({ run, name, projectPath }: { run: RunInfo; name: string; projectPath: string }) {
  const [sent, setSent] = useState<string | null>(null);
  const card = run.card!, { chatId } = run;
  const reply = useCallback(async (r: CardReply) => {
    if (!chatId) throw new Error('이미 끝난 일이라 답할 수 없다');
    await api.respond(chatId, r);
    setSent(r.requestId);
  }, [chatId]);
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (sent && document.activeElement === document.body) said.current?.focus({ preventScroll: true }); }, [sent]);   // 누른 단추가 사라졌다
  if (sent === card.requestId) return <p ref={said} tabIndex={-1} className="hint r-sent" role="status">답을 보냈다</p>;
  const codex = run.provider !== 'claude';
  if (card.kind === 'question') return <QuestionCard key={card.requestId} card={card} resolved={null} onReply={reply} canDecline={codex} />;
  if (card.kind === 'unknown') return <UnknownCard card={card} onTerminal={null} ai={name} />;
  return <PermissionCard key={card.requestId} card={card} resolved={null} cwd={projectPath} copy={run.permission === 'copy'} onReply={reply} ai={codex ? name : undefined} denyNote={run.provider === 'codex' ? '거부하면 이 일은 멈춘다' : undefined} />;
}

interface RowProps { run: RunInfo; name: string; projectPath: string; busy: RunAct | undefined; err: string | undefined; off: boolean; act: RunActs['act'] }
const Row = memo(function Row({ run, name, projectPath, busy, err, off, act }: RowProps) {
  const li = useRef<HTMLLIElement>(null);
  const used = useRef(false);     // 이 일의 단추를 눌렀다: 그 단추가 사라지면 초점을 이 일에 둔다(키보드로 이어서 쓰게)
  useEffect(() => { if (used.current && !busy && document.activeElement === document.body) { used.current = false; li.current?.focus({ preventScroll: true }); } });
  const active = isActive(run), st = stateText(run), line = lineOf(run), merge = mergeText(run), clash = problemOf(run), left = leftText(run), can = canDo(run);
  const unknown = off && active;  // 서버가 꺼져 지금 상태를 모른다
  const inCard = run.ask?.kind === 'merge' && !run.ask.more;   // 카드가 파일을 다 보인다
  const files = run.changes?.files.length ?? 0;
  const btn = (what: RunAct, label: string, doing: string, cls = '') => <button type="button" className={`btn small ${cls}`} disabled={!!busy} onClick={() => void act(run, what)}>{busy === what ? doing : label}</button>;
  return (
    <li ref={li} tabIndex={-1} className="r-run" data-testid="run" data-run={run.id} data-state={run.state} data-ask={askId(run) ?? undefined} onClickCapture={(e) => { if ((e.target as Element).closest('button')) used.current = true; }}>
      <div className="r-head">
        <AiMark ai={run.provider} name={run.worker} />
        <h3 title={run.title}>{run.title}</h3>
        <span className={`r-state t-${st.tone}`} data-testid="run-state">{!unknown && <>{st.text}{active && <Clock from={run.startedAt} />}</>}</span>
      </div>
      <div className="r-body">
        {line && <p className={`r-line${run.state === 'failed' ? ' bad' : ''}`} data-testid="run-line">{line}</p>}
        {run.notes.map((n, i) => <p key={i} className="hint">{n}</p>)}
      </div>
      <fieldset className="r-set" disabled={off}>
        {run.card && <AiCard run={run} name={name} projectPath={projectPath} />}
        {run.ask && <AskCard run={run} ask={run.ask} busy={!!busy} act={act} />}
      </fieldset>
      <div className="r-body">
        {!active && run.changes && (
          <div className="r-changes">
            {files > 0 && !inCard && <Files run={run} />}
            {merge && !run.ask && <p className={`r-merge ${run.changes.merge ?? ''}`} data-testid="run-merge"><b>{merge.text}</b>{merge.hint && ` · ${merge.hint}`}</p>}
            {clash && (
              <div className="c-line warn" role="alert" data-testid="run-conflict"><Mark kind="warn" />
                <div>{clash.why}{clash.files.length ? <ul className="r-clash">{clash.files.map((f, i) => <li key={i} className="mono">{f}</li>)}</ul> : '. '}<Words text={clash.todo} /></div>
              </div>
            )}
            {left && <Left run={run} text={left} />}
          </div>
        )}
        {Object.values(can).some(Boolean) && (
          <fieldset className="r-set r-acts" disabled={off}>
            {can.stop && btn('stop', '중단', '멈추는 중…')}
            {can.merge && btn('merge', run.changes?.merge === 'undone' ? '다시 합치기' : '합치기', '준비하는 중…')}
            {can.byHand && btn('byHand', '다 맞췄다', '적는 중…')}
            {can.undo && btn('undo', '되돌리기', '되돌리는 중…')}
            {can.open && btn('open', '폴더 열기', '여는 중…')}
            {can.discard && btn('discard', '지우기', '지우는 중…', 'ghost')}
          </fieldset>
        )}
        {err && <Line level="error" testid="run-error">{err}</Line>}
        {run.message && !active && <Fold label={`${run.worker}의 마지막 말`} testid="run-message">{() => <Text label="마지막 말" text={run.message!} />}</Fold>}
        <Fold label="맡긴 내용" testid="run-task">{() => <><p className="hint">{run.worker}{run.model ? ` · ${run.model}` : ''}</p><Text label="맡긴 내용" text={run.task} /></>}</Fold>
      </div>
    </li>
  );
});

// wide: 대화 옆 칸, 아니면 겹쳐 열린 창
export const RunsPanel = memo(function RunsPanel({ runs, ais, projectPath, acts, off, wide, asks, onClose }: { runs: RunInfo[]; ais: Ais; projectPath: string; acts: RunActs; off: boolean; wide: boolean; asks: string; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const active = runs.filter(isActive);
  // 새로 답할 것이 생기면 그 일이 보이게(이 칸에 무엇을 적는 중이면 그대로 둔다)
  useLayoutEffect(() => {
    const el = box.current, li = asks ? el?.querySelector<HTMLElement>('[data-ask]') : null;
    if (!el || !li || el.contains(document.activeElement)) return;
    const a = li.getBoundingClientRect(), b = el.getBoundingClientRect();
    if (a.top < b.top || a.bottom > b.bottom) el.scrollTop += a.top - b.top;
  }, [asks]);
  // 겹쳐 열면 초점이 안으로 들어온다
  useEffect(() => { if (!wide) head.current?.focus({ preventScroll: true }); }, [wide]);
  // 지워서 초점을 잃으면 머리로
  const count = useRef(runs.length);
  useEffect(() => { if (runs.length < count.current && document.activeElement === document.body) head.current?.focus({ preventScroll: true }); count.current = runs.length; }, [runs.length]);
  const stoppable = active.filter((r) => !acts.busy[r.id]);
  return (
    <aside id="runs" className={`r-panel${wide ? '' : ' over'}`} aria-labelledby="runs-title" data-testid="runs" {...(wide ? {} : { role: 'dialog', 'aria-modal': true })}>
      <div className="r-top">
        <h2 id="runs-title" ref={head} tabIndex={-1}>맡긴 일</h2>
        {active.length > 1 && <button type="button" className="btn ghost small" disabled={off || !stoppable.length} onClick={() => { for (const r of stoppable) void acts.act(r, 'stop'); }}>모두 중단</button>}
        <button type="button" className="icon-btn" aria-label="맡긴 일 닫기" onClick={onClose}><Close /></button>
      </div>
      <div ref={box} className="r-scroll">
        <ul className="r-list">
          {runs.map((r) => <Row key={r.id} run={r} name={ais.of(r.provider).name} projectPath={projectPath} busy={acts.busy[r.id]} err={acts.errs[r.id]?.state === r.state ? acts.errs[r.id].text : undefined} off={off} act={acts.act} />)}
        </ul>
      </div>
    </aside>
  );
});

// 좁은 화면: 입력창 위 한 줄
export function RunsLine({ runs, off, open, onOpen, btn }: { runs: RunInfo[]; off: boolean; open: boolean; onOpen(): void; btn: Ref<HTMLButtonElement> }) {
  const text = summary(runs, off), ask = text.split(' · ').findIndex((t) => t.startsWith('확인 필요'));
  return (
    <button ref={btn} type="button" className="r-bar" data-testid="runs-line" aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
      <span>{text.split(' · ').map((t, i) => <span key={i}>{i > 0 && ' · '}<span className={i === ask ? 's-ask' : undefined}>{t}</span></span>)}</span>
      <span className="r-bar-go">보기</span>
    </button>
  );
}

// 겹쳐 연 동안 뒤쪽을 못 누르게 하고, 닫으면 연 단추로 초점을 돌려준다
export function useOverlay(open: boolean, main: RefObject<HTMLElement>, opener: RefObject<HTMLElement>, close: () => void) {
  const closeNow = useRef(close);
  closeNow.current = close;
  useEffect(() => {
    if (!open) return;
    const back = [main.current, document.getElementById('side')].filter((e): e is HTMLElement => !!e);
    for (const e of back) e.inert = true;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.isComposing) closeNow.current(); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      for (const e of back) e.inert = false;
      (opener.current ?? document.getElementById('composer'))?.focus();
    };
  }, [open, main, opener]);
}
