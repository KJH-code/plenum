// 맡긴 일 테스트의 바탕: 진짜 서버(app.ts) + 가짜 ACP(지휘자와 워커) + 진짜 git. orchestra.test.ts 와 mcp.test.ts 가 쓴다.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, expect } from 'vitest';
import { MCP_KEY_HEADER } from '../server/chat.ts';
import type { HiredWorker, RunInfo } from '../server/chatTypes.ts';
import { defaultConfig, saveConfig } from '../server/config.ts';
import type { ServerOptions } from '../server/app.ts';
import { makeFakeAcp, steps } from './fakeacp.ts';
import { makeFakeStreamClaude } from './fakeclaudeStream.ts';
import { makeFakeCodex } from './fakecodex.ts';
import { git, inProcess, tmpDir } from './helpers.ts';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const f of cleanups.splice(0).reverse()) await f(); });
export const onCleanup = (f: () => Promise<unknown>) => { cleanups.push(f); };
export async function until<T>(f: () => T | Promise<T>, what = '조건', ms = 15000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`시간 안에 안 됨: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export function makeBox(extra: Record<string, string> = {}) {
  const root = tmpDir('홍길동 맡긴 일-'), dir = path.join(root, '내 프로젝트'), cfgDir = path.join(root, '설정');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.txt'), '하나\n');
  fs.writeFileSync(path.join(dir, 'src', '나.txt'), '둘\n');
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', '첫');
  fs.writeFileSync(path.join(dir, 'a.txt'), '하나 고침\n');  // 커밋 안 한 변경
  saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: '내 프로젝트', path: dir, source: 'local' }] }, cfgDir);
  const acp = makeFakeAcp(path.join(root, '가짜 acp')), codex = makeFakeCodex(path.join(root, '가짜 codex')), claude = makeFakeStreamClaude(path.join(root, '가짜 claude'));
  const env0 = claude.env({ extra: { FAKE_CLAUDE_HELP_TOOLS: '1' } });
  const PATH = [codex.bin, env0.PATH ?? env0.Path, process.env.PATH].join(path.delimiter); // 가짜가 먼저다. 뒤의 것은 git 때문에
  const env: NodeJS.ProcessEnv = { ...acp.env(), ...env0, PATH, Path: PATH, CODEX_PATH: '', CODEX_HOME: path.join(root, 'codex-home'), CODEX_CONFIG: '', PLENUM_CODEX_ACP: acp.script, ...extra };
  return { root, dir, cfgDir, acp, codex, claude, env, claudeHome: path.join(root, 'claude-home') };
}
export type Box = ReturnType<typeof makeBox>;

export async function serve(b: Box, orchestraOptions: ServerOptions['orchestraOptions'] = {}, more: Pick<ServerOptions, 'launcher'> = {}) {
  const srv = await inProcess({ cfgDir: b.cfgDir, env: b.env, claudeHome: b.claudeHome, ...more, orchestraOptions: { activityMs: 0, ...orchestraOptions } });
  const { chats, orchestra } = srv.handler;
  let closed = false;
  const close = async () => { if (closed) return; closed = true; await orchestra.shutdown(3000); await chats.shutdownAll(); await srv.close(); };
  cleanups.push(close);
  const X = { 'X-Plenum': '1' };
  const post = (url: string, body: unknown = {}) => srv.call('POST', url, body);
  const get = (url: string) => srv.call('GET', url, undefined, X);
  const hire = async (w: Partial<HiredWorker> = {}): Promise<HiredWorker> => {
    const r = await post('/api/workers', { name: 'Codex', provider: 'codex', model: null, effort: null, job: '코드 구현', permission: 'copy', enabled: true, ...w });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.workers.at(-1);
  };
  // 지휘하는 채팅을 연다. 비밀 값은 어댑터가 받은 것에서 읽는다
  const lead = async (o: { text?: string; resume?: string } = {}) => {
    const n = b.acp.stdin().length;
    const r = await post('/api/projects/p1/chats', { provider: 'codex', text: o.text ?? '안녕', ...(o.resume ? { resume: o.resume } : {}) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id: string = r.body.chat.chatId;
    await until(() => chats.get(id)!.state === 'idle', '지휘자');
    const opened = b.acp.stdin().slice(n).find((m) => m.method === 'session/new' || m.method === 'session/load')!;
    const mcp = opened.params.mcpServers[0];
    return { id, sid: chats.get(id)!.sessionId!, url: mcp?.url as string, key: mcp?.headers[0].value as string };
  };
  // 맡긴다. list 는 워커가 할 일(fakeacp 의 단계)
  const give = (leader: string, list: Record<string, unknown>[], o: { worker?: string; title?: string } = {}) => orchestra.start(leader, { worker: o.worker ?? 'Codex', title: o.title ?? '시험', task: steps('해', list) });
  const over = (id: string): Promise<RunInfo> => until(() => { const r = orchestra.get(id); return r && !['starting', 'running', 'waiting'].includes(r.state) ? r : null; }, '일이 끝남');
  const sent = (leader: string): RunInfo[] => { const out: RunInfo[] = []; chats.subscribe(leader, 0, (e) => { if (e.type === 'run') out.push(e.run); })(); return out; };
  return { ...srv, chats, orchestra, close, post, get, hire, lead, give, over, sent };
}
export type Srv = Awaited<ReturnType<typeof serve>>;

export const write = (p: string, text: string) => ({ write: { path: p, text } });
export const never = () => new AbortController().signal;
export const runsFile = (b: Box): any[] => { try { return JSON.parse(fs.readFileSync(path.join(b.cfgDir, 'runs.json'), 'utf8')).runs; } catch { return []; } };
export const copyDirOf = (b: Box, id: string) => path.join(b.cfgDir, 'copies', id);

// /mcp 에 한 번 보낸다. fetch 는 Host 를 못 바꿔서 http 로
export interface Reply { status: number; headers: http.IncomingHttpHeaders; text: string; body: any }
export function mcpCall(url: string, key: string | null, body: unknown, o: { method?: string; headers?: Record<string, string>; onHead?: (headers: http.IncomingHttpHeaders) => void } = {}) {
  let req!: http.ClientRequest;
  const done = new Promise<Reply>((resolve, reject) => {
    const u = new URL(url);
    req = http.request({ host: '127.0.0.1', port: u.port, path: u.pathname, method: o.method ?? 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(key === null ? {} : { [MCP_KEY_HEADER]: key }), ...o.headers } }, (res) => {
      o.onHead?.(res.headers);
      let text = '';
      res.setEncoding('utf8').on('data', (d) => { text += d; });
      res.on('error', reject);
      res.on('end', () => {
        const line = /^data: (.*)$/m.exec(text)?.[1] ?? text;
        let json: any = null;
        try { json = JSON.parse(line); } catch { /* 본문 없음 */ }
        resolve({ status: res.statusCode!, headers: res.headers, text, body: json });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
  done.catch(() => {});
  return Object.assign(done, { abort: () => req.destroy() });
}
