import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import './talk.css';
import {
  api, ApiError, eventsUrl, ServerDownError, SERVER_DOWN,
  type Card, type CardReply, type ChatConflict, type ChatEvent, type ChatInfo, type ChatState, type Limits, type ModeName, type ProviderLimits, type SessionSummary, type TranscriptItem, type WorkerRun,
} from './api';
import { CARD_GREW, Line, Mark, PermissionCard, permTitle, QuestionCard, resolvedText, Safe, UnknownCard, type Resolved } from './Cards';
import { AiProblem, LoginLost, PROBLEM_ID, SessionProblem } from './AiPick';
import { CLAUDE, gateOf, type AiLimits, type Ais } from './ais';
import { AiMark } from './common';
import { chatDraft, drafts, NEW_DRAFT, sessionDraft, useDraft } from './drafts';
import { afterScroll, atBottom, cardScroll, type Follow } from './follow';
import { clock, LIMIT_WARN, meterName, windowName } from './Limits';
import { serial, sidOf } from './live';
import { findSession, settleLost, type Lost } from './lookup';
import { Markdown } from './Markdown';
import { answerRun, askId, closeRuns, dropRun, eventRun, isActive, isAsking, listRuns, rememberClosed, shownRuns, wasClosed, type Runs } from './runlist';
import { RunsLine, RunsPanel, useOverlay, useRunActs, useWide } from './Runs';
import { useBackCheck } from './setupState';
import { bareCommand, EXEC, execKind, jobOf, jobTarget, jobText, kindOf, pastRuns, targetOf, toolParts, withTitle, type RunInfo, type TitleOf } from './toolsum';
import { leaveChat, takeUnsent } from './unsent';
import { toolLabel } from '../../server/chatTypes';

// ── 채팅 이벤트 → 화면 줄 (seq 순서대로 한 번씩 적용) ─────────────
// at: 돌기 시작한 시각(승인 카드가 있었으면 허용한 시각), endAt: 결과를 받은 시각
export interface ToolRun {
  id: string; name: string; input: unknown; result: { isError: boolean; text: string } | null;
  at: number; endAt: number | null;
  hold: 'waiting' | 'denied' | 'stopped' | null;   // 카드 답을 기다림 · 거부함 · 결과 없이 턴이 끝남
}
export type Item =
  | { k: 'user'; key: string; text: string; unsent?: true }   // unsent: AI 에게 못 보냈다
  | { k: 'text'; key: string; messageId: string; text: string; final: boolean }
  | { k: 'tools'; key: string; tools: ToolRun[] }
  | { k: 'workers'; key: string; ids: string[] }
  | { k: 'card'; key: string; card: Card; resolved: Resolved | null }
  | { k: 'notice'; key: string; level: 'info' | 'warn' | 'error'; message: string; code?: string }
  | { k: 'auto'; key: string; summary: string };   // 세션 허용한 같은 명령을 Plenum 이 대신 허용함
export interface ChatView {
  lastSeq: number;
  items: Item[];
  workers: Record<string, WorkerRun>;
  state: ChatState | null;
  mode: ModeName | null;
  sessionId: string | null;
  model: string | null;
  permission: string | null;  // 승인 방식(init.permissionMode). Claude 가 아닌 AI 의 배지에 쓴다
  turnWorkers: Item | null;   // 이번 턴(사용자 메시지 하나)의 워커 표
  gen: number;                // 끝난 채팅을 같은 세션으로 다시 시작하면 seq 가 1부터 → 줄 key 가 겹치지 않게
  asked: Record<string, string>; // 도구 호출 ID → 그 호출을 물은 카드(또는 자동 허용) 줄의 key
  runs: Runs;                 // 다른 AI 에게 맡긴 일(오른쪽 칸)
  loginLost: boolean;         // 지난 글이 로그인 때문에 거절당했다. 다음 글을 보내면 내린다
}
export const emptyView = (): ChatView => ({ lastSeq: 0, items: [], workers: {}, state: null, mode: null, sessionId: null, model: null, permission: null, turnWorkers: null, gen: 0, asked: {}, runs: {}, loginLost: false });

const runsOf = (v: ChatView): ToolRun[] => v.items.flatMap((it) => (it.k === 'tools' ? it.tools : []));
// 턴이 끝났는데 결과가 없는 도구는 더 돌지 않는다
function stopRuns(v: ChatView) { for (const t of runsOf(v)) if (!t.result && t.hold !== 'denied') t.hold = 'stopped'; }
const cardTool = (c: Card) => (c.kind === 'unknown' ? undefined : c.toolUseId);
// 채팅이 끝났으면 답 안 한 카드는 이제 답할 수 없다(모르는 요청 카드도)
export function closeCards(v: ChatView) { for (const it of v.items) if (it.k === 'card' && !it.resolved) it.resolved = { outcome: 'cancelled' }; }
// 채팅이 끝났다: 카드·도구·워커 모두 더 움직이지 않는다. 턴만 끝났을 때는 stopRuns 만(백그라운드 워커는 계속 돈다)
export function endChat(v: ChatView) {
  closeCards(v);
  stopRuns(v);
  for (const w of Object.values(v.workers)) if (w.state === 'running') v.workers[w.id] = { ...w, state: 'stopped' };
}

// 물어본 도구는 그 카드(자동 허용 줄) 바로 뒤 묶음에 둔다: "파일 2개 읽음 → ✓ a.txt 허용 → 파일 1개 고침".
// 도구 이벤트와 카드 중 무엇이 먼저 와도, 여러 개를 한꺼번에 물어도 같은 자리가 된다
function putAfter(v: ChatView, cardKey: string, run: ToolRun) {
  const i = v.items.findIndex((x) => x.key === cardKey);
  const after = v.items[i + 1];
  if (after?.k === 'tools') after.tools.unshift(run);
  else v.items.splice(i + 1, 0, { k: 'tools', key: `${cardKey}t`, tools: [run] });
}
function pushAsked(v: ChatView, item: Item, toolUseId: string | undefined) {
  v.items.push(item);
  if (!toolUseId) return;
  v.asked[toolUseId] = item.key;
  const from = v.items.find((x) => x.k === 'tools' && x.tools.some((t) => t.id === toolUseId && !t.result)) as Extract<Item, { k: 'tools' }> | undefined;
  if (!from) return;
  const run = from.tools.find((t) => t.id === toolUseId && !t.result)!;
  from.tools = from.tools.filter((t) => t !== run);
  if (!from.tools.length) v.items = v.items.filter((x) => x !== from);
  putAfter(v, item.key, run);
}
const holdOf = (r: Resolved | null): ToolRun['hold'] => (!r ? 'waiting' : r.outcome === 'deny' ? 'denied' : r.outcome === 'cancelled' ? 'stopped' : null);

// 받은 이벤트 하나를 적용한다 (view 를 고친다). 이미 본 seq 는 버린다
export function applyEvent(v: ChatView, ev: ChatEvent): boolean {
  if (ev.seq <= v.lastSeq) return false;
  v.lastSeq = ev.seq;
  const key = `e${v.gen}.${ev.seq}`;
  const last = v.items[v.items.length - 1];
  switch (ev.type) {
    case 'init': v.sessionId = ev.sessionId || v.sessionId; v.model = ev.model ?? v.model; v.permission = ev.permissionMode ?? v.permission; break;
    case 'user': v.items.push({ k: 'user', key, text: ev.text }); v.turnWorkers = null; v.loginLost = false; break;
    case 'text-delta': {
      const it = v.items.find((x) => x.k === 'text' && x.messageId === ev.messageId && !x.final) as Extract<Item, { k: 'text' }> | undefined;
      if (it) it.text += ev.text;
      else v.items.push({ k: 'text', key, messageId: ev.messageId, text: ev.text, final: false });
      break;
    }
    case 'assistant-text': {
      const i = v.items.findIndex((x) => x.k === 'text' && x.messageId === ev.messageId && !x.final);
      if (i >= 0) v.items[i] = { ...(v.items[i] as Extract<Item, { k: 'text' }>), text: ev.text, final: true };
      else v.items.push({ k: 'text', key, messageId: ev.messageId, text: ev.text, final: true });
      break;
    }
    case 'tool': {
      if (ev.parentToolUseId) break; // 하위 에이전트 안의 도구는 워커 표가 대신한다
      if (ev.name === 'AskUserQuestion') break; // 질문 카드가 보인다
      const cardKey = v.asked[ev.toolUseId];
      const card = cardKey ? v.items.find((x) => x.key === cardKey) : undefined;
      const run: ToolRun = { id: ev.toolUseId, name: ev.name, input: ev.input, result: null, at: ev.at, endAt: null, hold: card?.k === 'card' ? holdOf(card.resolved) : null };
      if (card) putAfter(v, card.key, run);
      else if (last && last.k === 'tools') last.tools.push(run);
      else v.items.push({ k: 'tools', key, tools: [run] });
      break;
    }
    case 'tool-result': {
      for (const t of runsOf(v)) if (t.id === ev.toolUseId) { t.result = { isError: ev.isError, text: ev.text }; t.endAt = ev.at; if (t.hold !== 'denied') t.hold = null; }
      break;
    }
    case 'card': {
      const id = cardTool(ev.card);
      if (id) for (const t of runsOf(v)) if (t.id === id && !t.result) t.hold = 'waiting';
      pushAsked(v, { k: 'card', key, card: ev.card, resolved: null }, id);
      break;
    }
    case 'card-resolved': {
      const it = v.items.find((x) => x.k === 'card' && !x.resolved && x.card.requestId === ev.requestId) as Extract<Item, { k: 'card' }> | undefined;
      if (!it) break;
      it.resolved = { outcome: ev.outcome, ...(ev.detail !== undefined ? { detail: ev.detail } : {}) };
      const id = cardTool(it.card);
      if (id) for (const t of runsOf(v)) if (t.id === id) { t.hold = holdOf(it.resolved); if (!t.result) t.at = ev.at; }
      break;
    }
    case 'worker': {
      const known = !!v.workers[ev.worker.id];
      v.workers[ev.worker.id] = ev.worker;
      if (known) break;
      if (!v.turnWorkers) { v.turnWorkers = { k: 'workers', key, ids: [] }; v.items.push(v.turnWorkers); }
      (v.turnWorkers as Extract<Item, { k: 'workers' }>).ids.push(ev.worker.id);
      break;
    }
    case 'run': v.runs = eventRun(v.runs, ev.run, ev.session); break;
    case 'run-gone': v.runs = dropRun(v.runs, ev.runId); break;
    case 'autoAllowed': pushAsked(v, { k: 'auto', key, summary: ev.summary }, ev.toolUseId); break;
    case 'mode': v.mode = ev.mode; break;
    case 'state': v.state = ev.state; if (ev.state === 'idle') stopRuns(v); if (ev.state === 'ended') endChat(v); break;
    case 'unsent': {
      // 못 보낸 것은 이 채팅의 마지막 글들이다. 끝났다는 신호가 바로 뒤에 오므로 먼저 끝난 것으로 본다(끝나 가는 채팅으로 글이 가지 않게)
      let left = ev.count;
      for (let i = v.items.length - 1; i >= 0 && left > 0; i--) {
        const it = v.items[i];
        if (it.k === 'user' && it.key.startsWith(`e${v.gen}.`)) { v.items[i] = { ...it, unsent: true }; left--; }
      }
      v.items.push({ k: 'notice', key, level: 'warn', message: `AI에게 못 보낸 글 ${ev.count}개를 입력창으로 되돌렸다` });
      v.state = 'ended';
      endChat(v);
      break;
    }
    case 'exit': endChat(v); break;
    case 'notice':
      if (ev.code === 'login') v.loginLost = true;
      if (ev.code !== 'unknown-request') v.items.push({ k: 'notice', key, level: ev.level, message: ev.message, code: ev.code }); // 모르는 요청은 카드가 안내한다
      break;
    default: break;
  }
  return true;
}

export const pendingCard = (v: ChatView): Card | null => {
  for (const it of v.items) if (it.k === 'card' && !it.resolved && it.card.kind !== 'unknown') return it.card;
  return null;
};
// 이번 턴에 온, 채팅에서 못 다루는 요청 카드
export const openUnknown = (v: ChatView): Card | null => {
  for (let i = v.items.length - 1; i >= 0; i--) {
    const it = v.items[i];
    if (it.k === 'user') return null;
    if (it.k === 'card' && !it.resolved && it.card.kind === 'unknown') return it.card;
  }
  return null;
};
const live = (s: ChatState | null) => s === 'starting' || s === 'running' || s === 'waiting';

// ── 도구 기록 ────────────────────────────────────────
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
export function runInfo(t: ToolRun): RunInfo {
  const state = t.hold === 'denied' ? 'denied' : t.result ? (t.result.isError ? 'failed' : 'done') : t.hold ?? 'running';
  const j = jobOf(t.name, t.input);
  if (j) return { name: t.name, target: jobTarget(j.args), state, from: t.at, ...(t.endAt !== null ? { to: t.endAt } : {}), job: j.job };
  // ACP(이름이 소문자 종류거나 exec_command): 셸 포장을 벗기고, 여러 파일이면 모두 센다
  const i = t.input && typeof t.input === 'object' ? t.input as Record<string, unknown> : {};
  const kind = t.name === EXEC ? execKind(t.input) : kindOf(t.name);
  const acp = t.name === EXEC || t.name === 'execute';
  const input = acp && typeof i.command === 'string' ? { ...i, command: bareCommand(i.command) } : t.input;
  const paths = Array.isArray(i.paths) && i.paths.length > 0 && i.paths.every((p) => typeof p === 'string') && (kind === 'read' || kind === 'edit') ? (i.paths as string[]).map((p) => p.split(/[\\/]/).pop() || p) : null;
  return {
    name: t.name, target: paths ? paths.join(', ') : targetOf(toolLabel(t.name, input), t.name), state, from: t.at, ...(t.endAt !== null ? { to: t.endAt } : {}),
    ...(t.name === EXEC ? { kind } : {}), ...(paths ? { files: paths } : {}),
  };
}
function ToolLine({ runs }: { runs: RunInfo[] }) {
  return (
    <summary>
      {toolParts(runs).map((p, i) => <span key={i}>{i > 0 && ' · '}<span className={p.tone ? `c-t-${p.tone}` : undefined}>{p.text}</span></span>)}
    </summary>
  );
}
// 앞 300자만 보인다. 긴 입력을 그릴 때마다 다시 글로 바꾸지 않게 기억한다
const inputTexts = new WeakMap<object, string>();
function inputText(input: unknown): string {
  if (!input || typeof input !== 'object') return cut(rawInputText(input), 300);
  const t = inputTexts.get(input) ?? cut(rawInputText(input), 300);
  inputTexts.set(input, t);
  return t;
}
// 명령·파일만 있는 입력은 그것만, 나머지는 입력 그대로
function rawInputText(input: unknown): string {
  const i = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const keys = Object.keys(i).filter((k) => k !== 'description').join();
  if (keys === 'command' && typeof i.command === 'string') return i.command;
  if (keys === 'file_path' && typeof i.file_path === 'string') return i.file_path;
  if (keys === 'command,cwd' && typeof i.command === 'string') return `${i.command}\n작업 폴더 ${i.cwd}`;
  return JSON.stringify(input ?? null) ?? '';
}
// 보일 말이 없으면(승인 카드나 워커 표가 이미 말한다) 줄을 만들지 않는다
function Tools({ tools, workers, titleOf }: { tools: ToolRun[]; workers: Record<string, WorkerRun>; titleOf: TitleOf }) {
  const runs = tools.map((t) => ({ id: t.id, ...withTitle(runInfo(t), titleOf) })).filter((r) => !(r.state === 'running' && workers[r.id]));
  if (!toolParts(runs).length) return null;
  return (
    <details className="c-tools" data-testid="tools">
      <ToolLine runs={runs} />
      <div className="c-tools-body">
        {tools.map((t) => (jobOf(t.name, t.input) ? (
          // 맡긴 일 도구는 하는 일로 말한다. 결과는 오른쪽 칸에 있어서 오류만 보인다
          <div key={t.id}>
            <div><b>{jobText(withTitle(runInfo(t), titleOf))}</b></div>
            {t.result?.isError && <div className="bad-text">{cut(t.result.text, 300)}</div>}
          </div>
        ) : (
          <div key={t.id}>
            <div><b>{t.name}</b> {inputText(t.input)}</div>
            {t.result && <div className={t.result.isError ? 'bad-text' : 'c-out'}>{cut(t.result.text, 300) || '(결과 없음)'}</div>}
          </div>
        )))}
      </div>
    </details>
  );
}

const shortWorker = (w: string) => w.replace(/^[^:]+:/, '');
// 워커 모델 칩. 채팅 워커 표와 왼쪽 작동 중이 같이 쓴다. 모델이 없으면 안 그린다
export function ModelChip({ model }: { model: string | null }) {
  return model ? <span className="chip" data-testid="model-chip">{model}</span> : null;
}
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export function workerState(w: WorkerRun, now: number): string {
  if (w.state === 'running') return `실행 중 · ${elapsed(now - w.startedAt)}`;
  if (w.state === 'error') return '오류';
  if (w.state === 'stopped') return '채팅이 끝나 멈춤';
  return w.endedAt ? `끝남 · ${elapsed(w.endedAt - w.startedAt)}` : '끝남';
}
function Workers({ ids, workers, now }: { ids: string[]; workers: Record<string, WorkerRun>; now: number }) {
  return (
    <div className="c-workers" role="table" aria-label="워커 진행" data-testid="worker-table">
      {ids.map((id) => {
        const w = workers[id];
        if (!w) return null;
        return (
          <div key={id} role="row" className="c-worker" data-state={w.state} data-testid="worker-run">
            <span role="cell" className="c-w-name">{shortWorker(w.worker) || '이름 모름'}</span>
            <span role="cell"><ModelChip model={w.model} /></span>
            <span role="cell" className="c-w-desc">{w.description ?? ''}{w.background ? ' (백그라운드)' : ''}</span>
            <span role="cell" className={`c-w-state ${w.state}`}>{w.state === 'error' && <Mark kind="error" />}{workerState(w, now)}</span>
          </div>
        );
      })}
    </div>
  );
}

// 누가 말했는지는 화면 읽기에만 알린다(보이는 화면에서는 자리로 구분된다)
function Bubble({ text, unsent }: { text: string; unsent?: true }) {
  return (
    <div className="c-user" data-unsent={unsent ? '' : undefined}>
      <span className="sr-only">나</span><div className="bubble">{text}</div>
      {unsent && <span className="c-line warn" data-testid="unsent"><Mark kind="warn" /><span>못 보냄</span></span>}
    </div>
  );
}
function AiLabel({ name }: { name: string }) { return <span className="sr-only">{name}</span>; }

// 지난 카드 한 줄. 서버가 접두어 없이 summary + outcome 을 준다. outcome 이 없으면(옛 서버) summary 그대로
export function answeredLabel(it: { summary: string; outcome?: 'answered' | 'denied' }): string {
  if (!it.outcome) return it.summary;
  return it.outcome === 'denied' ? `거부함: ${it.summary}` : `답함: ${it.summary}`;
}

// 지난 기록(읽기 전용)
function PastItems({ items, name, titleOf }: { items: TranscriptItem[]; name: string; titleOf: TitleOf }) {
  const out: ReactNode[] = [];
  let prevUser = true;
  items.forEach((it, i) => {
    if (it.type === 'user') { out.push(<Bubble key={i} text={it.text} />); prevUser = true; return; }
    if (prevUser) out.push(<AiLabel key={`l${i}`} name={name} />);
    prevUser = false;
    if (it.type === 'assistant-text') out.push(<Markdown key={i} text={it.text} />);
    else if (it.type === 'tools') {
      // labels(호출마다 "Bash ls")가 있으면 그것을, 없으면(옛 서버) 이름만
      const labels = it.labels ?? it.names;
      const runs = pastRuns(labels, it.states).map((r) => withTitle(r, titleOf));
      if (toolParts(runs).length) out.push(<details key={i} className="c-tools" data-testid="past-tools"><ToolLine runs={runs} /><div className="c-tools-body">{labels.map((l, k) => <div key={k}>{runs[k].job ? jobText(runs[k]) : l}</div>)}</div></details>);
    }
    else out.push(<div key={i} className="c-done c-done-line"><Mark kind={it.outcome === 'denied' ? 'off' : 'ok'} /><span data-testid="past-answered">{answeredLabel(it)}</span></div>);
  });
  return <div className="c-past" data-testid="past-transcript">{out}</div>;
}

// ── 409 분기: 서버가 준 reason 으로만 고른다 ─────────────────
// awaiting-card → 그 채팅으로 가기(본문 chatId), terminal-open → "이미 닫았다", chat-ended·그 밖 → 오류 문구.
// 409 가 아니면 null(부른 쪽이 오류 문구만 보인다)
export type ConflictAction =
  | { kind: 'go-chat'; chatId: string; message: string }
  | { kind: 'terminal'; sid: string }
  | { kind: 'ended'; message: string }
  | { kind: 'error'; message: string };
// 이어할 세션 ID: 지난 세션 화면이면 그 세션이 먼저, 아니면 채팅이 받은 세션(init). 둘 다 없으면 새 세션
// (채팅이 init 전에 끝났어도 지난 세션 화면이면 그 세션을 이어 간다)
export function resumeTarget(resumeSid: string | null, chatSessionId: string | null): string | null {
  return resumeSid ?? chatSessionId;
}

// 이어하기로 시작한 채팅에 다시 붙을 때 앞에 그릴 지난 기록: 채팅이 시작되기 전까지만(그 뒤는 채팅 이벤트가 그린다)
export function beforeChat(items: TranscriptItem[], startedAt: number): TranscriptItem[] {
  const i = items.findIndex((x) => x.type === 'user' && x.at !== null && Date.parse(x.at) >= startedAt);
  return i < 0 ? items : items.slice(0, i);
}

export function conflictAction(e: unknown, sid: string | null): ConflictAction | null {
  if (!(e instanceof ApiError) || e.status !== 409) return null;
  const reason = e.reason as ChatConflict | null;
  if (reason === 'awaiting-card' && e.chatId) return { kind: 'go-chat', chatId: e.chatId, message: e.message };
  if (reason === 'terminal-open' && sid) return { kind: 'terminal', sid };
  if (reason === 'chat-ended') return { kind: 'ended', message: e.message };
  return { kind: 'error', message: e.message };
}

// ── 모델·노력도 이름 ─────────────────────────────────────
// 고른 이름("opus")과 claude 가 알려 준 ID("claude-haiku-4-5-20251001") 둘 다 짧은 이름으로. 모르는 모양은 그대로
export function modelName(m: string): string {
  const x = /^(?:claude-)?(fable|opus|sonnet|haiku)(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:-\d{8})?$/.exec(m);
  return x ? `${x[1][0].toUpperCase()}${x[1].slice(1)}${x[2] ? ` ${x[2]}${x[3] ? `.${x[3]}` : ''}` : ''}` : m;
}
const EFFORT_NAMES: Record<string, string> = { low: '낮음', medium: '보통', high: '높음', xhigh: '매우 높음', max: '최대' };
export const effortName = (e: string): string => EFFORT_NAMES[e] ?? e;

// Claude 가 아닌 AI 의 승인 방식. 고치기 전에 묻지 않는 방식과 모르는 방식은 경고 색
const PERMISSION = new Map([['read-only', '고치기 전에 물어봄'], ['workspace-write', '프로젝트 안은 안 묻고 고침'], ['agent', 'AI가 대신 심사'], ['agent-full-access', '모두 안 묻고 실행']]);
export function PermissionBadge({ mode }: { mode: string }) {
  return <span className={`badge${mode === 'read-only' ? '' : ' warn'}`} data-testid="permission-badge" title={`승인 방식: ${mode}`}>{PERMISSION.get(mode) ?? mode}</span>;
}

const Arrow = ({ down = false }: { down?: boolean }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={down ? 'M8 2.5v11M3.5 9 8 13.5 12.5 9' : 'M8 13.5v-11M3.5 7 8 2.5 12.5 7'} /></svg>
);
const Stop = () => <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="1.5" fill="currentColor" /></svg>;

// ── 채팅 화면 ─────────────────────────────────────────
export type Target = { kind: 'new' } | { kind: 'past'; sid: string } | { kind: 'chat'; chatId: string };
export interface ChatProps {
  projectId: string;
  projectPath: string;
  projectName: string;
  hasKit: boolean;                                    // kit 레포가 설정돼 있다(/jh-kit:start 단추)
  target: Target;
  sessions: SessionSummary[];
  chats: ChatInfo[];
  listing: boolean;                                   // 어느 AI 의 세션 목록을 아직 받는 중이다
  limits: Limits | null;
  aiLimits: AiLimits;
  ais: Ais;
  serverDown: boolean;                                // 왼쪽 목록이 본 것. 지난 세션은 이벤트를 안 받아서 이것으로 안다
  picked: string;                                     // 새 세션 화면에서 고른 AI. 이미 있는 대화는 그 대화의 AI 를 쓴다
  newOptions: (ai: string) => { model?: string; effort?: string };
  onLimits(l: Limits): void;
  onAiLimits(ai: string, l: ProviderLimits): void;
  onChanged(): void;                                   // 세션 목록·실행 중 채팅을 다시 읽을 때
  onTick(f: () => void): () => void;                   // 2초마다 같이 부른다(live.ts). 돌려준 함수로 그만둔다
  onTerminal(sessionId: string): void;
  onOpenChat(chatId: string): void;                   // 다른(살아 있는) 채팅 화면으로 바꾼다
  onStarted(chat: ChatInfo): void;                    // 이 화면에서 채팅이 시작됐다(주소만 바꾼다, 다시 그리지 않는다)
  menu: ReactNode;                                    // 좁은 화면의 "목록" 버튼
  options: (ai: string) => ReactNode;                 // 모델·노력도 (입력창 아래 줄. 다음에 보낼 글이 claude 를 새로 띄울 때만 보인다)
  newHead: ReactNode;                                 // 새 세션 화면: 제목·프로젝트 고르기
  newFoot: ReactNode;                                 // 새 세션 화면: 안내
}

export function Chat(props: ChatProps) {
  const { projectId, target } = props;
  const [chatId, setChatId] = useState<string | null>(target.kind === 'chat' ? target.chatId : null);
  const viewRef = useRef<ChatView>(emptyView());
  const [, setTick] = useState(0);
  const rerender = () => setTick((n) => n + 1);
  const [past, setPast] = useState<TranscriptItem[] | null>(null);
  const [pastErr, setPastErr] = useState<string | null>(null);
  // 쓰던 글은 화면 밖(drafts.ts)에 있다: 다른 세션·설정에 다녀와도 남는다
  // 세션을 받기 전에 끝난 채팅은 다시 열 수 없다 → 새 세션의 글을 쓴다
  const resumeSid = target.kind === 'past' ? target.sid : null;
  const liveInfo = props.chats.find((c) => c.chatId === chatId);
  const startedSid = useRef<string | null>(null);      // 이어하기로 시작한 채팅은 첫 준비(init) 전에도 세션을 안다
  if (liveInfo?.sessionId) startedSid.current = liveInfo.sessionId;
  const sidNow = () => resumeTarget(resumeSid, viewRef.current.sessionId) ?? startedSid.current;
  const lostChat = () => viewRef.current.state === 'ended' && !sidNow();
  const draftKey = chatId && !lostChat() ? chatDraft(chatId) : resumeSid ? sessionDraft(resumeSid) : NEW_DRAFT;
  const { text, sending } = useDraft(draftKey);
  const setText = (t: string) => drafts.set(draftKey, t);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [warn, setWarn] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [termBlocked, setTermBlocked] = useState<{ text: string | null; sid: string } | null>(null); // 터미널에서 열려 있어 409 로 막힌 세션. text 는 입력창 밖에서 보낸 글(단추), null 이면 입력창의 글
  const [cardBlocked, setCardBlocked] = useState<{ chatId: string; message: string } | null>(null); // 이어할 채팅이 카드 답을 기다려 409
  const [posting, setPosting] = useState<'now' | 'slow' | null>(null); // 도는 채팅에 글을 보내고 답을 기다린다
  const [down, setDown] = useState(false);
  const [meta, setMeta] = useState<{ model: string | null; effort: string | null } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const chatRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const follow = useRef<Follow>({ stuck: true, top: 0 });
  const [away, setAway] = useState(false);             // 위를 읽는 중("아래로" 단추)
  const cbRef = useRef(props);
  cbRef.current = props;

  // 이 대화의 AI. 새 세션은 시작하기 전까지 고른 AI, 이미 있는 대화는 바뀌지 않는다.
  // 지난 세션인데 왼쪽 목록이 아직 안 왔으면 모른다(null) → 기록을 읽으면서 알아낸다. 그동안 보내기를 끈다(틀리게 보내면 다른 AI 로 시작된다)
  const { ais } = props;
  const [startedAi, setStartedAi] = useState<string | null>(null);
  const [foundAi, setFoundAi] = useState<string | null>(null);
  const fixedAi = useRef<string | null>(null);
  const listed = resumeSid ? props.sessions.find((s) => s.id === resumeSid) : undefined;
  fixedAi.current = startedAi ?? (liveInfo ? liveInfo.provider ?? CLAUDE : null) ?? fixedAi.current ?? (listed ? listed.provider ?? CLAUDE : null) ?? foundAi;
  const ai = fixedAi.current ?? (target.kind === 'new' ? props.picked : null);
  const isClaude = ai === CLAUDE;
  const aiInfo = ai !== null ? ais.of(ai) : null;
  const name = aiInfo?.name ?? 'AI';
  const other = isClaude || ai === null ? undefined : name;   // Claude 가 아닌 AI 의 이름

  // 지난 기록. AI 를 알면 그 AI 에게 묻는다. 못 읽었으면 그 AI 의 문제(로그인 등)가 풀렸을 때 다시 읽는다
  const gotPast = useRef(false);
  const aiProblem = aiInfo?.info?.problem ?? null;
  useEffect(() => {
    if (!resumeSid || ai === null || gotPast.current) return;
    let stale = false;
    api.transcript(projectId, resumeSid, isClaude ? undefined : ai).then((t) => { if (!stale) { gotPast.current = true; setPast(t); setPastErr(null); } }).catch((e) => { if (!stale) setPastErr(e.message); });
    return () => { stale = true; };
  }, [projectId, resumeSid, ai, aiProblem]);

  // AI 를 모르면 하나씩 물어 찾는다. 못 찾으면 이유를 보이고, AI 상태를 새로 확인하거나 목록이 다 왔을 때·"다시 확인"을 누르면 다시 찾는다
  const [lost, setLost] = useState<Lost | null>(null);
  const [looking, setLooking] = useState(false);
  const [tries, setTries] = useState(0);
  const look = useRef<{ ids: string; again: boolean; n: number }>({ ids: '', again: false, n: 0 });   // ids: 지금 묻고 있는 AI 들. again: 그사이 상태가 바뀌었다
  const unknownAi = resumeSid !== null && ai === null;
  useEffect(() => {
    if (!resumeSid || !unknownAi) return;
    const all = [CLAUDE, ...ais.list.map((a) => a.id).filter((x) => x !== CLAUDE)], ids = all.join('\n'), l = look.current;
    if (l.ids === ids) { l.again = true; return; }
    const n = ++l.n;
    l.ids = ids; l.again = false;
    setLooking(true);
    void findSession(all, (id) => api.transcript(projectId, resumeSid, id)).then((r) => {
      if (n !== l.n || !mounted.current) return;
      l.ids = '';
      setLooking(false);
      if (r.kind === 'found') { gotPast.current = true; setFoundAi(r.ai); setPast(r.items); setPastErr(null); return; }
      setLost(r);
      if (l.again) setTries((t) => t + 1);
    });
  }, [projectId, resumeSid, unknownAi, ais.list, props.listing, tries]);
  const settled = unknownAi && lost ? settleLost(lost, ais) : null;
  const lostNow = settled?.kind === 'none' && looking ? null : settled;   // 다시 찾는 중에는 없다고 하지 않는다

  // 이어하기로 시작한 채팅에 다시 붙었으면(목록에서 돌아옴·새로고침) 그 앞 기록도 보인다. title 이 null 이면 이어하기로 시작한 채팅이다
  const attached = target.kind === 'chat' ? props.chats.find((c) => c.chatId === target.chatId && c.title === null && c.sessionId) : undefined;
  const attachedSid = attached?.sessionId ?? null, attachedAt = attached?.startedAt ?? 0, attachedAi = attached?.provider ?? CLAUDE;
  useEffect(() => {
    if (!attachedSid) return;
    // Claude 가 아니면 서버가 채팅이 시작되기 전 기록만 준다(시각이 없어서 여기서는 못 자른다)
    api.transcript(projectId, attachedSid, attachedAi === CLAUDE ? undefined : attachedAi).then((t) => setPast(attachedAi === CLAUDE ? beforeChat(t, attachedAt) : t)).catch((e) => setPastErr(e.message));
  }, [projectId, attachedSid, attachedAt, attachedAi]);

  // 못 보낸 글을 입력창에 되돌린다(왼쪽 목록이 먼저 가져갔으면 이미 들어가 있다)
  const takeBack = (id: string) => {
    takeUnsent({ chatId: id, sessionId: sidNow() }).catch(() => { /* 다음 목록 갱신 때 가져온다 */ });
    cbRef.current.onChanged();
    cbRef.current.ais.recheck();   // 로그인이 풀렸으면 무엇을 하면 되는지 나온다
  };
  const takeBackNow = useRef(takeBack);
  takeBackNow.current = takeBack;
  const lostNowRef = useRef(lostChat);
  lostNowRef.current = lostChat;

  // 맡긴 일: 지난 대화를 열거나 도는 대화에 다시 붙었을 때 서버에 남은 것을 읽는다. 도는 대화는 그 뒤로 이벤트가 알린다
  const [runsErr, setRunsErr] = useState<string | null>(null);
  const readRuns = async () => {
    const sid = sidNow(), asked = viewRef.current.runs;
    if (!sid) return;
    try {
      const { runs } = await api.runs(projectId, sid);
      if (!mounted.current) return;
      setRunsErr(null);
      const cur = viewRef.current, next = listRuns(cur.runs, runs ?? [], asked, sid);
      if (next !== cur.runs) { cur.runs = next; rerender(); }
    } catch (e: any) { if (mounted.current && !(e instanceof ServerDownError) && !(e instanceof ApiError && e.status === 404)) setRunsErr(`맡긴 일을 못 읽었다: ${e.message}`); }
  };
  const readRunsNow = useRef(readRuns);
  readRunsNow.current = readRuns;
  const loadRuns = useMemo(() => serial(() => readRunsNow.current()), []);
  const runsSid = resumeSid ?? (target.kind === 'chat' ? liveInfo?.sessionId ?? null : null);
  useEffect(() => { if (runsSid) void loadRuns(); }, [projectId, runsSid, loadRuns]);
  // 다른 창에서 바꾼 것: 이 창으로 돌아올 때 다시 읽는다
  useEffect(() => {
    const back = () => { if (!document.hidden) void loadRuns(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); };
  }, [loadRuns]);
  const runShape = useRef('');
  const newModels = useRef(false);   // 방금 시작했다: 첫 준비가 끝나면 모델 목록을 새로 읽는다

  // 이벤트 스트림: 끊기면 1초 뒤 마지막 seq 로 다시 붙는다. 다시 붙기도 실패하면 서버가 꺼졌는지 본다
  useEffect(() => {
    if (!chatId) return;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let fails = 0;
    const probe = async () => {
      try {
        const list = await api.chats(projectId);
        if (stopped) return;
        setDown(false);
        // 서버는 살아 있는데 이벤트를 못 받으면(서버를 다시 켜서 채팅이 사라짐) 그만 붙는다
        if (fails >= 3 && !list.some((c) => c.chatId === chatId)) {
          stopped = true;
          clearTimeout(timer);
          const v = viewRef.current;
          v.state = 'ended';
          endChat(v);
          v.runs = closeRuns(v.runs);
          void loadRuns();
          if (lostNowRef.current()) void leaveChat(chatId);
          v.items.push({ k: 'notice', key: `gone${Date.now()}`, level: 'warn', message: '서버에 이 채팅이 없다 (서버를 다시 켜면 채팅은 끝난다) — 글을 보내면 이어진다' });
          rerender();
          cbRef.current.onChanged();
        }
      } catch (e) {
        if (!stopped && e instanceof ServerDownError) setDown(true);
      }
    };
    const connect = () => {
      if (stopped) return;
      es = new EventSource(eventsUrl(chatId, viewRef.current.lastSeq));
      es.onopen = () => { if (fails) void loadRuns(); fails = 0; setDown(false); };
      es.onmessage = (m) => {
        let ev: ChatEvent;
        try { ev = JSON.parse(m.data); } catch { return; }
        if (!applyEvent(viewRef.current, ev)) return;
        if (ev.type === 'init' && ev.sessionId) drafts.link(chatId, ev.sessionId);
        if (ev.type === 'init' && newModels.current) { newModels.current = false; cbRef.current.ais.reload(); }   // 시작하면서 모델 목록을 알게 됐다
        if (ev.type === 'notice' && ev.code === 'login') cbRef.current.ais.recheck();
        if (ev.type === 'unsent') takeBackNow.current(chatId);
        else if (ev.type === 'state' && lostNowRef.current()) void leaveChat(chatId);
        if (ev.type === 'provider-limits') cbRef.current.onAiLimits(ev.provider, ev.limits);
        if (ev.type === 'limits') cbRef.current.onLimits(ev.limits);
        if (ev.type === 'run' || ev.type === 'run-gone') {   // 왼쪽 목록의 "확인 필요"·"작업 중"이 바뀔 때만
          const shape = shownRuns(viewRef.current.runs).map((r) => `${isActive(r)}${isAsking(r)}`).join();
          if (shape !== runShape.current) { runShape.current = shape; cbRef.current.onChanged(); }
        }
        if (ev.type === 'init' || ev.type === 'result' || ev.type === 'exit') cbRef.current.onChanged();
        rerender();
      };
      es.onerror = () => {
        es?.close();
        if (stopped) return;
        fails++;
        if (fails >= 2) void probe();
        timer = setTimeout(connect, 1000);
      };
    };
    connect();
    return () => { stopped = true; clearTimeout(timer); es?.close(); };
  }, [chatId, projectId]);

  const v = viewRef.current;
  // ── 맡긴 일 칸: 넓으면 대화 옆, 좁으면 입력창 위 한 줄 → 누르면 겹쳐 열린다 ──
  const runs = useMemo(() => shownRuns(v.runs), [v.runs]);
  const titleOf = useCallback((id: string) => viewRef.current.runs[id]?.run?.title, []);
  const acts = useRunActs(
    (before, got) => { const cur = viewRef.current; cur.runs = answerRun(cur.runs, before, got); if (mounted.current) rerender(); cbRef.current.onChanged(); },
    (id) => { const cur = viewRef.current; cur.runs = dropRun(cur.runs, id); if (mounted.current) rerender(); cbRef.current.onChanged(); },
    async (id, missing) => {
      await loadRuns();
      const cur = viewRef.current;
      if (missing && !cur.runs[id]?.sid) cur.runs = dropRun(cur.runs, id);   // 목록에도 없다
      if (mounted.current) rerender();
      cbRef.current.onChanged();
    },
  );
  // 이벤트가 안 오는 대화(앱을 다시 켠 뒤 아직 이어 말하지 않았거나 끝났다)에 맡긴 일이 있으면 목록을 2초마다 읽는다
  const { onTick } = props, unheard = runs.length > 0 && (!chatId || v.state === 'ended');
  useEffect(() => (unheard ? onTick(() => { void loadRuns(); }) : undefined), [unheard, onTick, loadRuns]);
  const wide = useWide();
  const runsKeys = [chatId, v.sessionId ?? resumeSid ?? liveInfo?.sessionId ?? (chatId ? sidOf(chatId) : null)];
  const [closed, setClosed] = useState<boolean | null>(null);   // 이번에 누른 것. 없으면 전에 이 대화에서 닫았는지
  const [forced, setForced] = useState(false);                  // 닫아 두었지만 답할 것이 생겨서 열었다
  const [over, setOver] = useState(false);
  const savedClosed = useMemo(() => wasClosed(runsKeys), runsKeys);
  useEffect(() => { if (closed !== null) rememberClosed(runsKeys, closed); }, [closed, ...runsKeys]);
  const asks = runs.map(askId).filter((x) => x !== null).join('\n');
  const seenAsks = useRef(new Set<string>());
  useLayoutEffect(() => {
    const fresh = asks.split('\n').filter((x) => x && !seenAsks.current.has(x));
    for (const x of fresh) seenAsks.current.add(x);
    if (fresh.length) setForced(true);
  }, [asks]);
  const hasRuns = runs.length > 0, beside = hasRuns && wide && (forced || !(closed ?? savedClosed)), overlay = hasRuns && !wide && over;
  useEffect(() => { if (wide || !hasRuns) setOver(false); }, [wide, hasRuns]);
  const mainRef = useRef<HTMLElement>(null), lineRef = useRef<HTMLButtonElement>(null), runsBtn = useRef<HTMLButtonElement>(null);
  const closeOver = useCallback(() => setOver(false), []);
  useOverlay(overlay, mainRef, lineRef, closeOver);
  const closeBeside = useCallback(() => { setForced(false); setClosed(true); runsBtn.current?.focus(); }, []);
  const runsOff = down || props.serverDown;
  const running = live(v.state);
  const hasWorkersRunning = Object.values(v.workers).some((w) => w.state === 'running');
  // 한도 규칙(서버와 같은 limitGate·providerGate): blocked → 보내기 막음, warn → 경고 줄만. AI 마다 자기 한도만 본다
  const gate = ai === null ? { kind: 'open' as const } : gateOf(ai, props.limits, props.aiLimits, now);
  const rej = gate.kind === 'blocked' ? gate : null;
  // 시간 표시(워커 경과·한도 리셋)를 1초마다
  useEffect(() => {
    if (!hasWorkersRunning && !rej) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hasWorkersRunning, !!rej]);

  // ── 스크롤: 맨 아래에 있을 때만 새 글을 따라간다 (follow.ts) ──
  const empty = !chatId && target.kind === 'new';
  const pend = pendingCard(v), unknown = openUnknown(v);
  const scrollTo = (top: number) => {
    const el = chatRef.current;
    if (!el) return;
    el.scrollTop = top;
    follow.current = { stuck: atBottom(el), top: el.scrollTop };
    setAway(!follow.current.stuck);
  };
  const goDown = () => { const el = chatRef.current; if (el) scrollTo(el.scrollHeight); };
  // 스크롤 이벤트는 다음 화면 갱신 때 온다. 그 전에 글이 늘 수 있어서, 따라갈지는 지금 자리로 다시 본다
  const following = () => {
    const el = chatRef.current;
    if (el) { follow.current = afterScroll(follow.current, el); setAway(!follow.current.stuck); }
    return follow.current.stuck;
  };
  useLayoutEffect(() => { if (following()) goDown(); }, [v.gen, v.lastSeq, v.items.length, past, pastErr, down, !!rej, empty]);
  // 새 카드는 위를 읽는 중이어도 보여 준다
  const toCard = () => {
    const show = pend ?? unknown, el = chatRef.current;
    if (!show || !el) return;
    // 답 안 한 카드는 그려진 차례가 items 와 같다
    const n = v.items.filter((x) => x.k === 'card' && !x.resolved).findIndex((x) => x.k === 'card' && x.card === show);
    const card = el.querySelectorAll<HTMLElement>('[data-open]')[n];
    if (card) scrollTo(cardScroll(el, card.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop));
  };
  const toCardNow = useRef(toCard);
  toCardNow.current = toCard;
  useLayoutEffect(toCard, [pend?.requestId, unknown?.requestId]);
  useEffect(() => {
    const el = chatRef.current;
    if (!el) return;
    // 접힌 것을 펼치면 그것을 읽는 중이다. 끌어내리지 않는다
    const onToggle = () => { follow.current = { stuck: atBottom(el), top: el.scrollTop }; setAway(!follow.current.stuck); };
    // 입력창이 늘거나 창이 줄어서 대화 칸 높이가 바뀔 때
    const ro = new ResizeObserver(() => { if (following()) goDown(); });
    const onGrew = () => { if (following()) toCardNow.current(); };
    el.addEventListener('scroll', following);
    el.addEventListener(CARD_GREW, onGrew);
    el.addEventListener('toggle', onToggle, true);
    ro.observe(el);
    return () => { el.removeEventListener('scroll', following); el.removeEventListener(CARD_GREW, onGrew); el.removeEventListener('toggle', onToggle, true); ro.disconnect(); };
  }, [empty]);

  // 글 칸은 내용만큼 늘어난다(2~10줄, talk.css). 재는 동안 대화 칸이 밀린 것은 되돌린다
  useLayoutEffect(() => {
    const fit = () => {
      const a = areaRef.current, c = chatRef.current;
      if (!a) return;
      const top = c?.scrollTop ?? 0, stuck = following();
      a.style.height = 'auto';
      a.style.height = `${a.scrollHeight}px`;
      if (stuck) goDown(); else if (c) c.scrollTop = top;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [text]);

  const sessionId = v.sessionId ?? resumeSid;
  const session = props.sessions.find((s) => s.id === sessionId) ?? null;
  const firstUser = v.items.find((x) => x.k === 'user') as Extract<Item, { k: 'user' }> | undefined;
  const title = session?.title ?? firstUser?.text ?? (target.kind === 'new' ? '새 세션' : '세션');
  const mode = v.mode ?? session?.mode ?? null;
  const mainModel = meta?.model ?? liveInfo?.model ?? v.model;
  const mainEffort = meta?.effort ?? liveInfo?.effort ?? null;
  const canPick = !chatId || (v.state === 'ended' && !posting);   // 도는 AI 의 모델은 못 바꾼다

  // 다음 글이 AI 를 새로 띄울 때만 막는다. 확인이 안 끝났거나 목록을 못 받았으면 막지 않는다(서버가 판단한다)
  const problem = canPick ? aiInfo?.info?.problem ?? null : null;
  const askAgain = canPick && (!!problem || !!ais.error || lostNow?.kind === 'unsure');
  const { recheck } = ais;
  // 터미널에서 로그인하고 돌아오면 저절로 다시 확인한다
  useBackCheck(askAgain, recheck);

  // 이 화면의 대화가 새 채팅으로 이어졌다. 앞 줄은 그대로 둔다
  function goOn(r: { chat: ChatInfo; warnings: string[] }, from: string) {
    drafts.move(from, chatDraft(r.chat.chatId));
    const old = viewRef.current, provider = r.chat.provider ?? CLAUDE;
    endChat(old);
    viewRef.current = { ...emptyView(), items: old.items, workers: old.workers, mode: old.mode, sessionId: old.sessionId, gen: old.gen + 1, runs: old.runs };
    startedSid.current = r.chat.sessionId;
    newModels.current = provider !== CLAUDE;
    setStartedAi(provider);
    setMeta({ model: r.chat.model, effort: r.chat.effort });
    setChatId(r.chat.chatId);
    setWarn(r.warnings);
    cbRef.current.onStarted(r.chat);
    cbRef.current.onChanged();
  }

  // raw: 입력창에 있던 그대로. 성공하면 그것만 지운다(기다리는 동안 더 쓴 글은 이어지는 채팅의 글이 된다)
  async function start(raw: string, resume: string | null) {
    const body = raw.trim(), from = draftKey;
    const provider = fixedAi.current ?? props.picked;   // 지난 세션인데 AI 를 모르면 보내기가 꺼져 있다
    const opts = cbRef.current.newOptions(provider);
    const r = await api.startChat(projectId, { text: body, ...(provider === CLAUDE ? {} : { provider }), ...opts, ...(resume ? { resume } : {}) });
    // 이어할 세션이 이미 살아 있는 채팅이면 서버가 글을 그 채팅에 보냈다 → 그 채팅 화면으로
    if (r.chat.sessionId) drafts.link(r.chat.chatId, r.chat.sessionId);
    drafts.sent(from, raw);
    if (r.forwarded) { cbRef.current.onChanged(); if (mounted.current) cbRef.current.onOpenChat(r.chat.chatId); return; }
    if (!mounted.current) { cbRef.current.onChanged(); return; }
    goOn(r, from);
  }

  async function send(body = text) {
    const t = body.trim();
    if (!t || problem || unknownAi || drafts.isSending(draftKey)) return;
    drafts.begin(draftKey); setErr(null); setWarn([]); setTermBlocked(null); setCardBlocked(null);
    // 새 세션, 이어하기, 끝난 채팅을 같은 세션으로 다시 — 이어할 세션 ID
    const resume = sidNow();
    try {
      if (chatId && v.state !== 'ended') {
        // 서버가 AI 를 다시 띄워 보낼 때는 몇 초 걸린다(등록하기 전에 연 대화에 맡기는 도구를 붙인다)
        setPosting('now');
        const slow = setTimeout(() => setPosting((p) => p && 'slow'), 300);
        try {
          const r = await api.send(chatId, t);
          if (r.chat.chatId !== chatId && r.chat.sessionId) drafts.link(r.chat.chatId, r.chat.sessionId);
          drafts.sent(draftKey, body);
          if (r.chat.chatId === chatId) setWarn(r.warnings); else if (mounted.current) goOn(r, draftKey); else cbRef.current.onChanged();
        } finally { clearTimeout(slow); setPosting(null); }
      } else {
        await start(body, resume);
      }
      goDown(); // 내가 보낸 글은 보여 준다
    } catch (e: any) {
      // 409 는 서버가 준 reason 으로만 가른다(목록을 다시 읽으면 그사이 바뀐 상태와 경쟁한다). 입력 글은 그대로 둔다
      const a = conflictAction(e, resume ?? null);
      if (a?.kind === 'go-chat') { if (resume) drafts.link(a.chatId, resume); setCardBlocked({ chatId: a.chatId, message: a.message }); } // 그 채팅으로 가면 같은 글이 보인다
      else if (a?.kind === 'terminal') setTermBlocked({ text: body === text ? null : body, sid: a.sid });
      else setErr(e.message);
    } finally { drafts.end(draftKey); }
  }

  async function forgetAndRetry() {
    if (!termBlocked || drafts.isSending(draftKey)) return;
    drafts.begin(draftKey); setErr(null);
    try {
      await api.forgetTerminal(projectId, termBlocked.sid);
      const body = termBlocked.text ?? text;   // 막힌 뒤 고쳐 썼으면 고친 글을 보낸다. 다 지웠으면 보내지 않는다
      if (body.trim()) await start(body, termBlocked.sid);
      setTermBlocked(null); goDown();
    } catch (e: any) { setErr(e.message); } finally { drafts.end(draftKey); }
  }

  const reply = async (r: CardReply) => { if (chatId) await api.respond(chatId, r); };
  const openTerm = sessionId && isClaude ? () => props.onTerminal(sessionId) : null;

  // 위 줄 상태: 왼쪽 목록과 같은 말. 끝났거나 서버가 꺼져 지금 상태를 모르면 비운다(한도는 막힘 안내와 목록 아래 막대가 말한다)
  const status = down ? { text: '', cls: '' } : posting === 'slow' ? { text: '작업 중', cls: 's-run' } : v.state === 'waiting' || runs.some(isAsking) ? { text: '확인 필요', cls: 's-ask' } : running || runs.some(isActive) ? { text: '작업 중', cls: 's-run' } : { text: '', cls: '' };
  const said = new Set(v.items.flatMap((x) => (x.k === 'notice' ? [x.message] : []))); // 대화에 이미 나온 경고는 입력창 위에 또 쓰지 않는다

  // 메시지 줄
  const rows: ReactNode[] = [];
  let prevUser = true;
  for (const it of v.items) {
    if (it.k === 'user') { rows.push(<Bubble key={it.key} text={it.text} unsent={it.unsent} />); prevUser = true; continue; }
    if (it.k === 'auto') { rows.push(<div key={it.key} className="c-done c-done-line"><Mark kind="ok" /><span data-testid="auto-allowed">자동 허용: <Safe text={other ? it.summary.replace(/^(execute|exec_command) /, '') : it.summary} /></span></div>); continue; }
    if (it.k === 'notice') {
      if (it.code === 'limit-rejected' && gate.kind !== 'open') continue; // 아래 한도 안내가 같은 말을 한다
      const msg = it.message.replace(/\((five_hour|seven_day)\)/, (_, w) => `(${windowName(w)})`);
      rows.push(it.level === 'info' ? <p key={it.key} className="c-line">{msg}</p> : <Line key={it.key} level={it.level}>{msg}</Line>);
      continue;
    }
    if (prevUser) rows.push(<AiLabel key={`l${it.key}`} name={name} />);
    prevUser = false;
    if (it.k === 'text') rows.push(<div key={it.key} data-testid="assistant-text" data-final={it.final}><Markdown text={it.text} /></div>);
    else if (it.k === 'tools') rows.push(<Tools key={it.key} tools={it.tools} workers={v.workers} titleOf={titleOf} />);
    else if (it.k === 'workers') rows.push(<Workers key={it.key} ids={it.ids} workers={v.workers} now={now} />);
    else if (it.card.kind === 'question') rows.push(<QuestionCard key={it.key} card={it.card} resolved={it.resolved} onReply={reply} canDecline={!!other} />);
    else if (it.card.kind === 'permission') rows.push(<PermissionCard key={it.key} card={it.card} resolved={it.resolved} cwd={props.projectPath} onReply={reply} ai={other} denyNote={ai === 'codex' ? '거부하면 이번 작업도 멈춘다' : undefined} />);
    else if (!it.resolved) rows.push(<UnknownCard key={it.key} card={it.card} onTerminal={openTerm} ai={other} />);
    else rows.push(<div key={it.key} className="c-done c-done-line" data-testid="unknown-card"><Mark kind="dash" /><span>채팅에서 다룰 수 없는 요청</span><span className="c-result" data-testid="card-result">{resolvedText(it.resolved)}</span></div>);
  }

  const limitCard = rej && (
    <Line level="error" testid="limit-rejected">
      {other ? meterName(name, rej.window) : windowName(rej.window)} 한도를 다 썼다. {rej.resetsAt ? `${clock(rej.resetsAt)}에 다시 열린다.` : '다시 열리는 시각은 모른다.'} 채팅·터미널 둘 다 같은 한도라 기다려야 한다.
    </Line>
  );
  const hasText = !!text.trim();
  const why = unknownAi ? '어느 AI의 세션인지 알아야 보낼 수 있다' : problem ? '위 안내대로 하면 보낼 수 있다' : '보내기';
  const runAsk = runs.filter((r) => askId(r) !== null).map((r) => r.title).join(', ');
  return (
    <div className="r-split">
    <main ref={mainRef} className={`pmain${empty ? ' is-new' : ''}`}>
      <div className={`bar-top${empty ? ' only-menu' : ''}`}>
        {props.menu}
        {!empty && (
          <div className="c-head">
            <h1 className="chat-title" data-testid="chat-title" title={title}>{title}</h1>
            <span className="c-proj ell">{props.projectName}</span>
          </div>
        )}
        {!empty && isClaude && mode && <span className="badge" data-testid="mode-badge">{mode === '모드 없음' ? mode : `모드: ${mode}`}</span>}
        {!empty && !!other && v.permission && <PermissionBadge mode={v.permission} />}
        {!empty && <span className={`c-status ${status.cls}`} data-testid="chat-status" data-state={v.state ?? ''}>{status.text}</span>}
        {hasRuns && wide && <button ref={runsBtn} type="button" className="btn ghost" data-testid="runs-button" aria-expanded={beside} aria-controls="runs" onClick={() => { if (beside) closeBeside(); else setClosed(false); }}>맡긴 일 {runs.length}</button>}
        {openTerm && <button type="button" className="btn ghost" onClick={openTerm}>터미널로 열기</button>}
      </div>
      {empty ? props.newHead : <div ref={chatRef} className="chat" aria-live="polite">
        <div className="chat-inner">
          {down && <Line level="error" testid="server-down">{SERVER_DOWN}</Line>}
          {(resumeSid || (attachedSid && !isClaude)) && !past && !pastErr && !lostNow && <p className="hint" role="status">{other ? '지난 기록을 불러오는 중…' : '지난 기록을 읽는 중…'}</p>}
          {lostNow?.kind === 'none' && <Line level="error" testid="no-session">이 프로젝트에 없는 세션이다</Line>}
          {pastErr && <Line level="error">{pastErr}</Line>}
          {!!past?.length && <PastItems items={past} name={name} titleOf={titleOf} />}
          {rows}
          {posting === 'slow' && <p className="hint" role="status" data-testid="posting">보내는 중…</p>}
          {limitCard}
        </div>
      </div>}
      <div className="composer-wrap">
        {!empty && away && <button type="button" className="btn small c-down" onClick={goDown}><Arrow down />아래로</button>}
        <span className="sr-only" aria-live="assertive" data-testid="card-live">
          {pend && `확인 필요: ${pend.kind === 'permission' ? permTitle(pend.toolName, pend.input, pend.changes) : pend.kind === 'question' ? pend.questions.map((q) => q.question).join(' / ') : ''}`}
          {runAsk && ` 맡긴 일 확인 필요: ${runAsk}`}
        </span>
        {empty && limitCard}
        {gate.kind === 'warn' && <Line level="warn" testid="limit-warn">{LIMIT_WARN}</Line>}
        {warn.filter((w) => !said.has(w) && !(gate.kind === 'warn' && w.startsWith(LIMIT_WARN))).map((w, i) => <Line key={i} level="warn">{w}</Line>)}
        {termBlocked && (
          <div className="c-line warn" role="alert">
            <Mark kind="warn" />
            <span>이 세션은 터미널에서 열려 있다. 터미널을 닫은 뒤 이어한다.</span>
            <button type="button" className="btn small" disabled={sending} onClick={forgetAndRetry}>이미 닫았다</button>
          </div>
        )}
        {cardBlocked && (
          <div className="c-line warn" data-testid="card-blocked">
            <Mark kind="warn" />
            <span>{cardBlocked.message}</span>
            <button type="button" className="btn small" onClick={() => props.onOpenChat(cardBlocked.chatId)}>그 채팅으로 가기</button>
          </div>
        )}
        {err && <Line level="error">{err}</Line>}
        {runsErr && <Line level="error" testid="runs-error">{runsErr}</Line>}
        {lostNow && <SessionProblem lost={lostNow} ais={ais} looking={looking} onRetry={() => { setTries((t) => t + 1); recheck(); }} />}
        {askAgain && aiInfo ? <AiProblem ai={aiInfo} ais={ais} /> : v.loginLost && aiInfo && <LoginLost ai={aiInfo} />}
        {hasRuns && !wide && <RunsLine runs={runs} off={runsOff} open={overlay} onOpen={() => setOver(true)} btn={lineRef} />}
        <div className="composer">
          <label htmlFor="composer" className="sr-only">메시지</label>
          <textarea ref={areaRef} id="composer" rows={2} placeholder={empty ? '할 일을 적으면 바로 시작한다' : '이어서 말하기'} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!rej) void send(); } }} />
          <div className="c-row">
            <AiMark ai={ai ?? ''} name={name} />
            {canPick ? ai !== null && props.options(ai) : <span className="c-model" data-testid="chat-model" title={mainModel ?? undefined}>{[...(other ? [name] : []), ...(mainModel ? [modelName(mainModel)] : other ? [] : [name])].join(' · ')}{mainEffort ? ` · ${effortName(mainEffort)}` : ''}</span>}
            {props.hasKit && isClaude && <button type="button" className="btn small ghost" onClick={() => { if (!text.startsWith('/jh-kit:start')) setText(`/jh-kit:start ${text}`); areaRef.current?.focus(); }}>/jh-kit:start</button>}
            <div className="spacer" />
            {chatId && running && <button type="button" className="btn c-stop" onClick={() => { api.interrupt(chatId).catch((e) => setErr(e.message)); }}><Stop />중단</button>}
            {(!running || hasText) && <button type="button" className="btn primary c-send" aria-label="보내기" title={why} aria-describedby={problem || lostNow?.kind === 'unsure' ? PROBLEM_ID : undefined} disabled={!hasText || sending || !!rej || !!problem || unknownAi} onClick={() => void send()}><Arrow /></button>}
          </div>
        </div>
        {empty && props.newFoot}
      </div>
    </main>
    {overlay && <div className="r-scrim" role="presentation" onClick={closeOver} />}
    {(beside || overlay) && <RunsPanel runs={runs} ais={ais} projectPath={props.projectPath} acts={acts} off={runsOff} wide={wide} asks={asks} onClose={wide ? closeBeside : closeOver} />}
    </div>
  );
}
