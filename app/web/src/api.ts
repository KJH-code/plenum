import type { CardReply, Change, ChatInfo, HiredWorker, Limits, ProjectActivity, ProjectSessions, ProviderInfo, ProviderLimits, RunInfo, SetupInfo, SetupTool, TranscriptItem } from '../../server/chatTypes';
export type * from '../../server/chatTypes';
import { desktop } from './desktop';

// 서버 API. 모든 요청에 X-Plenum 헤더를 붙인다 (바꾸는 요청과 부작용 있는 GET /api/kit/remote 는 서버가 없으면 거부).
export interface Detection {
  exists: boolean;
  git: 'none' | 'empty' | 'ok';
  branch: string | null;
  github: { owner: string; repo: string; url: string } | null;
  hasClaudeMd: boolean;
  hasClaudeDir: boolean;
  parentRepo: string | null;
}
export interface Project { id: string; name: string; path: string; source: 'local' | 'github'; url?: string; detection: Detection }
export interface Settings { kitRepoPath: string | null; cloneDir: string; editorCommand: string; configDir: string }
export interface ModeUse { mode: string; fallback: boolean }
export interface Worker {
  name: string; file: string; stage: string; summary: string; description: string;
  model: string; effort: string; tools: string; maxTurns: number | null; isolation: string | null; modes: ModeUse[];
}
export type KitResult = {
  ok: true; repo: string; name: string; version: string; stages: string[]; workers: Worker[];
  options: { models: string[]; efforts: string[] };
  tiers: string[];
} | { ok: false; repo: string | null; message: string };
export interface Side { version: string; hash: string | null; lfHash: string | null; files: number; crFiles: number; path: string }
export interface Versions { plugin: string | null; source: Side | null; sourceProblem: string | null; installed: Side | null; installedProblem: string | null; status: 'same' | 'version-differs' | 'content-differs' | 'eol-differs' | 'unknown' }


// 아래는 서버 타입을 그대로 옮긴 것 (server/kitgit.ts RemoteStatus, server/kitedit.ts Preview, server/kitsave.ts SaveJob, server/install.ts InstallState)
export interface RemoteStatus {
  branch: string;
  dirty: string[];
  kitYamlDirty: boolean;
  ahead: number;
  behind: number;
  state: 'same' | 'ahead' | 'behind' | 'diverged' | 'no-remote';
  head: string;
  remote: string | null;
  fetchError: string | null;
  blockers: string[];
}
export interface PullResult { ok: boolean; message: string; remote: RemoteStatus }
export interface DiffLine { sign: '-' | '+'; text: string }
export interface PreviewFile { path: string; lines: DiffLine[] }
export interface Preview { files: PreviewFile[]; commitMessage: string; authorEmail: string | null; newVersion: string; from: { model: string; effort: string }; kitYamlEdited: boolean }
export type StepKey = 'check' | 'build' | 'commit' | 'push';
export type StepState = 'wait' | 'run' | 'ok' | 'warn' | 'fail' | 'skip';
export interface SaveError { kind: 'blocked' | 'compiler' | 'version' | 'tier' | 'build' | 'git' | 'other'; message: string; tier?: string; file?: string }
export interface SaveJob {
  id: number; worker: string; model: string; effort: string;
  status: 'idle' | 'running' | 'done' | 'failed' | 'push-failed' | 'cancelled';
  steps: { key: StepKey; state: StepState; detail: string }[];
  warnings: { file: string; line: number; message: string }[];
  error: SaveError | null;
  pushError: { kind: 'rejected' | 'other'; message: string } | null;
  baseSha: string | null; commit: { sha: string; short: string } | null;
  newVersion: string | null; commitMessage: string | null;
  notice: string | null;
}
export interface InstallStepResult { label: string; command: string; code: number | null; output: string; timedOut: boolean; error?: string }
export interface InstallState {
  status: 'idle' | 'running' | 'ok' | 'fail';
  steps: InstallStepResult[];
  message: string;
  claudePath: string | null;
  sourceVersion: string | null;
  installedVersion: string | null;
}

// 서버가 꺼져 있을 때(fetch 자체가 던짐: "Failed to fetch"·"NetworkError…"·"Load failed") 화면 곳곳이 같은 문구를 보이게
export const SERVER_DOWN = desktop ? 'Plenum이 멈췄다. 껐다 켠다' : 'Plenum 서버가 꺼져 있음 — 터미널에서 다시 켜기';
export class ServerDownError extends Error {
  constructor() { super(SERVER_DOWN); this.name = 'ServerDownError'; }
}
// 서버가 답한 4xx·5xx. 본문(data)도 들고 있다(터미널로 열기 실패 응답의 display 등)
export class ApiError extends Error {
  status: number;
  data: any;
  reason: string | null;  // 서버가 준 기계용 이유(채팅 409 는 ChatConflict)
  chatId: string | null;  // awaiting-card 일 때 그 살아 있는 채팅
  constructor(message: string, status: number, data: any) {
    super(message); this.name = 'ApiError'; this.status = status; this.data = data;
    this.reason = data && typeof data.reason === 'string' ? data.reason : null;
    this.chatId = data && typeof data.chatId === 'string' ? data.chatId : null;
  }
}

// 화면 값: 주소(?k=)로 들어올 때 서버가 넣어 둔다. 쿠키와 짝이 맞아야 서버가 답한다(server/key.ts).
// 다른 탭이 새 주소로 들어오면 바뀌므로 부를 때마다 읽는다
const pageKey = (): string => { try { return localStorage.getItem('plenum.page') ?? ''; } catch { return ''; } };
// EventSource 는 헤더를 못 보내서 이벤트 주소에만 붙인다
export const eventsUrl = (chatId: string, after: number) => `${C(chatId)}/events?after=${after}&p=${encodeURIComponent(pageKey())}`;

// 이 브라우저에 맞는 열쇠가 없다(401 no-key). 어느 요청에서 알았든 화면 전체가 안내로 바뀐다(App.tsx)
let keyless = false;
const keyWatchers = new Set<() => void>();
export const noKey = {
  get: () => keyless,
  watch: (f: () => void) => { keyWatchers.add(f); return () => { keyWatchers.delete(f); }; },
};

export async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }), 'X-Plenum': '1', 'X-Plenum-Page': pageKey() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ServerDownError();
  }
  const data = await res.json().catch(() => ({ error: `응답을 읽지 못했다 (${res.status})` }));
  if (!res.ok) {
    const err = new ApiError(data.error || `요청 실패 (${res.status})`, res.status, data);
    if (err.status === 401 && err.reason === 'no-key' && !keyless) { keyless = true; keyWatchers.forEach((f) => f()); }
    throw err;
  }
  return data as T;
}

export const api = {
  settings: () => call<Settings>('GET', '/api/settings'),
  saveSettings: (s: Partial<Pick<Settings, 'kitRepoPath' | 'cloneDir' | 'editorCommand'>>) => call<Settings>('PUT', '/api/settings', s),
  projects: () => call<Project[]>('GET', '/api/projects'),
  addLocal: (path: string, name?: string) => call<Project>('POST', '/api/projects', { kind: 'local', path, name }),
  addGitHub: (url: string) => call<Project>('POST', '/api/projects', { kind: 'github', url }),
  remove: (id: string) => call<{ ok: true }>('DELETE', `/api/projects/${encodeURIComponent(id)}`),
  inspect: (path: string) => call<{ path: string; name: string; detection: Detection }>('POST', '/api/inspect', { path }),
  cloneTarget: (url: string) => call<{ repo: string; owner: string; dest: string; exists: boolean; receiving: boolean; listed: boolean }>('POST', '/api/clone-target', { url }),
  claudeMd: (id: string) => call<{ text: string }>('GET', `/api/projects/${encodeURIComponent(id)}/claude-md`),
  openFolder: (id: string) => call<{ ok: true }>('POST', `/api/projects/${encodeURIComponent(id)}/open-folder`),
  openEditor: (id: string) => call<{ ok: true }>('POST', `/api/projects/${encodeURIComponent(id)}/open-editor`),
  workers: () => call<KitResult>('GET', '/api/kit/workers'),
  versions: () => call<Versions>('GET', '/api/versions'),
  remote: () => call<RemoteStatus>('GET', '/api/kit/remote'),
  pull: () => call<PullResult>('POST', '/api/kit/pull'),
  preview: (worker: string, model: string, effort: string) => call<Preview>('POST', '/api/kit/preview', { worker, model, effort }),
  startSave: (worker: string, model: string, effort: string) => call<SaveJob>('POST', '/api/kit/save', { worker, model, effort }),
  save: () => call<SaveJob>('GET', '/api/kit/save'),
  retrySave: () => call<SaveJob>('POST', '/api/kit/save/retry'),
  cancelSave: () => call<SaveJob>('POST', '/api/kit/save/cancel'),
  openKitFile: (file: string, line?: number) => call<{ ok: true }>('POST', '/api/kit/open', line ? { file, line } : { file }),
  startInstall: () => call<InstallState>('POST', '/api/install'),
  install: () => call<InstallState>('GET', '/api/install'),
  // 3단계: 채팅·지난 세션·작동 중·한도
  caps: () => call<ClaudeCaps>('GET', '/api/claude/capabilities'),
  // 쓸 수 있는 AI. 서버가 30초 기억한다. fresh 면 새로 본다
  providers: (fresh = false) => call<{ providers: ProviderInfo[]; warnings?: string[] }>('GET', `/api/providers${fresh ? '?fresh=1' : ''}`),
  // 설치·로그인 단추(Windows)
  setup: () => call<SetupInfo>('GET', '/api/setup'),
  setupInstall: (tool: SetupTool) => call<SetupInfo>('POST', '/api/setup/install', { tool }),
  setupCancel: () => call<{ ok: true }>('POST', '/api/setup/cancel'),
  setupLogin: (ai: 'claude' | 'codex') => call<{ ok: true }>('POST', '/api/setup/login', { ai }),
  limits: () => call<{ limits: Limits | null; providers: Record<string, ProviderLimits> }>('GET', '/api/limits'),
  allSessions: () => call<{ projects: ProjectSessions[]; loading?: string[] }>('GET', '/api/sessions'),
  transcript: (id: string, sid: string, provider?: string) => call<TranscriptItem[]>('GET', `${P(id)}/sessions/${encodeURIComponent(sid)}/transcript${provider ? `?provider=${encodeURIComponent(provider)}` : ''}`),
  chats: (id: string) => call<ChatInfo[]>('GET', `${P(id)}/chats`),
  allActivity: () => call<{ projects: ProjectActivity[] }>('GET', '/api/activity'),
  startChat: (id: string, body: { text: string; provider?: string; model?: string; effort?: string; resume?: string }) => call<{ chat: ChatInfo; warnings: string[]; forwarded?: boolean }>('POST', `${P(id)}/chats`, body),
  send: (chatId: string, text: string) => call<{ ok: true; chat: ChatInfo; warnings: string[] }>('POST', `${C(chatId)}/send`, { text }),
  respond: (chatId: string, reply: CardReply) => call<ChatInfo>('POST', `${C(chatId)}/respond`, reply),
  unsent: (chatId: string) => call<{ texts: string[] }>('POST', `${C(chatId)}/unsent`),   // 못 보낸 글. 한 번만 준다
  interrupt: (chatId: string) => call<ChatInfo>('POST', `${C(chatId)}/interrupt`),
  terminal: (id: string, sid: string) => call<TerminalResult>('POST', `${P(id)}/sessions/${encodeURIComponent(sid)}/terminal`),
  forgetTerminal: (id: string, sid: string) => call<{ ok: true; forgotten: boolean }>('POST', `${P(id)}/sessions/${encodeURIComponent(sid)}/forget-terminal`),
  // 맡길 AI(등록)와 맡긴 일
  helpers: () => call<{ workers: HiredWorker[] }>('GET', '/api/workers'),
  addHelper: (w: Omit<HiredWorker, 'id'>) => call<{ workers: HiredWorker[] }>('POST', '/api/workers', w),
  saveHelper: (id: string, w: Omit<HiredWorker, 'id'>) => call<{ workers: HiredWorker[] }>('PUT', `/api/workers/${encodeURIComponent(id)}`, w),
  removeHelper: (id: string) => call<{ workers: HiredWorker[] }>('DELETE', `/api/workers/${encodeURIComponent(id)}`),
  testHelper: (w: Pick<HiredWorker, 'provider' | 'model' | 'effort'>) => call<{ ok: boolean; message: string; seconds: number }>('POST', '/api/workers/test', w),
  runs: (id: string, sid: string) => call<{ runs: RunInfo[] }>('GET', `${P(id)}/runs?session=${encodeURIComponent(sid)}`),
  runStop: (run: string) => call<{ run: RunInfo }>('POST', `${R(run)}/stop`),
  runMerge: (run: string) => call<{ run: RunInfo }>('POST', `${R(run)}/merge`),   // 합치기 카드를 띄운다
  runUndo: (run: string) => call<{ run: RunInfo }>('POST', `${R(run)}/undo`),
  runByHand: (run: string) => call<{ run: RunInfo }>('POST', `${R(run)}/by-hand`),   // 안 맞은 것을 직접 맞췄다
  runOpen: (run: string) => call<{ run: RunInfo }>('POST', `${R(run)}/open`),        // 복사본 폴더를 연다
  runReply: (run: string, requestId: string, action: 'allow' | 'deny') => call<{ run: RunInfo }>('POST', `${R(run)}/reply`, { requestId, action }),
  runDiscard: (run: string, force: boolean) => call<{ ok: true }>('POST', `${R(run)}/discard`, force ? { force } : {}),
  runChanges: (run: string) => call<{ changes: Change[]; more: number }>('GET', `${R(run)}/changes`),
};
const P = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const C = (chatId: string) => `/api/chats/${encodeURIComponent(chatId)}`;
const R = (run: string) => `/api/runs/${encodeURIComponent(run)}`;
// server/claudecaps.ts ClaudeCaps, server/activityRoutes.ts 터미널로 열기 응답
export interface ClaudeCaps { found: boolean; version: string | null; effort: boolean }
export interface TerminalResult { closedChat: boolean; launched: boolean; via: 'wt' | 'cmd' | 'manual'; display: string[]; message?: string }

// 서버 작업(저장·반영)을 짧은 간격으로 다시 읽는다. running 이 false 가 되면 멈춘다. 돌려주는 함수로도 멈춘다
export const POLL_MS = 400;
export function poll<T>(read: () => Promise<T>, running: (v: T) => boolean, onTick: (v: T) => void, onError: (e: Error) => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => {
    if (stopped) return;
    try {
      const v = await read();
      if (stopped) return;
      onTick(v);
      if (running(v)) timer = setTimeout(tick, POLL_MS);
    } catch (e: any) {
      if (!stopped) onError(e instanceof Error ? e : new Error(String(e)));
    }
  };
  timer = setTimeout(tick, POLL_MS);
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}
