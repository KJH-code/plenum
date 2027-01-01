// 3단계 채팅·세션·작동 중 공용 계약. 서버 모듈(chat·history·activity·terminal)과 웹이 같이 쓴다.
// 이 파일을 바꾸면 모든 단위에 영향이 간다 — 단위 작업 중에는 필드를 "추가"만 하고 지우거나 이름을 바꾸지 않는다.
//
// 프로토콜 근거: test/fixtures/providers/claude/2.1.323/*.jsonl (claude 2.1.323 녹화) + 노트북 2.1.248 사전 조사. 필드 대조는 fixtures/providers/claude/2.1.323/README.md.

export const MIN_CLAUDE_VERSION = '2.1.248';

// ── 모드 ─────────────────────────────────────────────
export type ModeName = '모드 없음' | '절약' | '기본' | '강화' | '최대' | '극한';
const SKILL_MODE: Record<string, ModeName> = { lite: '절약', orchestrate: '기본', plus: '강화', super: '최대', fable: '극한' };
// Skill 도구 입력의 skill 이름("jh-kit:orchestrate" 또는 "orchestrate") → 모드. 모드 스킬이 아니면 null
export function modeFromSkill(skill: unknown): ModeName | null {
  if (typeof skill !== 'string') return null;
  const m = /^(?:jh-kit:)?(lite|orchestrate|plus|super|fable)$/.exec(skill.trim());
  return m ? SKILL_MODE[m[1]] : null;
}
// 모드 질문(jh-kit mode 스킬) 답에서 "모드 없음"을 고른 경우만 모드로 친다. 나머지 모드는 Skill 호출이 진실
export function modeFromAnswer(label: unknown): ModeName | null {
  return typeof label === 'string' && /^모드 없음/.test(label.trim()) ? '모드 없음' : null;
}

// ── 한도 ─────────────────────────────────────────────
// rate_limit_event.rate_limit_info.unifiedWindows 의 five_hour·seven_day. 칸이 없으면 undefined(화면은 "—")
export interface LimitWindow { pct: number; resetsAt: number | null; status: string | null } // pct = utilization*100, resetsAt = 유닉스 초
export interface Limits {
  fiveHour?: LimitWindow;
  sevenDay?: LimitWindow;
  receivedAt: number;                                      // 받은 시각(ms)
  rejected: { window: string; resetsAt: number | null } | null; // status === 'rejected' 인 창
}

// ── 프로바이더(AI) ─────────────────────────────────────
// GET /api/providers → { providers: ProviderInfo[] } (X-Plenum 헤더 필요, ?fresh=1 이면 캐시를 버리고 새로 본다)
export type ProviderLogin = 'ok' | 'needed' | 'unknown' | 'not-required';
// 지금 못 쓰는 이유. 안 깔림 · 버전 낮음 · 로그인 필요 · 확인 실패(실행이 안 됨·응답 없음)
export type ProviderProblem = 'not-installed' | 'old-version' | 'login' | 'failed';
export interface ProviderModel { id: string; label: string; efforts: string[]; isDefault: boolean }
export interface ProviderInfo {
  id: string;                // 설정 파일의 id. 'claude' 는 늘 있다
  name: string;
  installed: boolean;
  version: string | null;    // 설치된 CLI 버전(어댑터 버전 아님). 못 읽으면 null
  minVersion: string | null;
  login: ProviderLogin;
  problem: ProviderProblem | null;
  hint: string | null;       // problem 이 있을 때 무엇을 하면 되는지 한 문장
  models: ProviderModel[];   // 비면 화면은 "기본 모델"만 보인다. 지어내지 않는다
  effortSelect: boolean;     // 노력도 칸을 보일지
  warnings: string[];        // 설정 파일의 버린 키 등
}
// ── 설치·로그인 단추 (server/setup.ts) ─────────────────────
export type SetupTool = 'claude' | 'codex' | 'git';
export interface SetupJob {
  tool: SetupTool;
  state: 'running' | 'ok' | 'failed' | 'cancelled';
  startedAt: number;         // 유닉스 ms
  message: string | null;    // 실패·취소의 이유 한 줄
  output: string;            // 출력의 끝부분(4000자까지)
  manual: string;            // 직접 해 볼 명령
  stuck?: 'by-hand' | 'other-copy'; // 다시 하기를 눌러도 같은 실패다: 직접 명령을 써야 한다 / 다른 곳에 있는 옛것을 쓰고 있다
}
export interface SetupInfo { canRun: boolean; git: boolean; job: SetupJob | null } // canRun: 단추로 할 수 있다(Windows)

// GET /api/limits → { limits: Limits | null(Claude), providers: { [id]: ProviderLimits } }
export interface ProviderMeter { id: string; label: string; usedPct: number | null; resetsAt: number | null; status: 'ok' | 'warning' | 'rejected' | null } // resetsAt = 유닉스 초
export interface ProviderLimits { meters: ProviderMeter[]; receivedAt: number }

// ── 채팅 카드 ─────────────────────────────────────────
export interface QuestionOption { label: string; description?: string; recommended: boolean } // recommended: label에 "(추천)"/"(Recommended)"
// allowFreeText: false = 보기 말고 직접 쓰는 칸을 보이지 않는다(예·아니오). required: false = 비워 두고 보내도 된다
export interface Question { question: string; header?: string; multiSelect: boolean; options: QuestionOption[]; allowFreeText?: false; required?: false }
export interface SessionRule { toolName: string; ruleContent?: string }
// ACP 파일 변경 하나. 서버가 디스크까지 보고 정한다(provider/changes.ts)
//   op: add 새로 만듦 · update 고침 · delete 지움 · move 옮김(from → path, 내용이 바뀌면 old·new 도 다르다) · unknown 무엇을 하는지 받지 못했다(지우는 것일 수도 있다)
//   replaces: path 에 이미 있던 내용이 없어진다(yes) · 없어질 수 있다(maybe). 없으면 해당 없음
export interface Change { path: string; old: string; new: string; op: 'add' | 'update' | 'delete' | 'move' | 'unknown'; from?: string; replaces?: 'yes' | 'maybe' }
export type Card =
  | { kind: 'question'; requestId: string; toolUseId?: string; questions: Question[]; isModeQuestion: boolean }
  | { kind: 'permission'; requestId: string; toolUseId?: string; toolName: string; input: unknown; description?: string;
      // "이 세션 동안 허용"에 쓸 규칙: permission_suggestions 중 type==='addRules' 인 것의 rules 만(재혁 결정 2026-11-13).
      // setMode·addDirectories 는 버린다(setMode acceptEdits 가 rm 까지 묻지 않고 실행시킴 — 녹화로 확인). 비면 버튼을 안 보인다
      sessionRules: SessionRule[];
      // "이 세션 동안 허용" 버튼을 보일지(드라이버 옵션에 allow_session 이 있음 = remembers 이거나 sessionRules 가 있음). 없으면(옛 카드) sessionRules 유무로 본다
      sessionAllow?: boolean;
      // 세션 허용을 누르면 Plenum 이 이 요청을 기억해 같은 요청을 대신 허용함(Bash·PowerShell 이고 PreToolUse 훅이 실제 폴더를 알려 줬을 때).
      // 아니면 Claude Code 규칙(addRules)에만 맡김
      remembers?: boolean;
      // 명령이 실제로 도는 폴더(앞에서 cd 했으면 프로젝트 폴더와 다르다). 훅이 안 알려 줘서 모르면 없음
      cwd?: string;
      outside?: boolean;         // cwd 가 프로젝트 폴더 밖
      diff?: { path: string; old: string; new: string };     // Claude 의 Edit/Write/MultiEdit
      changes?: Change[];        // ACP: 바뀌는 파일 전부
      canAllow?: false }         // 한 번만 허용하는 선택지가 없다 → 거부와, 있으면 세션 허용만 된다
  | { kind: 'unknown'; requestId: string; subtype: string; version: string | null }; // 처리 못 하는 control_request → 터미널로 열기 안내

// 카드 답 (POST /api/chats/:chatId/respond)
export type CardReply =
  | { requestId: string; action: 'allow' }
  | { requestId: string; action: 'allow-session' }
  | { requestId: string; action: 'deny'; reason?: string }                 // 이유는 deny message 로 Claude 에 전달(비면 기본 문구)
  | { requestId: string; action: 'answer'; answers: Record<string, string> }; // 질문 문장 → label(여러 개면 ", "로 이음, 기타 입력은 그 글자)

// ── 채팅 이벤트 (SSE, seq 는 채팅마다 1부터) ─────────────────
export type ChatState = 'starting' | 'running' | 'waiting' | 'idle' | 'ended';
// 채팅 409 의 이유 (오류 본문 reason). awaiting-card 본문에는 그 살아 있는 채팅의 chatId 도 온다
export type ChatConflict = 'awaiting-card' | 'terminal-open' | 'chat-ended' | 'card-answered';
export type ChatEvent = { seq: number; at: number } & (
  | { type: 'init'; sessionId: string; version: string | null; model: string | null; permissionMode: string | null }
  | { type: 'user'; text: string }
  | { type: 'text-delta'; messageId: string; index: number; text: string }      // 스트리밍 조각(--include-partial-messages)
  | { type: 'assistant-text'; messageId: string; text: string }                 // 끝난 글 블록(조각을 대체)
  | { type: 'tool'; toolUseId: string; name: string; input: unknown; parentToolUseId: string | null }
  | { type: 'tool-result'; toolUseId: string; isError: boolean; text: string }  // text 는 앞 2000자
  | { type: 'card'; card: Card }
  | { type: 'autoAllowed'; toolName: string; summary: string; requestId: string; toolUseId?: string } // 세션 허용한 같은 명령을 Plenum 이 카드 없이 허용함. summary = "<도구> <명령 그대로>"
  | { type: 'card-resolved'; requestId: string; outcome: 'allow' | 'allow-session' | 'deny' | 'answered' | 'cancelled'; detail?: string }
  | { type: 'worker'; worker: WorkerRun }                                       // 시작·갱신·끝 모두 같은 id 로 다시 보냄
  | { type: 'mode'; mode: ModeName }
  | { type: 'limits'; limits: Limits }
  | { type: 'provider-limits'; provider: string; limits: ProviderLimits }       // Claude 가 아닌 AI 의 한도
  | { type: 'state'; state: ChatState }
  | { type: 'result'; subtype: string; isError: boolean; text: string | null; denials: number }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; code: 'version-old' | 'concurrent' | 'unknown-request' | 'exit' | 'limit-rejected' | 'login' | 'other'; message: string } // login: 로그인이 풀려서 답하지 못했다
  | { type: 'unsent'; count: number }                                           // AI 에게 못 보낸 글이 있다 → POST /api/chats/:chatId/unsent 로 가져간다
  | { type: 'run'; run: RunInfo; session?: string }                                               // 이 채팅이 다른 AI 에게 맡긴 일(session: 맡긴 세션. /clear 로 대화의 세션이 바뀌어도 그대로다). 바뀔 때마다 같은 run.id 로 통째로 다시 보낸다
  | { type: 'run-gone'; runId: string }                                         // 지운 일. 다른 창의 목록에서도 뺀다
  | { type: 'exit'; code: number | null; signal: string | null }
);

// ── 맡길 AI · 맡긴 일 (채팅 중인 AI 가 다른 AI 에게 일을 나눠 준다) ──────
// kit 의 워커(WorkerRun, 설정 › kit 워커)와 다른 것이다. 화면에서는 등록한 것을 "맡길 AI", 돌아가는 것을 "맡긴 일"이라고 부른다.
export type WorkerPermission = 'read' | 'copy' | 'here';   // 읽기만 · 따로 복사본에서 쓰기 · 이 폴더에 바로 쓰기
// <설정 폴더>/workers.json = { version: 1, workers: HiredWorker[] }
export interface HiredWorker {
  id: string;                 // 바뀌지 않는 8자
  name: string;               // 지휘하는 AI 가 부르는 이름. 겹칠 수 없다(대소문자·한글 조합 차이는 같은 이름)
  provider: string;           // ProviderInfo.id
  model: string | null;       // null = 기본 모델
  effort: string | null;
  job: string;                // 하는 일
  permission: WorkerPermission;
  enabled: boolean;
}
export type RunState = 'starting' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped'; // waiting = 사용자의 답을 기다린다(card 나 ask 가 있다)
// start = AI 를 켜지 못함 · copy = 복사본을 만들지 못함(너무 크다, git 오류)
export type RunReason = 'start' | 'copy' | 'login' | 'limit' | 'denied' | 'timeout' | 'ai-error' | 'exited' | 'user-stopped' | 'leader-stopped' | 'leader-closed' | 'server-closed';
export interface RunFile { path: string; op: 'add' | 'update' | 'delete' | 'move'; from?: string }  // 프로젝트 폴더 기준 상대 경로, 구분자는 /
// pending 아직 안 합침 · merged 합침 · undone 합쳤다가 되돌림
// by-hand 안 맞아서 AI 나 사용자가 직접 맞춰 넣음(합칠 것이 더 없다) · none 합칠 변경은 없고 복사본에만 파일이 남음(leftover > 0)
export type MergeState = 'pending' | 'merged' | 'undone' | 'by-hand' | 'none';
export interface RunChanges {
  files: RunFile[];
  merge: MergeState | null;   // null = 'here' 로 돌아서 이미 이 폴더에 있다(합칠 것이 없다)
  conflicts: string[];        // 마지막으로 합치려다 안 맞은 파일. 없으면 []
  undoable: boolean;          // 되돌리기를 보일지
  leftover: number;           // 복사본에만 남은, git 이 무시하는 파일 수. node_modules·.venv·venv·__pycache__ 안의 것은 안 센다
  left?: { dir: string; files: string[] };                 // leftover > 0: 그 복사본 폴더와 파일 이름(앞 20개)
  blocked?: { files: string[]; why: string } | null;       // 마지막 합치기·되돌리기가 내용이 달라서가 아니라 파일을 옮기지 못해서 안 됐다(잠김·권한·디스크). conflicts 는 []
  stuck?: { files: string[]; dir: string } | null;         // 도중에 실패했는데 원래대로 돌려놓지 못한 파일. 원래 내용은 dir 에 있다. 이때 폴더는 그대로가 아니다
  unsure?: { why: string; dir: string } | null;            // 합치기·되돌리기가 어디까지 됐는지 확인하지 못했다(끊긴 뒤 폴더가 안 보인다, 기록을 못 읽는다). 폴더는 그대로가 아닐 수 있다. 원래 내용은 dir 에 있다
  onlyRan?: boolean;          // merge null 일 때: 파일을 고치는 도구는 안 쓰고 명령만 돌렸다(바뀌었는지 모른다)
}
// Plenum 이 묻는 카드. 워커가 묻는 카드(card)와 따로다
//   merge: 바뀐 것을 이 폴더에 합칠까 · here: git 이 없어 복사본을 못 만든다. 이 폴더에 바로 쓰게 할까
export interface RunAsk { requestId: string; kind: 'merge' | 'here'; changes: Change[]; more: number } // more = 카드에 다 못 실은 파일 수
export interface RunInfo {
  id: string;                 // "r-1a2b3c4d"
  worker: string; provider: string; model: string | null;
  permission: WorkerPermission;   // 실제로 돈 권한(ask 'here' 를 허용했으면 'here')
  title: string; task: string;
  state: RunState; reason: RunReason | null;
  startedAt: number; endedAt: number | null;   // ms
  activity: string | null;    // 지금 하는 일 한 줄
  message: string | null;     // 워커의 마지막 말(전체)
  chatId: string | null;      // card 에 답할 채팅(POST /api/chats/:chatId/respond). 끝났으면 null
  card: Card | null;
  ask: RunAsk | null;         // 답은 POST /api/runs/:id/reply. 끝난 뒤에도 있을 수 있다(합치기)
  changes: RunChanges | null; // 아직 모르거나 바뀐 것이 없으면 null
  notes: string[];
}
// 라우트
//   GET·POST /api/workers, PUT·DELETE /api/workers/:id          → { workers: HiredWorker[] }
//   POST /api/workers/test {provider, model, effort}             → { ok, message, seconds }
//   GET  /api/projects/:id/runs?session=<sessionId>              → { runs: RunInfo[] }   지난 대화를 열 때
//   POST /api/runs/:id/stop · /merge(합치기 카드를 띄운다) · /undo → { run: RunInfo }
//   POST /api/runs/:id/by-hand · /open(남은 복사본 폴더를 연다)     → { run: RunInfo }   by-hand 는 conflicts 가 있을 때만(아니면 409)
//   POST /api/runs/:id/reply {requestId, action: 'allow'|'deny'}  → { run: RunInfo }
//   POST /api/runs/:id/discard {force?: boolean}                  → { ok: true }          안 합친 것은 force 가 없으면 409 reason 'unmerged'
//   GET  /api/runs/:id/changes                                    → { changes: Change[], more: number }

// ── 워커(작동 중) ─────────────────────────────────────
// 채팅: id = Agent tool_use id(system/task_started 의 tool_use_id), 터미널: id = 훅의 agent_id
export interface WorkerRun {
  id: string;
  worker: string;            // subagent_type (예: jh-kit:w-implement 또는 w-implement)
  model: string | null;      // kit 워커 정의에서 읽은 모델(없으면 null)
  description: string | null;
  background: boolean;
  state: 'running' | 'done' | 'error' | 'stopped';   // stopped: 화면에서만. 끝나기 전에 채팅이 끝나 결과를 모른다
  startedAt: number;
  endedAt: number | null;
}

export interface ActiveSession {
  sessionId: string;
  source: 'chat' | 'terminal';
  chatId: string | null;
  title: string | null;
  mode: ModeName | null;
  state: 'running' | 'waiting' | 'idle';
  workers: WorkerRun[];      // 턴 끝(Stop)에 끝난 전경 워커는 지운다. 백그라운드는 자기 결과까지 남김
  since: number;
}
// GET /api/projects/:id/activity, 전체는 GET /api/activity → { projects: ProjectActivity[] }
export interface ProjectActivity { projectId: string; sessions: ActiveSession[] }

// ── 지난 세션 ─────────────────────────────────────────
// GET /api/projects/:id/sessions
export interface SessionSummary {
  id: string;
  title: string;             // AI 제목 우선, 없으면 첫 질문(앞 80자)
  titleSource: 'ai' | 'first';
  startedAt: string | null;  // ISO
  lastAt: string | null;
  messages: number;          // provider 가 claude 가 아니면 늘 0(어댑터가 수를 알려 주지 않는다)
  mode: ModeName | null;     // sessions.json
  running: 'chat' | 'terminal' | null;
  provider?: string;         // 없으면 'claude'
}
// GET /api/projects/:id/sessions/:sid/transcript — 이어하기 때 다시 그릴 기록(읽기 전용)
// 지난 도구 호출의 끝: 됨 · 오류 결과 · 사용자가 거부 · 결과가 기록에 없음
export type PastToolState = 'done' | 'failed' | 'denied' | 'stopped';
export type TranscriptItem =
  | { type: 'user'; text: string; at: string | null }
  | { type: 'assistant-text'; text: string; at: string | null }
  | { type: 'tools'; names: string[]; count: number;                           // 연속된 도구 호출을 한 줄로
      labels?: string[];                                                        // 호출마다 toolLabel(이름 + 명령·파일 등). 있으면 화면이 names 대신 그린다
      states?: PastToolState[] }                                                // labels 와 같은 순서·길이
  | { type: 'answered'; kind: 'question' | 'permission'; summary: string;      // 지난 카드: 접두어 없이 내용만("a.txt", "Bash rm a.txt")
      outcome?: 'answered' | 'denied' };                                        // 화면이 "답함: "·"거부함: " 을 고른다

// 도구 호출 한 줄 요약 ("Bash ls -la", "Read a.ts"). 채팅 화면과 지난 기록(transcript labels)이 같이 쓴다
const toolBase = (p: string) => p.split(/[\\/]/).pop() || p;
const toolCut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
export function toolLabel(name: string, input: unknown): string {
  const i: Record<string, any> = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  // 맡긴 일 도구: Codex 는 이름이 execute 이고 입력에 서버·도구가 있다. 지난 기록에서도 제목(또는 일 번호)이 보이게
  const codex = i.server === 'plenum' && typeof i.tool === 'string', job = codex ? `mcp__plenum__${i.tool}` : name;
  if (job.startsWith('mcp__plenum__')) {
    const a = codex ? i.arguments : i, to = a && typeof a === 'object' ? [a.title, a.run].find((x) => typeof x === 'string') : undefined;
    return to ? `${job} ${toolCut(to, 80)}` : job;
  }
  if (typeof i.file_path === 'string') return `${name} ${toolBase(i.file_path)}`;
  if (name === 'Grep' && typeof i.pattern === 'string') return `${name} "${toolCut(i.pattern, 30)}"`;
  if (name === 'Glob' && typeof i.pattern === 'string') return `${name} ${toolCut(i.pattern, 30)}`;
  if (typeof i.command === 'string') return `${name} ${toolCut(i.command, 30)}`; // Bash·PowerShell 등 명령 도구 모두(노트북 2026-11-15)
  if (name === 'Agent' && typeof i.description === 'string') return `${name} ${toolCut(i.description, 30)}`;
  if (name === 'Skill' && typeof i.skill === 'string') return `${name} ${i.skill}`;
  return name;
}

// ── 실행 중 채팅 목록 ─────────────────────────────────
// GET /api/projects/:id/chats
export interface ChatInfo {
  chatId: string;
  projectId: string;
  provider?: string;         // 없으면 'claude'
  sessionId: string | null;
  state: ChatState;
  mode: ModeName | null;
  model: string | null;
  effort: string | null;
  version: string | null;    // claude 는 CLI 버전, 그 밖은 어댑터 버전
  lastSeq: number;
  title: string | null;      // 첫 사용자 글 한 줄(앞 80자). 이어하기로 시작했으면 null — 제목은 지난 세션 목록에서 온다
  startedAt: number;         // ms
  lastAt: number;            // 마지막 이벤트 시각 ms
  turnAt: number;            // 마지막으로 글을 보낸 시각 ms (시작할 때의 글, 이어하기로 전달된 글 포함)
  worker?: { runId: string; leaderChatId: string }; // 다른 채팅이 맡긴 일을 하는 채팅. 채팅 목록에는 안 나온다(findBySession·get·onEvent 로만 온다)
  runs?: { active: number; asking: number }; // 맡긴 일: 도는 것 · 사용자의 답을 기다리는 것. 맡긴 적이 없으면 없음
}

// GET /api/sessions → { projects: ProjectSessions[], loading?: string[] } (설정의 프로젝트 순서)
// loading: 지금 세션 목록을 받고 있는 AI 의 id. 있으면 그 AI 의 세션이 빠졌거나 옛것이다 → 잠깐 뒤 다시 부른다
export interface ProjectSessions {
  projectId: string;
  sessions: SessionSummary[];
  chats: ChatInfo[];         // 살아 있는 채팅(GET /api/projects/:id/chats 와 같음)
  error?: string;            // 이 프로젝트만 읽지 못했을 때의 문구
  unsent?: UnsentChat[];     // 못 보낸 글을 아직 아무도 안 가져간 채팅
}

// 못 보낸 글: 시작에 실패했거나, AI 가 도는 중에 보낸 글이 전달되기 전에 AI 가 끝났다. 서버가 들고 있다가 화면이 한 번 가져간다
// POST /api/chats/:chatId/unsent → { texts: string[] } 주고 지운다(두 번째부터는 빈 목록). sessionId: 이어 쓸 세션, null 이면 새 세션 입력창으로
export interface UnsentChat { chatId: string; sessionId: string | null }

// 모듈 사이 연결(app.ts 가 만든다). 단위 테스트는 가짜를 넣는다.
export interface ChatRegistry {
  findBySession(sessionId: string): ChatInfo | null;
  isPlenumChat(sessionId: string): boolean;                // 훅 중복 방지: Plenum 채팅 세션 훅은 무시
  close(chatId: string): Promise<void>;                    // stdin 닫고 기다림 → 시간 넘으면 트리째 종료
  onEvent(listener: (chat: ChatInfo, ev: ChatEvent) => void): () => void;
}
export interface ActivityView {
  terminalAlive(sessionId: string): boolean;               // 훅 SessionStart 뒤 SessionEnd 없음(유령 정리 포함)
  forProject(projectPath: string): ActiveSession[];
}

// 한도 막기 규칙 (서버 send·startNow 와 화면 보내기 버튼이 같이 쓴다 — 재혁 결정 2026-11-13)
// - rejected 이고 resetsAt 이 미래 → 막는다(리셋 시각 안내)
// - rejected 인데 resetsAt 을 모름 → 막지 않고 경고만(영원히 막히는 것 방지)
// - rejected 이고 resetsAt 이 지났음 → 아무것도 안 함(창이 다시 열림)
export type LimitGate = { kind: 'open' } | { kind: 'blocked'; window: string; resetsAt: number } | { kind: 'warn'; window: string };
export function limitGate(l: Limits | null | undefined, nowMs: number = Date.now()): LimitGate {
  const r = l?.rejected;
  if (!r) return { kind: 'open' };
  if (r.resetsAt == null) return { kind: 'warn', window: r.window };
  return r.resetsAt * 1000 > nowMs ? { kind: 'blocked', window: r.window, resetsAt: r.resetsAt } : { kind: 'open' };
}
// Claude 가 아닌 AI 의 한도 막기. 칸 id 는 "<묶음>/<칸>"이고, 묶음(요금제·크레딧·모델별) 하나라도 남아 있으면 막지 않는다 —
// 어느 묶음을 쓸지는 AI 가 고른다. 다 막혔으면 가장 먼저 풀리는 묶음까지 막고, 풀리는 시각을 하나도 모르면 경고만
export function providerGate(l: ProviderLimits | null | undefined, nowMs: number = Date.now()): LimitGate {
  const pools = new Map<string, ProviderMeter[]>();
  for (const m of l?.meters ?? []) {
    const id = m.id.slice(0, Math.max(0, m.id.lastIndexOf('/')));
    pools.set(id, [...(pools.get(id) ?? []), m]);
  }
  let first: { window: string; resetsAt: number } | null = null;
  let unknown: string | null = null;
  for (const meters of pools.values()) {
    const stuck = meters.filter((m) => m.status === 'rejected' && (m.resetsAt === null || m.resetsAt * 1000 > nowMs));
    if (!stuck.length) return { kind: 'open' };
    const last = stuck.reduce((a, b) => (a.resetsAt === null || (b.resetsAt !== null && b.resetsAt <= a.resetsAt) ? a : b));
    if (last.resetsAt === null) unknown ??= last.label;
    else if (!first || last.resetsAt < first.resetsAt) first = { window: last.label, resetsAt: last.resetsAt };
  }
  return first ? { kind: 'blocked', ...first } : unknown !== null ? { kind: 'warn', window: unknown } : { kind: 'open' };
}
