import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Card, CardReply, Question, SessionRule } from './api';
import { hasHidden, safeParts } from './safetext';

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
          <div className="c-qa">
            <span>{qs.map((q) => q.question).join(' / ')}</span>
            <span className="c-result" data-testid="card-result">{cancelled ? '답하기 전에 턴이 끝났다' : `→ ${resolved.detail ?? ''}`}</span>
          </div>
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
                <button key={k} type="button" className="c-pick" data-rec={o.recommended ? '' : undefined} disabled={busy} aria-pressed={instant ? undefined : on}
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
// 규칙: 카드가 보여 준 입력 칸을 세고(shown), 남은 칸은 도구가 무엇이든 "그 밖의 입력"에 모두 보인다.
// 명령으로 보는 것은 이 컴퓨터에서 도는 도구만. command 칸이 있는 MCP 도구는 어디서 도는지 모른다
const COMMANDS = ['Bash', 'PowerShell'];
const commandOf = (tool: string, input: unknown): string | null => (COMMANDS.includes(tool) && isObj(input) && typeof input.command === 'string' ? input.command : null);
const FILE_KEY = new Map([['Edit', 'file_path'], ['MultiEdit', 'file_path'], ['Write', 'file_path'], ['Read', 'file_path'], ['NotebookEdit', 'notebook_path']]);
// 파일 도구가 만지는 경로. 다른 도구는 입력을 통째로 보인다
function fileOf(tool: string, input: unknown): string | null {
  const key = FILE_KEY.get(tool);
  const p = key && isObj(input) ? input[key] : null;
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
  if (commandOf(tool, input) !== null) return '이 명령을 실행할까?';
  if (!FILE_KEY.has(tool)) return `${tool} 도구를 쓸까?`;
  const file = fileOf(tool, input);
  const base = file ? baseName(file) : '파일';
  if (tool === 'NotebookEdit' && isObj(input)) {
    if (input.edit_mode === 'delete') return `${base}에서 셀을 지울까?`;
    if (input.edit_mode === 'insert') return `${base}에 셀을 새로 넣을까?`;
    if (input.edit_mode === 'replace') return `${base}의 셀을 바꿀까?`;
  }
  if (tool === 'Write') return `${eul(base)} 쓸까?`;
  if (tool === 'Read') return file ? `${eul(base)} 읽을까?` : `${tool} 도구를 쓸까?`;
  return `${eul(base)} 고칠까?`;
}
const MAX_BODY = 20000;
const cut = (s: string) => (s.length > MAX_BODY ? `${s.slice(0, MAX_BODY)}\n… ${s.length - MAX_BODY}자 더 있다` : s);
// 값 한 개의 글. 글자면 그대로(비면 ""), 아니면 JSON
const valueText = (v: unknown): string => (typeof v === 'string' && v !== '' ? v : JSON.stringify(v, null, 2) ?? '');

interface Hunk { head: string | null; old: string; new: string }
interface View {
  title: string;
  body: string;                     // 명령·경로·입력 전체
  cell: string | null;              // 노트북 셀 한 줄
  source: string | null;            // 노트북 셀에 넣을 내용
  desc: string | null;
  notes: string[];                  // 알고 허용해야 하는 것(경고 줄)
  others: { name: string; value: string }[];
  hunks: Hunk[];
  local: boolean;                   // 이 컴퓨터의 작업 폴더에서 도는 도구
}
const isEdit = (e: unknown): e is Record<string, any> => isObj(e) && typeof e.old_string === 'string' && typeof e.new_string === 'string'
  && (e.replace_all === undefined || typeof e.replace_all === 'boolean') && Object.keys(e).every((k) => ['old_string', 'new_string', 'replace_all'].includes(k));

function viewOf(card: PermCard): View {
  const { toolName: tool, input } = card;
  const command = commandOf(tool, input), file = fileOf(tool, input);
  const v: View = { title: permTitle(tool, input), body: '', cell: null, source: null, desc: card.description || null, notes: [], others: [], hunks: [], local: COMMANDS.includes(tool) || FILE_KEY.has(tool) };
  if (!isObj(input) || (command === null && file === null)) {
    // 모르는 도구·모양: 입력 전체
    v.body = JSON.stringify(input ?? null, null, 2) ?? '';
    if (card.diff) v.hunks = [{ head: card.diff.path, old: card.diff.old, new: card.diff.new }];
    return v;
  }
  const shown = new Set<string>();
  const text = (k: string): string | null => { if (typeof input[k] !== 'string') return null; shown.add(k); return input[k]; };
  // 켜졌으면 경고, 꺼졌으면(false) 기본값이라 말하지 않는다. 참·거짓이 아니면 그 밖의 입력에 그대로
  const flag = (k: string, note: string) => { if (typeof input[k] !== 'boolean') return; shown.add(k); if (input[k]) v.notes.push(note); };
  if (command !== null) {
    v.body = command;
    shown.add('command');
    if (!v.desc && typeof input.description === 'string') v.desc = input.description;
    if (input.description === v.desc || input.description === command) shown.add('description');
    if (card.outside) v.notes.push('프로젝트 폴더 밖에서 실행한다. 아래 작업 폴더를 확인한다');
    flag('dangerouslyDisableSandbox', '보호 구역(샌드박스) 밖에서 실행한다');
    flag('run_in_background', '뒤에서 계속 돈다');
  } else {
    v.body = file!;
    shown.add(FILE_KEY.get(tool)!);
  }
  if (tool === 'Edit') {
    const o = text('old_string'), n = text('new_string');
    if (o !== null || n !== null) v.hunks = [{ head: null, old: o ?? '', new: n ?? '' }];
    flag('replace_all', '파일에서 같은 글자를 모두 바꾼다');
  } else if (tool === 'Write') {
    const n = text('content');
    if (n !== null) v.hunks = [{ head: null, old: '', new: n }];
  } else if (tool === 'MultiEdit' && Array.isArray(input.edits)) {
    input.edits.forEach((e: unknown, i: number) => { if (isObj(e) && e.replace_all === true) v.notes.push(`${i + 1}번째 수정: 파일에서 같은 글자를 모두 바꾼다`); });
    // 하나라도 모르는 모양이면 edits 를 통째로 "그 밖의 입력"에 보인다
    if (input.edits.length && input.edits.every(isEdit)) {
      shown.add('edits');
      v.hunks = input.edits.map((e: Record<string, any>, i: number) => ({ head: `${i + 1}번째 수정${e.replace_all ? ' · 모두 바꿈' : ''}`, old: e.old_string, new: e.new_string }));
    }
  } else if (tool === 'NotebookEdit') {
    const mode = text('edit_mode'), id = text('cell_id'), type = text('cell_type');
    if (type === '') shown.delete('cell_type');
    v.cell = [`셀 ID ${id || '없음'}`, ...(type ? [`종류 ${type}`] : [])].join(' · ');
    if (mode === 'replace') v.cell += ' · 원래 내용은 요청에 없다';
    else if (mode === null && input.edit_mode === undefined) v.cell += ' · edit_mode가 요청에 없다(Claude Code 기본은 셀 바꾸기). 원래 내용은 요청에 없다';
    else if (mode !== null && mode !== 'insert' && mode !== 'delete') v.notes.push(`모르는 편집 방식이다 — edit_mode: ${valueText(mode)}`);
    if (mode === 'delete') { if (input.new_source === '') shown.add('new_source'); } // 지울 때는 안 쓰는 칸. 글이 있으면 "그 밖의 입력"으로
    else v.source = text('new_source');
  }
  // 줄바꿈 문자는 화면에 안 보인다. 바뀌면 말한다(셸 스크립트는 \r\n 이면 안 돈다)
  if (v.hunks.some((h) => h.old.includes('\n') && h.new.includes('\n') && h.old.includes('\r\n') !== h.new.includes('\r\n'))) v.notes.push('줄바꿈 문자(CRLF·LF)도 바뀐다. 아래 글에서는 안 보인다');
  if (v.desc !== null && [v.body, baseName(v.body)].includes(v.desc.trim())) v.desc = null; // 이미 보이는 글
  v.others = Object.keys(input).filter((k) => !shown.has(k)).map((name) => ({ name, value: valueText(input[name]) }));
  return v;
}

// ── 이 세션 동안 허용 ──
// 드라이버가 실제로 하는 일: sessionRules 를 그대로 addRules(session)로 보내고, remembers 면 같은 요청을 기억해 대신 허용한다
const RULE_KIND = new Map([['Write', '쓰기'], ['Edit', '쓰기'], ['Read', '읽기'], ['Bash', '명령'], ['PowerShell', '명령']]);
export function ruleText(r: SessionRule): string {
  const kind = RULE_KIND.get(r.toolName);
  if (!r.ruleContent) return `${kind ? `${kind}  ` : ''}${r.toolName} 전부`;
  return `${kind ?? r.toolName}  ${r.ruleContent}`;
}
type PermCard = Extract<Card, { kind: 'permission' }>;
export function sessionScope(card: PermCard): { button: string; list: string[]; star: boolean } {
  const rules = card.sessionRules;
  const [r] = rules;
  const command = commandOf(card.toolName, card.input);
  // 규칙이 없는데 세션 허용이 있으면 드라이버가 기억하는 것뿐이다
  if (!rules.length) return { button: '이 세션 동안 같은 명령 허용', list: [], star: false };
  if (rules.length === 1 && command && r.toolName === card.toolName && r.ruleContent === command && !command.includes('*')) return { button: '이 세션 동안 이 명령 허용', list: [], star: false };
  return {
    button: '이 세션 동안 허용',
    list: [...rules.map(ruleText), ...(card.remembers ? ['명령  위와 같은 명령(Plenum이 대신 허용)'] : [])],
    star: rules.some((x) => x.ruleContent?.includes('*')),
  };
}
const RULE_CUT = 80;
export function resolvedText(r: Resolved, card?: PermCard): string {
  switch (r.outcome) {
    case 'allow': return '허용';
    case 'allow-session': {
      if (card?.sessionRules.length && !sessionScope(card).list.length) return '허용 · 이 세션 동안 같은 명령은 다시 묻지 않음'; // 규칙이 곧 이 명령
      // 긴 규칙은 줄이고, 펼친 칸에 전부 보인다
      const rules = (card?.sessionRules ?? []).map(ruleText).map((t) => (t.length > RULE_CUT ? `${t.slice(0, RULE_CUT)}…` : t)).join(', ');
      return ['허용', ...(card?.remembers ? ['이 세션 동안 같은 명령은 Plenum이 대신 허용'] : []), ...(rules || !card?.remembers ? [`이 세션 동안 다시 묻지 않음${rules ? `: ${rules}` : ''}`] : [])].join(' · ');
    }
    case 'deny': return r.detail ? `거부함 · "${r.detail}"를 Claude에게 전달` : '거부함';
    case 'answered': return `→ ${r.detail ?? ''}`;
    case 'cancelled': return '답하기 전에 턴이 끝났다';
  }
}

// 안 보이는 문자를 표시로 바꿔 그린다
export function Safe({ text }: { text: string }) {
  return <>{safeParts(text).map((p, i) => (p.mark ? <span key={i} className="c-hid">{p.v}</span> : p.v))}</>;
}
export const CARD_GREW = 'c-grew';
// 높이를 제한한 칸. 글자 수로 짐작하지 않고 실제로 넘치는지 잰다(창 폭이 바뀌거나 접힌 것을 펼치면 ResizeObserver 가 다시 부른다)
function Clip({ tag = 'code', className = 'cmd', label, children }: { tag?: 'code' | 'div'; className?: string; label: string; children: ReactNode }) {
  const Tag = tag as 'div';
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [end, setEnd] = useState(false);
  const [all, setAll] = useState(false);
  const measure = () => {
    const el = ref.current;
    if (!el) return;
    setOver(el.scrollHeight > el.clientHeight + 1); // 1px 은 반올림 오차
    setEnd(el.scrollTop + el.clientHeight >= el.scrollHeight - 2);
  };
  useEffect(measure);
  // 안내 줄이 붙어 카드가 길어졌다고 알린다. 대화 칸이 카드까지 다시 내려간다(Chat.tsx)
  useLayoutEffect(() => { if (over) ref.current!.dispatchEvent(new Event(CARD_GREW, { bubbles: true })); }, [over]);
  useEffect(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(ref.current!);
    return () => ro.disconnect();
  }, []);
  const clipped = over && !all;
  return (
    <div className="c-sec">
      <div className="c-clip" data-all={all ? '' : undefined} data-more={clipped && !end ? '' : undefined}>
        <Tag ref={ref} className={className} tabIndex={clipped ? 0 : all ? -1 : undefined} role={clipped ? 'group' : undefined} aria-label={clipped ? label : undefined} onScroll={measure}>{children}</Tag>
      </div>
      {clipped && (
        <div className="c-more">
          {!end && <span className="hint">아래에 더 있다</span>}
          <button type="button" className="btn ghost small" onClick={() => { setAll(true); ref.current?.focus({ preventScroll: true }); }}>전부 펼치기</button>
        </div>
      )}
    </div>
  );
}

// 바뀌는 줄. 끝의 줄바꿈은 줄로 세지 않는다
const lineCount = (s: string) => (s === '' ? 0 : s.split(/\r?\n/).length - (s.endsWith('\n') ? 1 : 0));
const OPEN_LINES = 20;
function Diff({ hunks }: { hunks: Hunk[] }) {
  const rows = (s: string, sign: '-' | '+') => (s === '' ? null : s.split(/\r?\n/).map((l, i) => <div key={`${sign}${i}`} className={sign === '-' ? 'del' : 'add'}>{sign} <Safe text={l} /></div>));
  return (
    <Clip tag="div" className="diff" label="바뀌는 내용">
      {hunks.map((h, i) => [
        h.head !== null && <div key={`h${i}`} className="dfile"><Safe text={h.head} /></div>,
        rows(h.old, '-'), rows(h.new, '+'),
        h.old === '' && h.new === '' && <div key={`e${i}`} className="dfile">내용이 비어 있다</div>,
      ])}
    </Clip>
  );
}

// 무엇을 허용하는지 전부. 묻는 카드와 답한 카드(펼쳤을 때)가 같이 쓴다
function What({ v, done = false }: { v: View; done?: boolean }) {
  const plus = v.hunks.reduce((n, h) => n + lineCount(h.new), 0), minus = v.hunks.reduce((n, h) => n + lineCount(h.old), 0);
  const long = plus + minus > OPEN_LINES;
  const small = v.others.every((o) => !/[\r\n]/.test(o.value)) && v.others.reduce((n, o) => n + o.name.length + o.value.length, 0) <= 100;
  return (
    <>
      <Clip label="내용"><Safe text={v.local ? v.body : cut(v.body)} /></Clip>
      {v.cell !== null && <span className="c-desc"><Safe text={v.cell} /></span>}
      {v.source !== null && <div className="c-sec"><span className="c-desc">{v.source === '' ? '넣을 내용이 비어 있다' : '넣을 내용'}</span>{v.source !== '' && <Clip label="넣을 내용"><Safe text={v.source} /></Clip>}</div>}
      {v.desc && <span className="c-desc"><Safe text={v.desc} /></span>}
      {v.notes.map((n) => <p key={n} className="c-line warn"><Mark kind="warn" /><span><Safe text={n} /></span></p>)}
      {v.others.length > 0 && (small
        ? <span className="c-meta">그 밖의 입력 — {v.others.map((o, i) => <span key={o.name} className="raw">{i > 0 && ' · '}<Safe text={`${o.name}: ${o.value}`} /></span>)}</span>
        : (
          <div className="c-sec">
            <span className="c-desc">그 밖의 입력</span>
            <Clip tag="div" className="cmd mono" label="그 밖의 입력">{v.others.map((o) => <div key={o.name} className="c-field"><Safe text={cut(`${o.name}: ${o.value}`)} /></div>)}</Clip>
          </div>
        ))}
      {v.hunks.length > 0 && (done ? <Diff hunks={v.hunks} /> : (
        <details className="c-diff" open={!long}>
          <summary>{long ? `바뀌는 내용 보기 ${[plus && `+${plus}줄`, minus && `−${minus}줄`].filter(Boolean).join(' ')}` : '바뀌는 내용'}</summary>
          <Diff hunks={v.hunks} />
        </details>
      ))}
    </>
  );
}
function Scope({ list, star }: { list: string[]; star: boolean }) {
  return (
    <div className="c-sec">
      <span className="c-desc">이 세션 동안 허용되는 것</span>
      <Clip tag="div" className="cmd mono" label="이 세션 동안 허용되는 것">{list.map((t, i) => <div key={i} className="c-field"><Safe text={t} /></div>)}</Clip>
      {star && <span className="hint"><code>*</code> 자리에는 무엇이든 들어간다</span>}
    </div>
  );
}

// 명령은 앞에서 cd 한 폴더에서 돈다. 서버가 알려 준 실제 폴더를 쓰고, 모르면 모른다고 한다. 파일 도구는 전체 경로가 카드에 있다
function whereText(card: PermCard, project: string): string {
  if (!COMMANDS.includes(card.toolName)) return `${card.toolName} · 프로젝트 ${project}`;
  return card.cwd !== undefined ? `${card.toolName} · 작업 폴더 ${card.cwd}` : `${card.toolName} · 지금 작업 폴더는 모른다 · 프로젝트 ${project}`;
}
type PermProps = { card: PermCard; resolved: Resolved | null; cwd: string; onReply: Reply };
// 답한 카드는 바뀔 것이 없다. 글을 칠 때마다 긴 diff 를 다시 그리지 않는다
export const PermissionCard = memo(PermissionCardView, (a: PermProps, b: PermProps) => a.card === b.card && a.resolved === b.resolved && a.cwd === b.cwd && (a.resolved !== null || a.onReply === b.onReply));
function PermissionCardView({ card, resolved, cwd, onReply }: PermProps) {
  const { busy, err, send } = useSend(onReply);
  const [denyOpen, setDenyOpen] = useState(false);
  const [reason, setReason] = useState('');
  const v = viewOf(card);
  const canSession = card.sessionAllow ?? (card.remembers === true || card.sessionRules.length > 0);
  const scope = sessionScope(card);
  const meta = v.local ? whereText(card, cwd) : null;
  const hidden = [v.title, v.body, v.cell, v.source, v.desc, meta, ...v.notes, ...v.others.flatMap((o) => [o.name, o.value]), ...v.hunks.flatMap((h) => [h.head, h.old, h.new]), ...card.sessionRules.map(ruleText)]
    .some((t) => t !== null && hasHidden(t));
  const warn = hidden && <p className="c-line warn" data-testid="hidden-warn"><Mark kind="warn" /><span>눈에 안 보이거나 글 방향을 바꾸는 문자가 있다. 표시한 곳을 확인한다</span></p>;
  if (resolved) {
    // 답한 카드는 한 줄. 펼치면 무엇에 답했는지 그대로 있다
    const file = fileOf(card.toolName, card.input);
    const short = commandOf(card.toolName, card.input) ?? (file ? baseName(file) : card.toolName);
    const kind = resolved.outcome === 'deny' ? 'off' : resolved.outcome === 'cancelled' ? 'dash' : 'ok';
    return (
      <div role="group" aria-label="승인 요청" className="c-done" data-testid="permission-card">
        <details>
          <summary className="c-done-line">
            <Mark kind={kind} />
            <span className="mono raw c-done-what"><Safe text={short} /></span>
            <span className="c-result" data-testid="card-result"><Safe text={resolvedText(resolved, card)} /></span>
          </summary>
          <div className="c-done-body">
            {warn}
            <What v={v} done />
            {resolved.outcome === 'allow-session' && card.sessionRules.length > 0 && <Scope list={card.sessionRules.map(ruleText)} star={scope.star} />}
          </div>
        </details>
      </div>
    );
  }
  const deny = () => send({ requestId: card.requestId, action: 'deny', ...(reason.trim() ? { reason: reason.trim() } : {}) });
  return (
    <div role="group" aria-label="승인 요청" className="c-card" data-open="" data-testid="permission-card">
      <span className="c-title"><Safe text={v.title} /></span>
      {warn}
      <What v={v} />
      {canSession && scope.list.length > 0 && <Scope list={scope.list} star={scope.star} />}
      {meta && <span className="c-meta"><Safe text={meta} /></span>}
      <div className="c-acts">
        <button type="button" className="btn primary" disabled={busy} onClick={() => send({ requestId: card.requestId, action: 'allow' })}>허용</button>
        {canSession && <button type="button" className="btn" disabled={busy} onClick={() => send({ requestId: card.requestId, action: 'allow-session' })}>{scope.button}</button>}
        <button type="button" className="btn ghost" disabled={busy} aria-expanded={denyOpen} onClick={() => setDenyOpen((o) => !o)}>거부…</button>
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
