// 로컬 HTTP 서버. 127.0.0.1에만 묶는다.
// 다른 사이트가 브라우저를 통해 이 서버를 부르지 못하게: Host가 127.0.0.1/localhost가 아니면 거부(DNS rebinding),
// 바꾸는 요청(POST·PUT·DELETE)은 X-Plenum 헤더가 있어야 한다(사용자 정의 헤더는 CORS preflight가 필요한데 응답하지 않는다).
// key 를 넘기면 /api/* 는 GET·SSE 까지 모두 쿠키와 화면 값의 짝이 있어야 한다(key.ts). 예외는 열쇠를 모르는 훅 POST /api/hook 하나.
// GET 이어도 부작용이 있는 것(/api/kit/remote 는 git fetch, /api/claude/capabilities 는 claude --version 실행, /api/providers 는 AI 마다 감지 실행)과 /api/setup 은 같은 헤더가 있어야 한다.
// /api/sessions·/api/limits 는 헤더가 없으면 가진 값만 답하고 ACP 도우미를 띄우지 않는다.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDir, loadConfig, saveConfig, type Config } from './config.ts';
import { createClones, detect } from './git.ts';
import { readKit } from './kit.ts';
import { getInstall, startInstall } from './install.ts';
import { previewSave } from './kitedit.ts';
import { pullFastForward, remoteStatus } from './kitgit.ts';
import { cancelSave, getSave, isSaving, retrySave, startSave } from './kitsave.ts';
import { folderCommand, editorCommand, launch, resolveCommand, type Launcher } from './open.ts';
import { addGitHub, addLocal, cloneTarget, findProject, isListed, listProjects, readClaudeMd, removeProject, UserError } from './projects.ts';
import { claudeHome, compareVersions } from './versions.ts';
import { handleHistory } from './historyRoutes.ts';
import { absolutePath, checkCloneDir, checkKitRepo } from './paths.ts';
import { createActivity } from './activity.ts';
import { handleActivity } from './activityRoutes.ts';
import type { ChatRegistry } from './chatTypes.ts';
import { createChatManager, type ChatDeps, type ChatManager } from './chat.ts';
import { handleChat } from './chatRoutes.ts';
import { createProviders } from './provider/detect.ts';
import { createHelpers, type HelperOptions } from './provider/helper.ts';
import { findSessionFile } from './history.ts';
import { createOrchestra, type OrchestraOptions } from './orchestra.ts';
import { createMcp } from './mcp.ts';
import { handleWorkers } from './workerRoutes.ts';
import { createSetup, type SetupOptions } from './setup.ts';
import { handleSetup } from './setupRoutes.ts';
import { enter, hasKey, type AppKey } from './key.ts';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' };

export interface ServerOptions {
  cfgDir?: string; env?: NodeJS.ProcessEnv; launcher?: Launcher;
  key?: AppKey;                        // 앱 열쇠. 없으면 검사하지 않는다(단위 테스트용). main.ts 는 언제나 넘긴다
  claudeHome?: string;                                         // 세션 기록 폴더(없으면 CLAUDE_CONFIG_DIR 또는 ~/.claude)
  runningOf?(sessionId: string): 'chat' | 'terminal' | null;   // 지난 세션 목록의 running
  workerModel?: (agentType: string) => string | null;  // 훅 agent_type → 모델. 없으면 kit 레포 워커 정의에서 읽는다
  chats?: ChatManager;                 // 채팅 매니저(main.ts 가 만들어 넣어 종료 때 정리). 없으면 여기서 만든다
  chatDeps?: Partial<ChatDeps>;        // chats 를 여기서 만들 때 쓸 연결(테스트·다른 단위)
  orchestraOptions?: Partial<Omit<OrchestraOptions, 'cfgDir' | 'env' | 'chats'>> & { pingMs?: number }; // 맡긴 일의 시간(테스트)
  helperOptions?: Partial<Omit<HelperOptions, 'cfgDir' | 'env' | 'onQuota'>>; // ACP 도우미의 시간(테스트)
  setupOptions?: Partial<SetupOptions>; // 설치·로그인 단추(테스트)
}

// 3단계 라우트 모듈이 받는 것. 각 모듈은 `async function handleXxx(ctx: RouteCtx): Promise<boolean>`(처리했으면 true)
export interface RouteCtx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  parts: string[];            // /api/ 뒤 경로 조각(디코딩됨)
  cfg: Config;
  cfgDir: string;
  env: NodeJS.ProcessEnv;
  body(): Promise<any>;       // JSON 본문(1MB 제한)
  send(status: number, body: unknown): void;
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

async function readBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1024 * 1024) throw new UserError(413, '요청이 너무 크다');
    chunks.push(c as Buffer);
  }
  if (chunks.length === 0) return {};
  let v;
  try { v = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new UserError(400, 'JSON이 아니다'); }
  if (v === null || typeof v !== 'object') throw new UserError(400, 'JSON 객체가 아니다');
  return v;
}

function hostAllowed(host: string | undefined): boolean {
  if (!host) return false;
  const h = host.replace(/:\d+$/, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse) {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  let file = path.normalize(path.join(DIST, urlPath));
  if (!file.startsWith(DIST)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('웹이 빌드되지 않았다 — app/ 에서 npm run build');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

// 채팅 워커 이벤트에 붙일 모델: kit 레포 워커 정의(subagent_type 의 "플러그인:" 앞머리는 뗀다)
export function workerModel(cfgDir: string, subagentType: string): string | null {
  try {
    const k = readKit(loadConfig(cfgDir).kitRepoPath);
    if (!k.ok) return null;
    const name = subagentType.replace(/^[^:]+:/, '');
    return k.workers.find((w) => w.name === name)?.model ?? null;
  } catch { return null; }
}

export function createHandler(opts: ServerOptions = {}) {
  const cfgDir = opts.cfgDir ?? configDir(opts.env);
  const env = opts.env ?? process.env;
  const launcher = opts.launcher ?? launch;
  // 설치·로그인 단추. 켤 때 Windows 의 PATH 에 두 AI 가 깔리는 폴더를 붙인다 → 감지·채팅보다 먼저
  const setup = createSetup({ cfgDir, env, launcher, ...opts.setupOptions });
  const clones = createClones(env);
  // 방금 깐 git 은 이미 뜬 프로그램의 PATH 에 없다 → 없으면 PATH 를 다시 읽고 한 번 더 본다
  const findGit = async () => resolveCommand('git', env) ?? (await setup.refreshPath(), resolveCommand('git', env));
  const providers = createProviders({ cfgDir, env, beforeFresh: setup.refreshPath });
  // 모듈 연결: 채팅 ↔ 작동 중(터미널에서 열린 세션은 채팅 이어하기를 막고, 채팅 세션 훅은 작동 중이 무시) ↔ 지난 세션(running)
  const kitModel = opts.workerModel ?? ((t: string) => workerModel(cfgDir, t));
  let activityRef: ReturnType<typeof createActivity> | null = null;
  // ACP(Codex 등)의 지난 세션·한도를 물어보는 도우미. 한도는 채팅 매니저가 한곳에 둔다
  const helpers = createHelpers({ cfgDir, env, ...opts.helperOptions, onQuota: (id, windows) => chats.setProviderLimits(id, windows) });
  const chats: ChatManager = opts.chats ?? createChatManager({ cfgDir, env, deps: { caps: providers.claude, released: helpers.released, workerModel: kitModel, terminalAlive: (sid) => activityRef?.terminalAlive(sid) ?? false, leaderMcp: (id) => orchestra.leaderMcp(id), leads: (id) => orchestra.leads(id), ...opts.chatDeps } });
  // 다른 AI 에게 일 맡기기. 도구 서버 /mcp 는 지휘하는 채팅의 비밀 값으로 막는다
  const orchestra = createOrchestra({ cfgDir, env, chats, providers: async () => (await providers.list()).providers, ...opts.orchestraOptions });
  const mcp = createMcp({ orchestra, chats, pingMs: opts.orchestraOptions?.pingMs });
  const activity = createActivity({ cfgDir, chats, workerModel: kitModel });
  activityRef = activity;
  // 작동 중 칸은 채팅을 프로젝트 경로로 묶는다 — 채팅 init 때 그 채팅의 프로젝트 경로를 알려 준다
  chats.onEvent((chat, ev) => {
    if (chat.worker) return; // 맡긴 일의 채팅은 어느 목록에도 안 나온다
    if (ev.type === 'result' && chat.provider !== undefined && chat.provider !== 'claude') helpers.stale(chat.provider); // 새 세션이 생겼거나 시각이 바뀌었다
    if (ev.type !== 'init') return;
    try { activity.registerChatProject(chat.chatId, findProject(loadConfig(cfgDir), chat.projectId).path); } catch { /* 지워진 프로젝트 */ }
  });
  // 끝난 채팅은 실행 중이 아니다(findBySession 이 이미 거르지만 다른 registry 를 넣어도 같게)
  const runningOf = opts.runningOf ?? ((sid: string) => {
    const c = chats.findBySession(sid);
    return c && c.state !== 'ended' ? 'chat' as const : activity.terminalAlive(sid) ? 'terminal' as const : null;
  });

  const historyHome = () => opts.claudeHome ?? claudeHome(env);
  // 이 세션이 어느 AI 의 것인가: 살아 있는 채팅 → Claude 기록 → 도우미의 목록. 어디에도 없으면 claude
  async function sessionProvider(projectPath: string, sid: string): Promise<string> {
    const live = chats.findBySession(sid);
    if (live) return live.provider ?? 'claude';
    if (await findSessionFile(projectPath, sid, { claudeHome: historyHome(), cfgDir })) return 'claude';
    const found = await helpers.find(projectPath, sid);
    if (found) return found.provider;
    // 다른 AI 의 목록을 못 받았으면 누구의 세션인지 모른다. claude 로 넘겨짚지 않는다
    const missing = helpers.missing();
    if (missing) throw new UserError(503, missing);
    return 'claude';
  }

  async function api(req: http.IncomingMessage, res: http.ServerResponse, parts: string[]) {
    const method = req.method || 'GET';
    const needsHeader = method !== 'GET' || (parts[0] === 'kit' && parts[1] === 'remote') || (parts[0] === 'claude' && parts[1] === 'capabilities') || parts[0] === 'providers' || parts[0] === 'setup';
    if (needsHeader && req.headers['x-plenum'] !== '1') throw new UserError(403, 'X-Plenum 헤더가 없는 요청');
    const cfg = loadConfig(cfgDir);
    const [a, b, c] = parts;

    if (a === 'settings' && !b) {
      if (method === 'GET') return send(res, 200, { kitRepoPath: cfg.kitRepoPath, cloneDir: cfg.cloneDir, editorCommand: cfg.editorCommand, configDir: cfgDir });
      if (method === 'PUT') {
        const body = await readBody(req);
        // 검사를 다 통과해야 저장한다 (하나라도 틀리면 아무것도 안 바뀐다)
        if (body.kitRepoPath !== undefined) cfg.kitRepoPath = body.kitRepoPath === null ? null : checkKitRepo(body.kitRepoPath);
        if (body.cloneDir !== undefined) cfg.cloneDir = checkCloneDir(body.cloneDir);
        if (body.editorCommand !== undefined) {
          if (typeof body.editorCommand !== 'string' || !body.editorCommand.trim()) throw new UserError(400, '에디터 명령이 비어 있다');
          cfg.editorCommand = body.editorCommand.trim();
        }
        saveConfig(cfg, cfgDir);
        return send(res, 200, { kitRepoPath: cfg.kitRepoPath, cloneDir: cfg.cloneDir, editorCommand: cfg.editorCommand, configDir: cfgDir });
      }
    }

    if (a === 'kit' && b === 'workers' && method === 'GET') return send(res, 200, readKit(cfg.kitRepoPath));

    // 워커 model·effort 저장 (kit 레포 git)
    if (a === 'kit' && b && b !== 'workers') {
      const repo = cfg.kitRepoPath;
      if (!repo) throw new UserError(400, 'kit 레포 경로가 지정되지 않았다 — 설정 › 일반에서 지정');
      if (b === 'remote' && !c && method === 'GET') return send(res, 200, await remoteStatus(repo));
      if (b === 'pull' && !c && method === 'POST') {
        // 저장이 검사한 레포를 그사이 바꾸지 않게
        if (isSaving()) throw new UserError(409, '저장 중이라 받아오지 않았다 — 저장이 끝난 뒤 다시');
        const r = await pullFastForward(repo);
        return send(res, 200, { ...r, remote: await remoteStatus(repo, { fetch: false }) });
      }
      if (b === 'preview' && !c && method === 'POST') {
        const body = await readBody(req);
        try { return send(res, 200, await previewSave(repo, body.worker, body.model, body.effort)); } catch (e: any) { throw new UserError(400, e.message); }
      }
      if (b === 'save') {
        if (!c && method === 'GET') return send(res, 200, getSave());
        if (!c && method === 'POST') {
          const body = await readBody(req);
          return send(res, 202, startSave(repo, { worker: String(body.worker ?? ''), model: String(body.model ?? ''), effort: String(body.effort ?? '') }));
        }
        if (c === 'retry' && method === 'POST') return send(res, 200, await retrySave(repo));
        if (c === 'cancel' && method === 'POST') return send(res, 200, await cancelSave(repo));
      }
      if (b === 'open' && !c && method === 'POST') {
        const body = await readBody(req);
        if (typeof body.file !== 'string' || !body.file) throw new UserError(400, 'file이 비어 있다');
        const abs = path.resolve(repo, body.file);
        const rel = path.relative(repo, abs);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new UserError(400, `kit 레포 밖 경로는 열지 않는다: ${body.file}`);
        const line = Number.isInteger(body.line) && body.line > 0 ? body.line : undefined;
        let cmd;
        try { cmd = editorCommand(cfg.editorCommand, abs, process.platform, process.env, undefined, line); } catch (e: any) { throw new UserError(400, e.message); }
        const r = await launcher(cmd, 'editor');
        if (!r.ok) throw new UserError(500, `에디터를 못 열었다 (${cfg.editorCommand}): ${r.message} — 설정 › 일반에서 에디터 명령을 확인`);
        return send(res, 200, { ok: true });
      }
    }

    // 쓸 수 있는 AI 목록. 30초 캐시, ?fresh=1 이면 새로 본다
    if (a === 'providers' && !b && method === 'GET') {
      const found = await providers.list(new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('fresh') === '1');
      for (const x of found.providers) if (!x.problem) helpers.ready(x.id); // 방금 로그인했으면 지난 세션도 바로 받는다
      return send(res, 200, found);
    }

    if (a === 'versions' && method === 'GET') {
      const k = readKit(cfg.kitRepoPath);
      const v = compareVersions(cfg.kitRepoPath, k.ok ? { name: k.name, version: k.version } : null, env);
      if (!k.ok && cfg.kitRepoPath) v.sourceProblem = k.message; // 경로는 있는데 kit을 못 읽으면 그 이유를 그대로
      return send(res, 200, v);
    }

    if (a === 'install' && !b) {
      if (method === 'GET') return send(res, 200, getInstall());
      if (method === 'POST') return send(res, 202, startInstall(cfg.kitRepoPath, { env }));
    }

    if (a === 'inspect' && method === 'POST') {
      const body = await readBody(req);
      const dir = absolutePath(body.path, '폴더 경로');
      return send(res, 200, { path: dir, name: path.basename(dir), detection: await detect(dir) });
    }

    if (a === 'clone-target' && method === 'POST') {
      const body = await readBody(req);
      const t = cloneTarget(cfg, String(body.url || ''));
      return send(res, 200, { repo: t.ref.repo, owner: t.ref.owner, dest: t.dest, exists: fs.existsSync(t.dest), receiving: clones.receiving(t.dest), listed: isListed(loadConfig(cfgDir), t.dest) });
    }

    if (a === 'projects') {
      if (!b && method === 'GET') return send(res, 200, await listProjects(cfg));
      if (!b && method === 'POST') {
        const body = await readBody(req);
        const p = body.kind === 'github' ? await addGitHub(cfgDir, String(body.url || ''), clones, findGit) : body.kind === 'local' ? await addLocal(cfgDir, body.path, body.name, clones) : null;
        if (!p) throw new UserError(400, 'kind는 local 또는 github');
        return send(res, 201, { ...p, detection: await detect(p.path) });
      }
      if (b && !c && method === 'DELETE') { removeProject(cfgDir, b); return send(res, 200, { ok: true }); }
      if (b && c === 'claude-md' && method === 'GET') return send(res, 200, { text: readClaudeMd(findProject(cfg, b)) });
      if (b && c === 'open-folder' && method === 'POST') {
        const r = await launcher(folderCommand(findProject(cfg, b).path), 'folder');
        if (!r.ok) throw new UserError(500, r.message);
        return send(res, 200, { ok: true });
      }
      if (b && c === 'open-editor' && method === 'POST') {
        let cmd;
        try { cmd = editorCommand(cfg.editorCommand, findProject(cfg, b).path); } catch (e: any) { throw new UserError(400, e.message); }
        const r = await launcher(cmd, 'editor');
        if (!r.ok) throw new UserError(500, `에디터를 못 열었다 (${cfg.editorCommand}): ${r.message} — 설정 › 일반에서 에디터 명령을 확인`);
        return send(res, 200, { ok: true });
      }
    }
    // ── 3단계 라우트 (단위마다 한 줄: if (await handleXxx(ctx)) return;) ──
    const ctx: RouteCtx = { req, res, method, parts, cfg, cfgDir, env, body: () => readBody(req), send: (status, body) => send(res, status, body) };
    if (await handleHistory(ctx, { claudeHome: opts.claudeHome, runningOf, chatsOf: (id) => chats.list(id), unsentOf: (id) => chats.unsentOf(id), helpers, pastOf: chats.pastOf })) return;
    if (await handleActivity(ctx, { activity, chats, launcher, providerOf: sessionProvider })) return;
    if (a === 'limits' && !b && method === 'GET' && req.headers['x-plenum'] === '1') helpers.refresh(); // 답은 가진 값. 새 값은 다음에 부를 때
    if (await handleChat(ctx, chats, providers.claude)) return;
    if (await handleWorkers(ctx, orchestra, launcher)) return;
    if (await handleSetup(ctx, setup)) return;
    // ── 3단계 라우트 끝 ──
    throw new UserError(404, `없는 API: ${method} /api/${parts.join('/')}`);
  }

  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    res.setHeader('X-Frame-Options', 'DENY'); // 다른 페이지가 Plenum 을 투명하게 겹쳐 승인 단추를 누르게 하지 못하게
    try {
      if (!hostAllowed(req.headers.host)) throw new UserError(403, 'Host가 127.0.0.1·localhost가 아니다');
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/mcp') await mcp(req, res);
      else if (url.pathname.startsWith('/api/')) {
        const parts = url.pathname.slice(5).split('/').filter(Boolean).map(decodeURIComponent);
        const isHook = req.method === 'POST' && parts.length === 1 && parts[0] === 'hook';
        const isStream = req.method === 'GET' && parts.length === 3 && parts[0] === 'chats' && parts[2] === 'events';
        if (opts.key && !isHook && !hasKey(req, opts.key, isStream)) throw new UserError(401, '이 브라우저는 아직 연결되지 않았다 — Plenum 을 켠 창에 나온 주소를 연다', 'no-key');
        await api(req, res, parts);
      } else if (opts.key && req.method === 'GET' && url.pathname === '/' && url.searchParams.has('k')) enter(req, res, opts.key, url.searchParams.get('k')!);
      else if (req.method === 'GET') serveStatic(req, res);
      else throw new UserError(405, '허용하지 않는 메서드');
    } catch (e: any) {
      if (res.headersSent) { res.end(); return; }
      if (e instanceof UserError) send(res, e.status, { error: e.message, ...(e.reason ? { reason: e.reason, ...e.extra } : {}) });
      else send(res, 500, { error: `서버 오류: ${e && e.message ? e.message : String(e)}` });
    }
  };
  // 끌 때 채팅·도우미·감지·설치·레포 받기를 정리하려고 꺼내 쓴다
  return Object.assign(handler, { chats, activity, helpers, providers, orchestra, setup, clones });
}

// 4317부터 빈 포트를 찾는다 (최대 20칸). 찾으면 도구 서버의 주소를 알려 준다.
export function listen(handler: http.RequestListener, startPort = 4317, host = '127.0.0.1'): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const tryPort = () => {
      const server = http.createServer(handler);
      server.once('error', (e: any) => {
        if (e.code === 'EADDRINUSE' && port < startPort + 20 && startPort !== 0) { port++; tryPort(); }
        else reject(e);
      });
      server.listen(port, host, () => {
        const found: number = (server.address() as any).port;
        (handler as Partial<ReturnType<typeof createHandler>>).orchestra?.setPort(found);
        resolve({ server, port: found });
      });
    };
    tryPort();
  });
}
