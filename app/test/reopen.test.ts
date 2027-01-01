// 도구 없이 연 대화에 글을 보내면 도구를 붙여 같은 세션으로 다시 띄운다(chat.ts say·reopen). 진짜 서버의 라우트, 가짜 ACP·가짜 claude.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChatEvent, ChatInfo } from '../server/chatTypes.ts';
import { isAlive } from '../server/proc.ts';
import { steps } from './fakeacp.ts';
import { writeScript } from './fakeclaudeStream.ts';
import { makeBox, never, serve, until, write, type Box, type Srv } from './orchbox.ts';

const SID = '11111111-2222-4333-8444-555555555555';
const events = (s: Srv, id: string): ChatEvent[] => { const out: ChatEvent[] = []; s.chats.subscribe(id, 0, (e) => out.push(e))(); return out; };
const of = <T extends ChatEvent['type']>(s: Srv, id: string, type: T) => events(s, id).filter((e): e is Extract<ChatEvent, { type: T }> => e.type === type);
const idle = (s: Srv, id: string) => until(() => s.chats.get(id)!.state === 'idle', '쉬는 채팅');
const say = async (s: Srv, id: string, text: string) => { const r = await s.post(`/api/chats/${id}/send`, { text }); return { status: r.status, body: r.body, chat: r.body.chat as ChatInfo }; };
const opened = (b: Box) => b.acp.stdin().filter((m) => m.method === 'session/new' || m.method === 'session/load');
const card = (s: Srv, id: string) => until(() => of(s, id, 'card').at(-1), '카드');

describe('Codex', () => {
  it('등록한 뒤 보낸 글은 같은 세션을 이은 새 채팅으로 가고, 거기서 맡길 수 있다. 기록은 한 번씩만 있다', async () => {
    const b = makeBox(), s = await serve(b);
    const r = await s.post('/api/projects/p1/chats', { provider: 'codex', text: '첫 글', model: 'fake-2', effort: 'medium' }), old: string = r.body.chat.chatId;
    await idle(s, old);
    const sid = s.chats.get(old)!.sessionId!;
    expect(opened(b)[0].params.mcpServers).toEqual([]);
    await s.hire();
    const got = await say(s, old, '둘째 글');
    expect(got.status).toBe(200);
    expect(got.chat).toMatchObject({ sessionId: sid, provider: 'codex', model: 'fake-2', effort: 'medium' });
    expect(got.chat.chatId).not.toBe(old);
    const id = got.chat.chatId;
    await idle(s, id);
    expect(s.chats.get(old)!.state).toBe('ended');
    expect(of(s, old, 'notice')).toEqual([]);
    expect(opened(b).map((m) => m.method)).toEqual(['session/new', 'session/load']);
    expect(opened(b)[1].params.mcpServers).toHaveLength(1);
    // 모델·노력도·승인 방식이 앞과 같다
    expect(of(s, id, 'init')[0]).toMatchObject({ model: 'fake-2', permissionMode: 'read-only' });
    const set = b.acp.stdin().filter((m) => m.method === 'session/set_mode' || m.method === 'session/set_config_option').map((m) => m.params.modeId ?? m.params.value);
    expect(set).toEqual(['read-only', 'fake-2', 'medium', 'read-only']);   // 이미 그 모델·노력도인 세션이면 다시 정하지 않는다
    // 새로 여는 화면: 채팅이 시작되기 전 기록 + 이 채팅의 이벤트
    const past = (await s.get(`/api/projects/p1/sessions/${sid}/transcript?provider=codex`)).body;
    expect(past.filter((x: any) => x.type === 'user').map((x: any) => x.text)).toEqual(['첫 글']);
    expect(of(s, id, 'user').map((e) => e.text)).toEqual(['둘째 글']);
    expect((await s.get('/api/projects/p1/chats')).body.map((c: ChatInfo) => c.chatId)).toEqual([id]);
    const run = await s.over((await s.give(id, [write('새.txt', '새\n')])).id);
    expect(run.state).toBe('done');
    // 도구가 붙은 뒤로는 다시 띄우지 않는다
    expect((await say(s, id, '셋째')).chat.chatId).toBe(id);
  });

  it('"이 세션 동안 허용"과 아직 못 전한 거부 이유가 이어진다', async () => {
    const b = makeBox(), s = await serve(b), l = await s.lead({ text: steps('해', [{ say: '준비' }]) });
    await say(s, l.id, steps('해', [{ cmd: 'npm test' }]));
    s.chats.respond(l.id, { requestId: (await card(s, l.id)).card.requestId, action: 'allow-session' });
    await idle(s, l.id);
    await say(s, l.id, steps('해', [{ cmd: 'rm x' }]));
    const no = await until(() => of(s, l.id, 'card')[1], '둘째 카드');
    s.chats.respond(l.id, { requestId: no.card.requestId, action: 'deny', reason: '지우지 마' });
    await idle(s, l.id);
    await s.hire();
    const { chat } = await say(s, l.id, steps('다시', [{ cmd: 'npm test' }]));
    expect(chat.chatId).not.toBe(l.id);
    await idle(s, chat.chatId);
    expect(of(s, chat.chatId, 'autoAllowed').map((e) => e.summary)).toEqual([expect.stringContaining('npm test')]);
    expect(of(s, chat.chatId, 'card')).toEqual([]);
    expect(b.acp.stdin().filter((m) => m.method === 'session/prompt').at(-1).params.prompt[0].text).toMatch(/거부한 이유[\s\S]*지우지 마[\s\S]*다시/);
  });

  it('AI 쪽이 기억하던 세션 허용은 넘길 수 없다 → 한 번 더 묻는다고 알린다. 그런 것이 없으면 말하지 않는다', async () => {
    for (const [action, told] of [['allow-session', true], ['allow', false]] as const) {
      const b = makeBox(), s = await serve(b), l = await s.lead({ text: steps('해', [{ say: '준비' }]) });
      await say(s, l.id, steps('고쳐', [{ edit: [{ path: path.join(b.dir, 'a.txt'), old: '하나', new: '둘' }] }]));
      s.chats.respond(l.id, { requestId: (await card(s, l.id)).card.requestId, action });
      await idle(s, l.id);
      await s.hire();
      const r = await say(s, l.id, '다음');
      expect(r.chat.chatId).not.toBe(l.id);
      expect(r.body.warnings, action).toEqual(told ? [expect.stringContaining('한 번 더 묻는다')] : []);
    }
  });

  it('로그인 때문에 거절당한 대화는 다음 글에서 다시 띄워 새 로그인으로 잇는다. 맡긴 일이 도는 동안은 닫지 않는다', async () => {
    const b = makeBox(), s = await serve(b), l = await s.lead({ text: steps('해', [{ say: '준비' }]) });
    const refused = async (id: string) => {
      const n = of(s, id, 'result').length;
      expect((await say(s, id, steps('또', [{ error: { code: -32000, message: 'Authentication required' } }]))).chat.chatId).toBe(id);
      await until(() => of(s, id, 'result').length > n);
      await idle(s, id);
    };
    await refused(l.id);
    const next = await say(s, l.id, '다시 보냄');
    expect([next.status, next.chat.chatId === l.id, next.chat.sessionId]).toEqual([200, false, l.sid]);
    await idle(s, next.chat.chatId);
    expect(opened(b).map((m) => m.method)).toEqual(['session/new', 'session/load']);
    expect((await say(s, next.chat.chatId, '셋째')).chat.chatId).toBe(next.chat.chatId);   // 잘 된 뒤로는 그대로
    await idle(s, next.chat.chatId);
    await s.hire();
    const lead = (await say(s, next.chat.chatId, '도구를 붙인다')).chat.chatId;
    await idle(s, lead);
    const run = await s.give(lead, [{ hang: true }]);
    await until(() => s.orchestra.get(run.id)!.state === 'running');
    await refused(lead);
    const kept = await say(s, lead, '맡긴 일이 도는 중');
    expect([kept.chat.chatId, kept.body.warnings]).toEqual([lead, [expect.stringMatching(/맡긴 일이 있어서 AI를 다시 켜지 않았다\. 로그인했는데도 또 거절당하면/)]]);
    expect(s.orchestra.get(run.id)!.state).toBe('running');
  });

  it('로그인 때문에 다시 띄우는 것은 다른 창에서 이어 보내도 같다. 다시 켠 까닭을 맞게 말한다', async () => {
    const b = makeBox(), s = await serve(b), l = await s.lead({ text: steps('해', [{ say: '준비' }]) });
    await say(s, l.id, steps('고쳐', [{ edit: [{ path: path.join(b.dir, 'a.txt'), old: '하나', new: '둘' }] }]));
    s.chats.respond(l.id, { requestId: (await card(s, l.id)).card.requestId, action: 'allow-session' });
    await idle(s, l.id);
    await say(s, l.id, steps('또', [{ error: { code: -32000, message: 'Authentication required' } }]));
    await until(() => of(s, l.id, 'result').length === 3);
    await idle(s, l.id);
    const r = (await s.post('/api/projects/p1/chats', { provider: 'codex', text: '이어서', resume: l.sid })).body;
    expect([r.chat.chatId === l.id, r.chat.sessionId, r.warnings]).toEqual([false, l.sid, ['새로 로그인한 것을 읽게 AI를 다시 켰다. "이 세션 동안 허용"한 것 중 일부는 한 번 더 묻는다']]);
    await idle(s, r.chat.chatId);
    expect(of(s, r.chat.chatId, 'user').map((e) => e.text)).toEqual(['이어서']);
  });

  it('거부한 파일 고치기는 뒤에서 도는 명령이 아니다: 그 뒤 보낸 글로 도구를 붙인다', async () => {
    const b = makeBox(), s = await serve(b), l = await s.lead({ text: steps('해', [{ say: '준비' }]) });
    await say(s, l.id, steps('고쳐', [{ edit: [{ path: path.join(b.dir, 'a.txt'), old: '하나', new: '둘' }] }]));
    s.chats.respond(l.id, { requestId: (await card(s, l.id)).card.requestId, action: 'deny' });
    await idle(s, l.id);
    await s.hire();
    const r = await say(s, l.id, '맡겨 줘');
    expect([r.chat.chatId === l.id, r.body.warnings]).toEqual([false, []]);
  });

  it('중단한 MCP 도구도 끝났다는 말이 안 오지만 뒤에서 도는 명령이 아니다', async () => {
    const b = makeBox(), s = await serve(b), l = await s.lead({ text: steps('해', [{ say: '준비' }]) });
    await say(s, l.id, steps('찾아', [{ update: { sessionUpdate: 'tool_call', toolCallId: 'm-1', kind: 'execute', title: 'mcp.docs.search', status: 'in_progress', rawInput: { server: 'docs', tool: 'search', arguments: { q: 'x' } }, _meta: { is_mcp_tool_call: true } } }, { hang: true }]));
    await until(() => of(s, l.id, 'tool').length > 0);
    s.chats.interrupt(l.id);
    await idle(s, l.id);
    await s.hire();
    const r = await say(s, l.id, '맡겨 줘');
    expect([r.chat.chatId === l.id, r.body.warnings]).toEqual([false, []]);
  });

  it('뒤에서 도는 명령이 있으면 말없이 끄지 않는다. 왜 못 맡기는지 알리고, 그 명령이 끝나면 도구를 붙인다', async () => {
    const b = makeBox(), s = await serve(b), l = await s.lead({ text: steps('해', [{ say: '준비' }]) }), over = path.join(b.root, '끝');
    await say(s, l.id, steps('개발 서버', [{ cmd: 'npm run dev', bg: over }]));
    s.chats.respond(l.id, { requestId: (await card(s, l.id)).card.requestId, action: 'allow' });
    await until(() => of(s, l.id, 'result').length === 2);
    expect((await say(s, l.id, '등록하기 전')).body.warnings).toEqual([]);   // 붙일 도구가 없으면 알릴 것도 없다
    await until(() => of(s, l.id, 'result').length === 3);
    await s.hire();
    const r = await say(s, l.id, '등록한 뒤');
    expect([r.chat.chatId, r.body.warnings]).toEqual([l.id, [expect.stringContaining('뒤에서 도는 명령')]]);
    await until(() => of(s, l.id, 'result').length === 4);
    const again = await s.post('/api/projects/p1/chats', { provider: 'codex', text: '이어서', resume: l.sid });
    expect([again.body.chat.chatId, again.body.warnings]).toEqual([l.id, [expect.stringContaining('뒤에서 도는 명령')]]);
    await until(() => of(s, l.id, 'result').length === 5);
    fs.writeFileSync(over, '');
    await until(() => of(s, l.id, 'tool-result').length === 1);
    const next = await say(s, l.id, '이제');
    expect([next.chat.chatId === l.id, next.body.warnings]).toEqual([false, []]);
  });

  it('지난 세션에서 이어하기로 보내도 같다(살아 있는 채팅으로 넘길 때)', async () => {
    const b = makeBox(), s = await serve(b), l = await s.lead();
    await s.hire();
    const r = await s.post('/api/projects/p1/chats', { provider: 'codex', text: '이어서', resume: l.sid });
    expect(r.body).toMatchObject({ forwarded: true, chat: { sessionId: l.sid } });
    expect(r.body.chat.chatId).not.toBe(l.id);
    await until(() => opened(b).length === 2, '세션을 다시 엶');
    expect(opened(b)[1].params.mcpServers).toHaveLength(1);
  });

  it('쉬는 채팅이 아니거나 붙일 도구가 없으면 그 채팅으로 간다', async () => {
    const b = makeBox(), s = await serve(b), go = path.join(b.root, 'go'), l = await s.lead();
    expect((await say(s, l.id, '등록 전')).chat.chatId).toBe(l.id);
    await idle(s, l.id);
    await say(s, l.id, steps('해', [{ until: go }]));
    await s.hire({ enabled: false });
    const w = await s.hire({ name: '둘' });
    expect((await say(s, l.id, '도는 중')).chat.chatId, '응답 중').toBe(l.id);
    fs.writeFileSync(go, '');
    await until(() => of(s, l.id, 'result').length === 4, '밀린 글까지 끝남');
    await s.call('PUT', `/api/workers/${w.id}`, { ...w, enabled: false });
    expect((await say(s, l.id, steps('해', [{ cmd: 'x' }]))).chat.chatId, '켜진 AI 없음').toBe(l.id);
    await card(s, l.id);
    await s.call('PUT', `/api/workers/${w.id}`, { ...w, enabled: true });
    expect((await say(s, l.id, '카드 대기')).chat.chatId, '카드 대기').toBe(l.id);
    expect(opened(b)).toHaveLength(1);
  });

  it('도구를 못 붙이는 어댑터의 대화는 닫지 않는다. 빈 글과 한도로 못 보내는 글도', async () => {
    const b = makeBox({ FAKE_ACP_NO_MCP: '1' }), s = await serve(b), l = await s.lead();
    await s.hire();
    expect((await say(s, l.id, '글')).chat.chatId).toBe(l.id);
    b.env.FAKE_ACP_NO_MCP = '';
    const m = await s.post('/api/projects/p1/chats', { provider: 'codex', text: '안녕' }), id = m.body.chat.chatId;
    expect(m.status).toBe(201);
    await idle(s, id);
    const plain = await serve(makeBox()), p = await plain.lead();
    await plain.hire();
    expect((await say(plain, p.id, '  ')).status).toBe(400);
    plain.chats.setProviderLimits('codex', [{ id: 'codex/primary', label: '5시간', usedPct: 100, resetsAt: Date.now() / 1000 + 600, status: 'rejected' } as any]);
    expect((await say(plain, p.id, '글')).status).toBe(429);
    expect(plain.chats.get(p.id)!.state).toBe('idle');
  });

  it('다시 띄우지 못하면 이유를 말하고, 고친 뒤 이어진다. 세션을 못 열면 보낸 글을 돌려준다', async () => {
    const b = makeBox(), s = await serve(b), l = await s.lead(), adapter = b.env.PLENUM_CODEX_ACP;
    await s.hire();
    b.env.PLENUM_CODEX_ACP = path.join(b.root, '없음.js');
    const bad = await say(s, l.id, '소중한 글');
    expect([bad.status, bad.body.error]).toEqual([400, expect.stringContaining('codex-acp')]);  // 화면은 오류면 쓴 글을 지우지 않는다
    expect(s.chats.get(l.id)!.state).toBe('ended');
    b.env.PLENUM_CODEX_ACP = adapter;
    expect((await s.lead({ resume: l.sid, text: '소중한 글' })).url).toBeTruthy();

    const c = makeBox(), t = await serve(c), k = await t.lead();
    await t.hire();
    c.env.FAKE_ACP_LOGIN = 'needed';
    const { chat } = await say(t, k.id, '소중한 글');
    await until(() => t.chats.get(chat.chatId)!.state === 'ended', '끝남');
    expect(t.chats.unsentOf('p1')).toEqual([{ chatId: chat.chatId, sessionId: k.sid }]);
    expect(t.chats.takeUnsent(chat.chatId)).toEqual(['소중한 글']);
  });

  it('닫는 동안 또 보낸 글은 거절하고(화면에 남는다), 서버를 끄면 새로 띄우지 않는다', async () => {
    const b = makeBox({ FAKE_ACP_LINGER: '400' }), s = await serve(b), l = await s.lead();
    await s.hire();
    const first = say(s, l.id, '하나');
    await until(() => s.chats.get(l.id)!.state === 'idle' && l.id);
    await new Promise((r) => setTimeout(r, 100));
    expect((await say(s, l.id, '둘')).status).toBe(409);
    await s.chats.shutdownAll();
    expect((await first).status).toBe(409);
    expect(b.acp.argsCalls()).toHaveLength(1);
    expect(b.acp.argsCalls().filter((c) => isAlive(c.pid))).toEqual([]);
  });
});

describe('Claude', () => {
  const user = { dir: 'in' as const, msg: { type: 'user' } }, out = (msg: unknown) => ({ dir: 'out' as const, msg });
  const init = out({ type: 'system', subtype: 'init', session_id: SID, claude_code_version: '2.1.323', model: 'claude-fake-1', permissionMode: 'default' });
  const end = out({ type: 'result', subtype: 'success', is_error: false, result: '끝', session_id: SID, permission_denials: [] });
  const start = [{ dir: 'in' as const, msg: { type: 'control_request', request_id: 'init-1', request: { subtype: 'initialize' } } }, user, init];
  const bash = (b: Box) => [
    out({ type: 'system', subtype: 'hook_response', hook_name: 'PreToolUse:Bash', hook_event: 'PreToolUse', stdout: `PLENUM_CWD __PLENUM_NONCE__ ${JSON.stringify({ c: b.dir, i: 'tu-1', t: 'Bash' })}\n`, session_id: SID }),
    out({ type: 'control_request', request_id: 'r-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-1', input: { command: 'npm test' } } }),
    { dir: 'in' as const, msg: { type: 'control_response', response: { request_id: 'r-1' } } },
  ];
  async function open(more: (b: Box) => Parameters<typeof writeScript>[1], body: object = {}) {
    const b = makeBox({ FAKE_CLAUDE_HELP_HOOKS: '1' }), script = path.join(b.root, '대본.jsonl');
    writeScript(script, [...start, ...more(b), { dir: 'exit', code: 0 }]);
    b.env.FAKE_STREAM_SCRIPT = script;
    const s = await serve(b), r = await s.post('/api/projects/p1/chats', { text: '첫 글', ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { b, s, id: r.body.chat.chatId as string };
  }
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it('같은 세션·모델·노력도로 도구를 붙여 다시 띄우고, 세션 허용을 기억한다', async () => {
    const { b, s, id } = await open((x) => [...bash(x), end], { model: 'opus', effort: 'high' });
    await card(s, id);
    s.chats.respond(id, { requestId: 'r-1', action: 'allow-session' });
    await idle(s, id);
    await s.hire();
    const { status, chat } = await say(s, id, '둘째 글');
    expect([status, chat.sessionId, chat.model, chat.effort]).toEqual([200, SID, 'opus', 'high']);
    expect(chat.chatId).not.toBe(id);
    await idle(s, chat.chatId);
    const [one, two] = b.claude.argsCalls().map((c) => c.args);
    expect([one.includes('--mcp-config'), one.includes('--resume')]).toEqual([false, false]);
    expect([after(two, '--resume'), after(two, '--model'), after(two, '--effort'), after(two, '--permission-mode'), two.includes('--mcp-config')]).toEqual([SID, 'opus', 'high', 'default', true]);
    expect(of(s, chat.chatId, 'autoAllowed').map((e) => e.summary)).toEqual(['Bash npm test']);
    expect(of(s, chat.chatId, 'card')).toEqual([]);
    expect(of(s, chat.chatId, 'user').map((e) => e.text)).toEqual(['둘째 글']);
    expect((await s.orchestra.wait(chat.chatId, never())).running).toEqual([]);
  });

  it('claude 에게 규칙으로 준 세션 허용은 넘길 수 없다 → 한 번 더 묻는다고 알린다', async () => {
    const rules = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' }];
    const { s, id } = await open((x) => [...bash(x).map((l: any) => (l.msg.type === 'control_request' ? { ...l, msg: { ...l.msg, request: { ...l.msg.request, permission_suggestions: rules } } } : l)), end]);
    await card(s, id);
    s.chats.respond(id, { requestId: 'r-1', action: 'allow-session' });
    await idle(s, id);
    await s.hire();
    const r = await say(s, id, '둘');
    expect([r.chat.chatId === id, r.body.warnings]).toEqual([false, [expect.stringContaining('한 번 더 묻는다')]]);
  });

  it('모델을 안 골랐으면 고르지 않은 채로 띄운다', async () => {
    const { b, s, id } = await open(() => [end]);
    await idle(s, id);
    await s.hire();
    await say(s, id, '둘');
    await until(() => b.claude.argsCalls().length === 2);
    expect(b.claude.argsCalls()[1].args).not.toContain('--model');
  });

  it('배경에서 도는 작업이 있거나 도는 중에 보낸 글이 막 넘어가는 때면 닫지 않는다', async () => {
    const bg = await open(() => [out({ type: 'system', subtype: 'task_started', task_id: 't', tool_use_id: 'tu-9', session_id: SID, description: '서버', is_backgrounded: true }), end, user]);
    await idle(bg.s, bg.id);
    await bg.s.hire();
    const r = await say(bg.s, bg.id, '둘');
    expect([r.chat.chatId, r.body.warnings]).toEqual([bg.id, [expect.stringContaining('뒤에서 도는 명령')]]);

    const mid = await open((x) => [...bash(x), end, user, end, user]);
    await card(mid.s, mid.id);
    await mid.s.hire();
    await say(mid.s, mid.id, '도는 중에');
    mid.s.chats.respond(mid.id, { requestId: 'r-1', action: 'allow' });
    await until(() => of(mid.s, mid.id, 'result').length > 0);
    expect((await say(mid.s, mid.id, '바로 또')).chat.chatId).toBe(mid.id);
  });

  it('중단해서 같이 죽은 명령은 뒤에서 도는 것이 아니다. 시간이 넘어 뒤로 넘어간 명령(답이 이미 왔다)은 중단해도 돈다', async () => {
    const task = out({ type: 'system', subtype: 'task_started', task_id: 't', tool_use_id: 'tu-9', session_id: SID, description: '오래 걸리는 명령', is_backgrounded: false });
    const moved = out({ type: 'user', session_id: SID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-9', content: 'moved to the background' }] } });
    const cut = { dir: 'in' as const, msg: { type: 'control_request', request: { subtype: 'interrupt' } } };
    for (const [lines, stays] of [[[task], false], [[task, moved], true]] as const) {
      const { s, id } = await open(() => [...lines, cut, end, user]);
      await until(() => of(s, id, stays ? 'tool-result' : 'worker').length > 0);
      s.chats.interrupt(id);
      await idle(s, id);
      await s.hire();
      const r = await say(s, id, '맡겨 줘');
      expect([r.chat.chatId === id, r.body.warnings]).toEqual([stays, stays ? [expect.stringContaining('뒤에서 도는 명령')] : []]);
    }
  });

  it('터미널에서 열려 있는 세션은 닫지 않고 그 채팅에 보낸다', async () => {
    const { b, s, id } = await open(() => [end, user]);
    await idle(s, id);
    await s.hire();
    s.handler.activity.terminalAlive = () => true;
    expect((await say(s, id, '둘')).chat.chatId).toBe(id);
    expect(b.claude.argsCalls()).toHaveLength(1);
  });
});
