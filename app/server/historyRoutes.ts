// 지난 세션 라우트 (읽기 전용 GET).
//   GET /api/sessions                                  → { projects: ProjectSessions[], loading?: string[] } (설정의 프로젝트 순서, 채팅 포함)
//   GET /api/projects/:id/sessions                     → SessionSummary[]
//   GET /api/projects/:id/sessions/:sid/transcript[?provider=<id>] → TranscriptItem[]
// Codex 등 ACP 의 세션은 도우미(provider/helper.ts)가 가진 목록에서 섞는다. 목록은 도우미를 기다리지 않는다.
import type { RouteCtx } from './app.ts';
import type { ChatInfo, ProjectSessions, SessionSummary, TranscriptItem, UnsentChat } from './chatTypes.ts';
import { UserError } from './errors.ts';
import { byLastAt, findSessionFile, listSessions, listSessionsOf, oneLine, readTranscript, type HistoryOptions } from './history.ts';
import { findProject } from './projects.ts';
import { readSessions } from './store.ts';
import type { Helpers } from './provider/helper.ts';
import { claudeHome } from './versions.ts';

export interface HistoryDeps {
  claudeHome?: string;                                         // 없으면 claudeHome(ctx.env)
  runningOf?(sessionId: string): 'chat' | 'terminal' | null;
  chatsOf?(projectId: string): ChatInfo[];                     // 그 프로젝트의 살아 있는 채팅. 없으면 빈 목록
  unsentOf?(projectId: string): UnsentChat[];                  // 못 보낸 글을 아직 안 가져간 채팅
  platform?: NodeJS.Platform;
  helpers?: Helpers;                                           // ACP 세션. 없으면 Claude 세션만
  pastOf?(sessionId: string): Promise<TranscriptItem[] | null>; // 살아 있는 ACP 채팅이 시작되기 전의 기록(chat.ts)
}

const message = (e: any) => String(e?.message ?? e);

// Claude 세션 목록에 ACP 세션을 섞는다(최근 순). 맡긴 일의 세션은 뺀다
function withAcp(projectPath: string, list: SessionSummary[], deps: HistoryDeps, cfgDir: string): SessionSummary[] {
  const found = deps.helpers?.sessionsOf(projectPath) ?? [];
  const meta = found.length ? readSessions(cfgDir) : {};
  const acp = found.filter((s) => !meta[s.id]?.worker);
  if (!acp.length) return list;
  return [...list, ...acp.map((s): SessionSummary => ({
    id: s.id, title: s.title === null ? '제목 없음' : oneLine(s.title, 80), titleSource: 'first', startedAt: null, lastAt: s.updatedAt,
    messages: 0, mode: null, running: deps.runningOf?.(s.id) ?? null, provider: s.provider,
  }))].sort(byLastAt);
}

// 도우미 프로세스를 띄우는 것은 부작용이다 → 우리 화면이 보낸 요청(X-Plenum)일 때만
const trusted = (ctx: RouteCtx) => ctx.req?.headers?.['x-plenum'] === '1';

async function transcript(ctx: RouteCtx, projectPath: string, sid: string, deps: HistoryDeps, opts: HistoryOptions): Promise<TranscriptItem[]> {
  const provider = new URL(ctx.req?.url || '/', 'http://127.0.0.1').searchParams.get('provider') ?? undefined;
  if (deps.helpers && provider !== 'claude') {
    // 채팅이 쥐고 있는 세션은 다른 프로세스가 못 연다 → 그 채팅이 받은 기록을 준다
    const live = await deps.pastOf?.(sid);
    if (live) return live;
    if (provider !== undefined || !(await findSessionFile(projectPath, sid, opts))) {
      if (provider !== undefined && !trusted(ctx)) throw new UserError(403, 'X-Plenum 헤더가 없는 요청');
      const s = trusted(ctx) ? await deps.helpers.find(projectPath, sid, provider) : null;
      // 찾는 사이에 이어하기가 시작됐으면 그 채팅의 것
      if (s) return await deps.pastOf?.(sid) ?? deps.helpers.transcript(s);
      // 없는 것과 목록을 못 받아서 모르는 것은 다르다
      const missing = trusted(ctx) ? deps.helpers.missing(provider) : null;
      if (missing) throw new UserError(503, missing);
      if (provider !== undefined) throw new UserError(404, '이 프로젝트에 없는 세션');
    }
  }
  return readTranscript(projectPath, sid, opts);
}

async function allSessions(ctx: RouteCtx, deps: HistoryDeps, opts: HistoryOptions): Promise<ProjectSessions[]> {
  const { projects } = ctx.cfg;
  const results = await listSessionsOf(projects.map((p) => p.path), opts);
  return projects.map((p, i) => {
    const r = results[i];
    const errors: string[] = [];
    if (r.error !== undefined) errors.push(`세션을 읽지 못했다: ${message(r.error)}`);
    let chats: ChatInfo[] = [];
    try { chats = deps.chatsOf?.(p.id) ?? []; } catch (e) { errors.push(`채팅 목록을 읽지 못했다: ${message(e)}`); }
    const unsent = deps.unsentOf?.(p.id) ?? [];
    return { projectId: p.id, sessions: withAcp(p.path, r.sessions, deps, ctx.cfgDir), chats, ...(unsent.length ? { unsent } : {}), ...(errors.length ? { error: errors.join(' / ') } : {}) };
  });
}

export async function handleHistory(ctx: RouteCtx, deps: HistoryDeps = {}): Promise<boolean> {
  const [a, id, c, sid, e, extra] = ctx.parts;
  const opts: HistoryOptions = { claudeHome: deps.claudeHome ?? claudeHome(ctx.env), cfgDir: ctx.cfgDir, platform: deps.platform, runningOf: deps.runningOf };
  if (a === 'sessions' && id === undefined && ctx.method === 'GET') {
    if (trusted(ctx)) deps.helpers?.refresh();
    const projects = await allSessions(ctx, deps, opts);
    const loading = deps.helpers?.loading() ?? [];
    ctx.send(200, { projects, ...(loading.length ? { loading } : {}) });
    return true;
  }
  if (a !== 'projects' || !id || c !== 'sessions' || ctx.method !== 'GET' || extra !== undefined) return false;
  if (sid !== undefined && e !== 'transcript') return false;
  const project = findProject(ctx.cfg, id);
  if (sid === undefined) {
    if (trusted(ctx)) deps.helpers?.refresh();
    ctx.send(200, withAcp(project.path, await listSessions(project.path, opts), deps, ctx.cfgDir));
  } else ctx.send(200, await transcript(ctx, project.path, sid, deps, opts));
  return true;
}
