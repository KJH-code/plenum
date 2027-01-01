// 프로젝트 창 안 채팅: `claude -p` stream-json 프로세스나 ACP 어댑터(Codex 등)를 띄우고 stdout 줄을 ChatEvent 로 바꾼다.
// 줄 해석과 stdin 답 원문은 드라이버(provider/claude.ts·provider/acp.ts)가 한다. 여기는 드라이버의 내부 이벤트를 지금의 ChatEvent·Card 로 펼치고
// 프로세스·상태·저장을 맡는다. 줄 모양 근거: test/fixtures/providers/claude/2.1.323/*.jsonl (진짜 claude 녹화). 모르는 줄(unknown)은 무시한다(죽지 않기).
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import {
  MIN_CLAUDE_VERSION, modeFromAnswer, modeFromSkill, toolLabel,
  type Card, type CardReply, type ChatConflict, type ChatEvent, type ChatInfo, type ChatRegistry, type ChatState, type LimitWindow, type Limits,
  type ModeName, type ProviderLimits, type RunInfo, type TranscriptItem, type UnsentChat, type WorkerPermission, type WorkerRun, limitGate, providerGate,
} from './chatTypes.ts';
import { createAcpDriver, type AcpDriver, type AcpMcpServer } from './provider/acp.ts';
import { changesOf } from './provider/changes.ts';
import { createClaudeDriver, HOOK_MARK, limitsFromUsage, type ClaudeDriver } from './provider/claude.ts';
import { APP_DIR, APP_VERSION, claudeCommand, claudeConfig, hasSetup, loadOptionTable, loadProviders, loginThen, SETUP_PLACE, type ProviderConfig } from './provider/config.ts';
import { rememberModels } from './provider/detect.ts';
import type { LimitWindow as MeterWindow, Memory, ProviderEvent } from './provider/events.ts';
import { launchFor, pidMatch, programFor } from './provider/launch.ts';
import { sandboxConfig } from './provider/sandbox.ts';
import { claudeCaps, type ClaudeCaps } from './claudecaps.ts';
import { UserError } from './errors.ts';
import { oneLine } from './history.ts';
import { resolveCommand } from './open.ts';
import type { LeaderMcp, LeaderMcpOf, StartInternal } from './orchestraTypes.ts';
import { insidePath, realOf } from './pathkey.ts';
import { addPid, descendants, endLeftovers, isAlive, killTree, killTreeNow, listProcs, ownerStartTime, removePid, type PidKind, type Proc } from './proc.ts';
import { readLimits, readProviderLimits, saveLimits, saveProviderLimits, updateSession } from './store.ts';

// 드라이버로 옮긴 것. 옛 위치(chat.ts)의 공개 export 를 유지한다 — 지금 저장소 안에서 여기로 import 하는 곳은 없다
export { DENIED, parseLimits } from './provider/claude.ts';

export interface ChatDeps {
  terminalAlive(sessionId: string): boolean;
  workerModel(subagentType: string): string | null;
  caps(): Promise<ClaudeCaps>;                             // --effort·--include-hook-events 지원 여부 (시작할 때마다 본다. 버전별 캐시)
  released(sessionId: string): Promise<void>;              // 도우미가 이 세션의 기록을 읽는 중이면 끝날 때까지(provider/helper.ts)
  leads?(chatId: string): boolean;                         // 이 채팅이 맡긴 일이 도는 중인가
  leaderMcp?: LeaderMcpOf;                                 // 이 채팅에 붙일 도구 서버(다른 AI 에게 일 맡기기). 채팅을 띄울 때마다 부른다
}
export interface StartOptions { text: string; provider?: string; model?: string; effort?: string; resume?: string } // provider 가 없으면 claude
export interface StartResult { chat: ChatInfo; warnings: string[]; forwarded?: boolean }
export interface ChatManagerOptions {
  cfgDir: string;
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  closeWaitMs?: number;
  startTimeoutMs?: number;                                 // ACP: 시작 단계(세션이 열릴 때까지) 상한. 기본 30초
  deps?: Partial<ChatDeps>;
}
// 이벤트 본문(seq·at 은 매니저가 붙인다)
type EventBody = ChatEvent extends infer E ? (E extends any ? Omit<E, 'seq' | 'at'> : never) : never;

export interface ChatManager extends ChatRegistry {
  // 이어하기 대상이 이미 살아 있는 채팅이면 글을 그 채팅에 보내고 forwarded: true
  // internal: 맡긴 일(워커)로 띄운다. HTTP 본문으로는 들어오지 않는다(chatRoutes.ts 는 정해진 칸만 넘긴다). 워커는 목록(list·unsentOf)에 안 나온다
  start(project: { id: string; path: string }, opts: StartOptions, internal?: StartInternal): Promise<StartResult>;
  respond(chatId: string, reply: CardReply): ChatInfo;
  send(chatId: string, text: string): { chat: ChatInfo; warnings: string[] };
  // 화면의 보내기. 도구 없이 뜬 쉬는 채팅인데 이제 도구를 붙일 수 있으면, 닫고 같은 세션을 새 채팅으로 이어서 보낸다 → chat.chatId 가 다르다
  say(chatId: string, text: string): Promise<{ chat: ChatInfo; warnings: string[] }>;
  interrupt(chatId: string): ChatInfo;
  subscribe(chatId: string, afterSeq: number, listener: (ev: ChatEvent) => void): () => void;
  list(projectId: string): ChatInfo[];
  get(chatId: string): ChatInfo | null;
  getLimits(): Limits | null;
  getProviderLimits(): Record<string, ProviderLimits>;     // Claude 가 아닌 AI
  setProviderLimits(provider: string, windows: MeterWindow[]): void;
  // 살아 있는 ACP 채팅이면 그 채팅이 시작되기 전의 기록(이어하기 때 재생된 것). 그 뒤는 채팅 이벤트에 있다. 그런 채팅이 없으면 null
  pastOf(sessionId: string): Promise<TranscriptItem[] | null>;
  unsentOf(projectId: string): UnsentChat[];           // 못 보낸 글을 아직 안 가져간 채팅
  takeUnsent(chatId: string): string[];                // 못 보낸 글을 주고 지운다
  mcpReady(chatId: string): void;                      // 도구 서버가 이 채팅의 initialize 를 받았다 → 비밀 값이 든 파일을 지운다
  emitRun(leaderChatId: string, run: RunInfo, session?: string | null): void;   // 맡긴 일의 지금 모양을 지휘하는 채팅에 알린다. 버퍼에는 run.id 마다 마지막 것만 남는다
  dropRun(leaderChatId: string, runId: string): void;  // 지운 일: 붙어 있는 화면에 run-gone 을 알리고 버퍼에서 뺀다(나중에 붙는 화면에는 처음부터 없다)
  setRuns(chatId: string, runs: { active: number; asking: number }): void; // ChatInfo.runs
  shutdownAll(capMs?: number): Promise<void>;          // 모든 채팅 close 병렬, 전체 상한(기본 10초)이 넘으면 트리째 종료
  killAllNow(): void;
}

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODEL_RE = /^[a-z0-9.\-\[\]]{1,60}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// ACP 의 모델·노력도·세션 id 는 어댑터가 정한 글자다. 셸을 거치지 않고 JSON 으로만 간다
const ACP_VALUE_RE = /^[\w.\-:/@+[\]]{1,200}$/;
const CONCURRENT = '같은 프로젝트에서 응답 중인 세션이 있다 — 같은 파일을 동시에 고칠 수 있다';
const SHUTDOWN_CAP_MS = 10000;
const START_TIMEOUT_MS = 30000;
const SETTLE_MS = 3000;                                    // 도는 중에 보낸 글이 있으면 턴이 끝난 뒤 이만큼은 claude 가 그 글로 새 턴을 열 수 있다
const LIST_MS = 5000;                                      // 끝내기 전에 배경 명령을 적어 두는 시간의 상한(느린 Windows 에서 2초를 넘는다)
const LIST_STOPPING_MS = 1500;                             // 앱을 끄는 중이면 이만큼. 창을 닫으면 3초 안에 끝나야 한다
const FAILED_CLOSE_MS = 3000;                              // 시작하지 못한 프로세스가 스스로 끝나기를 기다리는 시간(codex-acp 는 약 2초)
export const LIMIT_UNKNOWN_RESET = '사용 한도에 걸렸다는 신호가 왔지만 리셋 시각을 모른다 — 보내기는 막지 않는다';
// 글을 보내기 전에 AI 를 다시 켜는 까닭. did: 다시 켜서 허락을 다시 묻게 됐을 때, kept: 같이 꺼질 것이 있어서 그대로 뒀을 때 하는 말
const RESTART = {
  tools: { did: '일을 맡길 수 있게 AI를 다시 켰다', kept: '뒤에서 도는 명령이 있어서 AI를 다시 켜지 않았다. 이 대화에서 다른 AI에게 맡기려면 그 명령을 끝내고 글을 다시 보내거나 새 세션을 연다' },
  login: { did: '새로 로그인한 것을 읽게 AI를 다시 켰다', kept: '뒤에서 도는 명령이나 맡긴 일이 있어서 AI를 다시 켜지 않았다. 로그인했는데도 또 거절당하면 그것을 끝내고 글을 다시 보내거나 새 세션을 연다' },
};
const ASKS_AGAIN = '"이 세션 동안 허용"한 것 중 일부는 한 번 더 묻는다';
const CARD_PENDING = '답을 기다리는 카드가 있다 — 그 채팅에서 먼저 답하기';
// 409 이유(화면이 이것으로 분기한다)
const AWAITING_CARD: ChatConflict = 'awaiting-card';
const TERMINAL_OPEN: ChatConflict = 'terminal-open';
const ENDED: ChatConflict = 'chat-ended';
const CARD_ANSWERED: ChatConflict = 'card-answered';

// "2.1.248" 비교. 숫자가 아닌 꼬리는 버린다
export function compareVersion(a: string, b: string): number {
  const pa = a.split(/[.\-+]/).map((x) => parseInt(x, 10));
  const pb = b.split(/[.\-+]/).map((x) => parseInt(x, 10));
  for (let i = 0; i < 3; i++) {
    const x = Number.isFinite(pa[i]) ? pa[i] : 0;
    const y = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

interface PendingCard { card: Card; resolved: boolean }
// cfg 가 null 이면 Claude. name 은 문구에 쓴다
interface ChatProvider { id: string; name: string; cfg: ProviderConfig | null }
const CLAUDE: ChatProvider = { id: 'claude', name: 'claude', cfg: null };
interface Chat {
  info: ChatInfo;
  provider: ChatProvider;
  projectId: string;
  cwd: string;                                             // 도는 폴더: 프로젝트 폴더, 맡긴 일이면 복사본일 수 있다
  child: ChildProcess;
  events: ChatEvent[];
  listeners: Set<(ev: ChatEvent) => void>;
  cards: Map<string, PendingCard>;
  workers: Map<string, WorkerRun>;
  answered: Set<string>;                                  // 답이 온 도구
  cut: Set<string>;                                       // 중단할 때 돌던 명령(같이 죽었다)
  driver: ClaudeDriver | AcpDriver;
  acp: AcpDriver | null;                                   // driver 가 ACP 면 같은 것
  resume: string | null;                                   // 이어하기로 시작한 세션
  early: string[] | null;                                  // Claude: init 을 받기 전에 보낸 글. 받았거나 ACP 면(드라이버가 안다) null
  unsent: string[];                                        // 끝났을 때 못 보낸 글
  closing: Promise<void> | null;
  exited: Promise<void>;
  hookFile?: string;                                       // 폴더 훅 설정 파일(끝나면 지운다)
  mcpFile?: string;                                        // 도구 서버 설정 파일(mcpReady 나 끝날 때 지운다)
  worker: StartInternal | null;                            // 맡긴 일을 하는 채팅
  tools: boolean;                                          // 도구 서버를 붙여서 띄웠다(붙이려고 했다). 도구는 띄울 때만 붙는다
  asked: Pick<StartOptions, 'model' | 'effort'>;           // 띄울 때 고른 것
  midTurn: boolean;                                        // 이번 턴이 도는 중에 글을 더 보냈다
  settledAt: number;                                       // 이 시각 전에는 쉬는 것으로 보지 않는다
  oldLogin: boolean;                                       // 지난 턴이 로그인 때문에 거절당했다
  marked: string | null;                                   // sessions.json 에 워커라고 적은 세션
  stderr: string;
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
// ACP 의 파일 고치기 요청. 바뀌는 파일을 하나도 안 알려 줬고 입력에도 없으면 카드에 그렇게 말한다
const FILE_KINDS = new Set(['edit', 'delete', 'move']);
const NO_CHANGES = '무엇이 바뀌는지 받지 못했다';
const hasDetail = (input: unknown) => (isObj(input) ? Object.keys(input).some((k) => k !== 'title') : input !== undefined && input !== null);
// 심볼릭 링크로 연 프로젝트도 같은 폴더로 본다. 없는 폴더면 받은 그대로

// 플러그인 스킬 파일(프로젝트 밖) 읽기는 묻지 않는다. Read 만 — 쓰기·실행은 그대로 카드로 묻는다.
// claude 2.1.323 으로 확인: 이 규칙이 있으면 그 경로 Read 카드가 안 뜨고, 없으면 뜬다
export const PLUGIN_CACHE_READ = 'Read(~/.claude/plugins/cache/**)';

// 플러그인 캐시 폴더(<CLAUDE_CONFIG_DIR 또는 홈/.claude>/plugins/cache)의 Read 허용 규칙. 못 쓰면 null(카드로 묻는다 — 안전한 쪽).
// Claude Code 절대 경로 규칙은 `//` + 경로. Windows 는 드라이브 소문자·`/` 구분자(노트북 2.1.248 카드가 제안한 모양: //c/Users/…).
// POSIX 홈은 ~ 모양(2.1.323 확인). UNC·상대 경로는 규칙을 붙이지 않는다
export function pluginCacheRule(platform: NodeJS.Platform, homedir: string, configDir?: string): string | null {
  // 앞뒤 구분자·겹친 구분자를 걷은 경로 조각 + plugins/cache/**
  const rule = (prefix: string, rest: string) => {
    const r = rest.replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
    return `Read(//${prefix}${r ? `${r}/` : ''}plugins/cache/**)`;
  };
  if (platform === 'win32') {
    const base = configDir || `${homedir.replace(/[\\/]+$/, '')}\\.claude`;
    const m = /^([A-Za-z]):[\\/](.*)$/.exec(base);
    if (!m) return null; // UNC(\\server\…)·상대 경로·드라이브만(C:)
    return rule(`${m[1].toLowerCase()}/`, m[2].replace(/\\/g, '/'));
  }
  if (!configDir) return PLUGIN_CACHE_READ;
  if (!configDir.startsWith('/') || configDir.startsWith('//')) return null; // 상대 경로·// 로 시작하는 이상한 경로
  return rule('', configDir);
}

// ── 폴더 훅: 세션 허용 자동 허용의 "실제 폴더" (Bash·PowerShell PreToolUse 훅의 stdin cwd = 셸의 지금 폴더, cd 를 따라간다)
// 훅은 stdin JSON 을 읽어 "PLENUM_CWD <nonce> {c,i,t}" 한 줄을 stdout 에 쓰고 늘 exit 0(파싱 실패도 0, 아무것도 안 씀).
// --include-hook-events 로 그 stdout 이 stream-json hook_response 로 오고(승인 요청보다 먼저) 드라이버가 nonce 를 대조한다.
// 파일 경로 없이 node -e 로 만든다(Windows 한글 사용자 이름 경로를 훅 셸에 넘기지 않는다). 코드에는 큰따옴표·$·백틱·! 를 쓰지 않는다
// (bash·cmd·PowerShell 5.1 에서 그대로 통과). nonce 는 node -e 뒤 첫 인자 = process.argv[1]
export const newHookNonce = () => randomBytes(16).toString('hex');
const HOOK_CODE = `let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{try{const j=JSON.parse(d);`
  + `process.stdout.write('${HOOK_MARK} '+process.argv[1]+' '+JSON.stringify({c:j.cwd,i:j.tool_use_id,t:j.tool_name})+'\\n')}catch(e){}process.exit(0)})`;
// bundled: Windows 설치 프로그램. 컴퓨터에 node 가 없을 수 있어서 Plenum.exe 가 훅을 돌린다. 경로를 셸에 넘기지 않으려고 이름만 쓰고 PATH 로 찾게 한다(withHookExe)
export const bundledHook = (platform: NodeJS.Platform = process.platform, electron = !!process.versions.electron) => electron && platform === 'win32';
export function hookCommand(nonce: string, bundled = bundledHook()): string {
  if (!/^[0-9a-f]+$/.test(nonce)) throw new Error('nonce 는 16진수 글자만');
  return bundled ? `plenum-hook.cmd ${nonce}` : `node -e "${HOOK_CODE}" ${nonce}`;
}
export const HOOK_BIN = path.join(APP_DIR, 'server', 'hook');
// 새 객체를 돌려준다. 폴더는 PATH 뒤에: 사용자의 프로그램을 가리지 않는다. 환경 변수 이름은 있던 것을 쓴다.
// Path 와 PATH 가 둘 다 있으면 Windows 의 Node 는 이름 순서로 앞의 것(PATH)만 자식에게 넘긴다 → 같은 것을 고른다
export function withHookExe(env: NodeJS.ProcessEnv, exe = process.execPath, sep = path.delimiter): NodeJS.ProcessEnv {
  const key = Object.keys(env).sort().find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: [env[key], HOOK_BIN].filter(Boolean).join(sep), PLENUM_HOOK_EXE: exe };
}
export function hookSettings(nonce: string): string {
  return JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: hookCommand(nonce), timeout: 5 }] }] } });
}
// --settings 는 늘 파일 경로로 넘긴다(.cmd·.exe 같은 한 경로). Windows .cmd 는 cmd 를 거쳐 인자에 " % 를 못 넘긴다(commandFor) → 그런 경로면 훅을 안 붙인다
export const hookPathOk = (p: string) => !/["%\r\n]/.test(p);
// 새 nonce 로 설정 JSON 을 <dir>/<id>.json 에 쓴다(폴더 없으면 만듦, 가능하면 0600). 채팅 매니저와 녹화 도구가 같이 쓴다
export function prepareHookSettings(dir: string, id: string): { nonce: string; path: string } {
  if (!/^[\w-]+$/.test(id)) throw new Error(`훅 설정 파일 이름이 이상하다: ${id}`);
  const nonce = newHookNonce();
  const file = path.join(dir, `${id}.json`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, hookSettings(nonce), { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* Windows 등: 무시 */ }
  return { nonce, path: file };
}
export const hookDir = (cfgDir: string) => path.join(cfgDir, 'hooks');
// 서버 시작 때: 이전 실행이 남긴 훅 설정 파일을 지운다(실패는 무시)
export function cleanupHookFiles(cfgDir: string): void { removeJson(hookDir(cfgDir)); }
function removeJson(dir: string): void {
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) if (n.endsWith('.json')) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* 무시 */ } }
}

// ── 지휘하는 채팅의 도구 서버 ── 비밀 값은 명령줄·환경 변수에 두지 않고 파일로 넘긴다
export const MCP_NAME = 'plenum';
export const MCP_KEY_HEADER = 'X-Plenum-Run-Key';
export const MCP_TOOLS = ['list_workers', 'start_worker', 'wait_workers', 'review_run', 'merge_run', 'stop_worker'].map((t) => `mcp__${MCP_NAME}__${t}`);
export const mcpDir = (cfgDir: string) => path.join(cfgDir, 'mcp');
// <설정 폴더>/mcp/<chatId>.json (0600). claude 는 시작할 때 한 번만 읽는다: initialize 뒤에 지워도 긴 대화·압축·다시 연결이 된다(2.1.358 로 확인)
function prepareMcpConfig(cfgDir: string, chatId: string, m: LeaderMcp): string {
  const file = path.join(mcpDir(cfgDir), `${chatId}.json`);
  fs.mkdirSync(mcpDir(cfgDir), { recursive: true });
  const server = { type: 'http', url: m.url, headers: { [MCP_KEY_HEADER]: m.key }, timeout: 300000, alwaysLoad: true };
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { [MCP_NAME]: server } }), { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* Windows 등: 무시 */ }
  return file;
}

// claude 실행 인자 (테스트가 모양을 본다). env 는 CLAUDE_CONFIG_DIR 만 본다.
// hookSettingsPath: 있으면 --include-hook-events + --settings <그 파일>(폴더 훅, prepareHookSettings)
// mcpConfigPath: 지휘하는 채팅의 도구 서버. worker: 맡긴 일의 권한 — 사용자 설정의 allow 규칙이 있어도 읽기만은 도구 자체가 없어 못 쓴다(2.1.358 로 확인)
export function chatArgs(o: { model?: string; effort?: string; resume?: string; hookSettingsPath?: string | null; mcpConfigPath?: string | null; worker?: WorkerPermission }, env: NodeJS.ProcessEnv = {},
  platform: NodeJS.Platform = process.platform, homedir: string = os.homedir()): string[] {
  // --permission-mode default: 사용자 설정의 defaultMode(acceptEdits 등)가 채팅에 새지 않게 명시한다
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio',
    '--permission-mode', o.worker === 'read' ? 'dontAsk' : o.worker ? 'acceptEdits' : 'default'];
  const rule = pluginCacheRule(platform, homedir, env.CLAUDE_CONFIG_DIR || undefined);
  const allowed = [...(rule ? [rule] : []), ...(o.mcpConfigPath ? MCP_TOOLS : [])];
  if (allowed.length) args.push('--allowedTools', ...allowed);
  if (o.model) args.push('--model', o.model);
  if (o.effort) args.push('--effort', o.effort);
  if (o.resume) args.push('--resume', o.resume);
  if (o.hookSettingsPath) args.push('--include-hook-events', '--settings', o.hookSettingsPath);
  if (o.mcpConfigPath) args.push('--mcp-config', o.mcpConfigPath);
  if (o.worker === 'read') args.push('--tools', 'Read,Glob,Grep');
  if (o.worker) args.push('--strict-mcp-config'); // 사용자의 MCP 서버도 뺀다: 워커가 다시 워커를 부르거나 밖을 고치지 못하게
  return args;
}

// 받은 env 에서 지금 세션 표시만 뺀다 (Plenum 을 Claude Code 안에서 띄웠을 때 자식이 그 세션으로 착각하지 않게).
// PLENUM_NOTIFY=0: 채팅 claude 의 훅이 Plenum 에 알리지 않게 한다(jh-kit 2.2.0 훅). init 보다 먼저 온 SessionStart 가
// 터미널 세션으로 잡혀 유령이 되는 것 방지. 새 객체에만 넣는다 — 서버·터미널 env 는 그대로
export function chatEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (k === 'CLAUDE_CODE_SESSION_ID' || k === 'CLAUDE_CODE_REMOTE_SESSION_ID') continue;
    out[k] = v;
  }
  out.PLENUM_NOTIFY = '0';
  out.PLENUM_APP_DIR = APP_DIR; // 플러그인 스크립트가 $PLENUM_APP_DIR/providers/ 를 읽는다
  return out;
}

// 지휘하는 채팅만: 도구 서버(127.0.0.1)로 가는 요청이 회사·학교 프록시로 가지 않게 한다. 있던 값 뒤에 붙인다
export function withLocalDirect(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const out = { ...env }, had = Object.keys(env).filter((k) => /^no_proxy$/i.test(k));
  const add = (v: string | undefined) => [...(v?.trim() ? [v.trim()] : []), ...['127.0.0.1', 'localhost'].filter((h) => !(v ?? '').split(/[\s,]+/).includes(h))].join(',');
  const any = had.map((k) => env[k]).find((v) => v?.trim());
  if (platform === 'win32') { for (const k of had) delete out[k]; out.NO_PROXY = add(any); return out; } // 대소문자가 다른 이름도 같은 변수다
  for (const k of ['NO_PROXY', 'no_proxy']) out[k] = add(env[k]?.trim() ? env[k] : any);
  return out;
}

export function createChatManager(o: ChatManagerOptions): ChatManager {
  const { cfgDir, env } = o;
  const platform = o.platform ?? process.platform;
  const closeWaitMs = o.closeWaitMs ?? 8000;
  const startTimeoutMs = o.startTimeoutMs ?? START_TIMEOUT_MS;
  const deps: ChatDeps = { terminalAlive: () => false, workerModel: () => null, caps: () => claudeCaps(env, platform), released: async () => {}, ...o.deps };
  // 이전 실행의 훅 설정 파일(nonce 들어 있음)과 도구 서버 설정 파일(비밀 값) 정리
  cleanupHookFiles(cfgDir);
  removeJson(mcpDir(cfgDir));
  const chats = new Map<string, Chat>();
  let stopping = false;                                    // 끄는 중. 닫고 다시 띄우던 채팅을 새로 띄우지 않는다
  const globalListeners = new Set<(chat: ChatInfo, ev: ChatEvent) => void>();
  let limits: Limits | null = readLimits(cfgDir);
  const providerLimits = readProviderLimits(cfgDir);
  void ownerStartTime(); // PID 파일 ownerStart: 서버 시작 때 한 번 읽어 둔다

  const info = (c: Chat): ChatInfo => ({ ...c.info });
  const must = (chatId: string): Chat => {
    const c = chats.get(chatId);
    if (!c) throw new UserError(404, '없는 채팅');
    return c;
  };

  function emit(c: Chat, body: EventBody) {
    const ev = { ...body, seq: c.info.lastSeq + 1, at: Date.now() } as ChatEvent;
    c.info.lastSeq = ev.seq;
    c.info.lastAt = ev.at;
    // 끝난 글이 오면 같은 메시지의 조각을 버퍼에서 지운다(재생을 가볍게)
    if (ev.type === 'assistant-text') c.events = c.events.filter((e) => !(e.type === 'text-delta' && e.messageId === ev.messageId));
    c.events.push(ev);
    for (const l of [...c.listeners]) { try { l(ev); } catch { /* 구독자 오류는 무시 */ } }
    const snap = info(c);
    for (const l of [...globalListeners]) { try { l(snap, ev); } catch { /* 무시 */ } }
  }
  function setState(c: Chat, state: ChatState) {
    if (c.info.state === state || c.info.state === 'ended') return;
    c.info.state = state;
    emit(c, { type: 'state', state });
  }
  function setMode(c: Chat, mode: ModeName) {
    c.info.mode = mode;
    emit(c, { type: 'mode', mode });
    if (!c.acp && c.info.sessionId) updateSession(cfgDir, c.info.sessionId, { mode, projectId: c.projectId });
  }
  const writable = (c: Chat) => !!c.child.stdin?.writable && c.info.state !== 'ended';
  function mustWrite(c: Chat) { if (!writable(c)) throw new UserError(409, '채팅이 끝났다', ENDED); }
  function write(c: Chat, msg: unknown) {
    mustWrite(c);
    if (msg !== null) c.child.stdin!.write(JSON.stringify(msg) + '\n'); // null: 드라이버가 지금 보낼 것이 없다
  }
  // 드라이버가 이어서 보낼 것(ACP 시작 순서, 밀린 글, 취소 답)을 쓴다
  function flush(c: Chat) {
    if (!c.acp || !writable(c)) return;                    // 못 쓰면 꺼내지 않는다: 밀린 글이 드라이버에 남아야 못 보낸 글이 된다
    for (const m of c.acp.drain()) write(c, m);
    // 턴이 끝나자마자 밀린 글로 새 턴을 열었다
    if (c.info.state === 'idle' && c.acp.busy()) setState(c, 'running');
  }
  function pendingCount(c: Chat) { let n = 0; for (const p of c.cards.values()) if (!p.resolved) n++; return n; }
  function cancelPending(c: Chat) {
    for (const p of c.cards.values()) {
      if (p.resolved) continue;
      p.resolved = true;
      emit(c, { type: 'card-resolved', requestId: p.card.requestId, outcome: 'cancelled' });
    }
  }
  function concurrent(c: Chat): string[] {
    if (c.worker) return [];
    for (const other of chats.values()) {
      if (other !== c && !other.worker && other.projectId === c.projectId && (other.info.state === 'running' || other.info.state === 'waiting')) {
        emit(c, { type: 'notice', level: 'warn', code: 'concurrent', message: CONCURRENT });
        return [CONCURRENT];
      }
    }
    return [];
  }
  // 한도 규칙(limitGate·providerGate): blocked → 429, warn → 막지 않고 경고(warnings + notice). AI 마다 자기 한도만 본다
  function gate(p: ChatProvider): string[] {
    const g = p.cfg ? providerGate(providerLimits[p.id]) : limitGate(limits);
    if (g.kind === 'blocked') throw new UserError(429, `${p.cfg ? `${p.name} ` : ''}사용 한도에 걸렸다 — ${new Date(g.resetsAt * 1000).toISOString()} 이후에 다시`);
    return g.kind === 'warn' ? [LIMIT_UNKNOWN_RESET] : [];
  }
  function warnLimit(c: Chat, warnings: string[]) {
    if (warnings.includes(LIMIT_UNKNOWN_RESET)) emit(c, { type: 'notice', level: 'warn', code: 'limit-rejected', message: LIMIT_UNKNOWN_RESET });
  }
  function setProviderLimits(id: string, windows: MeterWindow[]): ProviderLimits {
    const l: ProviderLimits = { meters: windows.map(({ id: meter, label, usedPct, resetsAt, status }) => ({ id: meter, label, usedPct, resetsAt, status })), receivedAt: Date.now() };
    providerLimits[id] = l;
    try { saveProviderLimits(cfgDir, providerLimits); } catch { /* 설정 폴더 문제로 채팅을 멈추지 않는다 */ }
    return l;
  }
  function sendUser(c: Chat, text: string) {
    mustWrite(c);                                          // 드라이버가 글을 받아 두기 전에 본다(거절한 글은 화면에 남는다)
    write(c, c.driver.prompt(text));
    c.early?.push(text);
    flush(c);
    c.info.turnAt = Date.now();
    emit(c, { type: 'user', text });
  }

  function updateWorker(c: Chat, w: WorkerRun) { c.workers.set(w.id, w); emit(c, { type: 'worker', worker: { ...w } }); }

  // stdout 한 줄 → 드라이버 decode → 이벤트마다 apply
  function onLine(c: Chat, line: string) {
    for (const ev of c.driver.decode({ provider: c.provider.id, version: c.info.version, channel: c.acp ? 'jsonrpc' : 'stdout', text: line })) apply(c, ev);
    if (c.info.state !== 'ended') flush(c);
  }

  // 내부 이벤트 → 지금의 ChatEvent·Card·상태·저장 (옮기기 전 onLine·onSystem·onControlRequest 와 같은 순서)
  function apply(c: Chat, ev: ProviderEvent) {
    if (c.worker) markWorker(c, ev.sessionId);
    switch (ev.type) {
      case 'sessionStarted': {
        const sid = ev.noSessionId ? null : ev.sessionId;
        const version = ev.version;
        c.early = null;
        c.info.sessionId = sid ?? c.info.sessionId;
        c.info.version = version;
        c.info.model = ev.model ?? c.info.model;
        emit(c, { type: 'init', sessionId: sid ?? '', version, model: ev.model, permissionMode: ev.permissionMode });
        if (!c.acp && version && compareVersion(version, MIN_CLAUDE_VERSION) < 0) {
          emit(c, { type: 'notice', level: 'warn', code: 'version-old', message: `claude ${version} 은 ${MIN_CLAUDE_VERSION} 보다 옛 버전이다 — 카드가 제대로 안 나올 수 있다. claude update 를 권한다` });
        }
        if (!c.acp && sid) { try { updateSession(cfgDir, sid, { version, plenum: true, projectId: c.projectId }); } catch { /* 무시 */ } }
        if (c.acp) { try { rememberModels(c.provider.id, c.acp.models(), cfgDir); } catch { /* 무시 */ } }
        if (c.info.state === 'starting') setState(c, 'running');
        return;
      }
      case 'task': {
        const id = ev.parentToolCallId;
        if (!id) return;
        let w = c.workers.get(id);
        if (!w) {
          const type = ev.name ?? '';
          w = {
            id, worker: type, model: type ? deps.workerModel(type) : null,
            description: ev.description, background: ev.background, state: 'running', startedAt: Date.now(), endedAt: null,
          };
          updateWorker(c, w);
        }
        const end = ev.status === 'completed' ? 'done' : ev.status === 'failed' ? 'error' : null;
        if (end && w.state === 'running') updateWorker(c, { ...w, state: end, endedAt: Date.now() });
        return;
      }
      case 'message':
        if (ev.phase === 'chunk') emit(c, { type: 'text-delta', messageId: ev.messageId, index: ev.index ?? 0, text: ev.text });
        else emit(c, { type: 'assistant-text', messageId: ev.messageId, text: ev.text });
        return;
      case 'toolCall':
        if (ev.status === 'pending') {
          emit(c, { type: 'tool', toolUseId: ev.toolCallId, name: ev.toolName ?? '', input: ev.rawInput, parentToolUseId: ev.parentToolCallId ?? null });
          // 원래 name 이 문자열 'Skill' 일 때만(옛 코드 b.name === 'Skill'). ["Skill"] 같은 값은 String() 으로 같아져도 아니다
          if (ev.toolName === 'Skill' && !ev.toolNameNotString && isObj(ev.rawInput)) {
            const mode = modeFromSkill(ev.rawInput.skill);
            if (mode) setMode(c, mode);
          }
        } else if (ev.output) {
          c.answered.add(ev.toolCallId);
          emit(c, { type: 'tool-result', toolUseId: ev.toolCallId, isError: ev.output.isError, text: ev.output.text });
        }
        return;
      case 'elicitation': {
        const questions = ev.questions.map(({ allowFreeText, required, ...q }) => ({ ...q, ...(allowFreeText ? {} : { allowFreeText }), ...(required === false ? { required } : {}) }));
        const toolUseId = ev.ext?.claude.toolUseId;
        const card: Card = { kind: 'question', requestId: ev.requestId, ...(toolUseId ? { toolUseId } : {}), questions, isModeQuestion: questions.some((q) => q.options.some((op) => /^모드 없음/.test(op.label.trim()))) };
        addCard(c, card);
        return;
      }
      case 'requestPermission': {
        const toolUseId = c.acp ? ev.toolCall.toolCallId : ev.ext?.claude?.toolUseId;
        const diff = c.acp ? undefined : ev.diff?.[0];
        const changes = c.acp && (ev.diff || FILE_KINDS.has(ev.toolCall.kind)) ? changesOf(ev.diff ?? [], (ev.toolCall.locations ?? []).map((l) => l.path), c.cwd) : [];
        const reason = c.acp && !changes.length && FILE_KINDS.has(ev.toolCall.kind) && !hasDetail(ev.toolCall.rawInput) ? [ev.reason, NO_CHANGES].filter(Boolean).join('\n') : ev.reason;
        const cwd = ev.ext?.claude?.cwd ?? ev.ext?.acp?.cwd;
        const card: Card = {
          kind: 'permission', requestId: ev.requestId, ...(toolUseId ? { toolUseId } : {}), toolName: ev.toolCall.toolName ?? '', input: ev.toolCall.rawInput,
          ...(typeof reason === 'string' ? { description: reason } : {}),
          sessionRules: ev.ext?.claude?.sessionRules ?? [],
          sessionAllow: ev.options.some((o) => o.optionId === 'allow_session'),
          remembers: ev.ext?.claude?.remembers === true || ev.ext?.acp?.remembers === true,
          ...(cwd !== undefined ? { cwd, ...(insidePath(realOf(c.cwd), realOf(cwd)) ? {} : { outside: true }) } : {}),
          ...(diff ? { diff } : {}),
          ...(changes.length ? { changes } : {}),
          ...(c.acp && !ev.options.some((o) => o.optionId === 'allow_once') ? { canAllow: false as const } : {}),
        };
        addCard(c, card);
        return;
      }
      case 'permissionAutoAllowed': {
        // 세션 허용한 같은 명령: 드라이버가 만든 allow 답을 그대로 쓰고(안 쓰면 claude 가 멈춘다) 줄 하나만 남긴다. 카드·상태는 건드리지 않는다
        try { write(c, ev.reply); } catch { /* 끝남 */ }
        const toolName = ev.toolCall.toolName ?? '';
        const input = ev.toolCall.rawInput;
        const command = isObj(input) && typeof input.command === 'string' ? input.command : null;
        const toolUseId = c.acp ? ev.toolCall.toolCallId : ev.ext?.claude.toolUseId;
        emit(c, { type: 'autoAllowed', toolName, summary: command !== null ? `${toolName} ${command}` : toolLabel(toolName, input), requestId: ev.requestId, ...(toolUseId ? { toolUseId } : {}) });
        return;
      }
      case 'usage': {
        if (c.acp) {
          if (!ev.windows) return;                         // 토큰 수만 온 것
          const { id, name } = c.provider;
          const was = providerGate(providerLimits[id]).kind;
          const l = setProviderLimits(id, ev.windows);
          emit(c, { type: 'provider-limits', provider: id, limits: l });
          const g = providerGate(l);
          if (g.kind !== 'open' && was === 'open') emit(c, { type: 'notice', level: 'warn', code: 'limit-rejected', message: `${name} 사용 한도에 걸렸다 (${g.window})` });
          return;
        }
        const l = limitsFromUsage(ev);
        limits = l;
        try { saveLimits(cfgDir, l); } catch { /* 설정 폴더 문제로 채팅을 멈추지 않는다 */ }
        emit(c, { type: 'limits', limits: l });
        if (l.rejected) emit(c, { type: 'notice', level: 'warn', code: 'limit-rejected', message: `사용 한도에 걸렸다 (${l.rejected.window})` });
        return;
      }
      case 'turnEnd':
        let { text } = ev;
        const noLogin = ev.startFailed === 'login' || !!ev.authLost; // 시작할 때, 또는 대화 중에 풀렸을 때
        if (noLogin) {
          const cfg = c.provider.cfg ?? claudeConfig(cfgDir), how = loginThen(cfg, platform, ev.startFailed ? '다시 시작한다' : '다시 보낸다');
          text = `${c.provider.cfg ? cfg.name : 'Claude'} 로그인이 필요하다${how ? ` — ${how}` : ''}`;
        }
        c.oldLogin = noLogin;
        emit(c, { type: 'result', subtype: ev.rawSubtype, isError: ev.isError, text, denials: ev.deniedCount ?? 0 });
        if (noLogin) emit(c, { type: 'notice', level: 'error', code: 'login', message: text! });
        else if (c.acp && ev.isError) emit(c, { type: 'notice', level: 'error', code: 'other', message: text ?? `${c.provider.name} 의 턴이 오류로 끝났다` });
        if (c.midTurn) { c.midTurn = false; c.settledAt = Date.now() + SETTLE_MS; }
        // 턴이 끝났으니 AI 가 더 기다리지 않는다
        cancelPending(c);
        if (ev.startFailed) { abandon(c); return; }        // 이 프로세스로는 채팅할 수 없다
        setState(c, 'idle');
        return;
      case 'unknown': {
        if (ev.notice !== undefined) emit(c, { type: 'notice', level: 'warn', code: 'other', message: ev.notice });
        if (ev.withdrawnRequestId !== undefined) {
          const p = c.cards.get(ev.withdrawnRequestId);
          if (p && !p.resolved) {
            p.resolved = true;
            emit(c, { type: 'card-resolved', requestId: ev.withdrawnRequestId, outcome: 'cancelled' });
            if (c.info.state === 'waiting' && pendingCount(c) === 0) setState(c, 'running');
          }
        }
        // 답을 기다리는 모르는 요청만(decode 가 예외를 잡은 control_request 도 같다): 드라이버가 만든 거절 답을 쓰고 터미널로 열기 안내.
        // 그 밖의 unknown 은 버린다(P1)
        if (!ev.answeredWithDefault || ev.requestId === undefined) return;
        const requestId = ev.requestId;
        try { write(c, ev.reply); } catch { /* 끝남 */ }
        const subtype = ev.hint ?? '';
        // 이미 있는 카드와 같은 id(드라이버가 새 요청만 거절함): 기존 카드는 그대로 두고 안내만
        if (c.cards.has(requestId)) {
          emit(c, { type: 'notice', level: 'warn', code: 'other', message: `같은 id(${requestId})의 요청이 또 와서 새 요청을 거절했다 — 먼저 뜬 카드는 그대로 답할 수 있다` });
          return;
        }
        const card: Card = { kind: 'unknown', requestId, subtype, version: c.info.version };
        c.cards.set(requestId, { card, resolved: true });
        emit(c, { type: 'card', card });
        emit(c, { type: 'notice', level: 'warn', code: 'unknown-request', message: `처리하지 못하는 요청(${subtype})이 와서 거절했다${c.acp ? '' : ' — 터미널로 열어서 이어 하기'}` });
        return;
      }
      default:
        return;
    }
  }

  // 지난 세션 목록에서 빼려고 적는다. 세션 id 를 알게 되자마자(시작에 실패한 세션도)
  function markWorker(c: Chat, sid: string | null) {
    if (!sid || c.marked === sid) return;
    try { updateSession(cfgDir, sid, { worker: true, projectId: c.projectId }); c.marked = sid; } catch { /* 다음 이벤트에 다시 */ }
  }

  function dropMcp(c: Chat) {
    if (!c.mcpFile) return;
    try { fs.unlinkSync(c.mcpFile); } catch (e: any) { if (e?.code !== 'ENOENT') return; } // 남은 것은 끝날 때 다시, 그래도 남으면 다음 시작 때
    c.mcpFile = undefined;
  }

  function addCard(c: Chat, card: Card) {
    // 읽기만인 워커는 누구에게도 묻지 않는다. 카드와 거부한 기록은 남긴다(부른 쪽이 왜 멈췄는지 안다)
    if (c.worker?.permission === 'read' && card.kind === 'permission') {
      c.cards.set(card.requestId, { card, resolved: true });
      emit(c, { type: 'card', card });
      try { write(c, c.driver.answerPermission(card.requestId, { outcome: 'selected', optionId: 'reject_once' })); } catch { /* 끝남 */ }
      emit(c, { type: 'card-resolved', requestId: card.requestId, outcome: 'deny' });
      return;
    }
    c.cards.set(card.requestId, { card, resolved: false });
    emit(c, { type: 'card', card });
    setState(c, 'waiting');
  }

  function finishExit(c: Chat, code: number | null, signal: string | null) {
    if (c.info.state === 'ended') return;
    if (c.child.pid) { try { removePid(cfgDir, c.child.pid); } catch { /* 무시 */ } }
    if (c.hookFile) { try { fs.unlinkSync(c.hookFile); } catch { /* 무시 */ } }
    dropMcp(c);
    cancelPending(c);
    c.unsent = c.acp ? c.acp.unsent() : c.early ?? [];
    if (c.unsent.length) emit(c, { type: 'unsent', count: c.unsent.length });
    emit(c, { type: 'exit', code, signal });
    if (code !== 0 && !c.closing) {
      const tail = c.stderr.trim().split(/\r?\n/).slice(-3).join(' / ');
      emit(c, { type: 'notice', level: 'error', code: 'exit', message: `${c.provider.name} 가 끝났다 (종료 코드 ${code ?? signal})${tail ? ` — ${tail}` : ''}` });
    }
    setState(c, 'ended');
  }

  function providerOf(id: unknown): ChatProvider {
    if (id === undefined || id === null || id === 'claude') return CLAUDE;
    const cfg = typeof id === 'string' ? loadProviders(cfgDir).providers.find((p) => p.id === id) : undefined;
    if (!cfg) throw new UserError(400, `모르는 AI: ${String(id)}`);
    if (cfg.driver !== 'acp') throw new UserError(400, `${cfg.name} 는 채팅에 쓸 수 없다 — ACP 를 쓰는 AI 만 된다`);
    return { id: cfg.id, name: cfg.name, cfg };
  }

  // effort 를 주면 이 claude 가 --effort 를 아는지 먼저 본다(노트북 2.1.248 에는 없을 수 있다). 나머지는 startNow 가 동기로
  // memory: 같은 대화의 앞 채팅이 기억하던 것(reopen)
  async function start(project: { id: string; path: string }, opts: StartOptions, internal?: StartInternal, memory?: Memory): Promise<StartResult> {
    const provider = providerOf(opts?.provider);
    if (internal) {
      // 권한을 약속할 수 없는 AI 는 띄우지 않는다
      if (provider.cfg && !provider.cfg.workerModes) throw new UserError(400, `${provider.name} 에게는 일을 맡길 수 없다 — AI 설정에 권한을 정하는 칸(workerModes)이 없다`);
      // 이어하기는 살아 있는 다른 채팅에 글을 넘길 수 있다(그 채팅의 권한으로 돈다)
      if (opts.resume) throw new UserError(400, '맡긴 일은 이어하기로 시작할 수 없다');
      if (!path.isAbsolute(internal.cwd) || !fs.statSync(internal.cwd, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(400, `일할 폴더가 없다: ${internal.cwd}`);
    }
    const effort = opts?.effort ?? undefined;
    const caps = provider.cfg ? null : await deps.caps(); // claude 만의 검사
    if (caps && effort !== undefined && typeof effort === 'string' && EFFORTS.includes(effort)) {
      if (caps.found && !caps.effort) throw new UserError(400, `이 Claude Code 버전에는 --effort 가 없다${caps.version ? ` (${caps.version})` : ''} — 노력도 없이 시작하거나 claude update`);
    }
    if (caps?.found && !caps.tools && internal?.permission === 'read') throw new UserError(400, `이 Claude Code 버전에는 --tools 가 없어 '읽기만'으로 일을 맡길 수 없다${caps.version ? ` (${caps.version})` : ''} — claude update`);
    // 이어할 세션의 채팅이 닫는 중이면 끝나기를 기다린 뒤(최대 closeWaitMs) 보통 경로로 — 새로 띄운다
    const closingChat = typeof opts?.resume === 'string' ? liveBySession(opts.resume) : null;
    if (closingChat && isClosing(closingChat)) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([closingChat.exited, new Promise<void>((r) => { timer = setTimeout(r, closeWaitMs); })]);
      clearTimeout(timer);
    }
    if (provider.cfg && typeof opts?.resume === 'string') await deps.released(opts.resume);
    const live = typeof opts?.resume === 'string' ? liveBySession(opts.resume) : null;
    const again = live && restart(live, opts.text);
    if (again && !again.kept) return { ...await reopen(live!, opts.text, again.why), forwarded: true };
    const r = startNow(project, opts, provider, !!caps && caps.found && caps.hookEvents, internal ?? null, memory);
    return again ? { ...r, warnings: [...r.warnings, RESTART[again.why].kept] } : r;
  }

  interface Started { child: ChildProcess; driver: ClaudeDriver | AcpDriver; hook: { nonce: string; path: string } | null; mcpFile?: string; warns: string[]; pidOpts: { kind: PidKind; match?: string } }
  type Picked = Pick<StartOptions, 'model' | 'effort' | 'resume'>;
  interface Role { worker: StartInternal | null; mcp: LeaderMcp | null; memory?: Memory } // 맡긴 일을 하는 채팅이면 worker, 일을 맡길 수 있는 채팅이면 mcp
  function launchClaude(project: { path: string }, chatId: string, { model, effort, resume }: Picked, hookEvents: boolean, { worker, mcp, memory }: Role): Started {
    const command = claudeCommand(cfgDir);
    const claudeEnv = { ...env, ...command.env };
    const resolved = resolveCommand(command.bin, claudeEnv, platform);
    if (!resolved) throw new UserError(400, hasSetup('claude', platform) ? `${command.bin} 를 찾지 못했다 — ${SETUP_PLACE} Claude Code 를 설치하고 다시 보낸다` : `${command.bin} 를 PATH 에서 못 찾았다 — Claude Code 를 설치하고 Plenum 을 다시 시작`);
    // 폴더 훅: 설정 파일을 <설정 폴더>/hooks/<chatId>.json 에 쓰고 경로를 넘긴다. 경로에 " % 가 있거나 못 쓰면 훅 없이(자동 허용 꺼짐) + 안내
    let hook: { nonce: string; path: string } | null = null;
    const warns: string[] = [];
    if (hookEvents) {
      const dir = hookDir(cfgDir);
      if (!hookPathOk(dir)) warns.push(`설정 폴더 경로에 " 나 % 가 있어 폴더 훅을 붙이지 않았다 — 같은 명령도 매번 승인 카드가 뜬다: ${dir}`);
      else {
        try { hook = prepareHookSettings(dir, chatId); } catch (e: any) { warns.push(`폴더 훅 설정 파일을 못 써서 붙이지 않았다 — 같은 명령도 매번 승인 카드가 뜬다: ${e?.message ?? e}`); }
      }
    }
    let mcpFile: string | undefined;
    if (mcp) {
      const why = !hookPathOk(mcpDir(cfgDir)) ? '설정 폴더 경로에 " 나 % 가 있다' : null;
      try { if (!why) mcpFile = prepareMcpConfig(cfgDir, chatId, mcp); } catch (e: any) { warns.push(`도구 설정 파일을 못 써서 이 채팅은 다른 AI 에게 일을 맡기지 못한다: ${e?.message ?? e}`); }
      if (why) warns.push(`${why}. 이 채팅은 다른 AI 에게 일을 맡기지 못한다`);
    }
    const dropFiles = () => { for (const f of [hook?.path, mcpFile]) if (f) { try { fs.unlinkSync(f); } catch { /* 무시 */ } } };
    let childEnv = mcpFile ? withLocalDirect(chatEnv(claudeEnv), platform) : chatEnv(claudeEnv);
    if (hook && bundledHook(platform)) childEnv = withHookExe(childEnv);
    let cmd;
    try { cmd = programFor(resolved, [...command.args, ...chatArgs({ model, effort, resume, hookSettingsPath: hook?.path ?? null, mcpConfigPath: mcpFile, worker: worker?.permission }, claudeEnv, platform)], platform, childEnv); } catch (e: any) { dropFiles(); throw new UserError(400, e.message); }
    let child: ChildProcess;
    try {
      child = spawn(cmd.cmd, cmd.args, {
        cwd: worker?.cwd ?? project.path, env: cmd.env ?? childEnv, stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true, windowsVerbatimArguments: !!cmd.verbatim, detached: platform !== 'win32',
      });
    } catch (e) { dropFiles(); throw e; }
    return { child, driver: createClaudeDriver({ hookNonce: hook?.nonce ?? null, memory }), hook, ...(mcpFile ? { mcpFile } : {}), warns, pidOpts: { kind: 'claude', ...(hook || mcpFile ? { match: `${chatId}.json` } : {}) } }; // 두 설정 파일 모두 이 이름이다
  }

  function launchAcp(project: { path: string }, cfg: ProviderConfig, chatId: string, { model, effort, resume }: Picked, { worker, mcp, memory }: Role): Started {
    const l = launchFor(cfg, { env: mcp ? withLocalDirect(chatEnv(env), platform) : chatEnv(env), platform, chatId });
    if ('problem' in l) throw new UserError(400, l.hint);
    const cwd = worker?.cwd ?? project.path;
    const sandbox = cfg.sandboxEnv ? sandboxConfig(cfg.sandboxEnv, { env: l.env, platform, dirs: [cwd, project.path], worker: !!worker }) : null;
    if (sandbox !== null) l.env[cfg.sandboxEnv!] = sandbox;
    const child = spawn(l.cmd, l.args, {
      cwd, env: l.env, stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true, windowsVerbatimArguments: !!l.verbatim, detached: platform !== 'win32',
    });
    const permissionMode = worker ? cfg.workerModes![worker.permission === 'read' ? 'read' : 'write'] : cfg.permissionMode;
    const mcpServers: AcpMcpServer[] = mcp ? [{ type: 'http', name: MCP_NAME, url: mcp.url, headers: [{ name: MCP_KEY_HEADER, value: mcp.key }] }] : [];
    const driver = createAcpDriver({ provider: cfg.name, cwd, resume, model, effort, permissionMode, mcpServers, options: loadOptionTable(cfg.id), memory, appVersion: APP_VERSION });
    return { child, driver, hook: null, warns: [], pidOpts: { kind: 'acp', match: pidMatch(cfg, l, chatId) } };
  }

  // hookEvents: 이 claude 가 --include-hook-events 를 안다(claudecaps). 모르면 폴더 훅을 안 붙인다 → 폴더를 몰라 자동 허용이 저절로 꺼진다
  function startNow(project: { id: string; path: string }, opts: StartOptions, provider: ChatProvider, hookEvents: boolean, worker: StartInternal | null, memory?: Memory): StartResult {
    const { cfg } = provider;
    const text = typeof opts.text === 'string' ? opts.text : '';
    if (!text.trim()) throw new UserError(400, '보낼 글이 비어 있다');
    const model = opts.model ?? undefined;
    const effort = opts.effort ?? undefined;
    const resume = opts.resume ?? undefined;
    if (cfg) {
      const bad = (v: unknown) => v !== undefined && (typeof v !== 'string' || !ACP_VALUE_RE.test(v));
      if (bad(model)) throw new UserError(400, `모델 이름이 이상하다: ${String(model)}`);
      if (bad(effort)) throw new UserError(400, `노력도가 이상하다: ${String(effort)}`);
      if (bad(resume)) throw new UserError(400, `세션 ID 모양이 아니다: ${String(resume)}`);
    } else {
      if (model !== undefined && (typeof model !== 'string' || !MODEL_RE.test(model))) throw new UserError(400, `모델 이름이 이상하다: ${String(model)}`);
      if (effort !== undefined && (typeof effort !== 'string' || !EFFORTS.includes(effort))) throw new UserError(400, `effort 는 ${EFFORTS.join('·')} 중 하나: ${String(effort)}`);
      if (resume !== undefined && (typeof resume !== 'string' || !UUID_RE.test(resume))) throw new UserError(400, `세션 ID 모양이 아니다: ${String(resume)}`);
    }
    if (resume) {
      // 이미 살아 있는 채팅이면 새로 띄우지 않고 글을 그 채팅에 보낸다(카드가 답을 기다리면 보내지 않음)
      const live = liveBySession(resume);
      if (live) {
        if (pendingCount(live)) throw new UserError(409, CARD_PENDING, AWAITING_CARD, { chatId: live.info.chatId });
        return { ...send(live.info.chatId, text), forwarded: true };
      }
      if (!cfg && deps.terminalAlive(resume)) throw new UserError(409, '이 세션은 터미널에서 열려 있다 — 터미널을 닫고 다시', TERMINAL_OPEN);
    }
    const limitWarnings = gate(provider);
    const chatId = randomUUID();
    const role: Role = { worker, mcp: worker ? null : deps.leaderMcp?.(chatId) ?? null, memory }; // 워커에게는 도구를 주지 않는다: 워커가 다시 워커를 못 부른다
    const started = cfg ? launchAcp(project, cfg, chatId, { model, effort, resume }, role) : launchClaude(project, chatId, { model, effort, resume }, hookEvents, role);
    const { child, driver, hook, mcpFile, warns, pidOpts } = started;
    let resolveExited!: () => void;
    const startedAt = Date.now();
    const c: Chat = {
      info: {
        chatId, projectId: project.id, provider: provider.id, sessionId: resume ?? null, state: 'starting', mode: null, model: model ?? null, effort: effort ?? null, version: null, lastSeq: 0,
        title: resume ? null : oneLine(text, 80), startedAt, lastAt: startedAt, turnAt: startedAt,
        ...(worker ? { worker: { ...worker.worker } } : {}),
      },
      worker, tools: role.mcp !== null, asked: { model, effort }, midTurn: false, settledAt: 0, oldLogin: false, marked: null, projectId: project.id, cwd: worker?.cwd ?? project.path, child, events: [], listeners: new Set(), cards: new Map(), workers: new Map(), answered: new Set(), cut: new Set(),
      provider, driver, acp: driver.kind === 'acp' ? driver as AcpDriver : null, ...(hook ? { hookFile: hook.path } : {}), ...(mcpFile ? { mcpFile } : {}), resume: resume ?? null, early: cfg ? null : [], unsent: [], closing: null, exited: new Promise<void>((r) => { resolveExited = r; }), stderr: '',
    };
    chats.set(chatId, c);
    if (child.pid) { try { addPid(cfgDir, child.pid, { platform, ...pidOpts }).catch(() => {}); } catch { /* 무시 */ } }
    emit(c, { type: 'state', state: 'starting' });
    for (const message of warns) emit(c, { type: 'notice', level: 'warn', code: 'other', message });

    const dec = new StringDecoder('utf8');
    let buf = '';
    child.stdout!.on('data', (d: Buffer) => {
      buf += dec.write(d);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (line.trim()) { try { onLine(c, line); } catch { /* 한 줄 처리 실패로 죽지 않기 */ } }
      }
    });
    child.stderr!.on('data', (d: Buffer) => { c.stderr = (c.stderr + d.toString('utf8')).slice(-4000); });
    child.stdin!.on('error', () => { /* EPIPE: 프로세스가 먼저 끝남 */ });
    let exitInfo: { code: number | null; signal: string | null } | null = null;
    const done = () => {
      if (!exitInfo) return;
      const rest = buf + dec.end();
      buf = '';
      if (rest.trim()) { try { onLine(c, rest.trim()); } catch { /* 무시 */ } }
      finishExit(c, exitInfo.code, exitInfo.signal);
      resolveExited();
    };
    child.once('error', (e) => {
      emit(c, { type: 'notice', level: 'error', code: 'exit', message: `${provider.name} 를 실행하지 못했다: ${e.message}` });
      exitInfo = exitInfo ?? { code: null, signal: null };
      done();
    });
    // close 는 출력까지 다 읽힌 뒤. 손자가 파이프를 붙잡으면 close 가 안 오므로 exit 뒤 2초면 끊는다
    child.once('exit', (code, signal) => {
      if (leavesCommands(c) && platform !== 'win32' && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 그룹이 비었다 */ } } // 바로 한다: 번호를 다른 그룹이 물려받기 전에
      exitInfo = { code, signal };
      const t = setTimeout(() => { child.stdout!.destroy(); child.stderr!.destroy(); done(); }, 2000);
      t.unref();
      child.once('close', () => { clearTimeout(t); done(); });
    });

    if (c.acp) {
      const { acp } = c;
      const t = setTimeout(() => {
        const what = acp.waiting();
        if (what === null || c.closing || c.info.state === 'ended') return;
        emit(c, { type: 'notice', level: 'error', code: 'other', message: `${provider.name} 가 ${Math.round(startTimeoutMs / 100) / 10}초 안에 시작하지 못했다 — ${what} 의 답이 오지 않았다` });
        abandon(c);
      }, startTimeoutMs);
      t.unref();
      void c.exited.then(() => clearTimeout(t));
    }
    write(c, c.driver.initialize());
    sendUser(c, text);
    warnLimit(c, limitWarnings);
    const warnings = [...limitWarnings, ...concurrent(c)];
    return { chat: info(c), warnings };
  }

  function respond(chatId: string, reply: CardReply): ChatInfo {
    const c = must(chatId);
    if (!isObj(reply) || typeof reply.requestId !== 'string') throw new UserError(400, 'requestId 가 없다');
    const p = c.cards.get(reply.requestId);
    if (!p) throw new UserError(404, '없는 카드');
    // 끝난 채팅은 카드가 취소(resolved)돼 있다 → 끝남을 먼저 본다
    if (c.info.state === 'ended') throw new UserError(409, '채팅이 끝났다', ENDED);
    if (p.resolved) throw new UserError(409, '이미 답한 카드', CARD_ANSWERED);
    const card = p.card;
    let msg: unknown;
    let outcome: 'allow' | 'allow-session' | 'deny' | 'answered';
    let detail: string | undefined;
    switch (reply.action) {
      case 'allow':
        if (c.acp && card.kind !== 'permission') throw new UserError(400, '승인 카드가 아니다');
        if (card.kind === 'permission' && card.canAllow === false) throw new UserError(400, `이 요청은 ${c.provider.name} 가 한 번만 허용하는 선택지를 주지 않아 한 번만 허용할 수 없다`);
        msg = c.driver.answerPermission(reply.requestId, { outcome: 'selected', optionId: 'allow_once' });
        outcome = 'allow';
        break;
      case 'allow-session': {
        if (card.kind !== 'permission' || !(card.sessionAllow ?? card.sessionRules.length > 0)) throw new UserError(400, '이 세션 동안 허용할 규칙이 없다');
        msg = c.driver.answerPermission(reply.requestId, { outcome: 'selected', optionId: 'allow_session' });
        outcome = 'allow-session';
        break;
      }
      case 'deny': {
        const reason = typeof reply.reason === 'string' ? reply.reason.trim() : '';
        // 거부 문구("사용자가 직접 거부했다")는 드라이버가 붙인다
        msg = c.acp && card.kind === 'question' ? c.driver.answerQuestion(reply.requestId, { action: 'decline' })
          : c.driver.answerPermission(reply.requestId, { outcome: 'selected', optionId: 'reject_once', ...(reason ? { message: reason } : {}) });
        outcome = 'deny';
        detail = reason || undefined;
        break;
      }
      case 'answer': {
        if (card.kind !== 'question') throw new UserError(400, '질문 카드가 아니다');
        const answers = reply.answers;
        if (!isObj(answers) || Object.values(answers).some((v) => typeof v !== 'string')) throw new UserError(400, 'answers 는 질문 → 답 글자');
        const why = c.driver.invalidAnswer?.(reply.requestId, answers);
        if (why) throw new UserError(400, why);              // 카드는 열어 둔다
        msg = c.driver.answerQuestion(reply.requestId, { action: 'accept', answers });
        outcome = 'answered';
        detail = Object.keys(answers).sort().map((k) => answers[k]).filter((v) => !c.acp || v.trim()).join(', '); // ACP: 비워도 되는 칸이 있다
        break;
      }
      default:
        throw new UserError(400, `모르는 action: ${String((reply as any).action)}`);
    }
    // ACP: 어댑터가 그사이 거둬들였거나 중단해서 끝난 요청이다
    if (msg === null) throw new UserError(409, '이미 답한 카드', CARD_ANSWERED);
    write(c, msg);
    p.resolved = true;
    emit(c, { type: 'card-resolved', requestId: reply.requestId, outcome, ...(detail !== undefined ? { detail } : {}) });
    if (reply.action === 'answer' && card.kind === 'question' && card.isModeQuestion) {
      for (const v of Object.values(reply.answers)) {
        const mode = modeFromAnswer(v);
        if (mode) { setMode(c, mode); break; }
      }
    }
    if (c.info.state === 'waiting' && pendingCount(c) === 0) setState(c, 'running');
    return info(c);
  }

  // close 가 불렸거나 stdin 이 닫혔다 — 곧 끝난다
  function isClosing(c: Chat): boolean { return !!c.closing || !c.child.stdin?.writable; }

  function liveBySession(sessionId: string): Chat | null {
    for (const c of chats.values()) if (c.info.sessionId === sessionId && c.info.state !== 'ended') return c;
    return null;
  }

  function send(chatId: string, text: string) {
    const c = must(chatId);
    if (typeof text !== 'string' || !text.trim()) throw new UserError(400, '보낼 글이 비어 있다');
    if (c.info.state === 'ended') throw new UserError(409, '채팅이 끝났다 — 새로 시작하거나 이어하기', ENDED);
    const limitWarnings = gate(c.provider), busy = c.info.state !== 'idle';
    sendUser(c, text);
    if (busy) c.midTurn = true;
    setState(c, pendingCount(c) ? 'waiting' : 'running');
    warnLimit(c, limitWarnings);
    const warnings = [...limitWarnings, ...concurrent(c)];
    return { chat: info(c), warnings };
  }

  // 쉬는 중이라 닫았다가 같은 세션으로 다시 띄워도 잃는 것(도는 턴·카드·안 보낸 글)이 없다
  function canReopen(c: Chat): boolean {
    const sid = c.info.sessionId;
    if (c.worker || !sid || c.info.state !== 'idle' || isClosing(c) || pendingCount(c) || Date.now() < c.settledAt) return false;
    return c.acp ? !c.acp.busy() && !c.acp.unsent().length && c.acp.canReopenWithTools() : !c.early?.length && !deps.terminalAlive(sid);
  }
  // 이 글을 보내기 전에 다시 띄워야 하나. 닫으면 잃는 것(도는 턴·카드·안 보낸 글)이 있으면 null.
  // kept: 닫으면 같이 멈출 것이 있다. 말없이 끄지 않고 그대로 보내며, 왜 안 되는지 알린다
  function restart(c: Chat, text: unknown): { why: keyof typeof RESTART; kept: boolean } | null {
    if (typeof text !== 'string' || !text.trim() || !canReopen(c)) return null;
    // 떠 있는 codex 는 다른 계정·API 열쇠로 다시 로그인한 것을 모른다(같은 ChatGPT 계정이면 안다). claude 는 글마다 로그인을 새로 읽는다
    if (c.oldLogin && c.acp) return { why: 'login', kept: c.acp.background() || !!deps.leads?.(c.info.chatId) };
    // 도구 없이 떴는데 지금은 붙일 수 있다. leaderMcp 의 값은 쓰지 않는다(채팅이 끝나면 지워진다)
    if (c.tools || !deps.leaderMcp?.(c.info.chatId)) return null;
    return { why: 'tools', kept: !!c.acp?.background() || [...c.workers.values()].some((w) => w.state === 'running' && !c.cut.has(w.id)) };
  }
  async function reopen(c: Chat, text: string, why: keyof typeof RESTART): Promise<{ chat: ChatInfo; warnings: string[] }> {
    gate(c.provider);                                      // 보낼 수 없으면 닫지도 않는다
    const memory = c.driver.memory();
    await close(c.info.chatId);
    if (stopping) throw new UserError(409, 'Plenum 이 꺼지는 중이다');
    const r = await start({ id: c.projectId, path: c.cwd }, { text, provider: c.provider.id, ...c.asked, resume: c.info.sessionId! }, undefined, memory);
    return memory.asksAgain ? { ...r, warnings: [...r.warnings, `${RESTART[why].did}. ${ASKS_AGAIN}`] } : r;
  }
  async function say(chatId: string, text: string) {
    const c = must(chatId);
    const again = restart(c, text);
    if (again && !again.kept) return reopen(c, text, again.why);
    const r = send(chatId, text);
    return again ? { ...r, warnings: [...r.warnings, RESTART[again.why].kept] } : r;
  }

  function interrupt(chatId: string): ChatInfo {
    const c = must(chatId);
    stop(c);
    if (c.early) c.early = [];                               // 사용자가 버린 글이다
    return info(c);
  }
  function stop(c: Chat) {
    // 멈추면 기다리던 명령도 같이 죽는데 끝났다는 소식은 안 온다. 뒤로 보낸 것과 시간이 넘어 뒤로 넘어간 것(답이 이미 왔다)은 계속 돈다
    for (const w of c.workers.values()) if (w.state === 'running' && !w.background && !c.answered.has(w.id)) c.cut.add(w.id);
    write(c, c.driver.interrupt());
    flush(c);
  }

  // 맡긴 일의 claude 만: codex 는 배경 명령을 스스로 정리한다. 직접 하는 채팅에서 띄워 둔 서버는 채팅을 닫아도 남긴다(0.5.0 과 같다)
  const leavesCommands = (c: Chat) => !!c.worker && !c.acp;
  async function commandsOf(c: Chat): Promise<Proc[]> {
    if (!c.child.pid) return [];
    let timer: NodeJS.Timeout | undefined;
    const all = await Promise.race([listProcs(platform), new Promise<null>((r) => { timer = setTimeout(() => r(null), stopping ? LIST_STOPPING_MS : LIST_MS); })]);
    clearTimeout(timer);
    return all ? descendants(all, c.child.pid) : [];
  }

  function close(chatId: string): Promise<void> {
    const c = must(chatId);
    if (c.info.state === 'ended') return Promise.resolve();
    if (c.closing) return c.closing;
    c.closing = (async () => {
      // stdin 만 닫으면 턴을 끝까지 돈다(녹화 06) → 응답 중이면 먼저 멈춘다
      // ACP 가 아직 시작 중이면 멈출 턴이 없다(멈추면 밀린 글을 버린 것이 된다)
      if ((c.info.state === 'running' || c.info.state === 'waiting') && !(c.acp && c.acp.waiting() !== null)) { try { stop(c); } catch { /* 끝남 */ } }
      const commands = leavesCommands(c) ? await commandsOf(c) : [];
      try { c.child.stdin!.end(); } catch { /* 무시 */ }
      let timer: NodeJS.Timeout | undefined;
      const timedOut = await Promise.race([c.exited.then(() => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), closeWaitMs); })]);
      clearTimeout(timer);
      if (timedOut && c.child.pid) {
        await killTree(c.child.pid, platform);
        await c.exited;
      }
      await endLeftovers(commands, platform);
    })();
    return c.closing;
  }

  // 시작하지 못한 ACP 채팅을 끝낸다: stdin 을 닫고, 스스로 안 끝나면 트리째. 이유는 부른 쪽이 먼저 알렸다
  function abandon(c: Chat) {
    c.closing ??= (async () => {
      try { c.child.stdin!.end(); } catch { /* 무시 */ }
      let timer: NodeJS.Timeout | undefined;
      const timedOut = await Promise.race([c.exited.then(() => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), Math.min(closeWaitMs, FAILED_CLOSE_MS)); })]);
      clearTimeout(timer);
      if (timedOut && c.child.pid) { await killTree(c.child.pid, platform); await c.exited; }
    })();
  }

  async function pastOf(sessionId: string): Promise<TranscriptItem[] | null> {
    const c = liveBySession(sessionId);
    if (!c?.acp) return null;
    // 재생이 끝날 때까지. 끝나는 중이면 프로세스가 세션을 놓을 때까지 기다린 뒤 도우미가 읽게 한다
    while (c.acp.waiting() !== null && !isClosing(c) && c.info.state !== 'ended') await new Promise((r) => setTimeout(r, 50));
    if (isClosing(c)) await c.exited;
    return c.info.state === 'ended' ? null : [...c.acp.history()];
  }

  async function shutdownAll(capMs = SHUTDOWN_CAP_MS) {
    stopping = true;
    const live = [...chats.values()].filter((c) => c.info.state !== 'ended');
    if (!live.length) return;
    let timer: NodeJS.Timeout | undefined;
    const all = Promise.all(live.map((c) => close(c.info.chatId).catch(() => {})));
    const capped = await Promise.race([all.then(() => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), Math.min(capMs, SHUTDOWN_CAP_MS)); })]);
    clearTimeout(timer);
    if (capped) {
      // 상한을 넘기면 트리째 죽이고 종료를 잠깐(2초) 기다린다. 아직 살아 있으면 PID 파일에 남겨 다음 시작 때 정리한다
      await Promise.all(live.filter((c) => c.info.state !== 'ended' && c.child.pid).map(async (c) => {
        await killTree(c.child.pid!, platform);
        let t: NodeJS.Timeout | undefined;
        await Promise.race([c.closing ?? c.exited, new Promise<void>((r) => { t = setTimeout(r, 2000); })]);
        clearTimeout(t);
        if (!isAlive(c.child.pid!)) { try { removePid(cfgDir, c.child.pid!); } catch { /* 무시 */ } }
      }));
    }
  }

  // 바로 꺼지므로 죽었는지 볼 수 없다. PID 파일은 그대로 둔다 — 다음 시작 때 없는 pid 는 지우고, 남았으면 정리한다
  function killAllNow() {
    stopping = true;
    for (const c of chats.values()) if (c.info.state !== 'ended' && c.child.pid) killTreeNow(c.child.pid, platform);
  }

  return {
    start: (project, opts, internal) => start(project, opts, internal), respond, send, say, interrupt, close, shutdownAll, killAllNow,
    subscribe(chatId, afterSeq, listener) {
      const c = must(chatId);
      for (const ev of c.events) if (ev.seq > afterSeq) listener(ev);
      c.listeners.add(listener);
      return () => { c.listeners.delete(listener); };
    },
    onEvent(listener) { globalListeners.add(listener); return () => { globalListeners.delete(listener); }; },
    list: (projectId) => [...chats.values()].filter((c) => c.projectId === projectId && !c.worker && c.info.state !== 'ended').map(info),
    get: (chatId) => { const c = chats.get(chatId); return c ? info(c) : null; },
    // 살아 있는(ended 아님) 채팅만. 끝난 채팅은 지난 세션 목록의 running·터미널로 열기·이어하기에서 없는 것으로 본다
    findBySession(sessionId) { const c = liveBySession(sessionId); return c ? info(c) : null; },
    isPlenumChat: (sessionId) => liveBySession(sessionId) !== null,
    getLimits: () => limits,
    getProviderLimits: () => ({ ...providerLimits }),
    setProviderLimits: (id, windows) => { setProviderLimits(id, windows); },
    pastOf,
    unsentOf: (projectId) => [...chats.values()].filter((c) => c.projectId === projectId && !c.worker && c.unsent.length).map((c) => ({ chatId: c.info.chatId, sessionId: c.resume ?? c.info.sessionId })),
    takeUnsent(chatId) { return must(chatId).unsent.splice(0); },
    mcpReady(chatId) { const c = chats.get(chatId); if (c) dropMcp(c); },
    emitRun(leaderChatId, run, session) {
      const c = must(leaderChatId);
      c.events = c.events.filter((e) => !(e.type === 'run' && e.run.id === run.id));
      emit(c, { type: 'run', run: structuredClone(run), ...(session ? { session } : {}) }); // 부른 쪽이 같은 객체를 계속 고쳐도 보낸 것은 그대로
    },
    dropRun(leaderChatId, runId) {
      const c = must(leaderChatId);
      emit(c, { type: 'run-gone', runId });
      c.events = c.events.filter((e) => !(e.type === 'run' && e.run.id === runId) && e.type !== 'run-gone');
    },
    setRuns(chatId, runs) { must(chatId).info.runs = { ...runs }; },
  };
}
