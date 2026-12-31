import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Card, CardReply, Change, Question, SessionRule } from './api';
import { baseName, changeLine, changesDone, changeNotes, changesTitle, eul, nameIn, quietChange } from './changes';
import { diffRows, eolChanged, type DiffRow } from './linediff';
import { chunksOf, groupRows, LONG } from './longtext';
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
// canDecline: 답하지 않겠다고 할 수 있는 AI(ACP)만
export function QuestionCard({ card, resolved, onReply, canDecline = false }: { card: Extract<Card, { kind: 'question' }>; resolved: Resolved | null; onReply: Reply; canDecline?: boolean }) {
  const { busy, err, send } = useSend(onReply);
  const qs = card.questions;
  // 질문 하나·한 개 고르기면 누르는 즉시 보낸다. 아니면 고른 뒤 "보내기"
  const instant = qs.length === 1 && !qs[0].multiSelect;
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [other, setOther] = useState<Record<number, string>>({});
  const answerOf = (i: number): string => (other[i]?.trim() ? other[i].trim() : (picked[i] ?? []).join(', '));
  // 직접 쓰는 칸: 보기가 없으면 늘 있어야 답할 수 있다
  const free = (q: Question) => q.allowFreeText !== false || !q.options.length;
  const typeHere = (q: Question) => (q.options.length ? '기타 — 직접 입력' : '직접 입력');
  const optional = (q: Question) => q.required === false;
  const allAnswered = qs.every((q, i) => optional(q) || answerOf(i) !== '');
  const submit = (answers: Record<string, string>) => send({ requestId: card.requestId, action: 'answer', answers });
  const submitAll = () => submit(Object.fromEntries(qs.map((q, i) => [q.question, answerOf(i)]).filter(([, a]) => a !== '')));
  const toggle = (i: number, q: Question, label: string) => {
    setPicked((p) => {
      const cur = p[i] ?? [];
      const next = q.multiSelect ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : optional(q) && cur.includes(label) ? [] : [label];
      return { ...p, [i]: next };
    });
  };
  if (resolved) {
    const cancelled = resolved.outcome === 'cancelled', declined = resolved.outcome === 'deny';
    return (
      <div role="group" aria-label="질문" className="c-done" data-testid="question-card">
        <div className="c-done-line">
          <Mark kind={cancelled ? 'dash' : declined ? 'off' : 'ok'} />
          <div className="c-qa">
            <span>{qs.map((q) => q.question).join(' / ')}</span>
            <span className="c-result" data-testid="card-result">{cancelled ? '답하기 전에 턴이 끝났다' : declined ? '답하지 않음' : resolved.detail === '' ? '비워 두고 보냄' : `→ ${resolved.detail ?? ''}`}</span>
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
            {optional(q) && <span className="hint">{q.options.length ? '안 골라도 된다' : '비워도 된다'}</span>}
          </div>
          {q.options.length > 0 && <div className="c-picks">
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
          </div>}
          {free(q) && <div className="row-wrap">
            <label htmlFor={`q-other-${card.requestId}-${i}`} className="sr-only">{typeHere(q)}</label>
            <input id={`q-other-${card.requestId}-${i}`} className="input c-grow" type="text" placeholder={typeHere(q)} disabled={busy}
              value={other[i] ?? ''} onChange={(e) => setOther((o) => ({ ...o, [i]: e.target.value }))}
              onKeyDown={(e) => { if (instant && e.key === 'Enter' && !e.nativeEvent.isComposing && other[i]?.trim()) submit({ [q.question]: other[i].trim() }); }} />
            {instant && <button type="button" className="btn" disabled={busy || !(other[i]?.trim() || (optional(q) && !q.options.length))} onClick={submitAll}>보내기</button>}
          </div>}
        </div>
      ))}
      {(!instant || canDecline || (optional(qs[0]) && qs[0].options.length > 0)) && (
        <div className="row-end">
          {canDecline && <button type="button" className="btn ghost" disabled={busy} onClick={() => send({ requestId: card.requestId, action: 'deny' })}>답하지 않기</button>}
          {instant && optional(qs[0]) && qs[0].options.length > 0 && <button type="button" className="btn ghost" disabled={busy} onClick={() => submit({})}>안 고르고 보내기</button>}
          {!instant && <button type="button" className="btn primary" disabled={busy || !allAnswered} onClick={submitAll}>보내기</button>}
        </div>
      )}
      {err && <Line level="error">{err}</Line>}
    </div>
  );
}

// ── 승인 카드 ─────────────────────────────────────────
// 규칙: 카드가 보여 준 입력 칸을 세고(shown), 남은 칸은 도구가 무엇이든 "그 밖의 입력"에 모두 보인다.
// 명령으로 보는 것은 이 컴퓨터에서 도는 도구만. command 칸이 있는 MCP 도구는 어디서 도는지 모른다
// execute·exec_command 는 ACP(Codex 등)의 명령, edit 은 ACP 의 파일 고치기다
const ACP_COMMANDS = ['execute', 'exec_command'];
const COMMANDS = ['Bash', 'PowerShell', ...ACP_COMMANDS];
const commandOf = (tool: string, input: unknown): string | null => (COMMANDS.includes(tool) && isObj(input) && typeof input.command === 'string' ? input.command : null);
const FILE_KEY = new Map([['Edit', 'file_path'], ['MultiEdit', 'file_path'], ['Write', 'file_path'], ['Read', 'file_path'], ['NotebookEdit', 'notebook_path']]);
// 파일 도구가 만지는 경로. 다른 도구는 입력을 통째로 보인다
function fileOf(tool: string, input: unknown): string | null {
  const key = FILE_KEY.get(tool);
  const p = key && isObj(input) ? input[key] : null;
  return typeof p === 'string' && p ? p : null;
}

const isPaths = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((p) => typeof p === 'string');
// 바뀌는 파일(ACP). 서버가 무엇을 하는지까지 정해서 준다
const changesOf = (card: { changes?: Change[] }): Change[] | null => (card.changes?.length ? card.changes : null);
// 변경을 받지 못한 ACP 파일 고치기가 만지는 파일. 하나도 모르면 null(입력을 통째로 보인다)
function editFiles(tool: string, input: unknown): string[] | null {
  if (tool !== 'edit' || !isObj(input)) return null;
  const all = [...(typeof input.file_path === 'string' && input.file_path ? [input.file_path] : []), ...(isPaths(input.paths) ? input.paths : [])];
  return all.length ? [...new Set(all)] : null;
}
const unknownChanges = (files: string[]): Change[] => files.map((path) => ({ path, old: '', new: '', op: 'unknown' }));

export { eul };
// ACP 종류만 온 도구(입력은 카드에 통째로 있다)
const ACP_TITLE = new Map([['execute', '이 작업을 실행할까?'], ['edit', '파일을 바꿀까?'], ['delete', '파일을 지울까?'], ['move', '파일을 옮길까?'], ['read', '파일을 읽을까?'], ['search', '찾아볼까?'], ['fetch', '인터넷에서 가져올까?'], ['other', '이 작업을 해도 될까?']]);
export function permTitle(tool: string, input: unknown, changes?: Change[]): string {
  if (commandOf(tool, input) !== null) return '이 명령을 실행할까?';
  if (changes?.length) return changesTitle(changes);
  const files = editFiles(tool, input);
  if (files) return changesTitle(unknownChanges(files));
  if (ACP_TITLE.has(tool)) return ACP_TITLE.get(tool)!;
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
// 값 한 개의 글. 글자면 그대로(비면 ""), 아니면 JSON
const valueText = (v: unknown): string => (typeof v === 'string' && v !== '' ? v : JSON.stringify(v, null, 2) ?? '');

// say: 지움·더함 줄이 없을 때 하는 말
interface Hunk { head: string | null; old: string; new: string; rows: DiffRow[]; say: string | null }
const hunk = (head: string | null, before: string, after: string, say = before === '' && after === '' ? '내용이 비어 있다' : null): Hunk => ({ head, old: before, new: after, rows: diffRows(before, after), say });
interface View {
  title: string;
  body: string | null;              // 명령·경로·입력 전체. 파일 변경뿐이면 null
  files: string[];                  // 파일마다 하는 일(ACP)
  cell: string | null;              // 노트북 셀 한 줄
  source: string | null;            // 노트북 셀에 넣을 내용
  desc: string | null;
  notes: string[];                  // 알고 허용해야 하는 것(경고 줄)
  others: { name: string; value: string }[];
  folded: { name: string; value: string }[]; // 이미 보인 것과 같은 내용이라 접어 두는 칸
  hunks: Hunk[];
  local: boolean;                   // 이 컴퓨터의 작업 폴더에서 도는 도구
}
const NO_ALLOW = '한 번만 허용하는 선택지가 없어 Plenum 에서는 허용할 수 없다';   // 서버가 설명에 넣는 말과 같다(provider/acp.ts)
const isEdit = (e: unknown): e is Record<string, any> => isObj(e) && typeof e.old_string === 'string' && typeof e.new_string === 'string'
  && (e.replace_all === undefined || typeof e.replace_all === 'boolean') && Object.keys(e).every((k) => ['old_string', 'new_string', 'replace_all'].includes(k));

// 줄바꿈 문자는 화면에 안 보인다. 바뀌면 말한다(셸 스크립트는 \r\n 이면 안 돈다)
function eolNotes(hunks: Hunk[], changes: Change[] | null): string[] {
  const kinds = hunks.some((h) => eolChanged(h.rows)), end = hunks.some((h) => h.old !== '' && h.new !== '' && h.old.endsWith('\n') !== h.new.endsWith('\n'));
  const out = [...(kinds ? ['줄바꿈 문자(CRLF·LF)도 바뀐다. 아래 글에서는 안 보인다'] : []), ...(end ? ['마지막 줄 끝의 줄바꿈도 바뀐다. 아래 글에서는 안 보인다'] : [])];
  // 여러 파일이면 어느 파일인지
  return out.length && changes && changes.length > 1 ? [...new Set(changes.flatMap((c) => eolNotes([hunk(null, c.old, c.new)], null).map((t) => `${nameIn(changes, c.path)}: ${t}`)))] : out;
}

function viewOf(card: PermCard): View {
  const { toolName: tool, input } = card;
  const command = commandOf(tool, input), file = fileOf(tool, input), known = changesOf(card), paths = editFiles(tool, input);
  const changes = known ?? (paths && command === null ? unknownChanges(paths) : null), acp = ACP_COMMANDS.includes(tool) || changes !== null;
  const v: View = { title: permTitle(tool, input, card.changes), body: null, files: changes?.map(changeLine) ?? [], cell: null, source: null, desc: (card.canAllow === false ? card.description?.split('\n').filter((l) => l !== NO_ALLOW).join('\n') : card.description) || null, notes: [], others: [], folded: [], hunks: [], local: COMMANDS.includes(tool) || FILE_KEY.has(tool) || changes !== null };
  if (changes) {
    v.notes.push(...changeNotes(changes));
    // 파일이 하나면 머리 줄이 위 칸에 이미 있다. 받지 못한 변경은 그릴 것이 없다(경고 줄이 말한다)
    for (const c of changes) if (c.op !== 'unknown' || c.old !== c.new) v.hunks.push(hunk(changes.length > 1 ? changeLine(c) : null, c.old, c.new, quietChange(c)));
  }
  if (!isObj(input) && changes) {
    if (input !== undefined && input !== null) v.others.push({ name: '입력', value: valueText(input) });
    v.notes.push(...eolNotes(v.hunks, changes));
    return v;
  }
  if (!isObj(input) || (command === null && file === null && changes === null)) {
    // 모르는 도구·모양: 입력 전체
    v.body = JSON.stringify(input ?? null, null, 2) ?? '';
    if (card.diff) v.hunks = [hunk(card.diff.path, card.diff.old, card.diff.new)];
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
    if (!acp) {
      flag('dangerouslyDisableSandbox', '보호 구역(샌드박스) 밖에서 실행한다');
      flag('run_in_background', '뒤에서 계속 돈다');
    }
  } else if (!changes) {
    v.body = file!;
    shown.add(FILE_KEY.get(tool)!);
  }
  if (changes) {
    // 입력의 경로는 위 칸에 다 나왔을 때만 말한 것으로 친다
    const said = new Set(changes.flatMap((c) => [c.path, c.from]));
    if (said.has(input.file_path)) shown.add('file_path');
    if (isPaths(input.paths) && input.paths.every((p) => said.has(p))) shown.add('paths');
  }
  if (acp) {
    if (command !== null && typeof input.cwd === 'string' && input.cwd === card.cwd) shown.add('cwd');   // 아래 작업 폴더가 말한다(명령 카드에만 있다)
    const why = text('reason');
    if (why?.trim()) v.desc = [v.desc, `이유: ${why}`].filter(Boolean).join('\n'); else shown.delete('reason');
    if (command !== null && input.commandArgs !== undefined) { shown.add('commandArgs'); v.folded.push({ name: 'commandArgs', value: valueText(input.commandArgs) }); } // 명령을 이루는 인자 목록 그대로
  }
  if (changes) { /* 위에서 다 그렸다 */ } else if (tool === 'Edit') {
    const o = text('old_string'), n = text('new_string');
    if (o !== null || n !== null) v.hunks = [hunk(null, o ?? '', n ?? '')];
    flag('replace_all', '파일에서 같은 글자를 모두 바꾼다');
  } else if (tool === 'Write') {
    const n = text('content');
    if (n !== null) v.hunks = [hunk(null, '', n)];
  } else if (tool === 'MultiEdit' && Array.isArray(input.edits)) {
    input.edits.forEach((e: unknown, i: number) => { if (isObj(e) && e.replace_all === true) v.notes.push(`${i + 1}번째 수정: 파일에서 같은 글자를 모두 바꾼다`); });
    // 하나라도 모르는 모양이면 edits 를 통째로 "그 밖의 입력"에 보인다
    if (input.edits.length && input.edits.every(isEdit)) {
      shown.add('edits');
      v.hunks = input.edits.map((e: Record<string, any>, i: number) => hunk(`${i + 1}번째 수정${e.replace_all ? ' · 모두 바꿈' : ''}`, e.old_string, e.new_string));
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
  v.notes.push(...eolNotes(v.hunks, changes));
  if (v.desc !== null && [v.body, ...(changes?.length === 1 ? [changes[0].path] : [])].some((x) => x !== null && [x, baseName(x)].includes(v.desc!.trim()))) v.desc = null; // 이미 보이는 글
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
export function sessionScope(card: PermCard, ai?: string): { button: string; list: string[]; star: boolean } {
  const rules = card.sessionRules;
  const [r] = rules;
  const command = commandOf(card.toolName, card.input);
  // 규칙이 없는데 세션 허용이 있으면 Plenum 이 기억하는 것이다(같은 명령). Claude 가 아니면(ai) AI 가 준 세션 선택지일 수 있다(뜻은 카드 설명에 있다)
  if (!rules.length) return { button: !ai || card.remembers ? '이 세션 동안 같은 명령 허용' : '이 세션 동안 허용', list: [], star: false };
  if (rules.length === 1 && command && r.toolName === card.toolName && r.ruleContent === command && !command.includes('*')) return { button: '이 세션 동안 이 명령 허용', list: [], star: false };
  return {
    button: '이 세션 동안 허용',
    list: [...rules.map(ruleText), ...(card.remembers ? ['명령  위와 같은 명령(Plenum이 대신 허용)'] : [])],
    star: rules.some((x) => x.ruleContent?.includes('*')),
  };
}
const RULE_CUT = 80;
const SHORT = 300;
// ai: Claude 가 아닌 AI 의 이름. ACP 의 거부에는 이유 칸이 없어서 다음 글 앞에 붙여 보낸다
export function resolvedText(r: Resolved, card?: PermCard, ai?: string): string {
  switch (r.outcome) {
    case 'allow': return '허용';
    case 'allow-session': {
      if (card?.sessionRules.length && !sessionScope(card).list.length) return '허용 · 이 세션 동안 같은 명령은 다시 묻지 않음'; // 규칙이 곧 이 명령
      // 긴 규칙은 줄이고, 펼친 칸에 전부 보인다
      const rules = (card?.sessionRules ?? []).map(ruleText).map((t) => (t.length > RULE_CUT ? `${t.slice(0, RULE_CUT)}…` : t)).join(', ');
      return ['허용', ...(card?.remembers ? ['이 세션 동안 같은 명령은 Plenum이 대신 허용'] : []), ...(rules || !card?.remembers ? [`이 세션 동안 다시 묻지 않음${rules ? `: ${rules}` : ''}`] : [])].join(' · ');
    }
    case 'deny': return !r.detail ? '거부함' : ai ? `거부함 · "${r.detail}"를 다음 글과 함께 ${ai}에게 전달` : `거부함 · "${r.detail}"를 Claude에게 전달`;
    case 'answered': return `→ ${r.detail ?? ''}`;
    case 'cancelled': return '답하기 전에 턴이 끝났다';
  }
}

// 안 보이는 문자를 표시로 바꿔 그린다
export function Safe({ text }: { text: string }) {
  return <>{safeParts(text).map((p, i) => (p.mark ? <span key={i} className="c-hid">{p.v}</span> : p.v))}</>;
}
// 긴 글은 조각으로 나눠 그린다. 빠지는 글은 없다
const Long = memo(function Long({ text }: { text: string }) {
  if (text.length <= LONG) return <Safe text={text} />;
  const parts = chunksOf(text);
  return (
    <>
      {parts.some((p) => p.cut) && <span className="c-chunk hint">아주 긴 줄은 나눠 보인다. 나눈 곳은 줄바꿈이 아니다</span>}
      {parts.map((p, i) => <span key={i} className="c-chunk"><Safe text={p.text} /></span>)}
    </>
  );
});
export const CARD_GREW = 'c-grew';
// 높이를 제한한 칸. 글자 수로 짐작하지 않고 실제로 넘치는지 잰다(창 폭이 바뀌거나 접힌 것을 펼치면 ResizeObserver 가 다시 부른다)
export function Clip({ tag = 'code', className = 'cmd', label, children }: { tag?: 'code' | 'div'; className?: string; label: string; children: ReactNode }) {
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

const OPEN_LINES = 20;
const SIGN_CLASS = { '-': 'del', '+': 'add', ' ': 'same' };
// 줄이 아주 많으면 이어진 같은 종류를 한 덩어리로 그린다. 글과 순서는 같다
function Rows({ rows }: { rows: DiffRow[] }) {
  const groups = groupRows(rows);
  if (!groups) return <>{rows.map((r, j) => <div key={j} className={SIGN_CLASS[r.sign]}>{r.sign} <Long text={r.text} /></div>)}</>;
  return <>{groups.map((g, j) => <div key={j} className={`${SIGN_CLASS[g.sign]} c-chunk`}>{g.rows.map((r, k) => <span key={k}>{k > 0 && '\n'}{r.sign} <Long text={r.text} /></span>)}</div>)}</>;
}
function Diff({ hunks }: { hunks: Hunk[] }) {
  return (
    <Clip tag="div" className="diff" label="바뀌는 내용">
      {hunks.map((h, i) => [
        h.head !== null && <div key={`h${i}`} className="dfile"><Safe text={h.head} /></div>,
        <Rows key={`r${i}`} rows={h.rows} />,
        h.say !== null && <div key={`e${i}`} className={h.head === null ? 'dfile' : 'same'}>{h.say}</div>,
      ])}
    </Clip>
  );
}

// 무엇을 허용하는지 전부. 묻는 카드와 답한 카드(펼쳤을 때)가 같이 쓴다
const What = memo(function What({ v, done = false }: { v: View; done?: boolean }) {
  const rows = v.hunks.flatMap((h) => h.rows);
  const plus = rows.filter((r) => r.sign === '+').length, minus = rows.filter((r) => r.sign === '-').length;
  const long = rows.length > OPEN_LINES;
  const small = v.others.every((o) => !/[\r\n]/.test(o.value)) && v.others.reduce((n, o) => n + o.name.length + o.value.length, 0) <= 100;
  return (
    <>
      {v.body !== null && <Clip label="내용"><Long text={v.body} /></Clip>}
      {v.files.length > 0 && <Clip tag="div" className="cmd mono" label="바뀌는 파일">{v.files.map((t, i) => <div key={i} className="c-field"><Safe text={t} /></div>)}</Clip>}
      {v.cell !== null && <span className="c-desc"><Safe text={v.cell} /></span>}
      {v.source !== null && <div className="c-sec"><span className="c-desc">{v.source === '' ? '넣을 내용이 비어 있다' : '넣을 내용'}</span>{v.source !== '' && <Clip label="넣을 내용"><Long text={v.source} /></Clip>}</div>}
      {v.desc && <span className="c-desc"><Safe text={v.desc} /></span>}
      {v.notes.map((n) => <p key={n} className="c-line warn"><Mark kind="warn" /><span><Safe text={n} /></span></p>)}
      {v.others.length > 0 && (small
        ? <span className="c-meta">그 밖의 입력 — {v.others.map((o, i) => <span key={o.name} className="raw">{i > 0 && ' · '}<Safe text={`${o.name}: ${o.value}`} /></span>)}</span>
        : (
          <div className="c-sec">
            <span className="c-desc">그 밖의 입력</span>
            <Clip tag="div" className="cmd mono" label="그 밖의 입력">{v.others.map((o) => <div key={o.name} className="c-field"><Long text={`${o.name}: ${o.value}`} /></div>)}</Clip>
          </div>
        ))}
      {v.folded.map((o) => <details key={o.name} className="c-diff"><summary>그 밖의 입력: {o.name}</summary><Clip label={`그 밖의 입력: ${o.name}`}><Long text={o.value} /></Clip></details>)}
      {v.hunks.length > 0 && (done ? <Diff hunks={v.hunks} /> : (
        <details className="c-diff" open={!long}>
          <summary>{long ? `바뀌는 내용 보기 ${[plus && `+${plus}줄`, minus && `−${minus}줄`].filter(Boolean).join(' ')}` : '바뀌는 내용'}</summary>
          <Diff hunks={v.hunks} />
        </details>
      ))}
    </>
  );
});
const hiddenIn = (v: View, more: (string | null)[] = []): boolean => [v.title, v.body, ...v.files, v.cell, v.source, v.desc, ...v.notes, ...[...v.others, ...v.folded].flatMap((o) => [o.name, o.value]), ...v.hunks.flatMap((h) => [h.head, h.old, h.new]), ...more]
  .some((t) => t !== null && hasHidden(t));
const HiddenWarn = () => <p className="c-line warn" data-testid="hidden-warn"><Mark kind="warn" /><span>눈에 안 보이거나 글 방향을 바꾸는 문자가 있다. 표시한 곳을 확인한다</span></p>;
// 파일 변경만(맡긴 일의 합치기 카드). 승인 카드와 같은 모양이다
export const ChangesView = memo(function ChangesView({ changes }: { changes: Change[] }) {
  const v = useMemo(() => viewOf({ kind: 'permission', requestId: '', toolName: 'edit', input: undefined, sessionRules: [], changes }), [changes]);
  const hidden = useMemo(() => hiddenIn(v), [v]);
  return <>{hidden && <HiddenWarn />}<What v={v} /></>;
});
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
// 맡긴 일이 복사본에서 돌면 프로젝트 폴더가 아니다(copy)
function whereText(card: PermCard, project: string, copy?: boolean): string {
  const name = ACP_COMMANDS.includes(card.toolName) ? '명령' : card.toolName === 'edit' ? '파일 변경' : card.toolName;
  const base = copy ? '따로 만든 복사본' : `프로젝트 ${project}`;
  if (!COMMANDS.includes(card.toolName)) return `${name} · ${base}`;
  return card.cwd !== undefined ? `${name} · 작업 폴더 ${card.cwd}` : `${name} · 지금 작업 폴더는 모른다 · ${base}`;
}
// ai: Claude 가 아닌 AI 의 이름. denyNote: 거부 단추 옆에 알릴 것
type PermProps = { card: PermCard; resolved: Resolved | null; cwd: string; onReply: Reply; ai?: string; denyNote?: string; copy?: boolean };
// 답한 카드는 바뀔 것이 없다. 글을 칠 때마다 긴 diff 를 다시 그리지 않는다
export const PermissionCard = memo(PermissionCardView, (a: PermProps, b: PermProps) => a.card === b.card && a.resolved === b.resolved && a.cwd === b.cwd && a.ai === b.ai && a.denyNote === b.denyNote && a.copy === b.copy && (a.resolved !== null || a.onReply === b.onReply));
function PermissionCardView({ card, resolved, cwd, onReply, ai, denyNote, copy }: PermProps) {
  const { busy, err, send } = useSend(onReply);
  const [denyOpen, setDenyOpen] = useState(false);
  const [reason, setReason] = useState('');
  const v = useMemo(() => viewOf(card), [card]);   // 글을 칠 때마다 다시 그려지는 카드라 긴 변경을 매번 견주지 않는다
  const canAllow = card.canAllow !== false;
  const canSession = card.sessionAllow ?? (card.remembers === true || card.sessionRules.length > 0);
  const scope = sessionScope(card, ai);
  const meta = v.local ? whereText(card, cwd, copy) : null;
  const hidden = useMemo(() => hiddenIn(v, [meta, ...card.sessionRules.map(ruleText)]), [v, card, meta]);
  const warn = hidden && <HiddenWarn />;
  if (resolved) {
    // 답한 카드는 한 줄. 펼치면 무엇에 답했는지 그대로 있다
    const file = fileOf(card.toolName, card.input), changes = changesOf(card);
    const what = commandOf(card.toolName, card.input) ?? (changes ? changesDone(changes) : file ? baseName(file) : v.files.length ? editFiles(card.toolName, card.input)!.map(baseName).join(', ') : card.toolName);
    const short = what.length > SHORT ? `${what.slice(0, SHORT)}…` : what;   // 한 줄에 다 안 들어간다. 펼치면 전부 있다
    const kind = resolved.outcome === 'deny' ? 'off' : resolved.outcome === 'cancelled' ? 'dash' : 'ok';
    return (
      <div role="group" aria-label="승인 요청" className="c-done" data-testid="permission-card">
        <details>
          <summary className="c-done-line">
            <Mark kind={kind} />
            <span className="mono raw c-done-what"><Safe text={short} /></span>
            <span className="c-result" data-testid="card-result"><Safe text={resolvedText(resolved, card, ai)} /></span>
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
      {!canAllow && !canSession && <p className="c-line warn" data-testid="no-allow"><Mark kind="warn" /><span>{NO_ALLOW}. 거부만 할 수 있다</span></p>}
      {canSession && scope.list.length > 0 && <Scope list={scope.list} star={scope.star} />}
      {meta && <span className="c-meta"><Safe text={meta} /></span>}
      <div className="c-acts">
        {canAllow && <button type="button" className="btn primary" disabled={busy} onClick={() => send({ requestId: card.requestId, action: 'allow' })}>허용</button>}
        {canSession && <button type="button" className="btn" disabled={busy} onClick={() => send({ requestId: card.requestId, action: 'allow-session' })}>{scope.button}</button>}
        <button type="button" className="btn ghost" disabled={busy} aria-expanded={denyOpen} onClick={() => setDenyOpen((o) => !o)}>거부…</button>
        {denyNote && <span className="hint">{denyNote}</span>}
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
// ai: Claude 가 아닌 AI 의 이름. 터미널로 이어 열 수 없고, 서버가 이미 거절로 답했다
export function UnknownCard({ card, onTerminal, ai }: { card: Extract<Card, { kind: 'unknown' }>; onTerminal: (() => void) | null; ai?: string }) {
  if (ai) return <div className="c-card" data-open="" data-testid="unknown-card"><div className="c-line warn" role="alert"><Mark kind="warn" /><span>{ai}에서 채팅이 다룰 수 없는 요청이 왔다 (처음 보는 형식). Plenum이 거절했다.</span></div></div>;
  return (
    <div role="alert" className="c-card" data-open="" data-testid="unknown-card">
      <div className="c-line warn"><Mark kind="warn" /><span>채팅에서 다룰 수 없는 요청이 왔다 (Claude Code {card.version ?? '버전 모름'} · 처음 보는 형식). 같은 세션을 터미널에서 이어서 처리한다.</span></div>
      {onTerminal && <div className="c-acts"><button type="button" className="btn" onClick={onTerminal}>터미널로 열기</button></div>}
    </div>
  );
}
