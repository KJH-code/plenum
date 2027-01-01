// 채팅 매니저·서버 API 가 ACP(Codex)를 다루는지: 가짜 에이전트(fakeacp.ts)를 어댑터 자리에 넣고 돌린다. 임시 폴더는 한글·공백 이름.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { chatEnv, createChatManager, type ChatManager, type ChatManagerOptions } from '../server/chat.ts';
import { providerGate, type Card, type ChatEvent, type ProviderMeter } from '../server/chatTypes.ts';
import { defaultConfig, saveConfig } from '../server/config.ts';
import { addPid, cleanupOrphans, isAlive, procStartTime, readPids } from '../server/proc.ts';
import { APP_DIR, loadOptionTable } from '../server/provider/config.ts';
import { createHelpers } from '../server/provider/helper.ts';
import { readLimits, readProviderLimits, readSessions, saveLimits, saveProviderLimits } from '../server/store.ts';
import { makeFakeAcp, steps } from './fakeacp.ts';
import { makeFakeStreamClaude } from './fakeclaudeStream.ts';
import { makeFakeCodex } from './fakecodex.ts';
import { APP, inProcess, tmpDir } from './helpers.ts';

const X = { 'X-Plenum': '1' };
const CODEX = { provider: 'codex' };
const WIN = process.platform === 'win32', AT = WIN ? '설정 › AI 연결에서 ' : ''; // Windows 에는 단추가 있다
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean | Promise<boolean>, what = '조건', ms = 10000) {
  const end = Date.now() + ms;
  while (!(await f())) { if (Date.now() > end) throw new Error(`시간 안에 안 됨: ${what}`); await sleep(20); }
}
const cleanups: (() => Promise<unknown>)[] = [];
const spawned: ReturnType<typeof makeFakeAcp>[] = [];
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await f();
  // 어느 테스트도 어댑터 프로세스를 남기지 않는다
  for (const pid of spawned.splice(0).flatMap((a) => a.argsCalls().map((c) => c.pid))) await until(() => !isAlive(pid), `pid ${pid} 종료`);
});

function setup(extra: Record<string, string> = {}) {
  const root = tmpDir('홍길동 코덱스-');
  const dir = path.join(root, '내 프로젝트');
  fs.mkdirSync(dir);
  const cfgDir = path.join(root, '설정');
  saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: '내 프로젝트', path: dir, source: 'local' }] }, cfgDir);
  const acp = makeFakeAcp(path.join(root, '가짜 acp'));
  spawned.push(acp);
  const codex = makeFakeCodex(path.join(root, '가짜 codex'));
  const claude = makeFakeStreamClaude(path.join(root, '가짜 claude'));
  const base = claude.env({ script: path.join(APP, 'test', 'fixtures', 'providers', 'claude', '2.1.323', '04-agents.jsonl') });
  const PATH = [codex.bin, base.PATH ?? base.Path].join(path.delimiter);
  const env: NodeJS.ProcessEnv = { ...acp.env(extra), ...base, PATH, Path: PATH, CODEX_PATH: '', PLENUM_CODEX_ACP: acp.script };
  return { root, cfgDir, acp, env, project: { id: 'p1', path: dir }, claudeHome: path.join(root, 'claude-home') };
}
type Setup = ReturnType<typeof setup>;
function manager(s: Setup, o: Partial<ChatManagerOptions> = {}) {
  const m = createChatManager({ cfgDir: s.cfgDir, env: s.env, closeWaitMs: 3000, ...o });
  cleanups.push(() => m.shutdownAll());
  return m;
}
async function server(s: Setup, o: Parameters<typeof inProcess>[0] = {}) {
  const srv = await inProcess({ cfgDir: s.cfgDir, env: s.env, claudeHome: s.claudeHome, ...o });
  cleanups.push(async () => { await srv.handler.chats.shutdownAll(); await srv.close(); });
  const get = async (url: string) => (await srv.call('GET', url, undefined, X)).body;
  return { ...srv, get, chats: srv.handler.chats };
}
function events(m: ChatManager, id: string): ChatEvent[] {
  const out: ChatEvent[] = [];
  m.subscribe(id, 0, (e) => out.push(e))();
  return out;
}
const of = <T extends ChatEvent['type']>(m: ChatManager, id: string, type: T) => events(m, id).filter((e): e is Extract<ChatEvent, { type: T }> => e.type === type);
const notices = (m: ChatManager, id: string) => of(m, id, 'notice').map((n) => [n.level, n.message]);
const texts = (m: ChatManager, id: string) => of(m, id, 'assistant-text').map((e) => e.text);
const states = (m: ChatManager, id: string) => of(m, id, 'state').map((e) => e.state);
const state = (m: ChatManager, id: string) => m.get(id)!.state;
const idle = (m: ChatManager, id: string) => until(() => state(m, id) === 'idle', 'idle');
const ended = (m: ChatManager, id: string) => until(() => state(m, id) === 'ended', 'ended');
type Perm = Extract<Card, { kind: 'permission' }>;
async function card(m: ChatManager, id: string, n = 0): Promise<Perm> {
  await until(() => of(m, id, 'card').length > n, '카드');
  return of(m, id, 'card')[n].card as Perm;
}
const resolved = (m: ChatManager, id: string) => of(m, id, 'card-resolved').map((e) => e.outcome);

describe('대화', () => {
  it('시작 → 모델·노력도 → 답 → 두 번째 턴. sessions.json 은 안 건드리고 모델 목록을 적어 둔다', async () => {
    const s = setup();
    const m = manager(s);
    const { chat, warnings } = await m.start(s.project, { ...CODEX, text: '안녕', model: 'fake-2', effort: 'medium' });
    expect(warnings).toEqual([]);
    expect(chat).toMatchObject({ provider: 'codex', state: 'starting', title: '안녕', model: 'fake-2', effort: 'medium' });
    const id = chat.chatId;
    await idle(m, id);
    expect(m.get(id)).toMatchObject({ provider: 'codex', model: 'fake-2', version: '2.18.0' });
    expect(m.get(id)!.sessionId).toMatch(/^fake-/);
    m.send(id, '하나 더');
    expect(state(m, id)).toBe('running');
    await idle(m, id);
    expect(texts(m, id)).toEqual(['끝났다', '끝났다']);
    expect(notices(m, id)).toEqual([]);           // 어댑터 버전은 Claude 최소 버전과 견주지 않는다
    expect(readSessions(s.cfgDir)).toEqual({});
    expect(JSON.parse(fs.readFileSync(path.join(s.cfgDir, 'provider-models.json'), 'utf8')).codex.models.map((x: any) => x.id)).toEqual(['fake-1', 'fake-2']);
    const call = s.acp.argsCalls()[0];
    expect(call.args).toEqual([`--plenum-chat=${id}`]);
    expect(fs.realpathSync(call.cwd)).toBe(fs.realpathSync(s.project.path));
    expect(readPids(s.cfgDir)).toMatchObject([{ pid: call.pid, kind: 'acp', match: `--plenum-chat=${id}` }]);
    await m.close(id);
    expect(state(m, id)).toBe('ended');
    expect(notices(m, id)).toEqual([]);
    expect(readPids(s.cfgDir)).toEqual([]);
  });

  it('1바이트씩 나뉘어 와도 한글·이모지가 안 깨진다', async () => {
    const s = setup({ FAKE_ACP_SPLIT: '1' });
    const m = manager(s);
    const say = '가나다 \u{1F600} 뷁 \u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const { chat } = await m.start(s.project, { ...CODEX, text: steps('말해', [{ say }]) });
    await idle(m, chat.chatId);
    expect(texts(m, chat.chatId)).toEqual([say]);
  });

  it('턴 중에 보낸 글은 턴 뒤에 나가고, 그동안 running 이다', async () => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('기다려', [{ wait: 300 }, { say: '첫째' }]) });
    await until(() => m.get(id)!.sessionId !== null, '세션');
    m.send(id, steps('다음', [{ wait: 300 }, { say: '둘째' }]));
    await until(() => of(m, id, 'result').length === 1, '첫 턴 끝');
    expect(state(m, id)).toBe('running');
    await until(() => of(m, id, 'result').length === 2, '둘째 턴 끝');
    expect(state(m, id)).toBe('idle');
    expect(texts(m, id)).toEqual(['첫째', '둘째']);
  });

  it('턴이 오류로 끝나면 알림(error). 채팅은 이어진다', async () => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('해', [{ error: { code: -32603, message: '모델이 답하지 않는다' } }]) });
    await idle(m, id);
    expect(notices(m, id)).toEqual([['error', 'Codex 오류: 모델이 답하지 않는다 (-32603)']]);
    m.send(id, '다시');
    await until(() => texts(m, id).length === 1, '답');
  });

  it('Claude 채팅은 그대로: provider claude, 자식 환경에 PLENUM_APP_DIR', async () => {
    const s = setup();
    const m = manager(s);
    const { chat } = await m.start(s.project, { text: '시작' });
    expect(chat.provider).toBe('claude');
    expect(s.acp.argsCalls()).toEqual([]);
    expect(readPids(s.cfgDir)[0]).toMatchObject({ kind: 'claude' });
    expect(chatEnv({}).PLENUM_APP_DIR).toBe(APP_DIR);
  });

  it('틀린 입력은 400 이고 아무것도 안 띄운다', async () => {
    const s = setup();
    const m = manager(s);
    for (const [bad, why] of [[{ provider: '없음' }, '모르는 AI: 없음'], [{ provider: 3 }, '모르는 AI: 3'], [{ provider: '' }, '모르는 AI: '], [{ ...CODEX, text: ' ' }, '비어 있다'], [{ ...CODEX, model: 'a b' }, '모델 이름'],
      [{ ...CODEX, effort: '' }, '노력도'], [{ ...CODEX, resume: '../x y' }, '세션 ID']] as const) {
      await expect(m.start(s.project, { text: '가', ...bad } as any)).rejects.toMatchObject({ status: 400, message: expect.stringContaining(why) });
    }
    const none = manager({ ...s, env: { ...s.env, PATH: s.root, Path: s.root } });
    await expect(none.start(s.project, { ...CODEX, text: '가' })).rejects.toMatchObject({ status: 400, message: `${AT}Codex 를 설치하고 다시 확인한다` });
    const win = manager({ ...s, env: { ...s.env, PATH: s.root, Path: s.root } }, { platform: 'win32' });
    await expect(win.start(s.project, { ...CODEX, text: '가' })).rejects.toMatchObject({ status: 400, message: '설정 › AI 연결에서 Codex 를 설치하고 다시 확인한다' });
    await expect(win.start(s.project, { text: '가' })).rejects.toMatchObject({ status: 400, message: 'claude 를 찾지 못했다 — 설정 › AI 연결에서 Claude Code 를 설치하고 다시 보낸다' });
    expect(s.acp.argsCalls()).toEqual([]);
  });
});

describe('시작 실패', () => {
  it.each(['initialize', 'session/new'])('%s 중에 프로세스가 끝나면 알리고 ended', async (method) => {
    const s = setup({ FAKE_ACP_EXIT: method });
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '안녕' });
    await ended(m, id);
    expect(notices(m, id)).toEqual([['error', 'Codex 가 끝났다 (종료 코드 1)']]);
    expect(() => m.send(id, '또')).toThrow('채팅이 끝났다');
    expect(readPids(s.cfgDir)).toEqual([]);
  });

  it('로그인 필요: 무엇을 하면 되는지 알리고 프로세스까지 끝낸다', async () => {
    const s = setup({ FAKE_ACP_LOGIN: 'needed' });
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '안녕' });
    await ended(m, id);
    const text = `Codex 로그인이 필요하다 — ${WIN ? '설정 › AI 연결에서 로그인을' : '터미널에서 codex login 을'} 하고 다시 시작한다`;
    expect(notices(m, id)).toEqual([['error', text]]);
    expect(of(m, id, 'result').map((e) => e.text)).toEqual([text]);   // 맡긴 일의 기록에는 이 글이 남는다
    expect(states(m, id)).not.toContain('idle');
  });

  it('로그인이 풀리면 Windows 에서는 단추가 있는 곳을 알려 준다', async () => {
    const s = setup({ FAKE_ACP_LOGIN: 'needed' });
    const exe = path.join(s.root, 'codex.exe');   // 이 OS 의 경로로도 찾아지게 전체 경로로
    fs.writeFileSync(exe, '');
    const m = manager({ ...s, env: { ...s.env, CODEX_PATH: exe } }, { platform: 'win32' });
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '안녕' });
    await until(() => notices(m, id).length > 0, '알림');
    expect(notices(m, id)[0]).toEqual(['error', 'Codex 로그인이 필요하다 — 설정 › AI 연결에서 로그인을 하고 다시 시작한다']);
    await ended(m, id);
  });

  it('대화하는 중에 로그인이 풀려도 같은 곳을 알려 준다', async () => {
    for (const platform of new Set([process.platform, 'win32' as const])) {   // Windows 에서 다른 OS 인 척하면 C:\ 경로를 못 찾는다
      const s = setup(), exe = path.join(s.root, 'codex.exe');
      fs.writeFileSync(exe, '');
      const m = manager({ ...s, env: { ...s.env, CODEX_PATH: exe } }, { platform });
      const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '안녕' });
      await until(() => of(m, id, 'result').length === 1, '첫 답');
      m.send(id, steps('또', [{ error: { code: -32000, message: 'Authentication required' } }]));
      await until(() => notices(m, id).length > 0, '알림');
      const text = `Codex 로그인이 필요하다 — ${platform === 'win32' ? '설정 › AI 연결에서 로그인을' : '터미널에서 codex login 을'} 하고 다시 보낸다`;
      expect(of(m, id, 'notice').map((n) => [n.level, n.code, n.message])).toEqual([['error', 'login', text]]);
      expect(of(m, id, 'result').at(-1)).toMatchObject({ isError: true, text });
      await m.shutdownAll(3000);
    }
  });

  it('시간 초과: 무엇을 기다렸는지 알리고 끝낸다. 시간 안에 시작하면 아무 일 없다', async () => {
    const s = setup({ FAKE_ACP_STUCK: 'session/new' });
    const m = manager(s, { startTimeoutMs: 700 });
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '안녕' });
    await ended(m, id);
    expect(notices(m, id)).toEqual([['error', 'Codex 가 0.7초 안에 시작하지 못했다 — session/new 의 답이 오지 않았다']]);
    const ok = setup();
    const m2 = manager(ok, { startTimeoutMs: 1500 });
    const { chat } = await m2.start(ok.project, { ...CODEX, text: steps('오래', [{ wait: 2000 }]) });
    await idle(m2, chat.chatId);
    expect(notices(m2, chat.chatId)).toEqual([]);
  });

  it('없는 세션을 이어하면 이유를 알리고 끝낸다', async () => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '이어서', resume: 'fake-none' });
    await ended(m, id);
    expect(notices(m, id)[0][1]).toContain('Session not found');
  });

  it('승인 방식을 못 정하면 시작하지 않는다', async () => {
    const s = setup({ FAKE_ACP_REJECT_MODE: '1' });
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('고쳐', [{ edit: [{ path: 'a', new: 'x' }] }]) });
    await ended(m, id);
    expect(notices(m, id)).toEqual([['error', 'Codex 가 승인 방식(read-only)을 정하지 못하게 했다. 묻지 않고 고칠 수 있어서 시작하지 않는다']]);
    expect(s.acp.stdin().map((x) => x.method)).toEqual(['initialize', 'session/new', 'session/set_mode']);
  });
});

describe('못 보낸 글', () => {
  const tail = (m: ChatManager, id: string) => events(m, id).map((e) => e.type).filter((t) => t === 'unsent' || t === 'exit');
  it('시작에 실패하면 그동안 보낸 글을 exit 보다 먼저 알리고, 한 번만 준다. 이어하기면 그 세션', async () => {
    const s = setup({ FAKE_ACP_STUCK: 'session/load' });
    const srv = await server(s, { chats: manager(s, { startTimeoutMs: 700 }) });
    fs.writeFileSync(path.join(s.acp.stateDir, 'fake-old.json'), JSON.stringify({ sessionId: 'fake-old', cwd: s.project.path, log: [] }));
    const id = (await srv.call('POST', '/api/projects/p1/chats', { ...CODEX, text: '하나', resume: 'fake-old' })).body.chat.chatId;
    srv.chats.send(id, '둘');
    expect((await srv.get('/api/sessions')).projects[0].unsent).toBeUndefined();
    await ended(srv.chats, id);
    expect(tail(srv.chats, id)).toEqual(['unsent', 'exit']);
    expect(of(srv.chats, id, 'unsent')[0].count).toBe(2);
    expect((await srv.get('/api/sessions')).projects[0].unsent).toEqual([{ chatId: id, sessionId: 'fake-old' }]);
    const url = `/api/chats/${id}/unsent`;
    expect((await srv.call('GET', url, undefined, X)).status).toBe(404);
    expect(await srv.call('POST', url)).toEqual({ status: 200, body: { texts: ['하나', '둘'] } });
    expect(await srv.call('POST', url)).toEqual({ status: 200, body: { texts: [] } });
    expect((await srv.get('/api/sessions')).projects[0].unsent).toBeUndefined();
    expect((await srv.call('POST', '/api/chats/none/unsent')).status).toBe(404);
  });

  it('새 세션이 로그인에서 막히면 sessionId 는 null', async () => {
    const s = setup({ FAKE_ACP_LOGIN: 'needed' });
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '하나' });
    await ended(m, id);
    expect(m.unsentOf('p1')).toEqual([{ chatId: id, sessionId: null }]);
    expect(m.unsentOf('p2')).toEqual([]);
    expect(m.takeUnsent(id)).toEqual(['하나']);
    expect(m.unsentOf('p1')).toEqual([]);
  });

  it('턴 중에 프로세스가 죽으면 밀린 글만, 직접 닫아도 밀린 글은 남는다', async () => {
    const s = setup();
    const m = manager(s);
    const a = (await m.start(s.project, { ...CODEX, text: steps('첫', [{ wait: 400 }, { exit: 1 }]) })).chat.chatId;
    await until(() => m.get(a)!.sessionId !== null, '세션');
    m.send(a, '밀림');
    await ended(m, a);
    expect(m.unsentOf('p1')).toEqual([{ chatId: a, sessionId: m.get(a)!.sessionId }]);
    expect(m.takeUnsent(a)).toEqual(['밀림']);

    const b = (await m.start(s.project, { ...CODEX, text: steps('첫', [{ hang: true }]) })).chat.chatId;
    await until(() => m.get(b)!.sessionId !== null, '세션');
    m.send(b, '밀림 2');
    await m.close(b);
    expect(m.takeUnsent(b)).toEqual(['밀림 2']);

    // 시작하는 중에 닫아도(글을 더 보내 running 이 됐어도) 같다
    const c = (await m.start(s.project, { ...CODEX, text: '셋' })).chat.chatId;
    m.send(c, '넷');
    await m.close(c);
    expect(m.takeUnsent(c)).toEqual(['셋', '넷']);
  });

  it('다 보냈거나, 사용자가 중단해서 버렸거나, 끝나서 거절한 글은 아니다', async () => {
    const s = setup();
    const m = manager(s);
    const a = (await m.start(s.project, { ...CODEX, text: '하나' })).chat.chatId;
    await idle(m, a);
    const closing = m.close(a);
    expect(() => m.send(a, '늦은 글')).toThrow('채팅이 끝났다');   // 화면이 글을 그대로 갖고 있다
    await closing;
    expect(tail(m, a)).toEqual(['exit']);
    const stuck = manager({ ...s, env: { ...s.env, FAKE_ACP_STUCK: 'session/new' } }, { startTimeoutMs: 700 });
    const b = (await stuck.start(s.project, { ...CODEX, text: '버림' })).chat.chatId;
    stuck.interrupt(b);
    await ended(stuck, b);
    expect(tail(stuck, b)).toEqual(['exit']);
  });

  it('Claude: init 을 못 받고 끝나면 보낸 글 전부, 받았으면 없다', async () => {
    const s = setup();
    const m = manager({ ...s, env: { ...s.env, FAKE_STREAM_SCRIPT: '' } });
    const a = (await m.start(s.project, { text: '하나' })).chat.chatId;
    m.send(a, '둘');
    await m.close(a);
    expect(tail(m, a)).toEqual(['unsent', 'exit']);
    expect(m.takeUnsent(a)).toEqual(['하나', '둘']);
    const b = (await m.start(s.project, { text: '버림' })).chat.chatId;
    m.interrupt(b);
    await ended(m, b);
    expect(tail(m, b)).toEqual(['exit']);
    const m2 = manager(s);
    const c = (await m2.start(s.project, { text: '시작' })).chat.chatId;
    await until(() => of(m2, c, 'init').length > 0, 'init');
    await m2.close(c);
    expect(tail(m2, c)).toEqual(['exit']);
  });
});

describe('승인', () => {
  it('허용·세션 허용(같은 명령은 안 묻고 다른 명령은 묻는다)·거부, 카드와 도구가 이어진다', async () => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('해', [{ cmd: 'touch a' }, { cmd: 'touch a' }, { cmd: 'touch b' }]) });
    const a = await card(m, id);
    expect(a).toMatchObject({ toolName: 'execute', input: { command: 'touch a' }, sessionAllow: true, remembers: true, cwd: s.project.path });
    expect(a.toolUseId).toBe(of(m, id, 'tool')[0].toolUseId);
    expect(state(m, id)).toBe('waiting');
    m.respond(id, { requestId: a.requestId, action: 'allow-session' });
    expect(state(m, id)).toBe('running');
    const b = await card(m, id, 1);
    expect(b.input).toMatchObject({ command: 'touch b' });
    expect(of(m, id, 'autoAllowed')).toMatchObject([{ summary: 'execute touch a', toolUseId: of(m, id, 'tool')[1].toolUseId }]);
    m.respond(id, { requestId: b.requestId, action: 'deny', reason: '하지 마' });
    expect(() => m.respond(id, { requestId: b.requestId, action: 'allow' })).toThrow('이미 답한 카드');
    await idle(m, id);
    expect(resolved(m, id)).toEqual(['allow-session', 'deny']);
    expect(of(m, id, 'tool-result').map((e) => e.isError)).toEqual([false, false, true]);
  });

  it('승인 대기 중 중단: 카드가 취소되고 idle, 다음 글이 된다. 중단 뒤 늦은 답은 409 card-answered', async () => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('해', [{ cmd: 'touch a' }]) });
    const a = await card(m, id);
    m.interrupt(id);
    let err: any;
    try { m.respond(id, { requestId: a.requestId, action: 'allow' }); } catch (e) { err = e; }
    expect(err).toMatchObject({ status: 409, reason: 'card-answered' });
    await idle(m, id);
    expect(resolved(m, id)).toEqual(['cancelled']);
    m.send(id, '이어서');
    await until(() => texts(m, id).length === 1, '답');
  });

  it('승인 대기 중 닫기: 카드가 취소되고 프로세스가 끝난다', async () => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('해', [{ cmd: 'touch a' }]) });
    await card(m, id);
    await m.close(id);
    expect(resolved(m, id)).toEqual(['cancelled']);
    expect(state(m, id)).toBe('ended');
  });

  it('어댑터가 거둬들인 요청의 카드는 취소된다', async () => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('해', [{ cmd: 'touch a', withdraw: true }]) });
    await idle(m, id);
    expect(resolved(m, id)).toEqual(['cancelled']);
    expect(states(m, id)).toEqual(['starting', 'running', 'waiting', 'running', 'idle']);
  });

  it('선택지 표: 앱의 것만 읽는다. 세션 허용은 보이고 영구 허용은 숨긴다. 모르는 허용은 경고, 한 번 허용이 없으면 허용은 400', async () => {
    const s = setup();
    fs.mkdirSync(path.join(s.cfgDir, 'providers'), { recursive: true });
    fs.writeFileSync(path.join(s.cfgDir, 'providers', 'codex.options.json'), JSON.stringify({ options: [{ optionId: 'forever', kind: 'allow_always', scope: 'session' }] }));
    expect(loadOptionTable('codex')!.options.length).toBeGreaterThan(5);
    expect([loadOptionTable('claude'), loadOptionTable('../providers/codex'), loadOptionTable('codex', s.root)]).toEqual([null, null, null]);
    const m = manager(s);
    const no = { optionId: 'cancel', name: 'No', kind: 'reject_once' };
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('고쳐', [
      { edit: [{ path: path.join(s.project.path, 'a.txt'), old: 'ㄱ', new: 'ㄴ' }] },
      { cmd: 'x', options: [{ optionId: 'forever', name: 'F', kind: 'allow_always' }, no] }]) });
    const a = await card(m, id);
    expect(a).toMatchObject({ toolName: 'edit', sessionAllow: true, remembers: false, changes: [{ path: path.join(s.project.path, 'a.txt'), old: 'ㄱ', new: 'ㄴ' }] });
    expect([a.diff, a.canAllow]).toEqual([undefined, undefined]);
    m.respond(id, { requestId: a.requestId, action: 'allow' });
    const b = await card(m, id, 1);
    expect([b.sessionAllow, b.canAllow]).toEqual([false, false]);
    expect(notices(m, id)).toEqual([['warn', expect.stringContaining('모르는 허용 선택지(forever)')]]);
    expect(() => m.respond(id, { requestId: b.requestId, action: 'allow' })).toThrow('허용할 수 없다');
    m.respond(id, { requestId: b.requestId, action: 'deny' });
    await idle(m, id);
  });

  it('고치기 전에 묻는다: 새 세션과 이어한 세션 모두. 승인 방식이 바뀌면 경고하고 새 값을 알린다', async () => {
    const s = setup();
    const m = manager(s);
    const text = steps('고쳐', [{ edit: [{ path: 'a.txt', new: 'x' }] }]);
    const a = (await m.start(s.project, { ...CODEX, text })).chat.chatId;
    m.respond(a, { requestId: (await card(m, a)).requestId, action: 'deny' });
    await idle(m, a);
    const resume = m.get(a)!.sessionId!;
    await m.close(a);
    const b = (await m.start(s.project, { ...CODEX, text, resume })).chat.chatId;
    m.respond(b, { requestId: (await card(m, b)).requestId, action: 'allow' });
    await idle(m, b);
    expect(of(m, b, 'init').map((e) => e.permissionMode)).toEqual(['read-only']);
    m.send(b, steps('바꿔', [{ mode: 'agent' }]));
    await until(() => of(m, b, 'result').length === 2, '둘째 턴');
    expect(of(m, b, 'init').map((e) => e.permissionMode)).toEqual(['read-only', 'agent']);
    expect(notices(m, b)).toEqual([['warn', expect.stringContaining('read-only 에서 agent 로 바뀌었다')]]);
    expect(state(m, b)).toBe('idle');
  });

  it('파일 카드: 하는 일을 디스크까지 보고 changes 에 싣는다', async () => {
    const s = setup();
    const m = manager(s);
    const f = (n: string) => path.join(s.project.path, n);
    for (const [n, t] of [['지울 것', '하나\n'], ['있던 것', '옛것\n'], ['앞', '하나\n'], ['뒤', '딴것\n']]) fs.writeFileSync(f(n), t);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('해', [
      { edit: [{ path: f('지울 것'), old: '하나\n', kind: 'delete' }, { path: f('있던 것'), new: '새것\n' }, { path: f('뒤'), from: f('앞'), old: '하나\n', new: '두울\n' }, { path: f('큰 것'), big: true }] },
      { edit: [] }]) });
    const a = await card(m, id);
    expect(a.changes).toEqual([
      { path: f('지울 것'), old: '하나\n', new: '', op: 'delete' },
      { path: f('있던 것'), old: '', new: '새것\n', op: 'add', replaces: 'yes' },
      { path: f('뒤'), from: f('앞'), old: '하나\n', new: '두울\n', op: 'move', replaces: 'yes' },
      { path: f('큰 것'), old: '', new: '', op: 'unknown' }]);
    expect(a.input).toEqual({ paths: ['지울 것', '있던 것', '앞', '뒤', '큰 것'].map(f) });
    expect(a.description).toBe('이 세션 동안 허용의 뜻: 이 파일들은 다시 묻지 않는다');
    m.respond(id, { requestId: a.requestId, action: 'allow' });
    const b = await card(m, id, 1);                  // 파일을 하나도 안 알려 줬다
    expect(b.changes).toBeUndefined();
    expect(b.description).toContain('무엇이 바뀌는지 받지 못했다');
    m.respond(id, { requestId: b.requestId, action: 'deny' });
    await idle(m, id);
  });

  it('질문: 형이 안 맞는 답은 400 이고 카드가 남는다. 예·아니오와 안 골라도 되는 칸을 카드가 안다', async () => {
    const s = setup();
    const m = manager(s);
    const ask = { mode: 'form', requestedSchema: { type: 'object', required: ['n'], properties: { n: { type: 'integer', title: '몇 개' }, b: { type: 'boolean', title: '할까' } } } };
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('물어', [{ ask }]) });
    const q = await card(m, id) as unknown as Extract<Card, { kind: 'question' }>;
    const [n, b] = q.questions;
    expect([n.required, n.allowFreeText, b.required, b.allowFreeText]).toEqual([undefined, undefined, false, false]);
    let err: any;
    try { m.respond(id, { requestId: q.requestId, action: 'answer', answers: { [n.question]: '셋' } }); } catch (e) { err = e; }
    expect(err).toMatchObject({ status: 400, message: `${n.question}: 정수로 쓴다` });
    expect([state(m, id), resolved(m, id)]).toEqual(['waiting', []]);
    m.respond(id, { requestId: q.requestId, action: 'answer', answers: { [n.question]: '3', [b.question]: '' } });
    await idle(m, id);
    expect(texts(m, id)).toEqual(['답: {"action":"accept","content":{"n":3}}']);
    expect(of(m, id, 'card-resolved')).toMatchObject([{ outcome: 'answered', detail: '3' }]);
  });

  it('질문 카드에 답한다. 거부하면 decline', async () => {
    const s = setup();
    const m = manager(s);
    const ask = { mode: 'form', message: '무엇?', requestedSchema: { type: 'object', properties: { q: { type: 'string', title: '이름' } } } };
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('물어', [{ ask }, { ask }]) });
    const q = await card(m, id) as unknown as Extract<Card, { kind: 'question' }>;
    expect(() => m.respond(id, { requestId: q.requestId, action: 'allow' })).toThrow('승인 카드가 아니다');
    m.respond(id, { requestId: q.requestId, action: 'answer', answers: { [q.questions[0].question]: '길동' } });
    const q2 = await card(m, id, 1);
    m.respond(id, { requestId: q2.requestId, action: 'deny' });
    await idle(m, id);
    expect(texts(m, id)).toEqual(['답: {"action":"accept","content":{"q":"길동"}}', '답: {"action":"decline"}']);
  });

  it('다루지 않는 요청은 거절하고 카드로 알린다(터미널 안내는 없다)', async () => {
    const s = setup();
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: steps('해', [{ request: 'fs/read_text_file' }]) });
    await idle(m, id);
    expect(of(m, id, 'card')[0].card).toMatchObject({ kind: 'unknown', subtype: 'fs/read_text_file' });
    expect(notices(m, id)).toEqual([['warn', '처리하지 못하는 요청(fs/read_text_file)이 와서 거절했다']]);
    expect(texts(m, id)).toEqual(['답: -32601']);
  });
});

describe('이어하기', () => {
  it('같은 세션을 두 번 이어하면 두 번째는 살아 있는 채팅으로 간다. 닫는 중이면 끝난 뒤 새로 띄운다', async () => {
    const s = setup();
    const m = manager(s);
    const first = (await m.start(s.project, { ...CODEX, text: '처음' })).chat.chatId;
    await idle(m, first);
    const sid = m.get(first)!.sessionId!;
    await m.close(first);
    const [a, b] = await Promise.all([m.start(s.project, { ...CODEX, text: '둘', resume: sid }), m.start(s.project, { ...CODEX, text: '셋', resume: sid })]);
    expect(b).toMatchObject({ forwarded: true, chat: { chatId: a.chat.chatId, title: null } });
    const id = a.chat.chatId;
    await until(() => of(m, id, 'result').length === 2, '두 턴');
    expect(texts(m, id)).toEqual(['끝났다', '끝났다']);     // 재생된 지난 글은 이벤트로 안 나온다
    expect((await m.pastOf(sid))!.map((x) => x.type)).toEqual(['user', 'assistant-text']);
    expect(s.acp.argsCalls()).toHaveLength(2);
    void m.close(id);
    const again = await m.start(s.project, { ...CODEX, text: '넷', resume: sid });
    expect(again.forwarded).toBeUndefined();
    await idle(m, again.chat.chatId);
    expect(notices(m, again.chat.chatId)).toEqual([]);
  });

  it('다른 곳에서 열린 세션이면 이유를 알린다', async () => {
    const s = setup();
    const [m, other] = [manager(s), manager(s)];
    const { chat } = await other.start(s.project, { ...CODEX, text: '처음' });
    await idle(other, chat.chatId);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '이어서', resume: other.get(chat.chatId)!.sessionId! });
    await ended(m, id);
    expect(notices(m, id)).toEqual([['error', '이 세션은 다른 곳(터미널의 Codex 등)에서 열려 있다. 그쪽을 닫고 다시 시작한다']]);
  });
});

describe('지난 세션 API', () => {
  type Srv = Awaited<ReturnType<typeof server>>;
  const start = async (srv: Srv, text: string) => {
    const r = await srv.call('POST', '/api/projects/p1/chats', { ...CODEX, text });
    expect(r.status).toBe(201);
    const id: string = r.body.chat.chatId;
    await until(() => srv.chats.get(id)!.sessionId !== null, '세션');
    return { id, sid: srv.chats.get(id)!.sessionId! };
  };
  const find = async (srv: Srv, sid: string) => (await srv.get('/api/sessions')).projects[0].sessions.find((x: any) => x.id === sid);

  it('Claude 세션과 섞여 나오고, 기록을 보여 준 뒤 바로 이어할 수 있다. 한도도 받아 둔다', async () => {
    const s = setup();
    const file = path.join(s.claudeHome, 'projects', 'x', `${randomUUID()}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: s.project.path, timestamp: '2026-11-13T01:00:00.000Z', message: { role: 'user', content: '클로드 질문' } })}\n`);
    const srv = await server(s);
    const first = await srv.get('/api/sessions');   // 기다리지 않고 바로 답한다
    expect(first.loading).toEqual(['codex']);
    expect(first.projects[0].sessions.map((x: any) => x.title)).toEqual(['클로드 질문']);

    const { id, sid } = await start(srv, `첫 글\n${steps('', [{ say: '하겠다' }, { cmd: 'ls' }])}`);
    srv.chats.respond(id, { requestId: (await card(srv.chats, id)).requestId, action: 'allow' });
    await idle(srv.chats, id);
    await until(async () => !!(await find(srv, sid)), '목록에 나옴');
    expect(await find(srv, sid)).toMatchObject({ provider: 'codex', title: '첫 글', running: 'chat', messages: 0, startedAt: null });
    expect((await srv.get('/api/projects/p1/sessions')).map((x: any) => x.provider)).toEqual(['codex', undefined]); // 최근 것이 위
    expect(await srv.get(`/api/projects/p1/sessions/${sid}/transcript`)).toEqual([]); // 살아 있는 채팅: 시작 전 기록은 없다

    // 터미널로 열기는 막고 채팅은 그대로 둔다
    const t = await srv.call('POST', `/api/projects/p1/sessions/${sid}/terminal`);
    expect([t.status, t.body.error, state(srv.chats, id)]).toEqual([400, '지금은 Claude Code 세션만 터미널로 열 수 있다', 'idle']);
    await srv.chats.close(id);
    expect((await srv.call('POST', `/api/projects/p1/sessions/${sid}/terminal`)).status).toBe(400);

    const url = `/api/projects/p1/sessions/${sid}/transcript`;
    const past = await srv.get(`${url}?provider=codex`);
    expect(past.map((x: any) => x.type)).toEqual(['user', 'assistant-text', 'tools']);
    expect(past[2]).toMatchObject({ labels: ['execute ls'], states: ['done'] });
    // 두 창이 같이 불러도, provider 를 안 적어도 같다. 읽는 중에 이어해도 거절되지 않는다
    const [p1, p2, resumed] = await Promise.all([srv.get(url), srv.get(url), srv.call('POST', '/api/projects/p1/chats', { ...CODEX, text: '이어서', resume: sid })]);
    expect([p1, p2]).toEqual([past, past]);
    expect(resumed.status).toBe(201);
    const id2 = resumed.body.chat.chatId;
    await idle(srv.chats, id2);
    expect(notices(srv.chats, id2)).toEqual([]);
    expect(await srv.get(url)).toEqual(past);        // 이어한 채팅: 시작 전 기록만

    const lim = await srv.get('/api/limits');
    expect(lim.limits).toBeNull();
    expect(lim.providers.codex.meters).toEqual([{ id: 'codex/primary', label: '5시간', usedPct: 12, resetsAt: null, status: 'ok' }]);
    // 목록 도우미는 하나, 기록은 읽을 때마다 하나(같이 부른 둘은 하나로)
    expect(s.acp.argsCalls().filter((c) => c.args[0].startsWith('--plenum-chat=helper-'))).toHaveLength(1);
    expect(s.acp.argsCalls().filter((c) => c.args[0].startsWith('--plenum-chat=read-')).length).toBeLessThanOrEqual(2);
  });

  it('도우미는 띄울 때의 환경 변수를 쓴다: 옛 값으로 채팅이 알린 한도를 덮지 않는다', async () => {
    const s = setup(), got: (number | null)[] = [];
    const h = createHelpers({ cfgDir: s.cfgDir, env: s.env, idleMs: 20, onQuota: (_, w) => got.push(w[0].usedPct) });
    cleanups.push(() => h.shutdown());
    h.refresh();
    await until(() => got.length === 1, '첫 한도');
    await until(() => s.acp.argsCalls().every((c) => !isAlive(c.pid)), '도우미가 스스로 꺼짐');
    s.env.FAKE_ACP_QUOTA = JSON.stringify([{ poolId: 'codex', meters: [{ meterId: 'primary', window: 'PT5H', usedPercent: 100, status: 'ok' }] }]);
    h.stale('codex');
    h.refresh();
    await until(() => got.length === 2, '둘째 한도');
    expect(got).toEqual([12, 100]);
  });
  it('지난 기록을 여는 동안 로그인이 풀렸으면 어디서 로그인하는지 말한다', async () => {
    for (const platform of new Set([process.platform, 'win32' as const])) {
      const s = setup(), exe = path.join(s.root, 'codex.exe');
      fs.writeFileSync(exe, '');
      s.env.CODEX_PATH = exe;
      const m = manager(s), { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '안녕' });
      await idle(m, id);
      await m.close(id);
      const h = createHelpers({ cfgDir: s.cfgDir, env: s.env, platform });
      cleanups.push(() => h.shutdown());
      h.refresh();
      await until(() => h.sessionsOf(s.project.path).length === 1, '목록');
      s.env.FAKE_ACP_LOGIN = 'needed';
      await expect(h.transcript(h.sessionsOf(s.project.path)[0])).rejects.toMatchObject({ status: 400, message: `Codex 로그인이 필요하다 — ${platform === 'win32' ? '설정 › AI 연결에서 로그인' : '터미널에서 codex login'}` });
    }
  });
  it('기록을 읽은 프로세스가 세션을 놓은 뒤에 이어한다', async () => {
    const s = setup({ FAKE_ACP_LINGER: '700' });
    const srv = await server(s);
    const { id, sid } = await start(srv, '첫 글');
    await idle(srv.chats, id);
    await srv.chats.close(id);
    expect(await srv.get(`/api/projects/p1/sessions/${sid}/transcript?provider=codex`)).toHaveLength(2);
    const r = await srv.call('POST', '/api/projects/p1/chats', { ...CODEX, text: '이어서', resume: sid });
    await idle(srv.chats, r.body.chat.chatId);
    expect(notices(srv.chats, r.body.chat.chatId)).toEqual([]);
  });

  it('없는 세션·다른 폴더의 세션은 404, 헤더 없는 요청은 도우미를 띄우지 않는다', async () => {
    const s = setup();
    const srv = await server(s);
    const sid = 'fake-other';
    fs.writeFileSync(path.join(s.acp.stateDir, `${sid}.json`), JSON.stringify({ sessionId: sid, cwd: s.root, title: '남의 것', model: 'fake-1', effort: 'low', log: [], updatedAt: new Date().toISOString() }));
    expect((await srv.call('GET', '/api/sessions')).body).toEqual({ projects: [{ projectId: 'p1', sessions: [], chats: [] }] });
    await srv.call('GET', '/api/limits');
    expect((await srv.call('GET', `/api/projects/p1/sessions/${sid}/transcript?provider=codex`)).status).toBe(403);
    expect(s.acp.argsCalls()).toEqual([]);
    for (const q of ['?provider=codex', '?provider=none']) expect((await srv.call('GET', `/api/projects/p1/sessions/${sid}/transcript${q}`, undefined, X)).status).toBe(404);
    expect((await srv.call('GET', `/api/projects/p1/sessions/${randomUUID()}/transcript`, undefined, X)).status).toBe(404);
    expect((await srv.call('GET', '/api/projects/p1/sessions/xx/transcript', undefined, X)).status).toBe(400);
  });

  it.each<[string, Record<string, string>, string]>([
    ['로그인 안 함', { FAKE_ACP_LOGIN: 'needed' }, `${WIN ? '설정 › AI 연결에서 로그인을' : '터미널에서 codex login 을'} 하고 다시 확인한다`],
    ['바로 죽음', { FAKE_ACP_EXIT: 'initialize' }, 'Codex 어댑터가 끝났다(1). 잠시 뒤 다시 확인한다'],
    ['목록만 답이 없음', { FAKE_ACP_STUCK: 'session/list' }, 'session/list 의 답이 없다. 잠시 뒤 다시 확인한다'],
  ])('목록을 못 받아 모르는 세션은 503 과 이유(%s). Claude 세션은 그대로 읽는다', async (_n, extra, why) => {
    const s = setup(extra);
    const sid = randomUUID();
    const file = path.join(s.claudeHome, 'projects', 'x', `${sid}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: s.project.path, timestamp: '2026-11-13T01:00:00.000Z', message: { role: 'user', content: '질문' } })}\n`);
    const srv = await server(s, { helperOptions: { callMs: 1000 } });
    const get = async (id: string, q = '') => { const r = await srv.call('GET', `/api/projects/p1/sessions/${id}/transcript${q}`, undefined, X); return [r.status, r.body.error]; };
    const error = `Codex 의 지난 세션 목록을 받지 못했다: ${why}`;
    expect(await get(randomUUID(), '?provider=codex')).toEqual([503, error]);
    expect(await get(randomUUID())).toEqual([503, error]);
    // 누구의 세션인지 모르면 터미널로도 열지 않는다(claude 로 넘겨짚지 않는다)
    const term = await srv.call('POST', `/api/projects/p1/sessions/${randomUUID()}/terminal`);
    expect([term.status, term.body.error]).toEqual([503, error]);
    expect(await get(randomUUID(), '?provider=claude')).toEqual([404, '이 프로젝트에 없는 세션']);
    expect((await get(sid))[0]).toBe(200);
  });

  it('안 깔린 AI: 그 AI 를 짚어 물으면 503, 아니면 없는 세션(404)', async () => {
    const s = setup();
    const env = { ...s.env, PATH: path.join(s.root, '빈 폴더'), Path: path.join(s.root, '빈 폴더') };
    const srv = await server(s, { env });
    const get = async (q: string) => { const r = await srv.call('GET', `/api/projects/p1/sessions/${randomUUID()}/transcript${q}`, undefined, X); return [r.status, r.body.error]; };
    expect(await get('?provider=codex')).toEqual([503, `Codex 의 지난 세션 목록을 받지 못했다: ${AT}Codex 를 설치하고 다시 확인한다`]);
    expect(await get('')).toEqual([404, '이 프로젝트에 없는 세션']);
  });

  it('터미널에서 열린 세션의 기록은 409 로 이유를 알린다', async () => {
    const s = setup();
    const outside = manager(s);                      // 이 서버가 모르는 다른 프로세스
    const { chat } = await outside.start(s.project, { ...CODEX, text: '밖' });
    await idle(outside, chat.chatId);
    const srv = await server(s);
    const r = await srv.call('GET', `/api/projects/p1/sessions/${outside.get(chat.chatId)!.sessionId}/transcript?provider=codex`, undefined, X);
    expect([r.status, r.body.error]).toEqual([409, '이 세션은 다른 곳(터미널의 Codex 등)에서 열려 있다. 그쪽을 닫고 다시 연다']);
  });

  it('도우미는 안 쓰면 꺼지고 PID 기록도 지워진다. 다음에 다시 뜬다', async () => {
    const s = setup();
    const srv = await server(s, { helperOptions: { idleMs: 200, refreshMs: 0 } });
    await srv.get('/api/sessions');
    await until(() => s.acp.argsCalls().length === 1, '뜸');
    const { pid } = s.acp.argsCalls()[0];
    expect(readPids(s.cfgDir)).toMatchObject([{ pid, kind: 'acp', match: expect.stringMatching(/^--plenum-chat=helper-/) }]);
    await until(() => !isAlive(pid), '꺼짐');
    await until(() => readPids(s.cfgDir).length === 0, '기록 지움');
    await srv.get('/api/sessions');
    await until(() => s.acp.argsCalls().length === 2, '다시 뜸');
  });

  it.each([['로그인 안 함', { FAKE_ACP_LOGIN: 'needed' }], ['답이 없음', { FAKE_ACP_STUCK: 'initialize' }], ['바로 죽음', { FAKE_ACP_EXIT: 'initialize' }]] as const)('도우미 실패(%s): 목록은 Claude 것만 바로 나오고 되풀이해 띄우지 않는다', async (_n, extra) => {
    const s = setup(extra);
    const srv = await server(s, { helperOptions: { callMs: 300, refreshMs: 0 } });
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      expect((await srv.get('/api/sessions')).projects[0].sessions).toEqual([]);
      expect(Date.now() - t0).toBeLessThan(1000);
      await sleep(150);
    }
    expect(s.acp.argsCalls()).toHaveLength(1);
    expect((await srv.get('/api/sessions')).loading).toBeUndefined();
  });

  it('화면이 목록을 자주 불러도 도우미는 다시 묻지 않는다. 채팅이 끝났거나 쓸 수 있게 됐으면 바로 묻는다', async () => {
    const s = setup();
    const h = createHelpers({ cfgDir: s.cfgDir, env: s.env, idleMs: 100 });
    onTestFinished(() => h.shutdown());
    const spawned = () => s.acp.argsCalls().length;
    const quiet = async () => { for (let i = 0; i < 4; i++) { h.refresh(); await sleep(100); } };
    h.refresh();
    await until(() => spawned() === 1 && !h.loading().length, '받음');
    await until(() => !isAlive(s.acp.argsCalls()[0].pid), '꺼짐');
    h.ready('codex'); // 이미 잘 받았으면 아무 일도 없다
    await quiet();
    expect(spawned()).toBe(1);
    h.stale('codex');
    h.refresh();
    await until(() => spawned() === 2, '채팅이 끝난 뒤 다시 받음');
  });

  it('로그인 안 돼서 못 받은 목록은 로그인을 확인하면 바로 받는다', async () => {
    const s = setup({ FAKE_ACP_LOGIN: 'needed' });
    const h = createHelpers({ cfgDir: s.cfgDir, env: s.env });
    onTestFinished(() => h.shutdown());
    const spawned = () => s.acp.argsCalls().length;
    h.refresh();
    await until(() => spawned() === 1 && !h.loading().length, '못 받음');
    h.refresh();
    await sleep(200);
    expect(spawned()).toBe(1);
    h.ready('codex');
    h.refresh();
    await until(() => spawned() === 2, '다시 받음');
  });
});

describe('한도', () => {
  const later = Math.floor(Date.now() / 1000) + 3600;
  const meter = (id: string, status: ProviderMeter['status'], resetsAt: number | null = null): ProviderMeter => ({ id, label: id, usedPct: null, resetsAt, status });
  const codexFull = { codex: { receivedAt: Date.now(), meters: [meter('codex/primary', 'rejected', later)] } };

  it('Claude 가 막혀도 Codex 는 시작되고, 그 반대도 된다. 각자는 429', async () => {
    const a = setup();
    saveLimits(a.cfgDir, { receivedAt: Date.now(), rejected: { window: 'five_hour', resetsAt: later } });
    const m = manager(a);
    const { chat } = await m.start(a.project, { ...CODEX, text: '안녕' });
    await idle(m, chat.chatId);
    m.send(chat.chatId, '또');
    await expect(m.start(a.project, { text: '안녕' })).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/^사용 한도에/) });

    const b = setup();
    saveProviderLimits(b.cfgDir, codexFull);
    const m2 = manager(b);
    expect((await m2.start(b.project, { text: '안녕' })).chat.provider).toBe('claude');
    await expect(m2.start(b.project, { ...CODEX, text: '안녕' })).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/^Codex 사용 한도에/) });
  });

  it('채팅 중 온 Codex 한도는 provider-limits 로 가고 Claude 한도를 안 건드린다. 막히면 알리고 다음 글은 429', async () => {
    const pools = [{ poolId: 'codex', meters: [{ meterId: 'primary', window: 'PT5H', usedPercent: 100, status: 'exceeded', resetsAt: new Date(later * 1000).toISOString() }] }];
    const s = setup({ FAKE_ACP_QUOTA: JSON.stringify(pools) });
    const claude = { receivedAt: 1, rejected: null, fiveHour: { pct: 3, resetsAt: later, status: 'allowed' } };
    saveLimits(s.cfgDir, claude);
    const m = manager(s);
    const { chat: { chatId: id } } = await m.start(s.project, { ...CODEX, text: '안녕' });
    await idle(m, id);
    const want = [{ id: 'codex/primary', label: '5시간', usedPct: 100, resetsAt: later, status: 'rejected' }];
    expect(of(m, id, 'provider-limits')).toMatchObject([{ provider: 'codex', limits: { meters: want } }]);
    expect(of(m, id, 'limits')).toEqual([]);
    expect(notices(m, id)).toEqual([['warn', 'Codex 사용 한도에 걸렸다 (5시간)']]);
    expect([m.getLimits(), readLimits(s.cfgDir)]).toEqual([claude, claude]);
    expect(readProviderLimits(s.cfgDir).codex.meters).toEqual(want);
    expect(() => m.send(id, '또')).toThrow('Codex 사용 한도에 걸렸다');
  });

  it('providerGate: 묶음이 하나라도 남으면 안 막는다', () => {
    const now = 1_000_000;
    const gate = (...meters: ProviderMeter[]) => providerGate({ meters, receivedAt: 0 }, now);
    expect(providerGate(undefined)).toEqual({ kind: 'open' });
    expect(gate()).toEqual({ kind: 'open' });
    expect(gate(meter('codex/primary', 'ok'), meter('credits/balance', 'rejected'))).toEqual({ kind: 'open' }); // 크레딧이 0 인 보통 요금제
    expect(gate(meter('codex/primary', 'rejected', 2000), meter('credits/', 'ok'))).toEqual({ kind: 'open' });
    expect(gate(meter('codex/primary', 'rejected', 2000), meter('credits/balance', 'rejected'))).toEqual({ kind: 'blocked', window: 'codex/primary', resetsAt: 2000 });
    expect(gate(meter('codex/primary', 'rejected', 2000), meter('codex/secondary', 'rejected', 3000))).toMatchObject({ kind: 'blocked', resetsAt: 3000 });
    expect(gate(meter('codex/primary', 'rejected', 2000), meter('mini/primary', 'rejected', 1500))).toMatchObject({ kind: 'blocked', resetsAt: 1500 });
    expect(gate(meter('codex/primary', 'rejected', 1000))).toEqual({ kind: 'open' });  // 리셋 시각이 지났다(같음 포함)
    expect(gate(meter('codex/primary', 'rejected'))).toEqual({ kind: 'warn', window: 'codex/primary' });
    expect(gate(meter('x', 'rejected', 2000))).toMatchObject({ kind: 'blocked' });
  });
});

describe('고아 정리', () => {
  const dead = 2 ** 22 + 12345;                      // 없는 소유 서버 pid
  // 어댑터처럼 새 그룹으로 띄운 node. 아무것도 안 하고 살아 있다
  function run(dir: string, args: string[]): ChildProcess {
    const f = path.join(dir, 'other-acp.js');
    // 한 번만 쓴다. 띄울 때마다 다시 쓰면 앞에 띄운 node 가 막 비워진 파일을 읽고 바로 끝난다(PC 가 바쁠 때 가끔 실패하던 원인)
    if (!fs.existsSync(f)) fs.writeFileSync(f, 'setInterval(() => {}, 1000);');
    const c = spawn(process.execPath, [f, ...args], { stdio: 'ignore', detached: process.platform !== 'win32' });
    cleanups.push(async () => { c.kill('SIGKILL'); });
    return c;
  }

  it('표시가 있는 것만 끝낸다. 표시 없는 같은 프로그램·다른 채팅의 표시는 안 건드린다', async () => {
    const dir = tmpDir('홍길동 고아-');
    const mark = (id: string) => `--plenum-chat=${id}`;
    const [x, y, z] = [randomUUID(), randomUUID(), randomUUID()];
    const ours = run(dir, [mark(x)]), noStart = run(dir, [mark(y)]), users = run(dir, []), others = run(dir, [mark(z)]);
    await addPid(dir, ours.pid!, { ownerPid: dead, kind: 'acp', match: mark(x) });
    await addPid(dir, users.pid!, { ownerPid: dead, kind: 'acp', match: mark(randomUUID()) });
    await addPid(dir, others.pid!, { ownerPid: dead, kind: 'acp', match: mark(randomUUID()) });
    // 시작 시각을 못 적었어도 표시가 있으면 우리 것이다
    const file = path.join(dir, 'chat-pids.json');
    fs.writeFileSync(file, JSON.stringify([...readPids(dir), { pid: noStart.pid, kind: 'acp', match: mark(y), startedAt: 1, ownerPid: dead }]));
    expect(await cleanupOrphans(dir)).toBe(2);
    expect([ours, noStart, users, others].map((c) => isAlive(c.pid!))).toEqual([false, false, true, true]);
    expect(readPids(dir)).toEqual([]);
  });

  it('표시를 못 붙이는 것은 시작 시각이 같을 때만. 못 적었거나 다르면 기록만 지운다', async () => {
    const dir = tmpDir('홍길동 고아-');
    const file = path.join(dir, 'chat-pids.json');
    const c = run(dir, []);
    const at = await procStartTime(c.pid!);
    expect(at).not.toBeNull();
    const entry = (e: object) => fs.writeFileSync(file, JSON.stringify([{ pid: c.pid, kind: 'acp', match: 'other-acp', startedAt: 1, ownerPid: dead, procStart: at, ...e }]));
    for (const e of [{ procStart: null }, { procStart: at! - 60000 }, { match: 'opencode' }, { match: undefined }, { match: '' }]) {
      entry(e);
      expect(await cleanupOrphans(dir)).toBe(0);
      expect(isAlive(c.pid!)).toBe(true);
      expect(readPids(dir)).toEqual([]);
    }
    // 종류가 없는 옛 항목은 claude 로 본다: 이름이 맞아도 채팅 claude 명령줄이 아니면 안 죽인다
    entry({ kind: undefined });
    expect(await cleanupOrphans(dir)).toBe(0);
    expect(isAlive(c.pid!)).toBe(true);
    entry({});
    expect(await cleanupOrphans(dir)).toBe(1);
    expect(isAlive(c.pid!)).toBe(false);
  });
});
