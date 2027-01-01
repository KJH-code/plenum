// 지휘(다른 AI 에게 일 맡기기) 서버 모듈 사이의 약속. 화면이 보는 모양은 chatTypes.ts 의 HiredWorker·RunInfo.
// chat.ts(워커도 채팅이다) ← orchestra.ts → copies.ts(복사본). mcp.ts 는 orchestra.ts 를 도구로 내보낸다.
import type { Change, HiredWorker, RunFile, RunInfo, WorkerPermission } from './chatTypes.ts';

// ── chat.ts ──
// start(project, opts, internal?) — HTTP 라우트로는 넣을 수 없다. 워커 채팅은 어느 목록에도 안 나온다
export interface StartInternal {
  cwd: string;                                     // 도는 폴더(복사본 또는 프로젝트)
  worker: { runId: string; leaderChatId: string };
  permission: WorkerPermission;
}
// 지휘자 채팅에 붙일 도구 서버. null 이면 아무것도 안 붙인다(실행 명령이 전과 같다)
export interface LeaderMcp { url: string; key: string }
export type LeaderMcpOf = (chatId: string) => LeaderMcp | null;

// ── copies.ts ── git 자료는 모두 <설정 폴더>/git/<projectId>.git 에 둔다. 사용자의 .git 은 읽기만 한다
export type CopyProblem = 'no-git' | 'too-big' | 'git-failed';
// runs.json 에 그대로 적는다 → 서버를 다시 켜도 아래 함수를 부를 수 있다
export interface Copy { id: string; projectId: string; projectPath: string; gitDir: string; dir: string; base: string; notes: string[] }
// commit null = 합칠 변경은 없고 무시되는 파일만 남았다(leftover > 0, files [])
export interface Collected { commit: string | null; files: RunFile[]; leftover: number; left: string[] } // left: 그 파일 이름 앞 20개
// 합치기·되돌리기가 안 됐다. blocked: 내용이 달라서가 아니라 옮기지 못했다(conflicts 는 그 파일, why 는 사용자에게 보일 까닭). stuck: 원래대로 돌려놓지 못한 파일과 원래 내용이 있는 폴더
export interface NotMoved { ok: false; conflicts: string[]; message: string; blocked?: boolean; why?: string; stuck?: { files: string[]; dir: string } }
export interface Copies {
  create(project: { id: string; path: string }, runId: string): Promise<{ ok: true; copy: Copy } | { ok: false; problem: CopyProblem; message: string }>;
  collect(copy: Copy): Promise<Collected | null>;             // 복사본의 지금 상태를 남긴다. 바뀐 것도 남은 파일도 없으면 null. 여러 번 불러도 된다
  changes(copy: Copy, commit: string, limit?: number): Promise<{ changes: Change[]; more: number }>;
  diff(copy: Copy, commit: string, file?: string): Promise<string>;
  apply(copy: Copy, commit: string): Promise<{ ok: true } | NotMoved>; // 다 되거나 하나도 안 바뀌거나
  undo(copy: Copy, commit: string): Promise<{ ok: true } | NotMoved>;  // 합친 뒤 사용자가 고친 파일이 있으면 아무것도 안 바꾸고 알린다
  removeDir(copy: Copy): Promise<void>;                       // 폴더만 지운다. 남긴 변경은 그대로
  discard(copy: Copy, force?: boolean): Promise<void>;        // 폴더와 남긴 변경을 모두 지운다. 돌려놓지 못한 파일이 있으면 force 여야 한다
}

// ── orchestra.ts ──
export interface WorkerSummary { name: string; ai: string; good_at: string; may: string; problem?: string }
export type MergeResult = { state: 'merged' | 'denied' | 'waiting_for_user' | 'nothing' } | { state: 'conflict'; files: string[] } | { state: 'blocked'; files: string[]; why: string };
export interface Orchestra {
  leads(chatId: string): boolean;               // 이 채팅이 맡긴 일이 도는 중인가
  leaderMcp: LeaderMcpOf;
  chatOf(key: string): string | null;                         // 비밀 값 → 지휘자 채팅
  list(): Promise<WorkerSummary[]>;
  start(leaderChatId: string, a: { worker: string; title: string; task: string }): Promise<RunInfo>;
  wait(leaderChatId: string, signal: AbortSignal): Promise<{ finished: RunInfo[]; running: RunInfo[]; delivered(): void }>;
  review(leaderChatId: string, runId: string, file?: string): Promise<string>;
  merge(leaderChatId: string, runId: string, signal: AbortSignal): Promise<MergeResult>; // 카드를 띄우고 답을 기다린다
  stop(runId: string, by: 'user' | 'leader'): Promise<RunInfo>;
  askMerge(runId: string): Promise<RunInfo>;                  // 화면의 "합치기"
  reply(runId: string, requestId: string, action: 'allow' | 'deny'): Promise<RunInfo>;
  undo(runId: string): Promise<RunInfo>;
  byHand(runId: string, by: 'user' | { leaderChatId: string }): Promise<RunInfo>; // 안 맞은 것을 직접 맞춰 넣었다고 적는다
  discard(runId: string, force: boolean): Promise<void>;
  test(w: Pick<HiredWorker, 'provider' | 'model' | 'effort'>): Promise<{ ok: boolean; message: string; seconds: number }>;
  runsOf(sessionId: string): RunInfo[];
  get(runId: string): RunInfo | null;
  recover(): Promise<void>;                                   // 서버가 켜질 때
  shutdown(ms?: number): Promise<void>;
}
