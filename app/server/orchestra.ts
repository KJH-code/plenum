// 지휘: 채팅 중인 AI(지휘자)가 맡긴 일을 돌린다. 워커도 채팅이고(chat.ts), 쓰는 일은 복사본에서 한다(copies.ts).
// 도구로 내보내는 것은 mcp.ts, 화면의 단추는 workerRoutes.ts. 지휘자가 읽는 오류는 영어, 화면이 읽는 오류는 한국어다.
//
// <설정 폴더>/runs.json = { version: 1, runs: Rec[] }. 자기 일만 고쳐 쓴다(같은 설정 폴더의 다른 서버가 돌리는 일은 그대로 둔다).
// 끌 때 도는 일은 "도는 중"인 채로 남고, 다음에 켤 때 recover() 가 멈춘 것으로 바꾸고 변경을 거둔다. 강제로 꺼졌을 때와 같은 길이다.
// 남기는 기간: 합쳤거나 바뀐 것이 없는 일은 30일, 200개까지(되돌리기 자료도 같이). 안 합친 변경은 기한이 없고 discard(force) 로만 지운다.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatManager } from './chat.ts';
import { limitGate, providerGate, type Card, type Change, type ChatEvent, type ChatInfo, type HiredWorker, type ProviderInfo, type RunChanges, type RunInfo, type RunReason, type RunState, type WorkerPermission } from './chatTypes.ts';
import { loadConfig } from './config.ts';
import { createCopies, type CopiesWithRecover } from './copies.ts';
import { UserError } from './errors.ts';
import type { Copy, MergeResult, NotMoved, Orchestra, WorkerSummary } from './orchestraTypes.ts';
import { isAlive, ownerStartTime, procStartTime } from './proc.ts';
import { findProject } from './projects.ts';
import { loginThen, type ProviderConfig } from './provider/config.ts';
import { inTemp } from './provider/sandbox.ts';
import { hireable, nameKey, readList, readWorkers, saveJson } from './workers.ts';

export const MAX_ACTIVE = 3;                    // 앱 전체에서 동시에
export const KEEP_DAYS = 30;
export const KEEP_RUNS = 200;
const TIMEOUT_SEC = 1800;                       // AI 설정에 worker.timeoutSec 이 없을 때
const WAIT_MS = 240000;                         // Codex 는 도구 하나를 300초에 끊는다
const TEST_MS = 60000;
const ACTIVITY_MS = 1000;
const ALL_CHANGES = 5000;                       // "마저 보기"에 싣는 파일 수
const NOTE_MAX = 500;
const NO_FOLDER = '합치기나 되돌리기가 끊겼는데 프로젝트 폴더가 안 보여서 어디까지 바뀌었는지 모른다';
const NO_JOURNAL = '합친 기록을 읽지 못해서 네 폴더가 어디까지 바뀌었는지 모른다';

export interface OrchestraOptions {
  cfgDir: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  chats: ChatManager;
  providers?(): Promise<ProviderInfo[]>;        // 못 쓰는 AI 를 목록에 알리려고
  copies?: CopiesWithRecover;
  waitMs?: number; testMs?: number; timeoutMs?: number; activityMs?: number; // 테스트가 줄인다
}
export interface OrchestraServer extends Orchestra {
  setPort(port: number): void;                  // listen() 뒤에. 그 전에는 도구를 붙이지 않는다
  own(leaderChatId: string, runId: string): RunInfo;       // 이 지휘자가 맡긴 일이 아니면 던진다
  moving(): boolean;                            // 합치거나 되돌리는 중인가
  told(leaderChatId: string, runIds: string[]): void;      // 지휘자가 결과를 받았다. wait 로 다시 주지 않는다
  changes(runId: string): Promise<{ changes: Change[]; more: number }>;
  test(w: Pick<HiredWorker, 'provider' | 'model' | 'effort'>, signal?: AbortSignal): Promise<{ ok: boolean; message: string; seconds: number }>;
}

// runs.json 에 적는 것
interface Rec {
  run: RunInfo;
  projectId: string;
  leader: string;                               // 지휘하는 채팅
  session: string | null;                       // 그 채팅의 세션. 다시 켜도 바뀌지 않는다
  owner: { pid: number; start: number | null };
  copy: Copy | null;
  commit: string | null;                        // 거둔 변경
  uncollected: boolean;                         // 복사본에 아직 안 거둔 것이 있을 수 있다
  told: boolean;
  op: 'merge' | 'undo' | null;                  // 지금 사용자의 폴더를 바꾸는 중
}
// 도는 동안만
interface Live {
  abort: AbortController;
  going: Promise<void>;
  ending: Promise<void> | null;
  timer?: NodeJS.Timeout;
  cards: Card[];
  asked: Set<string>;                           // 지휘자에게 알린 카드
  error: string | null;                         // AI 가 알린 오류
  started: boolean;                             // 세션이 열렸다
  wrote: boolean;                               // 파일을 고치는 도구를 썼다
  ran: boolean;                                 // 읽기도 고치기도 아닌 도구(명령 등)를 썼다
  sentAt: number;
  later?: NodeJS.Timeout;
}
// 합치기 카드의 답
interface Answer { requestId: string; result: MergeResult | null; error: string | null; old?: boolean } // old: 이 답 뒤에 사용자가 새로 말했다
interface Extra { live: Live | null; busy: boolean; opening: Promise<void> | null; byLeader: boolean; waiting: number; answer: Answer | null }
type Run = Rec & { x: Extra };

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const isActive = (r: Rec) => r.run.state === 'starting' || r.run.state === 'running' || r.run.state === 'waiting';
const say = (e: any): string => String(e?.message ?? e);
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const idleExtra = (): Extra => ({ live: null, busy: false, opening: null, byLeader: false, waiting: 0, answer: null });
const isRec = (v: unknown): v is Rec => isObj(v) && isObj(v.run) && /^r-[0-9a-f]{8}$/.test(v.run.id) && typeof v.run.state === 'string' && Array.isArray(v.run.notes)
  && typeof v.projectId === 'string' && typeof v.leader === 'string' && isObj(v.owner) && (v.copy === null || isObj(v.copy));

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'TodoWrite', 'WebFetch', 'WebSearch', 'ToolSearch', 'read', 'search', 'think', 'fetch']);
const EDIT_TOOL = /^(edit|write|multiedit|notebookedit|delete|move|apply_patch)$/i;
// 지금 하는 일 한 줄
export function activityOf(name: string, input: unknown): string {
  const i = isObj(input) ? input : {};
  const file = typeof i.file_path === 'string' ? base(i.file_path) : Array.isArray(i.paths) && typeof i.paths[0] === 'string' ? `${base(i.paths[0])}${i.paths.length > 1 ? ` 외 ${i.paths.length - 1}개` : ''}` : null;
  if (typeof i.command === 'string') return cut(i.command.replace(/\s+/g, ' ').trim(), 100);
  if (file) return `${file} ${EDIT_TOOL.test(name) ? '고치는 중' : '보는 중'}`;
  if (typeof i.pattern === 'string') return `"${cut(i.pattern, 60)}" 찾는 중`;
  return cut(typeof i.title === 'string' && i.title ? i.title : name, 100);
}

// 워커가 받는 글: 규칙 몇 줄 + 맡긴 글 그대로. tempOff: 임시 폴더에 못 쓰게 띄운다(provider/sandbox.ts inTemp)
export function taskText(permission: WorkerPermission, projectPath: string, notes: string[], task: string, provider: string, platform: NodeJS.Platform, tempOff = false): string {
  const rules = [
    'Another AI gave you this task through Plenum. Nobody can answer questions while you work, so make reasonable choices and say what you chose.',
    ...(permission === 'read' ? ['You may only read files. Do not ask for permission to write or to run commands that change something: the request is refused and ends your work. Write what should be done as text instead.'] : []),
    // Windows 의 Codex 0.180.0 으로 잰 것: 임시 폴더에 못 쓰면(read-only 는 늘) PowerShell 이 제한 모드라 한글이 깨져서 모델에 간다. 보통의 복사본(workspace-write)은 멀쩡하다
    ...((permission === 'read' || tempOff) && platform === 'win32' && provider !== 'claude' ? ['In this sandbox, PowerShell output (Get-Content, Get-ChildItem and so on) garbles non-English characters. Read text with `cmd /c type <file>` or `rg` instead. If you see garbled characters, the output is broken, not the file.'] : []),
    ...(permission === 'copy' ? [
      `You are working in a separate copy of the project, which is your current folder. Read any path that starts with ${projectPath} as the same relative path in the current folder, and never change the original folder.`,
      'The copy has no earlier git history, and installed libraries such as node_modules are not in it, so some tests may not run. Say so instead of trying to repair that.',
      ...(notes.length ? [`Also missing from the copy: ${notes.join(' / ')}`] : []),
    ] : []),
    ...(permission === 'here' ? ['You are working directly in the user\'s project folder. Change only what the task needs.'] : []),
    'Do not commit, push or create branches.',
    'Finish with a short report in the language of the task: what you did, which files you changed, and what you could not check.',
  ];
  return `[Rules]\n${rules.map((r) => `- ${r}`).join('\n')}\n\n[Task]\n${task}`;
}

const MAY: Record<WorkerPermission, string> = {
  read: 'read files only, cannot change anything',
  copy: 'write in a separate copy; nothing reaches the project until you call merge_run',
  here: 'write directly in the project folder, one such task at a time',
};

export function createOrchestra(o: OrchestraOptions): OrchestraServer {
  const { cfgDir, chats } = o;
  const env = o.env ?? process.env, platform = o.platform ?? process.platform;
  const copies = o.copies ?? createCopies({ cfgDir, env });
  const waitMs = o.waitMs ?? WAIT_MS, testMs = o.testMs ?? TEST_MS, activityMs = o.activityMs ?? ACTIVITY_MS;
  const file = path.join(cfgDir, 'runs.json');
  const runs = new Map<string, Run>();
  const keys = new Map<string, string>();       // 지휘자 채팅 → 비밀 값. 메모리에만 있다
  const tests = new Map<string, (ev: ChatEvent) => void>();
  const bells = new Set<() => void>();
  const inflight = new Set<Promise<unknown>>();
  let port: number | null = null;
  let closing = false;
  let start: number | null = null;              // 이 서버의 시작 시각
  void ownerStartTime().then((t) => { start = t; });

  const track = <T>(p: Promise<T>): Promise<T> => { inflight.add(p); const off = () => { inflight.delete(p); }; p.then(off, off); return p; };
  const ring = () => { for (const f of [...bells]) f(); };
  // done 이 참이 되거나 그만두거나 시간이 될 때까지
  function until(done: () => boolean, signal: AbortSignal | null, ms: number | null): Promise<void> {
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const stop = () => { bells.delete(look); clearTimeout(timer); signal?.removeEventListener('abort', stop); resolve(); };
      const look = () => { if (closing || signal?.aborted || done()) stop(); };
      bells.add(look);
      signal?.addEventListener('abort', stop);
      if (ms !== null) timer = setTimeout(stop, ms);
      look();
    });
  }

  // ── 적기 ──
  const plain = ({ x: _, ...rec }: Run): Rec => ({ ...rec, run: { ...rec.run, ask: null, card: null } }); // 카드는 다시 켜면 새로 띄운다
  function rewrite(ids: string[]): void {
    const others = (readList(file, 'runs') as Rec[]).filter((v) => !ids.includes(v?.run?.id));
    const mine = ids.flatMap((id) => { const r = runs.get(id); return r ? [plain(r)] : []; });
    const at = (v: Rec) => Number(v?.run?.startedAt) || 0;
    saveJson(file, { version: 1, runs: [...others, ...mine].sort((a, b) => at(a) - at(b) || (String(a?.run?.id) < String(b?.run?.id) ? -1 : 1)) });
  }
  // 못 적어도 일은 이어 간다. 다음에 바뀔 때 다시 적는다
  function save(r: Run): void { try { rewrite([r.run.id]); } catch (e) { console.error(`Plenum: runs.json 을 쓰지 못했다: ${say(e)}`); } }

  // ── 알리기 ──
  const asking = (r: Rec) => r.run.state === 'waiting' || r.run.ask !== null || r.run.card !== null;
  function count(leader: string): void {
    const mine = [...runs.values()].filter((r) => r.leader === leader);
    try { chats.setRuns(leader, { active: mine.filter(isActive).length, asking: mine.filter(asking).length }); } catch { /* 없는 채팅 */ }
  }
  function emit(r: Run): void {
    if (closing) return;
    const l = r.x.live;
    if (l) { clearTimeout(l.later); l.later = undefined; l.sentAt = Date.now(); }
    count(r.leader);
    try { chats.emitRun(r.leader, r.run, r.session); } catch { /* 없는 채팅(다시 켠 뒤) */ }
    ring();
  }
  // 지금 하는 일은 초당 한 번까지
  function setActivity(r: Run, l: Live, text: string): void {
    if (r.run.activity === text) return;
    r.run.activity = text;
    if (l.later) return;
    const left = l.sentAt + activityMs - Date.now();
    if (left <= 0) emit(r); else { l.later = setTimeout(() => emit(r), left); l.later.unref(); }
  }

  // ── 도는 일 ──
  const providerName = (cfg: ProviderConfig) => (cfg.id === 'claude' ? 'Claude' : cfg.name);
  const gateOf = (provider: string) => (provider === 'claude' ? limitGate(chats.getLimits()) : providerGate(chats.getProviderLimits()[provider]));
  function reasonOf(provider: string, subtype: string, text: string): RunReason {
    if (subtype === 'error/-32000' || /\/login\b|not logged in|로그인이 필요|invalid api key|authentication[_ ]error|unauthorized/i.test(text)) return 'login';
    if (gateOf(provider).kind === 'blocked' || /(usage|rate|session|weekly|hourly) limit|limit reached|quota|한도/i.test(text)) return 'limit';
    return 'ai-error';
  }
  const note = (r: Run, text: string) => { const t = cut(text.trim(), NOTE_MAX); if (t && !r.run.notes.includes(t)) r.run.notes.push(t); };

  function onWorker(r: Run, l: Live, chat: ChatInfo, ev: ChatEvent): void {
    if (ev.type === 'assistant-text' && ev.text.trim()) { r.run.message = ev.text; save(r); } // 멈춘 뒤에 오는 마지막 말도, 강제로 꺼지기 전의 말도 남긴다
    r.run.chatId ??= chat.chatId;
    if (l.ending || closing) return;
    switch (ev.type) {
      case 'init': l.started = true; return;
      case 'state':
        if (ev.state === 'running' && !l.cards.length && r.run.state !== 'running') { r.run.state = 'running'; save(r); emit(r); }
        return;
      case 'tool':
        if (EDIT_TOOL.test(ev.name)) l.wrote = true; else if (!READ_TOOLS.has(ev.name)) l.ran = true;
        setActivity(r, l, activityOf(ev.name, ev.input));
        return;
      case 'card':
        // 처리 못 하는 요청은 이미 거절됐고, 읽기만인 일의 승인 요청은 매니저가 바로 거부한다
        if (ev.card.kind === 'unknown' || (r.run.permission === 'read' && ev.card.kind === 'permission')) return;
        l.cards.push(ev.card);
        r.run.card = l.cards[0];
        r.run.state = 'waiting';
        emit(r);
        return;
      case 'card-resolved': {
        const left = l.cards.filter((c) => c.requestId !== ev.requestId);
        if (left.length === l.cards.length) return;
        l.cards = left;
        r.run.card = left[0] ?? null;
        if (!left.length) r.run.state = 'running';
        emit(r);
        return;
      }
      case 'notice':
        if (ev.level === 'error') l.error = ev.message;
        // 고른 모델이나 노력도를 못 썼다
        else if ([r.run.model, chat.effort].some((v) => v && ev.message.includes(v))) note(r, ev.message);
        return;
      case 'result': {
        if (!ev.isError && ev.subtype !== 'cancelled') { r.run.message ??= ev.text; void end(r, 'done', null); return; }
        if (!ev.isError && ev.denials > 0) { void end(r, 'failed', 'denied'); return; }
        const why = ev.text ?? '';
        if (why) note(r, why);
        const reason = ev.isError ? reasonOf(r.run.provider, ev.subtype, why) : 'ai-error';
        void end(r, 'failed', reason === 'ai-error' && !l.started ? 'start' : reason);
        return;
      }
      case 'exit':
        // 이유는 바로 뒤의 알림에 온다
        queueMicrotask(() => { if (l.error) note(r, l.error); void end(r, 'failed', l.started ? 'exited' : 'start'); });
        return;
    }
  }

  // 복사본의 변경을 거두고, 남길 것이 없으면 폴더를 지운다. 던지지 않는다
  async function gather(r: Run): Promise<void> {
    const { copy } = r;
    if (!copy) return;
    try {
      if (r.uncollected) {
        const take = async () => {
          const got = await copies.collect(copy);
          r.commit = got?.commit ?? null;
          r.run.changes = got && { files: got.files, merge: got.commit ? 'pending' : 'none', conflicts: [], undoable: false, leftover: got.leftover, ...(got.leftover ? { left: { dir: copy.dir, files: got.left } } : {}) };
          return got;
        };
        const got = await take();
        if (got && !got.leftover) { save(r); await copies.removeDir(copy); await take(); } // 지우기 직전에 한 번 더 거둔 것이 마지막이다
        r.uncollected = false;
        save(r);
      }
      if (!r.run.changes) { await copies.discard(copy); r.copy = null; }
    } catch (e) {
      // 거둔 뒤에 폴더만 못 지웠으면 다음에 켤 때 다시 한다. 못 거뒀으면 사용자가 알아야 한다
      if (r.commit) r.uncollected = false;
      else if (r.uncollected) note(r, `바뀐 파일을 거두지 못했다(${say(e)}). 복사본은 그대로 있다: ${copy.dir}. Plenum 을 다시 켜면 다시 거둔다`);
    }
  }

  // 순서: 프로세스를 끝내고 → 거두고 → 폴더를 지우고 → 끝났다고 알린다. 쓰는 중인 파일을 담지 않는다
  function end(r: Run, state: RunState, reason: RunReason | null): Promise<void> {
    const l = r.x.live;
    if (!l || closing) return Promise.resolve();
    return l.ending ??= track((async () => {
      const endedAt = Date.now();
      clearTimeout(l.timer);
      l.abort.abort();
      await l.going;
      if (r.run.chatId) { try { await chats.close(r.run.chatId); } catch { /* 이미 없다 */ } }
      if (closing) return;                      // 다음에 켤 때 recover 가 이어 한다
      await gather(r);
      if (r.run.permission === 'here' && (l.wrote || l.ran)) r.run.changes = { files: [], merge: null, conflicts: [], undoable: false, leftover: 0, ...(l.wrote ? {} : { onlyRan: true }) };
      Object.assign(r.run, { state, reason, endedAt, activity: null, chatId: null, card: null, ask: null });
      clearTimeout(l.later);
      r.x.live = null;
      save(r);
      emit(r);
    })());
  }

  async function go(r: Run, l: Live, cfg: ProviderConfig, project: { id: string; path: string }, w: HiredWorker): Promise<void> {
    const stopped = () => closing || l.abort.signal.aborted;
    try {
      let cwd = project.path;
      if (r.run.permission === 'copy') {
        const got = await copies.create(project, r.run.id);
        if (got.ok) {
          r.copy = got.copy;
          r.uncollected = true;
          for (const n of got.copy.notes) note(r, n);
          cwd = got.copy.dir;
          rewrite([r.run.id]);                  // 못 적으면 시작하지 않는다: 도중에 꺼지면 복사본을 못 찾는다
        } else if (got.problem === 'no-git') {
          if (stopped()) return;
          r.run.ask = { requestId: randomUUID(), kind: 'here', changes: [], more: 0 };
          r.run.state = 'waiting';
          emit(r);
          await until(() => r.run.ask === null, l.abort.signal, null);
          if (stopped()) return;
          // reply() 가 permission 을 here 로 바꿨다. 거부했으면 end() 를 불러 여기 오지 않는다
          save(r);
        } else { note(r, got.message); void end(r, 'failed', 'copy'); return; }
      }
      if (stopped()) return;
      await chats.start(project, { text: taskText(r.run.permission, project.path, r.copy?.notes ?? [], r.run.task, cfg.id, platform, inTemp([cwd, project.path], env, platform)), provider: cfg.id, model: w.model ?? undefined, effort: w.effort ?? undefined },
        { cwd, worker: { runId: r.run.id, leaderChatId: r.leader }, permission: r.run.permission });
    } catch (e: any) {
      note(r, say(e));
      void end(r, 'failed', e instanceof UserError && e.status === 429 ? 'limit' : 'start');
    }
  }

  // 사용자가 새로 말했다: 그 전에 누른 답은 묵은 것이라 다음 merge_run 이 다시 묻는다. 안 맞은 파일은 지금도 안 맞으면 전한다(merge 가 다시 본다)
  const dropOld = (r: Run) => { if (r.x.answer?.result?.state === 'conflict') r.x.answer.old = true; else r.x.answer = null; };

  // ── 채팅의 소식 ──
  chats.onEvent((chat, ev) => {
    if (closing && !(chat.worker && ev.type === 'assistant-text')) return; // 끄는 중에는 마지막 말만 남긴다
    if (chat.worker) {
      tests.get(chat.worker.runId)?.(ev);
      const r = runs.get(chat.worker.runId);
      if (r?.x.live) onWorker(r, r.x.live, chat, ev);
      return;
    }
    if (ev.type === 'exit') {
      keys.delete(chat.chatId);
      for (const r of runs.values()) if (r.leader === chat.chatId && isActive(r)) void end(r, 'stopped', 'leader-closed');
      queueMicrotask(ring);                     // 기다리던 도구도 풀린다
    } else if (ev.type === 'user') {
      for (const r of runs.values()) if (r.leader === chat.chatId) dropOld(r);
    } else if (ev.type === 'init' && chat.sessionId) {
      const sid = chat.sessionId;
      for (const r of runs.values()) if (r.leader === chat.chatId && r.session === null) { r.session = sid; save(r); }
      // 이어하기로 연 대화: 옛 일을 다시 보여 준다. 아직 못 전한 결과는 기다리기가 준다
      const old = [...runs.values()].filter((r) => r.session === sid && r.leader !== chat.chatId);
      for (const r of old) { r.leader = chat.chatId; dropOld(r); }
      if (old.length) queueMicrotask(() => { for (const r of old) { save(r); emit(r); } });
    }
  });
  const alive = (chatId: string): ChatInfo | null => { const c = chats.get(chatId); return c && c.state !== 'ended' && !c.worker ? c : null; };

  // ── 찾기 ──
  function need(runId: string): Run {
    const r = runs.get(runId);
    if (!r) throw new UserError(404, '없는 일이다');
    return r;
  }
  function ownRun(leader: string, runId: string): Run {
    const r = runs.get(String(runId ?? '').trim()), sid = chats.get(leader)?.sessionId;
    if (!r || !(r.leader === leader || (sid && r.session === sid))) throw new UserError(404, `This conversation has no run "${cut(String(runId), 40)}". Use a run id that start_worker returned here.`);
    return r;
  }
  const unmerged = (r: Rec) => r.uncollected || r.run.changes?.merge === 'pending' || r.run.changes?.merge === 'undone';
  const notBusy = (r: Run) => { if (r.x.busy) throw new UserError(409, '이 일의 파일을 옮기는 중이다. 잠깐 뒤에 다시 한다'); };
  const hereBusy = (projectId: string, but?: Run) => [...runs.values()].find((r) => r !== but && isActive(r) && r.projectId === projectId && r.run.permission === 'here');
  const view = (r: Run): RunInfo => structuredClone(r.run);

  // ── 합치기 ──
  function openAsk(r: Run): Promise<void> {
    if (r.run.ask) return Promise.resolve();
    return r.x.opening ??= track((async () => {
      const { changes, more } = await copies.changes(r.copy!, r.commit!);
      if (r.x.busy || !runs.has(r.run.id)) return;
      r.run.ask = { requestId: randomUUID(), kind: 'merge', changes, more };
      r.x.answer = null;
      r.x.byLeader = false;
      emit(r);
    })().finally(() => { r.x.opening = null; }));
  }
  // 사용자의 폴더를 바꾸는 동안. 도중에 꺼지면 op 가 남아 recover 가 안다
  function moving<T>(r: Run, op: 'merge' | 'undo', fn: () => Promise<T>): Promise<T> {
    r.x.busy = true;
    r.op = op;
    save(r);
    return track(fn().finally(() => { r.x.busy = false; r.op = null; save(r); }));
  }
  // 끊긴 합치기를 아직 확인하지 못했다. 폴더가 그대로라고 말하면 안 된다
  const unsure = (r: Rec, why: string): RunChanges['unsure'] => ({ why, dir: path.join(cfgDir, 'runs', r.run.id, 'before', r.commit!.slice(0, 12)) });
  // 합치기·되돌리기의 끝을 적는다. 앞에서 못 옮긴 것(blocked)은 지운다
  async function moved(r: Run, res: { ok: true } | NotMoved, done: Partial<RunChanges>): Promise<void> {
    const c = r.run.changes!;
    let why = NO_FOLDER;
    const stuck = await copies.stuck(r.copy!, r.commit!).catch(() => { why = NO_JOURNAL; return undefined; });
    c.blocked = null;
    if (res.ok) Object.assign(c, done, { conflicts: [] });
    else if (res.blocked) Object.assign(c, { conflicts: [], blocked: { files: res.conflicts, why: res.why ?? res.message } });
    else if (res.conflicts.length) c.conflicts = res.conflicts;
    c.unsure = stuck === undefined ? unsure(r, why) : null;
    if (stuck !== undefined) c.stuck = stuck;
  }
  async function mergeNow(r: Run): Promise<Omit<Answer, 'requestId'>> {
    const got = await moving(r, 'merge', async () => {
      const res = await copies.apply(r.copy!, r.commit!);
      await moved(r, res, { merge: 'merged', undoable: true });
      return res;
    });
    const c = r.run.changes!;
    if (!got.ok && (got.blocked || (!got.conflicts.length && (c.stuck || c.unsure)))) return { result: { state: 'blocked', files: got.conflicts, why: got.why ?? got.message }, error: null };
    return got.ok ? { result: { state: 'merged' }, error: null } : got.conflicts.length ? { result: { state: 'conflict', files: got.conflicts }, error: null } : { result: null, error: got.message };
  }

  // ── 켤 때 ──
  async function otherAlive(owner: Rec['owner']): Promise<boolean> {
    if (!Number.isInteger(owner.pid) || owner.pid <= 0 || owner.pid === process.pid || !isAlive(owner.pid)) return false;
    if (typeof owner.start !== 'number') return true;
    const now = await procStartTime(owner.pid);
    return now === null || Math.abs(now - owner.start) <= 2000;
  }
  function journal(r: Rec): { state: string; stuck?: string[] } | null { // copies.ts 가 적은 합치기의 끝
    try { return JSON.parse(fs.readFileSync(path.join(cfgDir, 'runs', r.run.id, `merge-${r.commit!.slice(0, 12)}.json`), 'utf8')); } catch { return null; }
  }
  const halfway = (r: Rec) => { const s = r.commit ? journal(r)?.state : null; return s === 'applying' || s === 'undoing'; };
  // 합치기 기록과 이 일의 상태를 맞춘다. skipped: 다른 서버가 합치는 중이라 아직 안 돌려놓았다
  async function matchJournal(r: Run, skipped: boolean): Promise<void> {
    const c = r.run.changes, j = r.commit && c ? journal(r) : null, state = j?.state;
    if (!c || !r.copy || !r.commit) { r.op = null; return; }
    if (!r.op && !c.stuck && !j?.stuck && !c.unsure && !halfway(r) && !(c.merge === 'merged' && state === 'undone')) return;
    if (skipped && halfway(r)) { c.unsure = unsure(r, '다른 Plenum이 파일을 옮기는 중이라 어디까지 바뀌었는지 아직 확인하지 못했다'); return; } // 그대로 두고 다음에 켤 때 한다
    let stuck: RunChanges['stuck'];
    try { stuck = await copies.stuck(r.copy, r.commit); } catch { c.unsure = unsure(r, NO_JOURNAL); return; } // 다음에 다시 본다
    if (stuck === undefined) { c.unsure = unsure(r, NO_FOLDER); return; }
    const was = c.stuck || c.unsure;
    c.unsure = null;
    if (r.op || c.merge === 'merged') {
      const merged = state === 'merged' || state === 'undoing', what = r.op === 'merge' ? '합치는' : '되돌리는';
      Object.assign(c, { merge: merged ? 'merged' : r.op === 'merge' ? 'pending' : 'undone', undoable: merged, conflicts: [] });
      if (r.op && stuck) note(r, `${what} 도중에 Plenum 이 꺼졌다. 원래대로 돌려놓지 못한 파일이 있다`);
      else if (r.op === 'merge' && !merged) note(r, '합치는 도중에 Plenum 이 꺼져서 합치기 전으로 돌려놓았다');
    }
    if (was && !stuck) c.blocked = null;
    c.stuck = stuck;
    r.op = null;
  }
  // 0.6.0 을 만드는 동안 적은 기록에는 남은 파일의 이름이 없고, 세지 않는 것(node_modules)까지 세어 두었다. 다시 센다
  async function relist(r: Run): Promise<void> {
    const c = r.run.changes;
    if (!r.copy || !c?.leftover || c.left || !fs.existsSync(r.copy.dir)) return;
    try {
      const got = await copies.collect(r.copy);
      if ((got?.commit ?? null) !== r.commit) return;
      c.leftover = got?.leftover ?? 0;
      if (got?.leftover) c.left = { dir: r.copy.dir, files: got.left };
    } catch { /* 옛 기록 그대로 */ }
  }
  async function recover(): Promise<void> {
    start = await ownerStartTime();
    const all = readList(file, 'runs').filter(isRec), theirs = new Set<Rec>();
    for (const v of all) if (await otherAlive(v.owner)) theirs.add(v);
    // 다른 서버가 지금 합치는 중이면 그것까지 되돌리게 된다. 다음에 켤 때 한다
    const skipped = [...theirs].some((v) => v.op);
    let left: string[] = [];
    if (!skipped) { try { left = await copies.recover(); } catch (e) { console.error(`Plenum: 합치다 만 것을 되돌리지 못했다: ${say(e)}`); } }
    let told = false;
    for (const v of all) {
      if (theirs.has(v) || runs.has(v.run.id)) continue;
      const r: Run = { ...v, owner: { pid: process.pid, start }, x: idleExtra() }, was = isActive(r);
      runs.set(r.run.id, r);
      if (was) {
        // 언제 멈췄는지는 모른다
        Object.assign(r.run, { state: 'stopped', reason: 'server-closed', endedAt: null, activity: null, chatId: null, card: null, ask: null });
        if (r.run.permission === 'here') note(r, '이 폴더에 바로 쓰던 일이다. 일부만 바뀌었을 수 있다');
        // 복사본을 만들다 꺼졌다. 일을 시작하기 전이라 지워도 된다
        if (r.run.permission === 'copy' && !r.copy) await copies.discard({ id: r.run.id, projectId: r.projectId, projectPath: '', gitDir: path.join(cfgDir, 'git', `${r.projectId}.git`), dir: path.join(cfgDir, 'copies', r.run.id), base: '0'.repeat(40), notes: [] }).catch(() => {});
      }
      await matchJournal(r, skipped);
      if (r.run.changes?.stuck || r.run.changes?.unsure) told = true;
      await relist(r);
      await gather(r);
      if (r.copy && r.commit && !r.run.changes?.leftover && fs.existsSync(r.copy.dir)) await copies.removeDir(r.copy).catch(() => {});
      save(r);
    }
    if (left.length && !told) console.error(`Plenum: 합치기 전으로 돌려놓지 못한 파일이 있다: ${left.join(', ')}`);
    await forget();
  }
  // 오래된 것 정리. 안 합친 변경과 복사본에만 남은 파일이 있는 일은 세지도 지우지도 않는다
  async function forget(): Promise<void> {
    const old = Date.now() - KEEP_DAYS * 86400000, at = (r: Rec) => r.run.endedAt ?? r.run.startedAt;
    const settled = [...runs.values()].filter((r) => !isActive(r) && !unmerged(r) && !r.run.changes?.leftover && !r.run.changes?.stuck && !r.run.changes?.unsure && !halfway(r)).sort((a, b) => at(b) - at(a));
    for (const [i, r] of settled.entries()) {
      if (i < KEEP_RUNS && at(r) >= old) continue;
      try { if (r.copy) await copies.discard(r.copy); } catch { continue; }
      runs.delete(r.run.id);
      try { rewrite([r.run.id]); } catch { /* 다음에 */ }
    }
  }

  const self: OrchestraServer = {
    setPort(p) { port = p; },
    leads: (chatId) => [...runs.values()].some((r) => r.leader === chatId && isActive(r)),
    leaderMcp(chatId) {
      for (const id of keys.keys()) if (!alive(id)) keys.delete(id); // 시작하지 못한 채팅의 것
      if (closing || port === null) return null;
      try { if (!readWorkers(cfgDir).some((w) => w.enabled)) return null; } catch { return null; }
      const key = randomBytes(32).toString('hex');
      keys.set(chatId, key);
      return { url: `http://127.0.0.1:${port}/mcp`, key };
    },
    chatOf(key) {
      const hash = (s: string) => createHash('sha256').update(s).digest(), got = hash(String(key));
      let found: string | null = null;
      for (const [id, k] of keys) if (timingSafeEqual(hash(k), got)) found = id;
      return found !== null && alive(found) ? found : null;
    },
    async list() {
      const workers = readWorkers(cfgDir).filter((w) => w.enabled);
      // 확인이 오래 걸리면 기다리지 않는다. 못 쓰는 AI 는 맡겼을 때 이유가 나온다
      let timer: NodeJS.Timeout | undefined;
      const found = await Promise.race([o.providers?.().catch(() => []) ?? [], new Promise<ProviderInfo[]>((r) => { timer = setTimeout(() => r([]), 5000); })]);
      clearTimeout(timer);
      return workers.map((w): WorkerSummary => {
        const p = found.find((x) => x.id === w.provider), gate = gateOf(w.provider);
        let name = w.provider, problem = p?.problem ? p.hint ?? p.problem : undefined;
        try { name = providerName(hireable(cfgDir, w.provider)); } catch (e) { problem = say(e); }
        if (!problem && gate.kind === 'blocked') problem = `usage limit reached until ${new Date(gate.resetsAt * 1000).toISOString()}`;
        return { name: w.name, ai: w.model ? `${name} (${w.model})` : name, good_at: w.job, may: MAY[w.permission], ...(problem ? { problem } : {}) };
      });
    },
    async start(leaderChatId, a) {
      const leader = alive(leaderChatId);
      if (!leader || closing) throw new UserError(409, 'This conversation has ended, so it cannot start workers.');
      const workers = readWorkers(cfgDir).filter((w) => w.enabled), names = workers.map((w) => `"${w.name}"`).join(', ') || 'none';
      const w = workers.find((x) => nameKey(x.name) === nameKey(String(a.worker ?? '')));
      if (!w) throw new UserError(404, `There is no worker named "${cut(String(a.worker ?? ''), 60)}". Use one of these names: ${names}.`);
      const title = String(a.title ?? '').replace(/\s+/g, ' ').trim(), task = typeof a.task === 'string' ? a.task : '';
      if (!title || !task.trim()) throw new UserError(400, 'title and task must not be empty. Call start_worker again with both.');
      const running = [...runs.values()].filter(isActive);
      if (running.length >= MAX_ACTIVE) throw new UserError(429, `${MAX_ACTIVE} workers are already running, which is the limit for the whole app. Call wait_workers, then start this one again.`);
      let cfg: ProviderConfig;
      try { cfg = hireable(cfgDir, w.provider); } catch (e) { throw new UserError(400, `"${w.name}" cannot be used: ${say(e)} Pick another worker, or tell the user to fix it in Plenum settings.`); }
      const gate = gateOf(w.provider);
      if (gate.kind === 'blocked') throw new UserError(429, `"${w.name}" has reached its usage limit until ${new Date(gate.resetsAt * 1000).toISOString()}. Pick another worker or do the task yourself.`);
      const project = findProject(loadConfig(cfgDir), leader.projectId);
      const other = w.permission === 'here' ? hereBusy(project.id) : undefined;
      if (other) throw new UserError(409, `"${other.run.title}" is already writing directly in this project, and only one such task can run at a time. Call wait_workers, then start this one again.`);

      let id: string;
      do id = `r-${randomBytes(4).toString('hex')}`; while (runs.has(id));
      const r: Run = {
        run: {
          id, worker: w.name, provider: w.provider, model: w.model, permission: w.permission, title: cut(title, 200), task, state: 'starting', reason: null, startedAt: Date.now(), endedAt: null,
          activity: null, message: null, chatId: null, card: null, ask: null, changes: null, notes: [],
        },
        projectId: project.id, leader: leaderChatId, session: leader.sessionId || null, owner: { pid: process.pid, start }, copy: null, commit: null, uncollected: false, told: false, op: null, x: idleExtra(),
      };
      const l: Live = { abort: new AbortController(), going: Promise.resolve(), ending: null, cards: [], asked: new Set(), error: null, started: false, wrote: false, ran: false, sentAt: 0 };
      r.x.live = l;
      runs.set(id, r);
      save(r);
      emit(r);
      const ms = Math.min(o.timeoutMs ?? (cfg.worker?.timeoutSec ?? TIMEOUT_SEC) * 1000, 2 ** 31 - 1);
      l.timer = setTimeout(() => { void end(r, 'failed', 'timeout'); }, ms);
      l.timer.unref();
      const first = view(r);
      l.going = track(go(r, l, cfg, { id: project.id, path: project.path }, w));
      return first;
    },
    async wait(leaderChatId, signal) {
      const mine = () => [...runs.values()].filter((r) => r.leader === leaderChatId);
      const finished = () => mine().filter((r) => !isActive(r) && !r.told);
      const askId = (r: Run) => (isActive(r) ? r.run.ask?.requestId ?? r.run.card?.requestId ?? null : null);
      const newAsks = () => mine().filter((r) => { const id = askId(r); return id !== null && !r.x.live?.asked.has(id); });
      await until(() => finished().length > 0 || newAsks().length > 0 || !mine().some(isActive) || !alive(leaderChatId), signal, waitMs);
      if (signal.aborted) return { finished: [], running: [], delivered() { /* 안 줬다 */ } };
      const done = finished(), asks = newAsks().map((r) => ({ l: r.x.live!, id: askId(r)! }));
      return {
        finished: done.map(view), running: mine().filter(isActive).map(view),
        delivered() { self.told(leaderChatId, done.map((r) => r.run.id)); for (const { l, id } of asks) l.asked.add(id); },
      };
    },
    told(leaderChatId, runIds) {
      for (const id of runIds) { const r = runs.get(id); if (r && r.leader === leaderChatId && !r.told && !isActive(r)) { r.told = true; save(r); } }
    },
    own: (leaderChatId, runId) => view(ownRun(leaderChatId, runId)),
    async review(leaderChatId, runId, name) {
      const r = ownRun(leaderChatId, runId), { changes } = r.run;
      if (isActive(r)) throw new UserError(409, 'This run has not finished yet. Call wait_workers first.');
      if (r.uncollected) throw new UserError(409, `Plenum could not collect the changes of this run. Tell the user. ${r.run.notes.join(' ')}`);
      // 끝난 일의 말은 언제든 다시 읽을 수 있다(기다리기는 한 번만 준다)
      const said = r.run.message ? `The worker's last message:\n${r.run.message}` : `The worker left no message.${r.run.notes.length ? ` Notes: ${r.run.notes.join(' / ')}` : ''}`;
      if (r.run.permission === 'here' && changes) return `${changes.onlyRan ? 'This worker ran commands directly in the project folder and did not use a tool that edits files, so Plenum does not know whether any file changed.' : 'This worker wrote directly in the project folder.'} There is nothing to merge. Look at the files there.\n\n${said}`;
      if (!changes) return `This run changed no files, so there is nothing to merge.\n\n${said}`;
      if (changes?.leftover && !r.commit) return `This run changed nothing that can be merged. It only made ${changes.leftover} file(s) that git ignores: ${changes.left?.files.join(', ') ?? '(names unknown)'}. They exist only in this folder: ${changes.left?.dir ?? r.copy?.dir}\n\n${said}`;
      if (!changes || !r.copy || !r.commit) return 'This run changed no files, so there is nothing to review or merge.';
      const diff = await copies.diff(r.copy, r.commit, name);
      return name === undefined ? `${diff}\n\n${said}` : diff;
    },
    async merge(leaderChatId, runId, signal) {
      const r = ownRun(leaderChatId, runId);
      if (isActive(r)) throw new UserError(409, 'This run has not finished yet. Call wait_workers first.');
      if (r.uncollected) throw new UserError(409, `Plenum could not collect the changes of this run. Tell the user. ${r.run.notes.join(' ')}`);
      const give = (a: Answer): MergeResult => {
        r.x.answer = null;
        if (a.result) return a.result;
        throw new UserError(500, `Nothing was merged: ${a.error}. Tell the user, and try merge_run again after that is fixed.`);
      };
      if (r.x.answer?.old && r.copy && r.commit && r.run.changes) {
        // 그 뒤에 사용자가 고쳤을 수 있다. 지금 폴더로 다시 본다
        const files = await copies.clashes(r.copy, r.commit).catch(() => []);
        if (r.x.answer?.old) r.x.answer = files.length ? { ...r.x.answer, result: { state: 'conflict', files } } : null;
      }
      if (r.x.answer) return give(r.x.answer);   // 지난번에 기다리다 돌아간 뒤에 답했다
      if (!r.copy || !r.commit || !r.run.changes) return { state: 'nothing' };
      if (r.run.changes.merge === 'merged') return { state: 'merged' };
      if (r.run.changes.merge === 'by-hand') return { state: 'nothing' };
      await openAsk(r);
      const id = r.run.ask?.requestId;
      if (!id) return { state: 'waiting_for_user' };
      r.x.byLeader = true;
      let got: Answer | null = null;
      r.x.waiting++;
      try { await until(() => { if (r.x.answer?.requestId === id) got = r.x.answer; return got !== null || !runs.has(r.run.id) || !alive(leaderChatId); }, signal, waitMs); } finally { r.x.waiting--; }
      if (!runs.has(r.run.id)) throw new UserError(404, 'The user deleted this run, so its changes are gone. Ask the user before doing the task again.');
      // 취소됐으면 답을 남겨 두고 다음에 준다
      return got && !signal.aborted ? give(got) : { state: 'waiting_for_user' };
    },
    async stop(runId, by) {
      const r = need(runId);
      if (isActive(r)) await end(r, 'stopped', by === 'user' ? 'user-stopped' : 'leader-stopped');
      return view(r);
    },
    async askMerge(runId) {
      const r = need(runId);
      if (isActive(r)) throw new UserError(409, '아직 끝나지 않은 일이다');
      notBusy(r);
      if (!r.copy || !r.commit || !r.run.changes) throw new UserError(409, '합칠 것이 없다');
      if (!unmerged(r)) throw new UserError(409, r.run.changes.merge === 'by-hand' ? '이미 맞춰 넣었다' : '이미 합쳤다');
      await openAsk(r);
      return view(r);
    },
    async reply(runId, requestId, action) {
      const r = need(runId), { ask } = r.run;
      if (!ask || ask.requestId !== requestId) throw new UserError(409, '이미 답한 카드', 'card-answered');
      notBusy(r);
      if (ask.kind === 'here') {
        if (action === 'deny') { await end(r, 'stopped', 'denied'); return view(r); }
        const other = hereBusy(r.projectId, r);
        if (other) throw new UserError(409, `"${other.run.title}" 이 이 폴더에 바로 쓰는 중이다. 끝난 뒤에 다시 누른다`);
        Object.assign(r.run, { ask: null, permission: 'here', state: 'starting' });
        emit(r);
        return view(r);
      }
      const a: Answer = action === 'deny' ? { requestId, result: { state: 'denied' }, error: null } : { requestId, ...await mergeNow(r) };
      r.run.ask = null;
      r.x.answer = r.x.byLeader ? a : null;     // 지휘자가 부탁한 카드면 답을 전한다
      emit(r);
      if (a.error) throw new UserError(500, a.error);
      return view(r);
    },
    async undo(runId) {
      const r = need(runId);
      notBusy(r);
      if (!r.copy || !r.commit || r.run.changes?.merge !== 'merged') throw new UserError(409, '되돌릴 것이 없다');
      const got = await moving(r, 'undo', async () => {
        const res = await copies.undo(r.copy!, r.commit!);
        // 합친 채로 conflicts 가 있으면 화면은 "되돌리지 못했다"로 보인다
        await moved(r, res, { merge: 'undone', undoable: false });
        return res;
      });
      if (got.ok) r.x.answer = null;            // 합쳤다는 답은 이제 사실이 아니다
      emit(r);
      if (!got.ok && !got.conflicts.length) throw new UserError(500, got.message);
      return view(r);
    },
    async byHand(runId, by) {
      const r = by === 'user' ? need(runId) : ownRun(by.leaderChatId, runId), c = r.run.changes;
      notBusy(r);
      if (isActive(r) || r.run.ask || !unmerged(r) || !c?.conflicts.length) throw new UserError(409, by === 'user' ? '안 맞는 파일이 있는 일이 아니다' : 'This run has no unresolved conflict. Call merge_run without `resolved`.');
      // 합치다 만 채로 끝내지 않는다. 합치기를 다시 하면 먼저 원래대로 돌려놓는다
      if (halfway(r)) throw new UserError(409, by === 'user' ? '합치다 만 파일이 있다. `합치기`를 한 번 더 눌러서 먼저 원래대로 돌려놓는다' : 'The last merge stopped halfway and is not undone yet, so this run cannot be marked as resolved. Call merge_run without `resolved` first; it puts the project files back.');
      Object.assign(c, { merge: 'by-hand', conflicts: [], blocked: null });
      r.x.answer = null;
      save(r);
      emit(r);
      return view(r);
    },
    async changes(runId) {
      const r = need(runId);
      return r.copy && r.commit ? copies.changes(r.copy, r.commit, ALL_CHANGES) : { changes: [], more: 0 };
    },
    async discard(runId, force) {
      const r = need(runId);
      if (isActive(r)) throw new UserError(409, '도는 중인 일이다. 먼저 중단한다');
      notBusy(r);
      if (unmerged(r) && !force) throw new UserError(409, '안 합친 변경이 있다', 'unmerged');
      if ((r.run.changes?.stuck || r.run.changes?.unsure || halfway(r)) && !force) throw new UserError(409, '원래대로 돌려놓지 못한 파일이 있다', 'unmerged');
      r.x.busy = true;
      try { if (r.copy) await track(copies.discard(r.copy, force)); } catch (e) { r.x.busy = false; throw new UserError(500, say(e)); }
      runs.delete(runId);
      try { rewrite([runId]); } catch (e) { console.error(`Plenum: runs.json 을 쓰지 못했다: ${say(e)}`); }
      try { chats.dropRun(r.leader, runId); } catch { /* 없는 채팅 */ }
      count(r.leader);
      ring();
    },
    async test(w, signal) {
      const t0 = Date.now(), cfg = hireable(cfgDir, w.provider), name = providerName(cfg), id = `test-${randomBytes(4).toString('hex')}`;
      const done = (ok: boolean, message: string) => ({ ok, message, seconds: Math.round((Date.now() - t0) / 1000) });
      if (closing) return done(false, 'Plenum 이 꺼지는 중이다');
      const why: Partial<Record<RunReason, string>> = {
        login: `${name} 에 로그인이 안 되어 있다. ${loginThen(cfg, platform, '다시 시험한다') ?? '로그인하고 다시 시험한다'}`,
        limit: `${name} 의 사용 한도를 다 썼다. 다시 채워진 뒤에 시험한다`,
      };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-test-'));
      let timer: NodeJS.Timeout | undefined, started = null as ReturnType<ChatManager['start']> | null;
      try {
        return await new Promise((resolve) => {
          let said = false, error: string | null = null;
          tests.set(id, (ev) => {
            if (ev.type === 'assistant-text' && ev.text.trim()) said = true;
            else if (ev.type === 'notice' && ev.level === 'error') error = ev.message;
            else if (ev.type === 'notice' && [w.model, w.effort].some((v) => v && ev.message.includes(v))) resolve(done(false, ev.message));
            else if (ev.type === 'result') {
              if (!ev.isError && (said || ev.text?.trim())) return resolve(done(true, ''));
              const text = ev.text ?? '';
              resolve(done(false, (ev.isError && why[reasonOf(w.provider, ev.subtype, text)]) || (text ? cut(text, NOTE_MAX) : `${name} 가 답하지 않았다`)));
            } else if (ev.type === 'exit') queueMicrotask(() => resolve(done(false, error ?? `${name} 가 답하지 않고 꺼졌다`)));
          });
          timer = setTimeout(() => resolve(done(false, `${name} 가 ${Math.round(testMs / 1000)}초 안에 답하지 않았다`)), testMs);
          signal?.addEventListener('abort', () => resolve(done(false, '시험을 취소했다')));
          started = chats.start({ id: 'plenum-test', path: dir }, { text: 'Reply with OK and nothing else. Do not use any tools.', provider: w.provider, model: w.model ?? undefined, effort: w.effort ?? undefined },
            { cwd: dir, worker: { runId: id, leaderChatId: '' }, permission: 'read' });
          started.catch((e) => resolve(done(false, e instanceof UserError && e.status === 429 ? why.limit! : say(e))));
        });
      } finally {
        clearTimeout(timer);
        tests.delete(id);
        // 답은 바로 주고 정리는 뒤에서 한다. 끌 때는 기다린다
        void track((async () => {
          const c = await started?.catch(() => null);
          if (c) await chats.close(c.chat.chatId).catch(() => {});
          await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
        })());
      }
    },
    runsOf: (sessionId) => [...runs.values()].filter((r) => r.session === sessionId).map(view),
    get: (runId) => { const r = runs.get(runId); return r ? view(r) : null; },
    recover,
    moving: () => [...runs.values()].some((r) => r.x.busy && r.op !== null),
    // 도는 일은 멈추지 않고 손만 뗀다: 프로세스는 chats.shutdownAll 이 끝내고, 거두기는 다음에 켤 때 한다.
    // 막 띄우는 중인 채팅과 폴더를 바꾸는 중인 합치기만 기다린다
    async shutdown(ms = 3000) {
      closing = true;
      ring();
      for (const r of runs.values()) if (r.x.live) { clearTimeout(r.x.live.timer); clearTimeout(r.x.live.later); r.x.live.abort.abort(); }
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([Promise.allSettled([...inflight]), new Promise<void>((ok) => { timer = setTimeout(ok, ms); })]);
      clearTimeout(timer);
    },
  };
  return self;
}
