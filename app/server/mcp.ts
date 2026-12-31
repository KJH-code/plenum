// 지휘하는 AI 가 쓰는 도구 서버: POST /mcp (MCP streamable HTTP, 세션 없음). 규격이 바뀌면 이 파일만 고친다.
// /api/ 밖이라 앱 열쇠가 아니라 채팅마다 다른 비밀 값(MCP_KEY_HEADER)으로 막는다. Host 검사는 app.ts 가 먼저 한다.
// 오래 기다리는 도구는 SSE 로 머리를 바로 보낸다: Claude 는 60초 안에 첫 글자가 없으면 끊는다. 설명과 답은 영어, 이름·제목·말은 받은 그대로다.
import type http from 'node:http';
import { MCP_KEY_HEADER, type ChatManager } from './chat.ts';
import type { RunInfo } from './chatTypes.ts';
import { UserError } from './errors.ts';
import type { OrchestraServer } from './orchestra.ts';
import type { MergeResult } from './orchestraTypes.ts';
import { APP_VERSION } from './provider/config.ts';

const BODY_MAX = 1024 * 1024;
const PING_MS = 15000;
const HEAD = 4000, TAIL = 2000;                 // 워커의 마지막 말
const FILES = 50;
const LEFT_FILES = 10;
export const REVIEW_MAX = 60000;

export const INSTRUCTIONS = 'Plenum lets you hand tasks to other AI workers that the user registered. Use it when the user asks to delegate, split work, run things in parallel, or names a worker. '
  + 'Call list_workers first. Start every independent task with start_worker, giving tasks that run at the same time different files to change, then call wait_workers until nothing is running. '
  + 'Check each result with review_run and merge it with merge_run, which asks the user. Never copy or apply a worker\'s changes yourself unless merge_run reports a conflict.';

const S = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const RUN = { run: str('run id from start_worker') };
// 세 칸이 다 있어야 Codex 가 도구마다 카드를 띄우지 않는다
const hints = (readOnlyHint: boolean) => ({ readOnlyHint, destructiveHint: false, openWorldHint: false });
export const TOOLS = [
  { name: 'list_workers', annotations: hints(true), inputSchema: S({}), description: 'List the AI workers the user registered in Plenum: what each one is good at and what it may change.' },
  {
    name: 'start_worker', annotations: hints(false),
    description: 'Hand one self-contained task to a registered worker. Returns a run id at once while the worker keeps running. The worker cannot see this conversation, so put the goal, the relevant files, the constraints and how to check the result into `task`, and use paths relative to the project. '
      + 'To run tasks in parallel, call start_worker once per task first, then wait_workers. Tasks that run at the same time must change different files, because the second change to the same file will conflict. At most 3 run at once. '
      + 'A worker that writes in a separate copy sees the current files, including uncommitted ones, but not the git history or installed libraries.',
    inputSchema: S({ worker: str('name from list_workers'), title: str('short label the user sees, in the user\'s language'), task: str('the full task') }, ['worker', 'title', 'task']),
  },
  {
    name: 'wait_workers', annotations: hints(true), inputSchema: S({}),
    description: 'Wait until any of your runs finishes or needs the user, for up to 4 minutes, and return every run that finished since the last call. If `running` is not empty, call wait_workers again. Changes made in a separate copy have not reached the project yet: check them with review_run, then call merge_run.',
  },
  {
    name: 'review_run', annotations: hints(true),
    description: 'Show what a finished run changed, as a diff, and the last message of the worker. Works again later, for any run of this conversation. For a large change, ask for one file at a time.',
    inputSchema: S({ ...RUN, file: str('only this file, as listed in `files`'), from: { type: 'integer', minimum: 0, description: 'continue a long diff from this character' } }, ['run']),
  },
  {
    name: 'merge_run', annotations: hints(false),
    inputSchema: S({ ...RUN, resolved: { type: 'boolean', description: 'true only after a conflict, when you have carried all of the changes over to the project files yourself and nothing is left to merge' } }, ['run']),
    description: 'Merge a finished run into the project. Plenum shows the user the changes and applies them only if the user agrees, either all of them or none. If the user has not answered after 4 minutes the result is `waiting_for_user`; call merge_run again to keep waiting. After a `conflict`, adjust the project files yourself and then call it once more with `resolved`: true, which only records that the run is settled.',
  },
  { name: 'stop_worker', annotations: hints(false), inputSchema: S(RUN, ['run']), description: 'Stop one run. Changes it already made in a separate copy are kept and reported.' },
];

// ── 결과의 모양 ──
// 이모지 같은 두 칸짜리 글자의 가운데를 자르지 않는다
const at = (s: string, i: number) => (i > 0 && i < s.length && /[\udc00-\udfff]/.test(s[i]) && /[\ud800-\udbff]/.test(s[i - 1]) ? i - 1 : i);
export function shorten(s: string): string {
  if (s.length <= HEAD + TAIL) return s;
  const a = at(s, HEAD), b = at(s, s.length - TAIL);
  return `${s.slice(0, a)}\n[... ${b - a} characters left out; the user can read all of it in Plenum ...]\n${s.slice(b)}`;
}
const seconds = (r: RunInfo) => Math.max(0, Math.round(((r.endedAt ?? Date.now()) - r.startedAt) / 1000));
// 합치기에 안 들어가는 파일과, 원래대로 돌려놓지 못한 파일. 없으면 빈 것
function extras(c: RunInfo['changes'] | undefined): Record<string, unknown> {
  return {
    ...(c?.leftover ? { left_out: {
      count: c.leftover, files: (c.left?.files ?? []).slice(0, LEFT_FILES), ...(c.left ? { folder: c.left.dir } : {}),
      why: 'Git ignores these files, so merging does not bring them into the project. They exist only in this folder. If the user needs them, tell the user and copy them from there.',
    } } : {}),
    ...(c?.unsure ? { project_state: { known: false, originals: c.unsure.dir, why: `Plenum could not check how much of a merge or undo reached the project: ${c.unsure.why}. Project files may be changed.` } } : {}),
    ...(c?.stuck ? { not_restored: { files: c.stuck.files.slice(0, FILES), originals: c.stuck.dir, why: 'A merge or undo failed partway and Plenum could not put these project files back. Their original content is in the `originals` folder. Tell the user.' } } : {}),
  };
}
const UNSURE = 'Nobody knows how much of this run is in the project now (see project_state). Do not say that the project is unchanged or that the changes are in it, and do not edit those files yourself. Tell the user the reason; the panel of delegated tasks in Plenum says what to do.';
const STUCK = 'A merge or undo stopped partway, and some project files could not be put back (see not_restored). Do not say that the project is unchanged, and do not edit those files yourself. Tell the user which files and where the originals are.';
function nextOf(r: RunInfo): string {
  const merge = r.changes?.merge;
  if (r.changes?.stuck && merge !== 'by-hand') return 'Some project files are not in their original state (see not_restored). Tell the user before you do anything else with this run.';
  if (r.changes?.unsure && merge !== 'by-hand') return UNSURE;
  if (merge === 'none') return 'It changed nothing that can be merged. Its files exist only in the separate copy (see left_out).';
  if (merge === 'pending' || merge === 'undone') return `The project is unchanged so far. Call review_run, then merge_run.${r.state === 'done' ? '' : ' The work may be incomplete.'}`;
  if (merge === 'merged') return 'Already merged into the project.';
  if (merge === 'by-hand') return 'Its changes were already carried over to the project by hand, so there is nothing left to merge.';
  if (merge === null && r.changes?.onlyRan) return 'This worker ran commands directly in the project folder and did not use a tool that edits files, so Plenum does not know whether any file changed. Check the files there; there is nothing to merge.';
  if (merge === null) return 'This worker wrote directly in the project folder. Check the files there; there is nothing to merge.';
  switch (r.reason) {
    case null: return 'It changed no files, so there is nothing to merge.';
    case 'login': case 'start': return 'Tell the user what is wrong (see notes), or use another worker.';
    case 'copy': return 'Plenum could not make the separate copy this worker needs. The reason is in notes. Tell the user, or do the task yourself.';
    case 'limit': return 'This worker has no usage left for now. Use another worker or do the task yourself.';
    case 'denied': return 'Something it asked for was refused. Start it again with a task that does not need that, or ask the user.';
    case 'user-stopped': return 'The user stopped it. Ask before starting it again.';
    default: return 'It changed no files. Start it again or do the task yourself.';
  }
}
export function finishedRun(r: RunInfo): Record<string, unknown> {
  const files = r.changes?.files ?? [];
  return {
    run: r.id, worker: r.worker, title: r.title, state: r.state, ...(r.reason ? { reason: r.reason } : {}), seconds: seconds(r), message: r.message === null ? null : shorten(r.message),
    files: files.slice(0, FILES).map((f) => (f.from ? `${f.op} ${f.from} -> ${f.path}` : `${f.op} ${f.path}`)), ...(files.length > FILES ? { more_files: files.length - FILES } : {}), ...extras(r.changes),
    ...(r.notes.length ? { notes: r.notes } : {}), next: nextOf(r),
  };
}
function runningRun(r: RunInfo): Record<string, unknown> {
  const asks = r.card !== null || r.ask !== null;
  return {
    run: r.id, worker: r.worker, title: r.title, state: asks ? 'waiting_for_user' : r.state, seconds: seconds(r), ...(r.activity && !asks ? { doing: r.activity } : {}),
    ...(asks ? { next: 'This worker needs an answer from the user. Tell the user to answer the card in the panel of delegated tasks in Plenum, then call wait_workers again.' } : {}),
  };
}
// 폴더가 그대로인지, 합쳐졌는지는 답(r)이 아니라 지금 상태(changes)가 안다. 어긋나면 상태를 말한다
export function mergeText(r: MergeResult, changes?: RunInfo['changes']): Record<string, unknown> {
  const wrong = r.state === 'waiting_for_user' ? null : changes?.unsure ? UNSURE : changes?.stuck && r.state !== 'conflict' ? STUCK : null;
  if (wrong) return {
    state: changes?.unsure && r.state !== 'denied' ? 'unknown' : r.state, ...('files' in r ? { files: r.files } : {}), ...('why' in r ? { reason: r.why } : {}), ...extras({ ...changes!, leftover: 0 }),
    next: r.state === 'denied' ? `The user refused. Ask the user what to change instead of merging again. ${wrong}` : r.state === 'blocked' ? `${wrong} After the user fixes the reason, call merge_run again.` : wrong,
  };
  switch (r.state) {
    case 'merged': return { state: 'merged', ...extras(changes), next: 'The changes are in the project now. Check that they work together with the rest.' };
    case 'denied': return { state: 'denied', next: 'The user refused. The project is unchanged. Ask the user what to change instead of merging again.' };
    case 'nothing': return { state: 'nothing', ...extras(changes), next: 'This run has no changes to merge.' };
    case 'waiting_for_user': return { state: 'waiting_for_user', next: 'The user has not answered the merge card yet. Tell the user it is waiting in Plenum, then call merge_run again to keep waiting.' };
    case 'blocked': return {
      state: 'blocked', files: r.files, reason: r.why,
      next: 'Nothing was merged, because Plenum could not move these files. This is not a content conflict, so do not merge by hand. Tell the user the reason, and call merge_run again after they fix it.',
    };
    case 'conflict': return {
      state: 'conflict', files: r.files, ...extras(changes?.stuck ? { ...changes, leftover: 0 } : null),
      next: (changes?.stuck ? 'An earlier merge or undo left some project files changed (see not_restored). Tell the user about them. ' : '') + 'Nothing was merged, because these files also changed in the project after the task started. Look at the changes with review_run, carry their intent over to the project files yourself with your own tools, keeping what is there now. Carry over the other files of this run too, since none of them were merged. When all of it is in the project, call merge_run with `resolved`: true, and then tell the user what you adjusted and how.',
    };
  }
}

const BY_HAND = { state: 'by_hand', next: 'This run is settled: its changes were carried over by hand and there is nothing left to merge.' };

// ── 도구 ──
class ToolError extends Error {}
interface Outcome { value: unknown; delivered?(): void }
type Args = Record<string, unknown>;
const SLOW = new Set(['wait_workers', 'merge_run']);

async function callTool(name: string, a: Args, chatId: string, orchestra: OrchestraServer, signal: AbortSignal): Promise<Outcome> {
  const need = (k: string): string => { const v = a[k]; if (typeof v !== 'string' || !v.trim()) throw new ToolError(`\`${k}\` must be a non-empty string. Call ${name} again with it.`); return v; };
  switch (name) {
    case 'list_workers': {
      const workers = await orchestra.list();
      return { value: { workers, ...(workers.length ? {} : { next: 'No worker is turned on. Do the work yourself, or tell the user to add one in Plenum settings.' }) } };
    }
    case 'start_worker': {
      const r = await orchestra.start(chatId, { worker: need('worker'), title: need('title'), task: need('task') });
      return { value: { run: r.id, state: r.state, next: 'Start the other independent tasks now, then call wait_workers.' } };
    }
    case 'wait_workers': {
      const r = await orchestra.wait(chatId, signal);
      const next = r.running.length ? 'Some runs are still going. Handle the finished ones, then call wait_workers again.' : r.finished.length ? 'Nothing is running any more.' : 'Nothing is running and there is nothing new. Use start_worker to start a task. To read an earlier result again, call review_run with its run id.';
      return { value: { finished: r.finished.map(finishedRun), running: r.running.map(runningRun), next }, delivered: r.delivered };
    }
    case 'review_run': {
      const run = need('run'), file = a.file === undefined || a.file === null || a.file === '' ? undefined : need('file');
      const from = a.from ?? 0;
      if (typeof from !== 'number' || !Number.isInteger(from) || from < 0) throw new ToolError('`from` must be a whole number, 0 or more.');
      const text = await orchestra.review(chatId, run, file);
      if (from > 0 && from >= text.length) throw new ToolError(`The diff is only ${text.length} characters long. Call review_run with a smaller \`from\`.`);
      const start = at(text, from), end = at(text, Math.min(text.length, start + REVIEW_MAX));
      return { value: end < text.length ? `${text.slice(start, end)}\n[... cut at character ${end} of ${text.length}. Call review_run again with ${file ? 'the same `file` and ' : ''}\`from\`: ${end} to continue${file ? '' : ', or with `file` to see one file'} ...]` : text.slice(start) };
    }
    case 'merge_run': {
      const run = need('run'), { resolved } = a;
      if (resolved !== undefined && resolved !== null && typeof resolved !== 'boolean') throw new ToolError('`resolved` must be true or false.');
      if (orchestra.own(chatId, run).changes?.merge === 'by-hand') return { value: BY_HAND };
      if (resolved) { await orchestra.byHand(run, { leaderChatId: chatId }); return { value: BY_HAND }; }
      const r = await orchestra.merge(chatId, run, signal);
      return { value: mergeText(r, orchestra.get(run.trim())?.changes) };
    }
    case 'stop_worker': {
      const { id } = orchestra.own(chatId, need('run'));
      const r = await orchestra.stop(id, 'leader');
      return { value: finishedRun(r), delivered: () => orchestra.told(chatId, [id]) };
    }
    default: throw new ToolError(`There is no tool named "${name}".`);
  }
}

// ── HTTP ──
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
type Id = string | number;
const isId = (v: unknown): v is Id => typeof v === 'string' || typeof v === 'number';

function json(res: http.ServerResponse, status: number, body: unknown, done?: () => void) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body), done);
}
const rpcError = (id: Id | null, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

export interface McpOptions { orchestra: OrchestraServer; chats: Pick<ChatManager, 'mcpReady'>; pingMs?: number }
export function createMcp({ orchestra, chats, pingMs = PING_MS }: McpOptions) {
  // 기다리는 요청. 요청 번호는 프로세스마다 1부터라 채팅과 같이 찾는다
  const open = new Map<string, Set<AbortController>>();
  const keyOf = (chatId: string, id: unknown) => `${chatId} ${JSON.stringify(id)}`;

  async function call(req: http.IncomingMessage, res: http.ServerResponse, chatId: string, id: Id, params: unknown) {
    const p = isObj(params) ? params : {}, name = String(p.name ?? '');
    if (!TOOLS.some((t) => t.name === name)) return json(res, 200, rpcError(id, -32602, `Unknown tool: ${name.slice(0, 60)}`));
    const stop = new AbortController(), k = keyOf(chatId, id), mine = open.get(k) ?? new Set();
    open.set(k, mine.add(stop));
    res.once('close', () => { if (!res.writableFinished) stop.abort(); });
    const slow = SLOW.has(name);
    let ping: NodeJS.Timeout | undefined;
    if (slow) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
      res.write(': waiting\n\n');
      ping = setInterval(() => res.write(': waiting\n\n'), pingMs);
    }
    let out: Outcome, isError = false;
    try { out = await callTool(name, isObj(p.arguments) ? p.arguments : {}, chatId, orchestra, stop.signal); } catch (e: any) {
      isError = true;
      out = { value: e instanceof ToolError || e instanceof UserError ? e.message : `Plenum failed: ${e?.message ?? e}. Try once more; if it fails again, tell the user.` };
    }
    clearInterval(ping);
    mine.delete(stop);
    if (!mine.size && open.get(k) === mine) open.delete(k);
    // 취소한 요청에는 답하지 않는다. 결과는 다음에 다시 준다
    if (stop.signal.aborted) { if (!slow && !res.headersSent) res.writeHead(202); res.end(); return; }
    const text = typeof out.value === 'string' ? out.value : JSON.stringify(out.value);
    const body = { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], ...(isError ? { isError } : {}) } };
    const done = () => { if (!stop.signal.aborted) out.delivered?.(); };
    if (slow) res.end(`event: message\ndata: ${JSON.stringify(body)}\n\n`, done); else json(res, 200, body, done);
  }

  return async function handleMcp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); req.resume(); return json(res, 405, { error: 'Use POST.' }); }
    // 브라우저의 다른 사이트가 보낸 것이다. 도구를 쓰는 프로그램은 Origin 을 안 보낸다
    const key = req.headers[MCP_KEY_HEADER.toLowerCase()];
    const chatId = req.headers.origin === undefined && typeof key === 'string' ? orchestra.chatOf(key) : null;
    if (chatId === null) { req.resume(); return json(res, 403, { error: 'This request is not from a Plenum conversation that can start workers.' }); }

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > BODY_MAX) { res.setHeader('Connection', 'close'); return json(res, 413, rpcError(null, -32600, 'The request is larger than 1 MB. Send a shorter task.')); }
      chunks.push(c as Buffer);
    }
    let m: unknown;
    try { m = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, rpcError(null, -32700, 'Parse error')); }
    if (Array.isArray(m)) return json(res, 400, rpcError(null, -32600, 'Batches are not supported. Send one message per request.'));
    if (!isObj(m)) return json(res, 400, rpcError(null, -32600, 'Invalid Request'));
    if (typeof m.method !== 'string') { // 우리가 보낸 요청이 없으니 답도 버린다
      if ('result' in m || 'error' in m) { res.writeHead(202); res.end(); return; }
      return json(res, 400, rpcError(isId(m.id) ? m.id : null, -32600, 'Invalid Request'));
    }
    if (m.id === undefined) {
      if (m.method === 'notifications/cancelled' && isObj(m.params)) for (const c of open.get(keyOf(chatId, m.params.requestId)) ?? []) c.abort();
      res.writeHead(202);
      res.end();
      return;
    }
    if (!isId(m.id)) return json(res, 400, rpcError(null, -32600, 'Invalid Request'));
    const ok = (result: unknown) => json(res, 200, { jsonrpc: '2.0', id: m.id, result });
    switch (m.method) {
      case 'initialize':
        chats.mcpReady(chatId);
        return ok({ protocolVersion: typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'plenum', version: APP_VERSION }, instructions: INSTRUCTIONS });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': return call(req, res, chatId, m.id, m.params);
      default: return json(res, 200, rpcError(m.id, -32601, 'Method not found'));
    }
  };
}
