// 지난 세션 라우트 (읽기 전용 GET).
//   GET /api/sessions                                  → { projects: ProjectSessions[] } (설정의 프로젝트 순서, 채팅 포함)
//   GET /api/projects/:id/sessions                     → SessionSummary[]
//   GET /api/projects/:id/sessions/:sid/transcript     → TranscriptItem[]
import type { RouteCtx } from './app.ts';
import type { ChatInfo, ProjectSessions } from './chatTypes.ts';
import { listSessions, listSessionsOf, readTranscript, type HistoryOptions } from './history.ts';
import { findProject } from './projects.ts';
import { claudeHome } from './versions.ts';

export interface HistoryDeps {
  claudeHome?: string;                                         // 없으면 claudeHome(ctx.env)
  runningOf?(sessionId: string): 'chat' | 'terminal' | null;
  chatsOf?(projectId: string): ChatInfo[];                     // 그 프로젝트의 살아 있는 채팅. 없으면 빈 목록
  platform?: NodeJS.Platform;
}

const message = (e: any) => String(e?.message ?? e);

async function allSessions(ctx: RouteCtx, deps: HistoryDeps, opts: HistoryOptions): Promise<ProjectSessions[]> {
  const { projects } = ctx.cfg;
  const results = await listSessionsOf(projects.map((p) => p.path), opts);
  return projects.map((p, i) => {
    const r = results[i];
    const errors: string[] = [];
    if (r.error !== undefined) errors.push(`세션을 읽지 못했다: ${message(r.error)}`);
    let chats: ChatInfo[] = [];
    try { chats = deps.chatsOf?.(p.id) ?? []; } catch (e) { errors.push(`채팅 목록을 읽지 못했다: ${message(e)}`); }
    return { projectId: p.id, sessions: r.sessions, chats, ...(errors.length ? { error: errors.join(' / ') } : {}) };
  });
}

export async function handleHistory(ctx: RouteCtx, deps: HistoryDeps = {}): Promise<boolean> {
  const [a, id, c, sid, e, extra] = ctx.parts;
  const opts: HistoryOptions = { claudeHome: deps.claudeHome ?? claudeHome(ctx.env), cfgDir: ctx.cfgDir, platform: deps.platform, runningOf: deps.runningOf };
  if (a === 'sessions' && id === undefined && ctx.method === 'GET') { ctx.send(200, { projects: await allSessions(ctx, deps, opts) }); return true; }
  if (a !== 'projects' || !id || c !== 'sessions' || ctx.method !== 'GET' || extra !== undefined) return false;
  if (sid !== undefined && e !== 'transcript') return false;
  const project = findProject(ctx.cfg, id);
  if (sid === undefined) ctx.send(200, await listSessions(project.path, opts));
  else ctx.send(200, await readTranscript(project.path, sid, opts));
  return true;
}
