// 채팅 매니저 이음새: 맡긴 일(워커)로 띄운 채팅과, 일을 맡길 수 있는 채팅(지휘자)에 붙이는 도구 서버. 가짜 claude·가짜 ACP 로 돈다.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActivity } from '../server/activity.ts';
import { chatArgs, createChatManager, mcpDir, MCP_TOOLS, type ChatManager, type ChatManagerOptions } from '../server/chat.ts';
import type { ChatEvent, RunInfo, WorkerPermission } from '../server/chatTypes.ts';
import { claudeCaps } from '../server/claudecaps.ts';
import { defaultConfig, saveConfig } from '../server/config.ts';
import type { StartInternal } from '../server/orchestraTypes.ts';
import { isAlive } from '../server/proc.ts';
import { loadProviders } from '../server/provider/config.ts';
import { hasWindowsSandbox, sandboxConfig } from '../server/provider/sandbox.ts';
import { readSessions } from '../server/store.ts';
import { makeFakeAcp, steps } from './fakeacp.ts';
import { makeFakeStreamClaude, writeScript } from './fakeclaudeStream.ts';
import { makeFakeCodex } from './fakecodex.ts';
import { APP, inProcess, tmpDir } from './helpers.ts';

const X = { 'X-Plenum': '1' };
const CODEX = { provider: 'codex' };
const KEY = 'RUNKEY-0123456789abcdef';                     // 가짜 프로그램은 이 글자가 든 환경 변수를 적어 둔다
const URL_ = 'http://127.0.0.1:4317/mcp';
const REC = path.join(APP, 'test', 'fixtures', 'providers', 'claude', '2.1.323', '04-agents.jsonl');
const SID = '11111111-2222-4333-8444-555555555555';
const win = process.platform === 'win32';
async function until(f: () => boolean | Promise<boolean>, what = '조건', ms = 10000) {
  const end = Date.now() + ms;
  while (!(await f())) { if (Date.now() > end) throw new Error(`시간 안에 안 됨: ${what}`); await new Promise((r) => setTimeout(r, 20)); }
}
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const f of cleanups.splice(0).reverse()) await f(); });

function setup(extra: Record<string, string> = {}, script = REC, cfgName = '설정') {
  const root = tmpDir('홍길동 워커-');
  const dir = path.join(root, '내 프로젝트');
  const copy = path.join(root, '복사본', 'r-1');
  fs.mkdirSync(dir); fs.mkdirSync(copy, { recursive: true });
  const cfgDir = path.join(root, cfgName);
  saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: '내 프로젝트', path: dir, source: 'local' }] }, cfgDir);
  const acp = makeFakeAcp(path.join(root, '가짜 acp'));
  const codex = makeFakeCodex(path.join(root, '가짜 codex'));
  const claude = makeFakeStreamClaude(path.join(root, '가짜 claude'));
  const base = claude.env({ script, extra: { FAKE_CLAUDE_HELP_TOOLS: '1' } });
  const PATH = [codex.bin, base.PATH ?? base.Path].join(path.delimiter);
  const env: NodeJS.ProcessEnv = { ...acp.env(), ...base, PATH, Path: PATH, CODEX_PATH: '', CODEX_HOME: path.join(root, 'codex-home'), CODEX_CONFIG: '', PLENUM_CODEX_ACP: acp.script, ...extra };
  return { root, cfgDir, acp, claude, env, copy, project: { id: 'p1', path: dir }, claudeHome: path.join(root, 'claude-home') };
}
type Setup = ReturnType<typeof setup>;
function manager(s: Setup, o: Partial<ChatManagerOptions> = {}) {
  const m = createChatManager({ cfgDir: s.cfgDir, env: s.env, closeWaitMs: 3000, ...o });
  cleanups.push(() => m.shutdownAll());
  return m;
}
async function server(s: Setup) {
  const srv = await inProcess({ cfgDir: s.cfgDir, env: s.env, claudeHome: s.claudeHome });
  cleanups.push(async () => { await srv.handler.chats.shutdownAll(); await srv.close(); });
  return { ...srv, chats: srv.handler.chats, get: async (url: string) => (await srv.call('GET', url, undefined, X)).body };
}
const as = (s: Setup, permission: WorkerPermission): StartInternal => ({ cwd: permission === 'copy' ? s.copy : s.project.path, worker: { runId: 'r-1', leaderChatId: 'leader' }, permission });
function events(m: ChatManager, id: string, after = 0): ChatEvent[] {
  const out: ChatEvent[] = [];
  m.subscribe(id, after, (e) => out.push(e))();
  return out;
}
const of = <T extends ChatEvent['type']>(m: ChatManager, id: string, type: T) => events(m, id).filter((e): e is Extract<ChatEvent, { type: T }> => e.type === type);
const idle = (m: ChatManager, id: string) => until(() => m.get(id)!.state === 'idle', 'idle');
const ended = (m: ChatManager, id: string) => until(() => m.get(id)!.state === 'ended', 'ended');
const real = (p: string) => fs.realpathSync(p);
const sent = (s: Setup, method: string) => s.acp.stdin().filter((x) => x.method === method).map((x) => x.params);
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('맡긴 일의 권한', () => {
  it.each<[WorkerPermission, string, string[]]>([
    ['read', 'dontAsk', ['--tools', 'Read,Glob,Grep', '--strict-mcp-config']],
    ['copy', 'acceptEdits', ['--strict-mcp-config']],
    ['here', 'acceptEdits', ['--strict-mcp-config']],
  ])('Claude %s', async (permission, mode, tail) => {
    const s = setup();
    const m = manager(s);
    const { chat } = await m.start(s.project, { text: '해', model: 'haiku' }, as(s, permission));
    await until(() => s.claude.argsCalls().length === 1, '실행');
    const { args, cwd } = s.claude.argsCalls()[0];
    const normal = chatArgs({ model: 'haiku' }, s.env);
    expect(args).toEqual([...normal.map((a, i) => (normal[i - 1] === '--permission-mode' ? mode : a)), ...tail]);
    expect(args.filter((a) => a === '--permission-mode')).toHaveLength(1);
    expect(real(cwd)).toBe(real(permission === 'copy' ? s.copy : s.project.path));
    expect(chat.worker).toEqual({ runId: 'r-1', leaderChatId: 'leader' });
  });

  it.each<[WorkerPermission, string]>([['read', 'read-only'], ['copy', 'workspace-write'], ['here', 'workspace-write']])('Codex %s → %s', async (permission, mode) => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '해' }, as(s, permission));
    await idle(m, id);
    const cwd = permission === 'copy' ? s.copy : s.project.path;
    expect(sent(s, 'session/new')).toEqual([{ cwd, mcpServers: [] }]);
    expect(sent(s, 'session/set_mode').map((p) => p.modeId)).toEqual([mode]);
    expect(real(s.acp.argsCalls()[0].cwd)).toBe(real(cwd));
    expect(of(m, id, 'init')[0].permissionMode).toBe(mode);
  });

  it('읽기만인 워커의 승인 요청은 사용자에게 묻지 않고 바로 거부한다', async () => {
    const s = setup();
    const m = manager(s);
    const file = path.join(s.project.path, 'a.txt');
    for (const step of [{ cmd: 'rm a.txt' }, { edit: [{ path: file, new: '새로' }], apply: true }]) {
      const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('해', [step, { say: '여기는 안 온다' }]) }, as(s, 'read'));
      await idle(m, id);
      expect(of(m, id, 'card')).toHaveLength(1);
      expect(of(m, id, 'card-resolved').map((e) => e.outcome)).toEqual(['deny']);
      expect(of(m, id, 'state').map((e) => e.state)).toEqual(['starting', 'running', 'idle']);
      expect(of(m, id, 'result')).toMatchObject([{ subtype: 'cancelled', denials: 1 }]);
      const { requestId } = of(m, id, 'card')[0].card;
      expect(() => m.respond(id, { requestId, action: 'allow' })).toThrow('이미 답한 카드');
    }
    expect(fs.existsSync(file)).toBe(false);
  });

  it('Claude 가 읽기만인데도 물으면 거부로 답한다', async () => {
    const script = path.join(tmpDir(), 'ask.jsonl');
    writeScript(script, [
      { dir: 'in', msg: { type: 'user' } },
      { dir: 'out', msg: { type: 'system', subtype: 'init', session_id: SID, claude_code_version: '2.1.358', permissionMode: 'dontAsk' } },
      { dir: 'out', msg: { type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 't1', input: { command: 'rm a' } } } },
      { dir: 'in', msg: { type: 'control_response', response: { request_id: 'q1' } } },
      { dir: 'out', msg: { type: 'result', subtype: 'success', is_error: false, result: '못 했다', session_id: SID, permission_denials: [{}] } },
    ]);
    const s = setup({}, script);
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { text: '해' }, as(s, 'read'));
    await until(() => of(m, id, 'result').length === 1, '턴 끝');
    expect(s.claude.stdin().find((x) => x.type === 'control_response').response).toMatchObject({ request_id: 'q1', response: { behavior: 'deny' } });
    expect(of(m, id, 'state').map((e) => e.state)).not.toContain('waiting');
  });

  it('쓰는 워커의 카드는 사용자가 답한다. 답·멈춤·닫기·이벤트가 보통 채팅처럼 된다', async () => {
    const s = setup();
    const m = manager(s);
    const seen: string[] = [];
    m.onEvent((c, e) => { if (c.worker) seen.push(e.type); });
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('해', [{ cmd: 'make' }, { say: '다 했다' }, { hang: true }]) }, as(s, 'copy'));
    await until(() => m.get(id)!.state === 'waiting', '카드');
    m.respond(id, { requestId: of(m, id, 'card')[0].card.requestId, action: 'allow' });
    await until(() => sent(s, 'session/prompt').length === 1 && m.get(id)!.state === 'running', '이어짐');
    await until(() => of(m, id, 'text-delta').length > 0, '말');
    expect(m.findBySession(m.get(id)!.sessionId!)?.chatId).toBe(id);
    m.interrupt(id);
    await idle(m, id);
    expect(of(m, id, 'assistant-text').at(-1)!.text).toBe('다 했다');
    await m.close(id);
    expect(isAlive(s.acp.argsCalls()[0].pid)).toBe(false); // close 가 끝나면 프로세스도 끝나 있다
    expect(seen.slice(-2)).toEqual(['exit', 'state']);
  });

  it('권한을 약속할 수 없으면 띄우지 않는다', async () => {
    const s = setup({ FAKE_CLAUDE_HELP_TOOLS: '0' });
    fs.mkdirSync(path.join(s.cfgDir, 'providers'));
    fs.writeFileSync(path.join(s.cfgDir, 'providers', 'acme.json'), JSON.stringify({ schema: 1, id: 'acme', name: 'Acme', driver: 'acp', command: { bin: process.execPath, args: [s.acp.script] } }));
    const m = manager(s);
    await expect(m.start(s.project, { provider: 'acme', text: '해' }, as(s, 'here'))).rejects.toMatchObject({ status: 400, message: expect.stringContaining('workerModes') });
    await expect(m.start(s.project, { text: '해' }, as(s, 'read'))).rejects.toMatchObject({ status: 400, message: expect.stringContaining('--tools') });
    await expect(m.start(s.project, { ...CODEX, text: '해', resume: 'x' }, as(s, 'copy'))).rejects.toMatchObject({ status: 400 });
    for (const cwd of [path.join(s.root, '없는 폴더'), '상대', '']) await expect(m.start(s.project, { ...CODEX, text: '해' }, { ...as(s, 'copy'), cwd })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('일할 폴더가 없다') });
    expect([s.acp.argsCalls(), s.claude.argsCalls()]).toEqual([[], []]);
    await m.start(s.project, { text: '해' }, as(s, 'copy'));                // --tools 는 읽기만에만 필요하다
    await until(() => s.claude.argsCalls().length === 1, '실행');
  });

  it('workerModes 는 두 칸이 다 있어야 쓴다. --tools 는 도움말에 있을 때만 tools', async () => {
    const s = setup();
    fs.mkdirSync(path.join(s.cfgDir, 'providers'));
    fs.writeFileSync(path.join(s.cfgDir, 'providers', 'acme.json'), JSON.stringify({ id: 'acme', driver: 'acp', command: { bin: 'acme' }, workerModes: { read: 'ro' }, sandboxEnv: 'a=b' }));
    const [, codex, acme] = loadProviders(s.cfgDir).providers;
    expect(codex).toMatchObject({ workerModes: { read: 'read-only', write: 'workspace-write' }, sandboxEnv: 'CODEX_CONFIG' });
    expect([acme.workerModes, acme.sandboxEnv]).toEqual([undefined, undefined]);
    expect((await claudeCaps({ ...s.env, FAKE_CLAUDE_VERSION: '2.1.350' })).tools).toBe(true);
    expect((await claudeCaps({ ...s.env, FAKE_CLAUDE_VERSION: '2.1.351', FAKE_CLAUDE_HELP_TOOLS: '0' })).tools).toBeUndefined();
  });

  it('HTTP 본문으로는 워커로 띄울 수 없다', async () => {
    const s = setup();
    const { call, chats } = await server(s);
    const inner = as(s, 'copy');
    const r = await call('POST', '/api/projects/p1/chats', { ...CODEX, text: '해', internal: inner, ...inner, 2: inner });
    expect(r.status).toBe(201);
    expect(r.body.chat.worker).toBeUndefined();
    await idle(chats, r.body.chat.chatId);
    expect(sent(s, 'session/new')).toEqual([{ cwd: s.project.path, mcpServers: [] }]);
    expect(sent(s, 'session/set_mode')[0].modeId).toBe('read-only');
    expect(chats.list('p1')).toHaveLength(1);
  });
});

describe('일을 맡길 수 있는 채팅', () => {
  const leader = { deps: { leaderMcp: () => ({ url: URL_, key: KEY }) } };

  it.each([['없음', {}], ['null', { deps: { leaderMcp: () => null } }]])('도구 서버가 %s 이면 실행 명령과 session/new 가 전과 같다', async (_n, o) => {
    const s = setup();
    const m = manager(s, o);
    await m.start(s.project, { text: '해' });
    await until(() => s.claude.argsCalls().length === 1, '실행');
    expect(s.claude.argsCalls()[0].args).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', ...chatArgs({}, s.env).slice(11)]);
    expect(chatArgs({}, {}, 'linux', '/home/a').slice(11)).toEqual(['--allowedTools', 'Read(~/.claude/plugins/cache/**)']);
    const { chat } = await m.start(s.project, { ...CODEX, text: '해' });
    await idle(m, chat.chatId);
    expect(sent(s, 'session/new')).toEqual([{ cwd: s.project.path, mcpServers: [] }]);
    expect(fs.existsSync(mcpDir(s.cfgDir))).toBe(false);
  });

  it('Claude: 파일로 넘기고, 비밀 값은 명령줄·환경 변수에 없다. mcpReady 나 채팅 끝에 지운다', async () => {
    const s = setup();
    const asked: string[] = [];
    const m = manager(s, { deps: { leaderMcp: (id) => { asked.push(id); return { url: URL_, key: KEY }; } } });
    const [a, b] = [(await m.start(s.project, { text: '하나' })).chat.chatId, (await m.start(s.project, { text: '둘' })).chat.chatId];
    expect(asked).toEqual([a, b]);
    const file = (id: string) => path.join(s.cfgDir, 'mcp', `${id}.json`);
    expect(JSON.parse(fs.readFileSync(file(a), 'utf8'))).toEqual({ mcpServers: { plenum: { type: 'http', url: URL_, headers: { 'X-Plenum-Run-Key': KEY }, timeout: 300000, alwaysLoad: true } } });
    if (!win) expect(fs.statSync(file(a)).mode & 0o777).toBe(0o600);
    await until(() => s.claude.argsCalls().length === 2, '실행');
    const call = s.claude.argsCalls().find((c) => c.args.includes(file(a)))!;
    expect(after(call.args, '--mcp-config')).toBe(file(a));
    const at = call.args.indexOf('--allowedTools');
    expect(call.args.slice(at + 1, call.args.indexOf('--mcp-config')).slice(-6)).toEqual(['list_workers', 'start_worker', 'wait_workers', 'review_run', 'merge_run', 'stop_worker'].map((t) => `mcp__plenum__${t}`));
    expect(call.args).not.toContain('--strict-mcp-config');
    expect(after(call.args, '--permission-mode')).toBe('default');
    expect(JSON.stringify(s.claude.argsCalls())).not.toContain('RUNKEY');
    expect(JSON.stringify([events(m, a), m.list('p1')])).not.toContain('RUNKEY');
    m.mcpReady(a); m.mcpReady(a); m.mcpReady('없는 채팅');   // 다시 연결하면 또 온다
    expect([fs.existsSync(file(a)), fs.existsSync(file(b))]).toEqual([false, true]);
    await m.close(b);
    expect(fs.readdirSync(mcpDir(s.cfgDir))).toEqual([]);
  });

  it('서버를 켤 때 남은 파일을 지운다. 못 띄운 채팅의 파일도 안 남는다', async () => {
    const s = setup();
    fs.mkdirSync(mcpDir(s.cfgDir));
    fs.writeFileSync(path.join(mcpDir(s.cfgDir), 'old.json'), KEY);
    const m = manager(s, leader);
    expect(fs.readdirSync(mcpDir(s.cfgDir))).toEqual([]);
    await expect(m.start({ ...s.project, path: path.join(s.root, '없는 폴더') }, { text: '해' })).rejects.toThrow('채팅이 끝났다');
    await until(() => fs.readdirSync(mcpDir(s.cfgDir)).length === 0, '파일 지움');
  });

  it('설정 폴더 경로에 % 가 있거나 파일을 못 쓰면 도구 없이 시작하고 알린다', async () => {
    const s = setup({}, REC, '설정 100%');
    const m = manager(s, leader);
    const { chat } = await m.start(s.project, { text: '해' });
    await until(() => s.claude.argsCalls().length === 1, '실행');
    const s2 = setup();
    const m2 = manager(s2, leader);
    fs.writeFileSync(mcpDir(s2.cfgDir), '폴더가 아니다');
    const two = await m2.start(s2.project, { text: '해' });
    await until(() => s2.claude.argsCalls().length === 1, '실행');
    for (const [x, id, c] of [[m, chat.chatId, s], [m2, two.chat.chatId, s2]] as const) {
      expect(of(x, id, 'notice').map((n) => n.message).join()).toContain('일을 맡기지 못한다');
      expect(c.claude.argsCalls()[0].args.filter((a) => a === '--mcp-config' || a.startsWith('mcp__'))).toEqual([]);
    }
  });

  it('Codex: session/new 와 이어하기에 붙인다. 비밀 값은 명령줄·환경 변수에 없고 파일도 안 만든다', async () => {
    const s = setup();
    const m = manager(s, leader);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '해' });
    await idle(m, id);
    const sid = m.get(id)!.sessionId!;
    await m.close(id);
    const again = await m.start(s.project, { ...CODEX, text: '이어서', resume: sid });
    await idle(m, again.chat.chatId);
    const mcpServers = [{ type: 'http', name: 'plenum', url: URL_, headers: [{ name: 'X-Plenum-Run-Key', value: KEY }] }];
    expect(sent(s, 'session/new')).toEqual([{ cwd: s.project.path, mcpServers }]);
    expect(sent(s, 'session/load')).toEqual([{ sessionId: sid, cwd: s.project.path, mcpServers }]);
    expect(JSON.stringify([s.acp.argsCalls(), events(m, id)])).not.toContain('RUNKEY');
    expect(fs.existsSync(mcpDir(s.cfgDir))).toBe(false);
  });

  it('어댑터가 http 도구 서버를 모르면 붙이지 않고 알린다', async () => {
    const s = setup({ FAKE_ACP_NO_MCP: '1' });
    const m = manager(s, leader);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '해' });
    await idle(m, id);
    expect(sent(s, 'session/new')[0].mcpServers).toEqual([]);
    expect(of(m, id, 'notice').map((n) => n.message)).toEqual([expect.stringContaining('일을 맡기지 못한다')]);
  });

  it('워커에게는 절대 붙이지 않는다', async () => {
    const s = setup();
    const leaderMcp = vi.fn(() => ({ url: URL_, key: KEY }));
    const m = manager(s, { deps: { leaderMcp } });
    await m.start(s.project, { text: '해' }, as(s, 'here'));
    const { chat } = await m.start(s.project, { ...CODEX, text: '해' }, as(s, 'copy'));
    await idle(m, chat.chatId);
    await until(() => s.claude.argsCalls().length === 1, '실행');
    expect(leaderMcp).not.toHaveBeenCalled();
    expect(s.claude.argsCalls()[0].args.filter((a) => a === '--mcp-config' || MCP_TOOLS.includes(a))).toEqual([]);
    expect(sent(s, 'session/new')[0].mcpServers).toEqual([]);
  });

  const run = (id: string, more: Partial<RunInfo> = {}): RunInfo => ({
    id, worker: 'Codex', provider: 'codex', model: null, permission: 'copy', title: '일', task: '해', state: 'running', reason: null, startedAt: 1, endedAt: null,
    activity: null, message: null, chatId: null, card: null, ask: null, changes: null, notes: [], ...more,
  });
  it('emitRun: 다시 연결하면 일마다 마지막 모양만 온다. seq 는 계속 늘고, 끝난 채팅에도 된다', async () => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '해' });
    await idle(m, id);
    const live: ChatEvent[] = [];
    m.subscribe(id, m.get(id)!.lastSeq, (e) => live.push(e));
    const one = run('r-1');
    m.emitRun(id, one);
    one.notes.push('나중에 고침');
    m.emitRun(id, run('r-2'));
    m.emitRun(id, run('r-1', { state: 'done' }));
    expect(live.map((e) => e.type === 'run' && [e.run.id, e.run.state, e.run.notes.length])).toEqual([['r-1', 'running', 0], ['r-2', 'running', 0], ['r-1', 'done', 0]]);
    expect(of(m, id, 'run').map((e) => [e.run.id, e.run.state])).toEqual([['r-2', 'running'], ['r-1', 'done']]);
    const seqs = events(m, id).map((e) => e.seq);
    expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
    expect(events(m, id, live[1].seq).map((e) => e.type)).toEqual(['run']);
    expect(m.get(id)!.runs).toBeUndefined();
    m.setRuns(id, { active: 2, asking: 1 });
    expect(m.list('p1')[0].runs).toEqual({ active: 2, asking: 1 });
    await m.close(id);
    m.emitRun(id, run('r-2', { state: 'stopped' }));
    expect(of(m, id, 'run').map((e) => [e.run.id, e.run.state])).toEqual([['r-1', 'done'], ['r-2', 'stopped']]);
    expect(() => m.emitRun('없는 채팅', run('r-3'))).toThrow('없는 채팅');
  });
});

describe('워커는 어느 목록에도 안 나온다', () => {
  it('채팅 목록·같은 프로젝트 경고·못 보낸 글', async () => {
    const s = setup();
    const m = manager(s);
    const hang = { ...CODEX, text: steps('해', [{ hang: true }]) };
    const w = await m.start(s.project, hang, as(s, 'here'));
    await until(() => m.get(w.chat.chatId)!.state === 'running', '도는 중');
    const a = await m.start(s.project, hang);
    await until(() => m.get(a.chat.chatId)!.state === 'running', '도는 중');
    const w2 = await m.start(s.project, hang, as(s, 'copy'));
    expect([w.warnings, a.warnings, w2.warnings]).toEqual([[], [], []]);
    expect([w, a, w2].flatMap((x) => of(m, x.chat.chatId, 'notice'))).toEqual([]);
    expect(m.list('p1').map((c) => c.chatId)).toEqual([a.chat.chatId]);
    for (const x of [w, a, w2]) await until(() => m.get(x.chat.chatId)!.state === 'running', '도는 중');
    expect((await m.start(s.project, hang, as(s, 'copy'))).warnings).toEqual([]);
    expect((await m.start(s.project, hang)).warnings).toHaveLength(1);        // 보통 채팅끼리는 그대로 경고한다
    const s2 = setup({ FAKE_ACP_EXIT: 'session/new' });
    const m2 = manager(s2);
    const { chat } = await m2.start(s2.project, { ...CODEX, text: '못 간 글' }, as(s2, 'copy'));
    await ended(m2, chat.chatId);
    expect(m2.unsentOf('p1')).toEqual([]);
    expect(m2.takeUnsent(chat.chatId)).toEqual(['못 간 글']);
  });

  it('작동 중, 지난 세션(Claude·Codex, 다시 켠 뒤에도), 도우미의 목록 새로 받기', async () => {
    const s = setup();
    const { chats, handler, get } = await server(s);
    const stale = vi.spyOn(handler.helpers, 'stale');
    const c = await chats.start(s.project, { text: '해' }, as(s, 'here'));
    const x = await chats.start(s.project, { ...CODEX, text: '워커가 한 일' }, as(s, 'here'));
    await until(() => chats.get(c.chat.chatId)!.sessionId !== null, 'Claude 세션');
    await idle(chats, x.chat.chatId);
    expect((await get('/api/activity')).projects[0].sessions).toEqual([]);
    expect(await get('/api/projects/p1/chats')).toEqual([]);
    expect(stale).not.toHaveBeenCalled();
    const [cs, xs] = [chats.get(c.chat.chatId)!.sessionId!, chats.get(x.chat.chatId)!.sessionId!];
    expect(readSessions(s.cfgDir)).toMatchObject({ [cs]: { worker: true, projectId: 'p1' }, [xs]: { worker: true, projectId: 'p1' } });
    await chats.close(c.chat.chatId); await chats.close(x.chat.chatId);

    const mine = await chats.start(s.project, { ...CODEX, text: '내가 한 일' });
    await idle(chats, mine.chat.chatId);
    expect(stale).toHaveBeenCalledWith('codex');
    const other = SID;
    const home = path.join(s.claudeHome, 'projects', 'x');
    fs.mkdirSync(home, { recursive: true });
    for (const sid of [cs, other]) fs.writeFileSync(path.join(home, `${sid}.jsonl`), JSON.stringify({ type: 'user', cwd: s.project.path, timestamp: '2026-12-01T01:00:00.000Z', message: { role: 'user', content: '질문' } }) + '\n');
    const again = await server(s);
    const want = [other, chats.get(mine.chat.chatId)!.sessionId!].sort();
    await until(async () => (await again.get('/api/projects/p1/sessions')).length === 2, '목록');
    expect((await again.get('/api/projects/p1/sessions')).map((x: any) => x.id).sort()).toEqual(want);
    expect((await again.get('/api/sessions')).projects[0].sessions.map((x: any) => x.id).sort()).toEqual(want);
  });

  it('작동 중은 프로젝트를 알려 줘도 워커를 안 보인다', async () => {
    const s = setup();
    const m = manager(s);
    const activity = createActivity({ cfgDir: s.cfgDir, chats: m });
    m.onEvent((c, e) => { if (e.type === 'init') activity.registerChatProject(c.chatId, s.project.path); });
    const w = await m.start(s.project, { ...CODEX, text: '해' }, as(s, 'here'));
    const a = await m.start(s.project, { ...CODEX, text: '해' });
    await idle(m, w.chat.chatId); await idle(m, a.chat.chatId);
    expect(activity.forProject(s.project.path).map((x) => x.chatId)).toEqual([a.chat.chatId]);
  });

  it('시작하다 실패한 세션도 적어 둔다', async () => {
    const s = setup({ FAKE_ACP_REJECT_MODE: '1' });
    const m = manager(s);
    const { chat } = await m.start(s.project, { ...CODEX, text: '해' }, as(s, 'copy'));
    await ended(m, chat.chatId);
    expect(Object.values(readSessions(s.cfgDir))).toMatchObject([{ worker: true }]);
    expect(sent(s, 'session/prompt')).toEqual([]);
  });
});

describe('샌드박스 설정(CODEX_CONFIG)', () => {
  it.each<[string, boolean]>([
    ['', false],
    ['model = "x"\n', false],
    ['[windows]\nsandbox = "elevated"\n', true],
    ['\uFEFF[windows]\r\nsandbox="unelevated"\r\n', true],
    ['[ windows ] # 메모\n# sandbox = "x"\nother = 1\n  sandbox = "elevated"', true],
    ['["windows"]\n"sandbox" = "elevated"', true],
    ['windows.sandbox = "elevated"', true],
    ['windows = { sandbox = "elevated" }', true],
    ['windows = { a = 1, sandbox = "elevated" }', true],
    ['# windows.sandbox = "elevated"\n#[windows]\n#sandbox = "x"', false],
    ['[windows]\n# sandbox = "elevated"\n', false],
    ['[windows]\nsandbox_private_desktop = true\n', false],
    ['windows = { my_sandbox = 1 }', false],
    ['[windows]\na = 1\n[other]\nsandbox = "x"\n', false],
    ['[other]\nwindows.sandbox = "x"\n', false],
    ['sandbox = "x"\nsandbox_mode = "read-only"\n[[windows]]\nsandbox = 1', false],
  ])('config.toml 에 windows.sandbox 가 있나: %j → %s', (toml, want) => { expect(hasWindowsSandbox(toml)).toBe(want); });

  const home = 'C:\\Users\\홍길동', project = `${home}\\프로젝트`, tmpdir = `${home}\\AppData\\Local\\Temp`;
  const noTemp = { exclude_tmpdir_env_var: true, exclude_slash_tmp: true };
  function on(platform: NodeJS.Platform, o: { config?: string; toml?: string; dirs?: string[]; env?: NodeJS.ProcessEnv; tmpdir?: string; worker?: boolean } = {}) {
    const codexHome = tmpDir('홍길동 코덱스 집-');
    if (o.toml !== undefined) fs.writeFileSync(path.join(codexHome, 'config.toml'), o.toml);
    const r = sandboxConfig('CODEX_CONFIG', { platform, dirs: o.dirs ?? [project], worker: o.worker ?? true, homedir: codexHome, tmpdir: o.tmpdir ?? tmpdir, env: { CODEX_HOME: codexHome, ...(o.config !== undefined ? { CODEX_CONFIG: o.config } : {}), ...o.env } });
    return r === null ? null : JSON.parse(r);
  }
  it('Windows: 사용자가 안 정했을 때만 unelevated. 있던 CODEX_CONFIG 와 합친다', () => {
    const unelevated = { windows: { sandbox: 'unelevated' } };
    expect(on('win32')).toEqual(unelevated);
    expect(on('win32', { config: '' })).toEqual(unelevated);
    expect(on('win32', { toml: 'model = "x"' })).toEqual(unelevated);
    expect(on('win32', { toml: '[windows]\nsandbox = "elevated"' })).toBeNull();
    expect(on('win32', { config: '{"model":"x","features":{"a":true}}' })).toEqual({ model: 'x', features: { a: true }, ...unelevated });
    for (const config of ['{"windows":{}}', '{"windows.sandbox":"elevated"}', '{깨짐', '[]', '3', 'null']) expect(on('win32', { config })).toBeNull();
    expect(on('linux', { dirs: ['/home/a/p'] })).toBeNull();
    expect(on('darwin', { dirs: ['/Users/a/p'] })).toBeNull();
  });
  it('Windows 라도 직접 하는 채팅에는 샌드박스를 켜지 않는다: 읽기만이면 한글이 깨진 채 모델에 간다', () => {
    expect(on('win32', { worker: false })).toBeNull();
    expect(on('win32', { worker: false, dirs: [`${tmpdir}\\p`] })).toEqual({ sandbox_workspace_write: noTemp });
  });
  it('config.toml 은 CODEX_HOME, 없으면 홈의 .codex. 읽을 수 없으면 건드리지 않는다', () => {
    const homedir = tmpDir('홍길동 집-');
    fs.mkdirSync(path.join(homedir, '.codex'));
    const file = path.join(homedir, '.codex', 'config.toml');
    const ask = () => sandboxConfig('CODEX_CONFIG', { platform: 'win32', dirs: [project], worker: true, homedir, tmpdir, env: {} });
    expect(ask()).toBe('{"windows":{"sandbox":"unelevated"}}');
    fs.writeFileSync(file, 'windows.sandbox = "elevated"');
    expect(ask()).toBeNull();
    fs.rmSync(file); fs.mkdirSync(file);
    expect(ask()).toBeNull();
  });
  it('임시 폴더 아래일 때만 임시 폴더를 뺀다', () => {
    const set = '[windows]\nsandbox = "elevated"';
    expect(on('win32', { toml: set, dirs: [`${tmpdir}\\p`] })).toEqual({ sandbox_workspace_write: noTemp });
    expect(on('win32', { toml: set, dirs: [`${home}\\복사본`, `${tmpdir.toUpperCase()}\\p`] })).toEqual({ sandbox_workspace_write: noTemp });
    expect(on('win32', { toml: set, dirs: [`${tmpdir}2\\p`] })).toBeNull();
    expect(on('win32', { toml: set, dirs: ['D:\\t\\p'], env: { TEMP: 'D:\\t' } })).toEqual({ sandbox_workspace_write: noTemp });
    expect(on('linux', { dirs: ['/tmp/없는 p'], tmpdir: '/var/x' })).toEqual({ sandbox_workspace_write: noTemp });
    expect(on('linux', { dirs: ['/home/a', '/z/p'], tmpdir: '/var/x', env: { TMPDIR: '/z' } })).toEqual({ sandbox_workspace_write: noTemp });
    expect(on('linux', { dirs: ['/tmp/p'], config: '{"sandbox_workspace_write":{"network_access":true,"exclude_slash_tmp":false},"a":1}' })).toEqual({ a: 1, sandbox_workspace_write: { network_access: true, ...noTemp } });
  });
  it('채팅과 워커를 그 환경 변수로 띄운다. Windows 샌드박스는 워커만', async () => {
    const s = setup();                                       // 프로젝트가 임시 폴더 아래다
    const m = manager(s);
    const a = await m.start(s.project, { ...CODEX, text: '해' });
    await idle(m, a.chat.chatId);                            // 기록은 프로세스가 켜진 순서다. 앞이 켜진 뒤에 띄운다
    const b = await m.start(s.project, { ...CODEX, text: '해' }, as(s, 'copy'));
    await idle(m, b.chat.chatId);
    expect(s.acp.argsCalls().map((c) => JSON.parse(c.env.CODEX_CONFIG))).toEqual([
      { sandbox_workspace_write: noTemp }, { ...(win ? { windows: { sandbox: 'unelevated' } } : {}), sandbox_workspace_write: noTemp }]);
  });
});
