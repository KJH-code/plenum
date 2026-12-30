import { useState, type ReactNode } from 'react';
import type { Card, CardReply, Question } from './api';

// 카드 답 결과 (card-resolved). null 이면 아직 답하지 않음
export interface Resolved { outcome: 'allow' | 'allow-session' | 'deny' | 'answered' | 'cancelled'; detail?: string }
type Reply = (r: CardReply) => Promise<void>;

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

// ── 앞 기호 (색만으로 구분하지 않게) ───────────────────────────
const MARKS = {
  ok: <path d="M3 8.5 6.5 12 13 4.5" />,
  off: <path d="M4 4l8 8M12 4l-8 8" />,
  dash: <path d="M3.5 8h9" />,
  warn: <path d="M8 2 14.5 13.5h-13zM8 6.5v3M8 11.6v.1" />,
  error: <><circle cx="8" cy="8" r="6.2" /><path d="M8 4.8v3.7M8 11.1v.1" /></>,
};
export function Mark({ kind }: { kind: keyof typeof MARKS }) {
  return <svg className={`c-mark ${kind}`} width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{MARKS[kind]}</svg>;
}
// 오류·경고 한 줄
export function Line({ level, children, testid }: { level: 'warn' | 'error'; children: ReactNode; testid?: string }) {
  return <p className={`c-line ${level}`} role="alert" data-testid={testid}><Mark kind={level} /><span>{children}</span></p>;
}

// 보내는 중·오류 한 줄을 같이 다루는 답 보내기
function useSend(onReply: Reply) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const send = async (r: CardReply) => {
    setBusy(true); setErr(null);
    try { await onReply(r); } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  };
  return { busy, err, send };
}

// ── 질문 카드 ─────────────────────────────────────────
export function QuestionCard({ card, resolved, onReply }: { card: Extract<Card, { kind: 'question' }>; resolved: Resolved | null; onReply: Reply }) {
  const { busy, err, send } = useSend(onReply);
  const qs = card.questions;
  // 질문 하나·한 개 고르기면 누르는 즉시 보낸다. 아니면 고른 뒤 "보내기"
  const instant = qs.length === 1 && !qs[0].multiSelect;
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [other, setOther] = useState<Record<number, string>>({});
  const answerOf = (i: number): string => (other[i]?.trim() ? other[i].trim() : (picked[i] ?? []).join(', '));
  const allAnswered = qs.every((_, i) => answerOf(i) !== '');
  const submit = (answers: Record<string, string>) => send({ requestId: card.requestId, action: 'answer', answers });
  const submitAll = () => submit(Object.fromEntries(qs.map((q, i) => [q.question, answerOf(i)])));
  const toggle = (i: number, q: Question, label: string) => {
    setPicked((p) => {
      const cur = p[i] ?? [];
      const next = q.multiSelect ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label];
      return { ...p, [i]: next };
    });
  };
  if (resolved) {
    const cancelled = resolved.outcome === 'cancelled';
    return (
      <div role="group" aria-label="질문" className="c-done" data-testid="question-card">
        <div className="c-done-line">
          <Mark kind={cancelled ? 'dash' : 'ok'} />
          <span>{qs.map((q) => q.question).join(' / ')}</span>
          <span className="c-result" data-testid="card-result">{cancelled ? '답하기 전에 턴이 끝났다' : `→ ${resolved.detail ?? ''}`}</span>
        </div>
      </div>
    );
  }
  return (
    <div role="group" aria-label="질문" className="c-card" data-open="" data-testid="question-card">
      {qs.map((q, i) => (
        <div key={i} className="c-q">
          <div className="c-q-head">
            {q.header && <span className="c-tag">{q.header}</span>}
            <span className="c-title">{q.question}</span>
            {q.multiSelect && <span className="hint">여러 개 고를 수 있다</span>}
          </div>
          <div className="c-picks">
            {q.options.map((o, k) => {
              const on = !instant && (picked[i] ?? []).includes(o.label);
              return (
                <button key={k} type="button" className="c-pick" disabled={busy} aria-pressed={instant ? undefined : on}
                  onClick={() => (instant ? submit({ [q.question]: o.label }) : toggle(i, q, o.label))}>
                  <span className="c-pick-label">{o.label}{on && <Mark kind="ok" />}</span>
                  {o.description && <span className="c-pick-desc">{o.description}</span>}
                </button>
              );
            })}
          </div>
          <div className="row-wrap">
            <label htmlFor={`q-other-${card.requestId}-${i}`} className="sr-only">기타 — 직접 입력</label>
            <input id={`q-other-${card.requestId}-${i}`} className="input c-grow" type="text" placeholder="기타 — 직접 입력" disabled={busy}
              value={other[i] ?? ''} onChange={(e) => setOther((o) => ({ ...o, [i]: e.target.value }))}
              onKeyDown={(e) => { if (instant && e.key === 'Enter' && !e.nativeEvent.isComposing && other[i]?.trim()) submit({ [q.question]: other[i].trim() }); }} />
            {instant && <button type="button" className="btn" disabled={busy || !other[i]?.trim()} onClick={() => submit({ [q.question]: other[i].trim() })}>보내기</button>}
          </div>
        </div>
      ))}
      {!instant && <div className="row-end"><button type="button" className="btn primary" disabled={busy || !allAnswered} onClick={submitAll}>보내기</button></div>}
      {err && <Line level="error">{err}</Line>}
    </div>
  );
}

// ── 승인 카드 ─────────────────────────────────────────
// 명령 도구: 입력에 문자열 command 가 있는 도구(Bash·PowerShell 등)
const commandOf = (input: unknown): string | null => (isObj(input) && typeof input.command === 'string' ? input.command : null);
const EDITS = ['Edit', 'MultiEdit', 'NotebookEdit'];
const FILE_TOOLS = [...EDITS, 'Write', 'Read'];
// 파일 도구가 만지는 경로. 다른 도구는 경로만 보이면 나머지 입력이 가려지므로 입력을 통째로 보인다
function fileOf(tool: string, input: unknown): string | null {
  if (!FILE_TOOLS.includes(tool) || !isObj(input)) return null;
  const p = input.file_path ?? input.notebook_path;
  return typeof p === 'string' && p ? p : null;
}
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

// 목적격 조사: 받침이 있으면 "을". 글자·숫자는 읽는 소리로 (l 엘, m 엠, n 엔, r 알, 0 영, 1 일, 3 삼, 6 육, 7 칠, 8 팔)
export function eul(word: string): string {
  const c = word.slice(-1);
  const code = c.charCodeAt(0) - 0xac00;
  const closed = code >= 0 && code < 11172 ? code % 28 !== 0 : /[lmnr013678]/i.test(c);
  return `${word}${closed ? '을' : '를'}`;
}
export function permTitle(tool: string, input: unknown): string {
  if (commandOf(input) !== null) return '이 명령을 실행할까?';
  const file = fileOf(tool, input);
  const name = eul(file ? baseName(file) : '파일');
  if (EDITS.includes(tool)) return `${name} 고칠까?`;
  if (tool === 'Write') return `${name} 쓸까?`;
  if (file) return `${name} 읽을까?`;
  return `${tool} 도구를 쓸까?`;
}
const MAX_BODY = 20000;
function permBody(tool: string, input: unknown): string {
  const known = commandOf(input) ?? fileOf(tool, input);
  if (known !== null) return known;
  const s = JSON.stringify(input ?? null, null, 2) ?? '';
  return s.length > MAX_BODY ? `${s.slice(0, MAX_BODY)}\n… ${s.length - MAX_BODY}자 더 있다` : s;
}
// 명령·경로 말고도 알고 허용해야 하는 것
function permNotes(input: unknown): string[] {
  if (!isObj(input)) return [];
  return [
    ...(input.dangerouslyDisableSandbox === true ? ['보호 구역(샌드박스) 밖에서 실행한다'] : []),
    ...(input.run_in_background === true ? ['뒤에서 계속 돈다'] : []),
    ...(input.replace_all === true ? ['파일에서 같은 글자를 모두 바꾼다'] : []),
  ];
}
// remembers: 세션 허용을 Plenum 이 기억하는 카드(Bash·PowerShell). 아니면 Claude Code 규칙(addRules)에 맡긴 것
export function resolvedText(r: Resolved, remembers = false): string {
  switch (r.outcome) {
    case 'allow': return '허용';
    case 'allow-session': return remembers ? '허용 · 이 세션 동안 같은 명령은 Plenum이 대신 허용' : '허용 · 이 세션 동안 다시 묻지 않음';
    case 'deny': return r.detail ? `거부함 · "${r.detail}"를 Claude에게 전달` : '거부함';
    case 'answered': return `→ ${r.detail ?? ''}`;
    case 'cancelled': return '답하기 전에 턴이 끝났다';
  }
}

// 고정폭 칸. 길면 칸 안에서 스크롤하고, 가려진 줄이 있다는 것을 글로도 알린다
const LONG = 12;
function Body({ text }: { text: string }) {
  const lines = text.split('\n').length;
  const long = lines > LONG || text.length > 900;
  return (
    <>
      <code className="cmd" tabIndex={long ? 0 : undefined}>{text}</code>
      {long && <span className="hint">{lines > 1 ? `모두 ${lines}줄이다. ` : ''}칸 안에서 끝까지 내려 볼 수 있다</span>}
    </>
  );
}
function Diff({ diff, head = false }: { diff: { path: string; old: string; new: string }; head?: boolean }) {
  return (
    <div className="diff">
      {head && <div className="dfile">{diff.path}</div>}
      {diff.old !== '' && diff.old.split('\n').map((l, i) => <div key={`d${i}`} className="del">- {l}</div>)}
      {diff.new.split('\n').map((l, i) => <div key={`a${i}`} className="add">+ {l}</div>)}
    </div>
  );
}

export function PermissionCard({ card, resolved, cwd, onReply }: { card: Extract<Card, { kind: 'permission' }>; resolved: Resolved | null; cwd: string; onReply: Reply }) {
  const { busy, err, send } = useSend(onReply);
  const [denyOpen, setDenyOpen] = useState(false);
  const [reason, setReason] = useState('');
  const rules = card.sessionRules.map((r) => r.ruleContent ?? r.toolName).join(', ');
  const body = permBody(card.toolName, card.input);
  const longRules = rules.length > 40 || rules.includes('\n'); // 버튼에 다 못 넣는다
  if (resolved) {
    // 답한 카드는 한 줄. 펼치면 무엇에 답했는지 그대로 있다
    const file = fileOf(card.toolName, card.input);
    const short = commandOf(card.input) ?? (file ? baseName(file) : card.toolName);
    const kind = resolved.outcome === 'deny' ? 'off' : resolved.outcome === 'cancelled' ? 'dash' : 'ok';
    return (
      <div role="group" aria-label="승인 요청" className="c-done" data-testid="permission-card">
        <details>
          <summary className="c-done-line">
            <Mark kind={kind} />
            <span className="mono c-done-what">{short}</span>
            <span className="c-result" data-testid="card-result">{resolvedText(resolved, card.remembers === true)}</span>
          </summary>
          <div className="c-done-body">{card.diff ? <Diff diff={card.diff} head /> : <Body text={body} />}</div>
        </details>
      </div>
    );
  }
  // 설명 줄: 요청의 description, 없으면 명령 도구 입력의 description
  const inputDesc = commandOf(card.input) !== null && isObj(card.input) && typeof card.input.description === 'string' ? card.input.description : undefined;
  const description = card.description || inputDesc;
  const deny = () => send({ requestId: card.requestId, action: 'deny', ...(reason.trim() ? { reason: reason.trim() } : {}) });
  return (
    <div role="group" aria-label="승인 요청" className="c-card" data-open="" data-testid="permission-card">
      <span className="c-title">{permTitle(card.toolName, card.input)}</span>
      <Body text={body} />
      {description && <span className="c-desc">{description}</span>}
      {permNotes(card.input).map((n) => <p key={n} className="c-line warn"><Mark kind="warn" /><span>{n}</span></p>)}
      {card.diff && <details className="c-diff"><summary>바뀌는 내용 보기</summary><Diff diff={card.diff} /></details>}
      {longRules && rules !== body && <><span className="c-desc">이 세션 동안 허용할 수 있는 것</span><Body text={rules} /></>}
      <span className="c-meta">{card.toolName} · 작업 폴더 {cwd}</span>
      <div className="c-acts">
        <button type="button" className="btn primary" disabled={busy} onClick={() => send({ requestId: card.requestId, action: 'allow' })}>허용</button>
        {(card.sessionAllow ?? (card.remembers === true || card.sessionRules.length > 0)) && (
          <button type="button" className="btn" disabled={busy} onClick={() => send({ requestId: card.requestId, action: 'allow-session' })}>
            {longRules ? (rules === body ? '이 세션 동안 이 명령 허용' : '이 세션 동안 허용') : card.sessionRules.length > 0 ? <span>이 세션 동안 <code>{rules}</code> 허용</span> : '이 세션 동안 같은 명령 허용'}
          </button>
        )}
        <button type="button" className="btn ghost" disabled={busy} aria-expanded={denyOpen} onClick={() => setDenyOpen((v) => !v)}>거부…</button>
      </div>
      {denyOpen && (
        <div className="row-wrap">
          <label htmlFor={`deny-${card.requestId}`} className="sr-only">거부 이유</label>
          <input id={`deny-${card.requestId}`} className="input c-grow" type="text" autoFocus placeholder="이유 (비워도 됨) — 예: 테스트는 내가 돌릴게"
            value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) deny(); }} />
          <button type="button" className="btn danger" disabled={busy} onClick={deny}>거부 보내기</button>
        </div>
      )}
      {err && <Line level="error">{err}</Line>}
    </div>
  );
}

// ── 처리 못 하는 요청 ───────────────────────────────────
export function UnknownCard({ card, onTerminal }: { card: Extract<Card, { kind: 'unknown' }>; onTerminal: (() => void) | null }) {
  return (
    <div role="alert" className="c-card" data-open="" data-testid="unknown-card">
      <div className="c-line warn"><Mark kind="warn" /><span>채팅에서 다룰 수 없는 요청이 왔다 (Claude Code {card.version ?? '버전 모름'} · 처음 보는 형식). 같은 세션을 터미널에서 이어서 처리한다.</span></div>
      {onTerminal && <div className="c-acts"><button type="button" className="btn" onClick={onTerminal}>터미널로 열기</button></div>}
    </div>
  );
}
