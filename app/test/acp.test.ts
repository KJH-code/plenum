// ACP 드라이버 단위 테스트: 줄을 직접 넣고 나온 이벤트와 보낼 줄을 본다. 뒤쪽은 가짜 에이전트(fakeacp.ts)를 프로세스로 띄워 본다
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { commandText, createAcpDriver, windowsFromQuota, type AcpDriverOptions, type OptionTable } from '../server/provider/acp.ts';
import type { ProviderEvent } from '../server/provider/events.ts';
import { makeFakeAcp, steps } from './fakeacp.ts';
import { APP } from './helpers.ts';

const TABLE: OptionTable = JSON.parse(fs.readFileSync(path.join(APP, 'providers', 'codex.options.json'), 'utf8'));
const ONCE = { optionId: 'allow_once', name: 'Yes', kind: 'allow_once' };
const CANCEL = { optionId: 'cancel', name: 'No', kind: 'reject_once' };
const AMEND = { optionId: 'accept_execpolicy_amendment', name: 'always', kind: 'allow_always' };
const CONFIG = [
  { id: 'model', category: 'model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { group: 'g', name: 'G', options: [{ value: 'b', name: 'B' }] }] },
  { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
];

function open(o: Partial<AcpDriverOptions> = {}) {
  const d = createAcpDriver({ provider: 'codex', cwd: '/p', options: TABLE, appVersion: '0', ...o });
  const line = (text: string) => d.decode({ provider: 'codex', version: null, channel: 'jsonrpc', text });
  const get = (msg: unknown): any[] => line(JSON.stringify({ jsonrpc: '2.0', ...(msg as object) }));
  const update = (u: unknown, sessionId = 's1') => get({ method: 'session/update', params: { sessionId, update: u } });
  let callN = 0;
  const ask = (id: string | number, call: object, options: unknown[] = [ONCE, AMEND, CANCEL]) =>
    get({ id, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: `t${++callN}`, ...call }, options } });
  const command = (id: string | number, cmd: unknown, cwd = '/p', options?: unknown[]) => ask(id, { kind: 'execute', status: 'pending', title: 'x', rawInput: { command: cmd, cwd } }, options);
  return { d, line, get, update, ask, command };
}
const INIT = { protocolVersion: 1, agentInfo: { version: '9' }, agentCapabilities: { loadSession: true } };
// 시작을 끝내고 한 턴을 연 드라이버
function ready(o: Partial<AcpDriverOptions> = {}, prompt = true) {
  const x = open(o);
  x.d.initialize();
  x.get({ id: 1, result: INIT });
  x.d.drain();
  x.get({ id: 2, result: { sessionId: 's1', configOptions: CONFIG } });
  x.d.drain();
  if (prompt) x.d.prompt('해 줘');
  return x;
}
const perm = (evs: ProviderEvent[]): any => evs.find((e) => e.type === 'requestPermission');
const picked = (m: any) => m.result.outcome;
const optionIds = (evs: ProviderEvent[]) => perm(evs).options.map((x: any) => x.optionId);
const notices = (evs: any[]) => evs.filter((e) => e.type === 'unknown' && e.notice).map((e) => e.notice);

describe('시작', () => {
  it('initialize → session/new → 밀린 글 순서로 보내고, 기다리는 것을 알려 준다', () => {
    const { d, get } = open();
    expect(d.waiting()).toBeNull();
    expect(d.initialize()).toMatchObject({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } });
    expect(d.waiting()).toBe('initialize');
    expect(d.prompt('가')).toBeNull();
    expect(d.prompt('나')).toBeNull();
    expect(d.drain()).toEqual([]);
    expect(get({ id: 1, result: INIT })).toEqual([]);
    expect(d.waiting()).toBe('session/new');
    expect(d.drain()).toMatchObject([{ id: 2, method: 'session/new', params: { cwd: '/p', mcpServers: [] } }]);
    expect(get({ id: 2, result: { sessionId: 's1' } })).toMatchObject([{ type: 'sessionStarted', sessionId: 's1', resumed: false, version: '9' }]);
    expect(d.waiting()).toBeNull();
    // 한 번에 한 턴만
    expect(d.drain()).toMatchObject([{ id: 3, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: '가' }] } }]);
    expect(d.drain()).toEqual([]);
    expect(get({ id: 3, result: { stopReason: 'end_turn' } })).toMatchObject([{ type: 'turnEnd', stopReason: 'end_turn', isError: false }]);
    expect(d.drain()).toMatchObject([{ id: 4, params: { prompt: [{ text: '나' }] } }]);
  });

  it('로그인 필요(-32000)는 사람이 읽을 오류로 끝난다', () => {
    const { d, get } = open();
    d.initialize(); d.prompt('가'); get({ id: 1, result: INIT }); d.drain();
    const evs = get({ id: 2, error: { code: -32000, message: 'Authentication required' } });
    expect(evs).toMatchObject([{ type: 'turnEnd', stopReason: 'error', isError: true, startFailed: 'login' }]);
    expect(evs[0].text).toContain('로그인이 필요하다');
    expect(d.drain()).toEqual([]);
    expect(d.waiting()).toBeNull();
    expect(d.prompt('나')).toBeNull();
  });
  it('턴 중의 -32000 도 로그인 글이 되고, 다른 오류는 어댑터의 글을 담는다', () => {
    const x = ready();
    const [login] = x.get({ id: 3, error: { code: -32000, message: 'Authentication required' } });
    expect(login).toMatchObject({ type: 'turnEnd', isError: true, rawSubtype: 'error/-32000', authLost: true });
    expect(login.text).toContain('로그인이 필요하다');
    expect(login.startFailed).toBeUndefined();
    x.d.prompt('다시');
    x.update({ sessionUpdate: 'session_info_update', _meta: { codex: { error: { message: '연결 끊김', additionalDetails: '자세히' } } } });
    expect(x.get({ id: 4, error: { code: -32603, message: 'Internal error' } })[0].text).toBe('codex 오류: 연결 끊김 — 자세히 (-32603)');
  });
  it.each([
    ['모르는 ACP 버전', { id: 1, result: { ...INIT, protocolVersion: 2 } }],
    ['initialize 오류', { id: 1, error: { code: -1, message: '고장' } }],
    ['빈 결과', { id: 1, result: null }],
  ])('시작 실패: %s', (_n, msg) => {
    const { d, get } = open();
    d.initialize();
    expect(get(msg)).toMatchObject([{ type: 'turnEnd', isError: true, startFailed: 'error' }]);
    expect(d.drain()).toEqual([]);
  });
  it('이어하기를 못 하는 어댑터면 실패로 끝난다', () => {
    const { d, get } = open({ resume: 's1' });
    d.initialize();
    expect(get({ id: 1, result: { protocolVersion: 1, agentCapabilities: {} } })).toMatchObject([{ startFailed: 'error' }]);
  });

  it('모델·노력도를 차례로 정하고, 거절돼도 채팅은 이어지고 경고한다', () => {
    const { d, get } = open({ model: 'b', effort: 'high' });
    d.initialize(); d.prompt('가'); get({ id: 1, result: INIT }); d.drain();
    expect(get({ id: 2, result: { sessionId: 's1', configOptions: CONFIG } })).toEqual([]);
    expect(d.waiting()).toBe('session/set_config_option');
    expect(d.drain()).toMatchObject([{ id: 3, params: { configId: 'model', value: 'b' } }]);
    const evs = get({ id: 3, error: { code: -32602, message: 'Invalid params' } });
    expect(notices(evs)).toEqual(['codex 가 모델 b 을(를) 거절했다. 지금 모델: a']);
    expect(d.drain()).toMatchObject([{ id: 4, params: { configId: 'reasoning_effort', value: 'high' } }]);
    const end = get({ id: 4, error: { code: -32602, message: 'Invalid params' } });
    expect(notices(end)).toHaveLength(1);
    expect(end[1]).toMatchObject({ type: 'sessionStarted', model: 'a' });
    expect(d.drain()).toMatchObject([{ method: 'session/prompt' }]);
  });
  it('고를 칸이 없으면 경고만, 이미 그 값이면 보내지 않는다', () => {
    const a = open({ model: 'b' });
    a.d.initialize(); a.get({ id: 1, result: INIT });
    expect(notices(a.get({ id: 2, result: { sessionId: 's1' } }))).toHaveLength(1);
    const b = open({ model: 'a', effort: 'low' });
    b.d.initialize(); b.get({ id: 1, result: INIT }); b.d.drain();
    expect(b.get({ id: 2, result: { sessionId: 's1', configOptions: CONFIG } })).toMatchObject([{ type: 'sessionStarted' }]);
    expect(b.d.drain()).toEqual([]);
    expect(b.d.models()).toEqual([{ id: 'a', label: 'A', efforts: ['low', 'high'], isDefault: true }, { id: 'b', label: 'B', efforts: [], isDefault: false }]);
  });

  it('시작 중에 중단하면 그때까지 밀린 글만 버린다', () => {
    const { d, get } = open();
    d.initialize(); d.prompt('가');
    expect(d.interrupt()).toBeNull();
    d.prompt('나');
    get({ id: 1, result: INIT }); d.drain();
    expect(get({ id: 2, result: { sessionId: 's1' } })).toMatchObject([{ type: 'sessionStarted' }, { type: 'turnEnd', stopReason: 'cancelled' }]);
    expect(d.drain()).toMatchObject([{ params: { prompt: [{ text: '나' }] } }]);
  });
});

describe('승인 방식', () => {
  const RO = 'read-only';
  const start = (o: Partial<AcpDriverOptions> = {}) => {
    const x = open({ permissionMode: RO, ...o });
    x.d.initialize(); x.d.prompt('가'); x.get({ id: 1, result: INIT }); x.d.drain();
    return x;
  };
  const opened = { sessionId: 's1', configOptions: CONFIG, modes: { currentModeId: RO } };
  it.each([[null, 'session/new'], ['s1', 'session/load']])('세션을 연 직후(resume %s) 같은 값이어도 모델보다 먼저 보낸다', (resume, _method) => {
    const { d, get } = start({ resume, model: 'b' });
    expect(get({ id: 2, result: opened })).toEqual([]);
    expect(d.waiting()).toBe('session/set_mode');
    expect(d.drain()).toEqual([{ jsonrpc: '2.0', id: 3, method: 'session/set_mode', params: { sessionId: 's1', modeId: RO } }]);
    expect(get({ id: 3, result: {} })).toEqual([]);
    expect(d.drain()).toMatchObject([{ method: 'session/set_config_option', params: { value: 'b' } }]);
    expect(get({ id: 4, result: { configOptions: CONFIG } })).toMatchObject([{ type: 'sessionStarted', permissionMode: RO, mode: RO }]);
    expect(d.drain()).toMatchObject([{ method: 'session/prompt' }]);
  });
  it('session/resume 뿐인 어댑터도 같다', () => {
    const { d, get } = open({ permissionMode: RO, resume: 's1' });
    d.initialize(); get({ id: 1, result: { ...INIT, agentCapabilities: { sessionCapabilities: { resume: {} } } } });
    expect(d.drain()).toMatchObject([{ method: 'session/resume' }]);
    get({ id: 2, result: {} });
    expect(d.drain()).toMatchObject([{ method: 'session/set_mode' }]);
  });
  it('거절되면 시작하지 않고 글은 못 보낸 글로 남는다', () => {
    const { d, get } = start();
    get({ id: 2, result: opened }); d.drain();
    expect(get({ id: 3, error: { code: -32602, message: 'Invalid params' } })).toMatchObject([{ type: 'turnEnd', startFailed: 'error', text: 'codex 가 승인 방식(read-only)을 정하지 못하게 했다. 묻지 않고 고칠 수 있어서 시작하지 않는다' }]);
    expect(d.drain()).toEqual([]);
    expect(d.unsent()).toEqual(['가']);
  });
  it('어댑터가 agent 라고 답해도 정한 값이 진실이고, 뒤에 바뀌면 경고 한 번과 새 값을 낸다', () => {
    const { d, get, update } = start();
    const config = (v: string) => ({ sessionUpdate: 'config_option_update', configOptions: [...CONFIG, { id: 'mode', category: 'mode', type: 'select', currentValue: v, options: [] }] });
    get({ id: 2, result: { ...opened, modes: { currentModeId: 'agent' } } }); d.drain();
    expect(update(config(RO))).toEqual([]);                       // 답보다 먼저 오는 알림
    expect(get({ id: 3, result: {} })).toMatchObject([{ type: 'sessionStarted', permissionMode: RO }]);
    const evs = update(config('agent'));
    expect(notices(evs)).toEqual(['codex 의 승인 방식이 read-only 에서 agent 로 바뀌었다. 묻지 않고 고칠 수 있다']);
    expect(evs[1]).toMatchObject({ type: 'sessionStarted', permissionMode: 'agent' });
    expect(update(config('agent'))).toEqual([]);
    expect(update({ sessionUpdate: 'current_mode_update', currentModeId: 'agent' })).toEqual([]);
    expect(update({ sessionUpdate: 'current_mode_update', currentModeId: RO })).toMatchObject([{ type: 'sessionStarted', permissionMode: RO }]);
    expect(notices(update({ sessionUpdate: 'current_mode_update', currentModeId: 'agent-full-access' }))).toHaveLength(1);
  });
  it('정하지 않았으면 보내지 않고 어댑터의 값을 알린다', () => {
    const { d, get } = start({ permissionMode: null });
    expect(get({ id: 2, result: { ...opened, modes: { currentModeId: 'agent' } } })).toMatchObject([{ type: 'sessionStarted', permissionMode: 'agent' }]);
    expect(d.drain()).toMatchObject([{ method: 'session/prompt' }]);
  });
});

describe('못 보낸 글', () => {
  it('시작 전·시작 실패 뒤에 받은 글이 남는다', () => {
    const { d, get } = open();
    expect(d.unsent()).toEqual([]);
    d.initialize(); d.prompt('가'); d.prompt('나');
    expect(d.unsent()).toEqual(['가', '나']);
    get({ id: 1, error: { code: -1, message: '고장' } });
    d.prompt('다');
    expect(d.unsent()).toEqual(['가', '나', '다']);
    expect(d.drain()).toEqual([]);
  });
  it('이미 턴에 보낸 글과, 시작 전에 중단해서 버린 글은 빠진다. 중단 뒤의 글은 남는다', () => {
    const x = ready();
    x.d.prompt('밀림');
    expect(x.d.unsent()).toEqual(['밀림']);
    x.get({ id: 3, result: { stopReason: 'end_turn' } });
    expect(x.d.unsent()).toEqual(['밀림']);                        // 보낼 줄을 만들었지만 아직 아무도 안 가져갔다
    x.d.drain();
    expect(x.d.unsent()).toEqual([]);
    const y = open();
    y.d.initialize(); y.d.prompt('버림'); y.d.interrupt(); y.d.prompt('남김');
    expect(y.d.unsent()).toEqual(['남김']);
  });
});

describe('재생', () => {
  it('session/load 중의 update 는 지난 기록, 답이 온 뒤는 새 이벤트', () => {
    const { d, get, update } = open({ resume: 's1' });
    d.initialize(); get({ id: 1, result: INIT });
    expect(d.drain()).toMatchObject([{ method: 'session/load', params: { sessionId: 's1', cwd: '/p' } }]);
    const say = (kind: string, id: string, text: string) => update({ sessionUpdate: kind, messageId: id, content: { type: 'text', text } });
    expect([
      ...say('user_message_chunk', 'u', '안'), ...say('user_message_chunk', 'u', '녕'), ...say('agent_message_chunk', 'm', '응'),
      ...update({ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'execute', status: 'pending', rawInput: { command: 'ls' } }),
      ...update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' }),
      ...update({ sessionUpdate: 'tool_call', toolCallId: 't2', kind: 'edit', status: 'failed', locations: [{ path: '/p/a.txt' }] }),
      ...update({ sessionUpdate: 'tool_call', toolCallId: 't3', kind: 'read', status: 'in_progress' }),
      ...say('agent_message_chunk', 'm2', '끝'),
    ]).toEqual([]);
    expect(get({ id: 2, result: { configOptions: [] } })).toMatchObject([{ type: 'sessionStarted', sessionId: 's1', resumed: true }]);
    d.prompt('이어서');
    expect(say('agent_message_chunk', 'm2', '새 글')).toMatchObject([{ type: 'message', phase: 'chunk', text: '새 글' }]);
    expect(d.history()).toEqual([
      { type: 'user', text: '안녕', at: null },
      { type: 'assistant-text', text: '응', at: null },
      { type: 'tools', names: ['execute', 'edit', 'read'], count: 3, labels: ['execute ls', 'edit a.txt', 'read'], states: ['done', 'failed', 'stopped'] },
      { type: 'assistant-text', text: '끝', at: null },
    ]);
  });
  it('재생 중에 온 승인 요청은 거절한다', () => {
    const { d, get, command } = open({ resume: 's1' });
    d.initialize(); get({ id: 1, result: INIT });
    expect(command(7, 'ls')).toMatchObject([{ type: 'unknown', answeredWithDefault: true, reply: { id: 7, result: { outcome: { outcome: 'cancelled' } } } }]);
  });
});

describe('승인 선택지', () => {
  it('영구 허용은 숨기고 경고하지 않는다', () => {
    const x = ready();
    const evs = x.command(0, 'ls', '/p', [ONCE, AMEND, { optionId: 'allow_always', name: 'x', kind: 'allow_always' }, { optionId: 'apply_network_policy_amendment:0', name: 'x', kind: 'allow_always' }, CANCEL]);
    expect(optionIds(evs)).toEqual(['allow_once', 'allow_session', 'reject_once']);
    expect(notices(evs)).toEqual([]);
    // 세션 허용은 Plenum 이 기억한다. 어댑터에는 한 번 허용만 간다
    expect(perm(evs).ext.acp).toEqual({ cwd: '/p', remembers: true });
    expect(picked(x.d.answerPermission(perm(evs).requestId, { outcome: 'selected', optionId: 'allow_session' }))).toEqual({ outcome: 'selected', optionId: 'allow_once' });
  });
  it('영구 허용만 있거나 먼저 와도 허용으로 보내지 않는다', () => {
    const x = ready();
    const only = x.command(0, 'ls', '/p', [AMEND, CANCEL]);
    expect(optionIds(only)).toEqual(['reject_once']);
    expect(picked(x.d.answerPermission(perm(only).requestId, { outcome: 'selected', optionId: 'allow_once' }))).toEqual({ outcome: 'cancelled' });
    const first = perm(x.command(1, 'ls', '/p', [AMEND, ONCE, CANCEL]));
    expect(picked(x.d.answerPermission(first.requestId, { outcome: 'selected', optionId: 'allow_once' }))).toEqual({ outcome: 'selected', optionId: 'allow_once' });
  });
  it('표에 없는 허용은 숨기고 경고 한 번, 표에 없는 거부는 보낸다', () => {
    const x = ready();
    const NEW = { optionId: 'allow_forever_and_ever', name: 'x', kind: 'allow_once' };
    const a = x.command(0, 'ls', '/p', [NEW, { optionId: 'nope', name: 'x', kind: 'reject_once' }]);
    expect(optionIds(a)).toEqual(['reject_once']);
    expect(notices(a)).toHaveLength(1);
    expect(perm(a).reason).toContain('허용할 수 없다');
    // 숨긴 것을 어떻게든 눌러도 허용이 나가지 않는다
    expect(picked(x.d.answerPermission(perm(a).requestId, { outcome: 'selected', optionId: 'allow_once' }))).toEqual({ outcome: 'cancelled' });
    const b = x.command(1, 'ls', '/p', [NEW, ONCE, { optionId: 'nope', name: 'x', kind: 'reject_once' }]);
    expect(notices(b)).toEqual([]);
    expect(picked(x.d.answerPermission(perm(b).requestId, { outcome: 'selected', optionId: 'reject_once' }))).toEqual({ outcome: 'selected', optionId: 'nope' });
  });
  it('id 는 표에 있는데 kind 가 다르거나, 번호가 아닌 꼬리가 붙으면 모르는 것으로 본다', () => {
    const x = ready();
    const evs = x.command(0, 'ls', '/p', [{ ...ONCE, kind: 'allow_always' }, { optionId: 'apply_network_policy_amendment:x', name: 'x', kind: 'allow_always' }, { optionId: 'z', name: 'x', kind: '새 종류' }, CANCEL]);
    expect(optionIds(evs)).toEqual(['reject_once']);
    expect(notices(evs)).toHaveLength(3);
  });
  it('어댑터에 세션 선택지가 있으면 그것을 쓴다', () => {
    const x = ready();
    const S = { optionId: 'allow_for_session', name: '이 파일들만', kind: 'allow_always' };
    const evs = x.command(0, 'ls', '/p', [ONCE, S, CANCEL]);
    expect(optionIds(evs)).toEqual(['allow_once', 'allow_session', 'reject_once']);
    expect(perm(evs).ext.acp.remembers).toBe(false);
    expect(perm(evs).reason).toContain('이 파일들만');
    expect(picked(x.d.answerPermission(perm(evs).requestId, { outcome: 'selected', optionId: 'allow_session' }))).toEqual({ outcome: 'selected', optionId: 'allow_for_session' });
    expect(perm(x.command(1, 'ls', '/p', [ONCE, S, CANCEL]))).toBeDefined(); // Plenum 은 기억하지 않는다
  });
  it('거부는 턴을 잇는 것 먼저, 영구 차단은 만들지 않는다', () => {
    const x = ready();
    const deny = (options: unknown[]) => { const e = perm(x.command(9, 'ls', '/p', options)); return picked(x.d.answerPermission(e.requestId, { outcome: 'selected', optionId: 'reject_once' })); };
    const BLOCK = { optionId: 'apply_network_policy_amendment:1', name: 'x', kind: 'reject_always' };
    expect(deny([ONCE, CANCEL, BLOCK, { optionId: 'decline', name: 'x', kind: 'reject_once' }])).toEqual({ outcome: 'selected', optionId: 'decline' });
    expect(deny([ONCE, BLOCK])).toEqual({ outcome: 'cancelled' });
  });
  it('표가 없는 프로바이더는 kind 로: allow_once 만 보인다', () => {
    const x = ready({ options: null });
    const evs = x.ask(0, { kind: 'edit', title: 'e' }, [{ optionId: 'p1', name: 'x', kind: 'allow_once' }, { optionId: 'p2', name: 'x', kind: 'allow_always' }, { optionId: 'p3', name: 'x', kind: 'reject_once' }]);
    expect(optionIds(evs)).toEqual(['allow_once', 'reject_once']);
    expect(notices(evs)).toEqual([]);
    expect(picked(x.d.answerPermission(perm(evs).requestId, { outcome: 'selected', optionId: 'allow_once' }))).toEqual({ outcome: 'selected', optionId: 'p1' });
  });
  it('선택지가 비었거나 toolCall 이 없으면 거절하고 unknown', () => {
    const x = ready();
    expect(x.command(0, 'ls', '/p', [])).toMatchObject([{ type: 'unknown', answeredWithDefault: true, reply: { result: { outcome: { outcome: 'cancelled' } } } }]);
    expect(x.get({ id: 1, method: 'session/request_permission', params: { sessionId: 's1', options: [ONCE] } })).toMatchObject([{ type: 'unknown', answeredWithDefault: true }]);
    expect(x.get({ id: 2, method: 'session/request_permission' })).toMatchObject([{ type: 'unknown', answeredWithDefault: true }]);
  });
});

describe('세션 허용 기억', () => {
  const remember = (cmd: unknown = 'touch a.txt', cwd = '/p') => {
    const x = ready();
    x.d.answerPermission(perm(x.command(0, cmd, cwd)).requestId, { outcome: 'selected', optionId: 'allow_session' });
    return x;
  };
  it('종류·명령·폴더가 같으면 카드 없이 allow_once 로 답한다', () => {
    const evs: any[] = remember().command(5, 'touch a.txt');
    expect(perm(evs)).toBeUndefined();
    expect(evs.find((e) => e.type === 'permissionAutoAllowed')).toMatchObject({ reply: { id: 5, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } } });
  });
  it.each([
    ['다른 파일', 'touch b.txt', '/p'], ['띄어쓰기 하나', 'touch  a.txt', '/p'], ['끝 공백', 'touch a.txt ', '/p'], ['대소문자', 'touch A.txt', '/p'],
    ['폴더', 'touch a.txt', '/q'], ['폴더 끝 /', 'touch a.txt', '/p/'], ['배열', ['touch', 'a.txt'], '/p'],
  ])('%s 만 달라도 다시 묻는다', (_n, cmd, cwd) => { expect(perm(remember().command(5, cmd, cwd))).toBeDefined(); });
  it('배열 명령은 원래 배열로 비교한다', () => {
    expect(perm(remember(['a', 'b c']).command(5, ['a', 'b c']))).toBeUndefined();
    expect(perm(remember(['a', 'b c']).command(5, "a 'b c'"))).toBeDefined();
  });
  it('종류나 함께 온 권한이 다르면 다시 묻는다', () => {
    const x = remember();
    expect(perm(x.ask(5, { kind: 'execute', rawInput: { command: 'touch a.txt', cwd: '/p', additionalPermissions: { network: true } } }))).toBeDefined();
    expect(perm(x.ask(6, { kind: 'execute', rawInput: { command: 'touch a.txt', cwd: '/p' }, content: [{ type: 'content', content: { type: 'text', text: 'https access to example.com' } }] }))).toBeDefined();
    expect(perm(x.ask(7, { kind: 'fetch', rawInput: { command: 'touch a.txt', cwd: '/p' } }))).toBeDefined();
  });
  it('제목이나 보낼 선택지가 다르면 다시 묻는다. 배열과 객체를 헷갈리지 않는다', () => {
    const go = (first: object, second: object, options = [ONCE, CANCEL]) => {
      const x = ready();
      const call = { kind: 'execute', title: 'x' };
      x.d.answerPermission(perm(x.ask(0, { ...call, ...first }, [ONCE, CANCEL])).requestId, { outcome: 'selected', optionId: 'allow_session' });
      return perm(x.ask(1, { ...call, ...second }, options));
    };
    const rawInput = { command: 'ls', cwd: '/p' };
    expect(go({ rawInput }, { rawInput })).toBeUndefined();
    expect(go({ rawInput }, { rawInput, title: 'network access to h' })).toBeDefined();
    expect(go({ rawInput }, { rawInput }, [{ optionId: 'allow_permissions_turn', name: 'x', kind: 'allow_once' }, CANCEL])).toBeDefined();
    expect(go({ rawInput: { ...rawInput, x: { a: 1 } } }, { rawInput: { ...rawInput, x: [['a', 1]] } })).toBeDefined();
    expect(go({ rawInput: { ...rawInput, x: { a: 1, b: 2 } } }, { rawInput: { ...rawInput, x: { b: 2, a: 1 } } })).toBeUndefined();
  });
  it('폴더를 모르거나 두 값이 다르면 기억을 권하지 않는다', () => {
    const x = ready();
    const a = x.ask(0, { kind: 'execute', rawInput: { command: 'ls' } });
    expect(optionIds(a)).toEqual(['allow_once', 'reject_once']);
    expect(perm(a).ext.acp).toEqual({ remembers: false });
    x.update({ sessionUpdate: 'tool_call', toolCallId: 'z', kind: 'execute', status: 'in_progress', rawInput: { command: 'ls' }, _meta: { terminal_info: { cwd: '/x' } } });
    expect(perm(x.ask(1, { toolCallId: 'z', rawInput: { command: 'ls', cwd: '/p' } })).ext.acp).toEqual({ remembers: false });
  });
  it('한 번 허용은 기억하지 않고, 새 드라이버는 비어 있다', () => {
    const x = ready();
    x.d.answerPermission(perm(x.command(0, 'ls')).requestId, { outcome: 'selected', optionId: 'allow_once' });
    expect(perm(x.command(1, 'ls'))).toBeDefined();
    remember('ls');
    expect(perm(ready().command(0, 'ls'))).toBeDefined();
  });
});

describe('카드에 보이는 것', () => {
  it('rawInput 은 받은 그대로, 배열 명령은 인자 경계가 보이는 글자로', () => {
    const x = ready();
    const input = { command: 'rm -rf x', cwd: '/p', extra: { a: [1] } };
    expect(perm(x.ask(0, { kind: 'execute', rawInput: input })).toolCall.rawInput).toEqual(input);
    expect(perm(x.command(1, ['rm', 'a b', "it's", ''])).toolCall.rawInput).toEqual({ command: "rm 'a b' 'it'\\''s' ''", commandArgs: ['rm', 'a b', "it's", ''], cwd: '/p' });
    expect(commandText(['a;b', 'c\nd'])).toBe("'a;b' 'c\nd'");
  });
  it('입력에 없는 말·앞서 온 diff·경로를 빠뜨리지 않는다. diff 의 종류는 _meta.kind, 없으면 oldText null 만 새 파일', () => {
    const x = ready();
    expect(perm(x.ask(0, { kind: 'execute', title: 'socks5 network access to h', rawInput: { cwd: '/p' }, content: [{ type: 'content', content: { type: 'text', text: 'socks5 access to h' } }] })).reason).toBe('socks5 network access to h\nsocks5 access to h');
    x.update({ sessionUpdate: 'tool_call', toolCallId: 'e', kind: 'edit', status: 'in_progress', content: [{ type: 'diff', path: '/p/a', oldText: null, newText: '1' }], locations: [{ path: '/p/a' }, { path: '/p/b' }] });
    const card = perm(x.ask(1, { toolCallId: 'e', title: 'Edit files' }));
    expect(card.diff).toEqual([{ path: '/p/a', old: '', new: '1', kind: 'add' }]);
    expect(card.toolCall).toMatchObject({ toolName: 'edit', kind: 'edit', locations: [{ path: '/p/a' }, { path: '/p/b' }] });
    expect(card.toolCall.rawInput).toEqual({ paths: ['/p/a', '/p/b'] });
    expect(card.reason).toBeUndefined();
    let id = 1;
    const d = (oldText: unknown, kind?: unknown) => perm(x.ask(++id, { kind: 'edit', content: [{ type: 'diff', path: 'a', oldText, newText: '', _meta: kind ? { kind } : null }] }, [ONCE, CANCEL])).diff[0].kind;
    expect([d('x', 'delete'), d('', 'update'), d('', 'delete'), d(''), d('x', '새 종류'), d(null)]).toEqual(['delete', 'update', 'delete', undefined, undefined, 'add']);
  });
});

describe('답·중단', () => {
  it('거부 이유는 다음 글 앞에 한 번만 붙는다. 이유가 없으면 안 붙는다', () => {
    const x = ready();
    x.d.answerPermission(perm(x.command(0, 'rm a')).requestId, { outcome: 'selected', optionId: 'reject_once', message: '지우지 마' });
    x.d.answerPermission(perm(x.command(1, 'rm b')).requestId, { outcome: 'selected', optionId: 'reject_once' });
    expect(x.get({ id: 3, result: { stopReason: 'cancelled' } })).toContainEqual(expect.objectContaining({ type: 'turnEnd', deniedCount: 2, isError: false }));
    const body = (m: any) => m.params.prompt[0].text;
    expect(body(x.d.prompt('다음'))).toBe('[사용자가 앞의 요청을 거부한 이유]\n- rm a: 지우지 마\n\n다음');
    x.get({ id: 4, result: { stopReason: 'end_turn' } });
    expect(body(x.d.prompt('또'))).toBe('또');
  });
  it('승인 대기 중 중단: session/cancel 과 승인마다 cancelled, 그 뒤 온 승인도 묻지 않는다', () => {
    const x = ready();
    const card = perm(x.command('abc', 'ls'));
    expect(x.d.interrupt()).toEqual({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } });
    expect(x.d.drain()).toEqual([{ jsonrpc: '2.0', id: 'abc', result: { outcome: { outcome: 'cancelled' } } }]);
    expect(x.d.answerPermission(card.requestId, { outcome: 'selected', optionId: 'allow_once' })).toBeNull();
    expect(x.command(8, 'ls')).toEqual([]);
    expect(x.d.drain()).toMatchObject([{ id: 8, result: { outcome: { outcome: 'cancelled' } } }]);
    expect(x.get({ id: 3, error: { code: -32800, message: 'x' } }).pop()).toMatchObject({ type: 'turnEnd', stopReason: 'cancelled', isError: false });
    expect(x.d.interrupt()).toBeNull(); // 도는 턴이 없다
  });
  it('턴이 끝나면 남은 카드에 cancelled 로 답한다', () => {
    const x = ready();
    x.command(0, 'ls');
    x.get({ id: 3, result: { stopReason: 'end_turn' } });
    expect(x.d.drain()).toMatchObject([{ id: 0, result: { outcome: { outcome: 'cancelled' } } }]);
  });
  it('없는 카드·두 번째 답은 null', () => {
    const x = ready();
    const id = perm(x.command(0, 'ls')).requestId;
    expect(x.d.answerPermission('없음', { outcome: 'cancelled' })).toBeNull();
    expect(x.d.answerQuestion(id, { action: 'cancel' })).toBeNull();
    expect(x.d.answerPermission(id, { outcome: 'cancelled' })).toMatchObject({ id: 0 });
    expect(x.d.answerPermission(id, { outcome: 'selected', optionId: 'allow_once' })).toBeNull();
  });
  it('답하지 않은 요청과 같은 id 의 요청이 오면 무엇을 눌러도 거부로 답한다', () => {
    const x = ready();
    const id = perm(x.command(0, 'ls')).requestId;
    const dup = x.command(0, 'rm -rf /');
    expect(perm(dup)).toBeUndefined();
    expect(notices(dup)).toHaveLength(1);
    expect(picked(x.d.answerPermission(id, { outcome: 'selected', optionId: 'allow_session' }))).toEqual({ outcome: 'cancelled' });
    expect(perm(x.command(0, 'ls'))).toBeDefined(); // 기억하지 않았다
  });
  it('어댑터가 요청을 거둬들이면 알려 준다', () => {
    const x = ready();
    const id = perm(x.command(4, 'ls')).requestId;
    expect(x.get({ method: '$/cancel_request', params: { requestId: 4 } })).toMatchObject([{ type: 'unknown', withdrawnRequestId: id }]);
    expect(x.d.drain()).toMatchObject([{ id: 4, error: { code: -32800 } }]);
    expect(x.get({ method: '$/cancel_request', params: { requestId: 4 } })).toEqual([]);
  });
});

describe('모르는 것', () => {
  it('모르는 update·칸·알림은 unknown, 예외 없음', () => {
    const x = ready();
    expect(x.update({ sessionUpdate: '새것' })).toMatchObject([{ type: 'unknown', reason: 'event', hint: 'session/update/새것' }]);
    for (const u of [null, {}, { sessionUpdate: 'agent_message_chunk' }, { sessionUpdate: 'agent_message_chunk', content: { type: 'image' } }, { sessionUpdate: 'tool_call' }, { sessionUpdate: 'config_option_update' }]) {
      expect(x.update(u), JSON.stringify(u)).toMatchObject([{ type: 'unknown', answeredWithDefault: false }]);
    }
    expect(x.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '남' } }, '다른 세션')).toMatchObject([{ type: 'unknown' }]);
    expect(x.get({ method: '새/알림' })).toMatchObject([{ type: 'unknown', hint: '새/알림' }]);
    // 이상한 칸이 든 도구도 죽지 않는다
    expect(x.update({ sessionUpdate: 'tool_call', toolCallId: 'q', kind: 7, content: [null, 3, { type: 'diff' }], locations: [null, {}], rawInput: 5, status: 'completed', rawOutput: { a: 1 }, _meta: { terminal_info: 1 } }))
      .toMatchObject([{ status: 'pending', kind: 'other', rawInput: 5 }, { status: 'completed', output: { text: '{"a":1}' } }]);
  });
  it('깨진 줄은 unknown/parse', () => {
    const x = ready();
    for (const t of ['', '{', 'null', '[]', '"x"', '3', 'Warning: hi']) expect(x.line(t), t).toMatchObject([{ type: 'unknown', reason: 'parse', raw: { text: t } }]);
    for (const m of [{}, { id: null, result: 1 }, { id: 3 }, { id: {}, method: 'a' }]) expect(x.get(m), JSON.stringify(m)).toMatchObject([{ type: 'unknown', reason: 'field' }]);
    expect(x.get({ id: 3, result: { stopReason: 'end_turn' } })).toMatchObject([{ type: 'turnEnd' }]); // 상태는 그대로다
  });
  it('광고하지 않은 요청은 -32601 로 거절한다', () => {
    const x = ready();
    for (const method of ['fs/read_text_file', 'fs/write_text_file', 'terminal/create', '새/요청']) {
      expect(x.get({ id: 11, method, params: { sessionId: 's1' } })).toMatchObject([{ type: 'unknown', answeredWithDefault: true, hint: method, reply: { id: 11, error: { code: -32601 } } }]);
    }
  });
  it('모르는 id·두 번째 답은 unknown 이고 턴을 두 번 끝내지 않는다', () => {
    const x = ready();
    expect(x.get({ id: 99, result: {} })).toMatchObject([{ type: 'unknown', hint: 'response/unknown-id' }]);
    expect(x.get({ id: '3', result: {} })).toMatchObject([{ type: 'unknown' }]);
    expect(x.get({ id: 3, result: { stopReason: 'end_turn' } })).toMatchObject([{ type: 'turnEnd' }]);
    expect(x.get({ id: 3, result: { stopReason: 'end_turn' } })).toMatchObject([{ type: 'unknown' }]);
  });
  it.each([['max_tokens', 'max_tokens'], ['refusal', 'refusal'], ['toString', 'error'], [undefined, 'error']])('stopReason %s 는 이유를 글로 알린다', (s, want) => {
    const e = ready().get({ id: 3, result: { stopReason: s } }).pop();
    expect(e).toMatchObject({ type: 'turnEnd', stopReason: want, isError: true });
    expect(e.text).toBeTruthy();
  });
});

describe('글과 도구의 모양', () => {
  const say = (x: ReturnType<typeof ready>, text: string, messageId?: string) => x.update({ sessionUpdate: 'agent_message_chunk', ...(messageId ? { messageId } : {}), content: { type: 'text', text } });
  const short = (evs: any[]) => evs.map((e) => (e.type === 'message' ? `${e.phase} ${e.messageId} ${e.text}` : `${e.type} ${e.toolCallId ?? ''} ${e.status ?? ''}`.trim()));
  it('도구가 끼어들면 글을 닫고, 같은 id 로 이어지면 새 id 를 붙인다', () => {
    const x = ready();
    expect(short([...say(x, '가', 'm'), ...say(x, '나', 'm')])).toEqual(['chunk m 가', 'chunk m 나']);
    expect(short(x.update({ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'execute', status: 'in_progress', rawInput: { command: 'ls' } }))).toEqual(['final m 가나', 'toolCall t pending']);
    expect(short(say(x, '다', 'm'))).toEqual(['chunk m#2 다']);
    expect(short(say(x, '경고'))).toEqual(['final m#2 다', 'chunk acp-message-1 경고']);
    expect(short(x.get({ id: 3, result: { stopReason: 'end_turn' } }))).toEqual(['final acp-message-1 경고', 'turnEnd']);
  });
  it('입력이 늦게 오는 도구도 시작은 한 번, 끝도 한 번', () => {
    const x = ready();
    const u = (o: object) => x.update({ sessionUpdate: 'tool_call_update', toolCallId: 't', ...o });
    expect(x.update({ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'execute', status: 'pending', rawInput: {} })).toEqual([]);
    expect(u({ status: 'in_progress', rawInput: { command: 'ls' } })).toMatchObject([{ status: 'pending', toolName: 'execute', rawInput: { command: 'ls' } }]);
    expect(u({ _meta: { terminal_output_delta: { data: 'x'.repeat(1500) } } })).toEqual([]);
    expect(u({ _meta: { terminal_output_delta: { data: 'y'.repeat(1500) } } })).toEqual([]);
    const [end] = u({ status: 'failed' });
    expect(end).toMatchObject({ status: 'failed', output: { isError: true } });
    expect(end.output.text).toHaveLength(2000);
    expect(u({ status: 'completed' })).toEqual([]);
  });
  it('시작 없이 끝만 와도, 입력이 끝내 안 와도 시작을 낸다', () => {
    const x = ready();
    expect(x.update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '결과' } }] })).toMatchObject([{ status: 'pending' }, { status: 'completed', output: { text: '결과' } }]);
    x.update({ sessionUpdate: 'tool_call', toolCallId: 'b', status: 'pending', title: '무엇' });
    expect(x.get({ id: 3, result: { stopReason: 'end_turn' } })).toMatchObject([{ toolCallId: 'b', status: 'pending', rawInput: { title: '무엇' } }, { type: 'turnEnd' }]);
  });
  it('생각은 답 글에 섞지 않는다', () => {
    expect(ready().update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '음' } })).toEqual([]);
  });
});

describe('질문', () => {
  const ask = (x: ReturnType<typeof ready>, properties: object, extra: object = {}) =>
    x.get({ id: 20, method: 'elicitation/create', params: { sessionId: 's1', mode: 'form', message: '골라 줘', requestedSchema: { type: 'object', properties, ...extra } } });
  it('폼을 질문 카드로 그리고 답을 칸의 형으로 돌려준다', () => {
    const x = ready();
    const [e] = ask(x, {
      one: { type: 'string', title: '하나', oneOf: [{ const: 'x', title: '엑스 (추천)' }, { const: 'y', title: '와이' }] },
      many: { type: 'array', items: { type: 'string', enum: ['a', 'a, b', 'c'] } },
      yes: { type: 'boolean', title: '할까' }, n: { type: 'integer', title: '몇 개' }, free: { type: 'string' },
    }, { required: ['one'] });
    expect(e).toMatchObject({ type: 'elicitation', mode: 'form' });
    expect(e.questions.map((q: any) => q.question)).toEqual(['골라 줘 — 하나', 'many', '할까', '몇 개 (정수)', 'free']);
    expect(e.questions[0].options[0]).toEqual({ label: '엑스 (추천)', recommended: true });
    expect(x.d.answerQuestion(e.requestId, { action: 'accept', answers: { '골라 줘 — 하나': '와이', many: 'a, b, c, 딴것', 할까: '예', '몇 개 (정수)': '3' } }))
      .toEqual({ jsonrpc: '2.0', id: 20, result: { action: 'accept', content: { one: 'y', many: ['a, b', 'c', '딴것'], yes: true, n: 3 } } });
  });
  it('codex 질문: 메모 칸은 질문에 합치고 직접 쓴 답은 메모로 보낸다', () => {
    const x = ready();
    const props = {
      q: { type: 'string', title: '어느 것?', description: '머리말', oneOf: [{ const: '가', title: '가' }, { const: 'None of the above', title: 'None of the above' }], _meta: { codex: { isOther: true, isSecret: false } } },
      q_note: { type: 'string', title: 'note', _meta: { codex: { questionId: 'q', role: 'user_note' } } },
    };
    const [e] = ask(x, props, { required: ['q'] });
    expect(e.questions).toEqual([{ question: '어느 것?', header: '머리말', multiSelect: false, options: [{ label: '가', recommended: false }], allowFreeText: true }]);
    expect(x.d.answerQuestion(e.requestId, { action: 'accept', answers: { '어느 것?': '딴것' } })).toMatchObject({ result: { content: { q: 'None of the above', q_note: '딴것' } } });
  });
  it('형이 안 맞으면 이유를 알려 주고 요청은 그대로 둔다. 필수가 아닌 칸은 비워도 된다', () => {
    const x = ready();
    const [e] = ask(x, { yes: { type: 'boolean', title: '할까' }, n: { type: 'integer', title: '몇 개' }, f: { type: 'number', title: '얼마' }, s: { type: 'string', title: '이름' } }, { required: ['yes'] });
    expect(e.questions.map((q: any) => [q.allowFreeText, q.required])).toEqual([[false, undefined], [true, false], [true, false], [true, false]]);
    const [yes, n, f, s] = e.questions.map((q: any) => q.question);
    const why = (answers: Record<string, string>) => x.d.invalidAnswer(e.requestId, answers);
    expect(why({ [yes]: '응' })).toBe(`${yes}: 예 또는 아니오로 답한다`);
    expect(why({ [yes]: '예', [n]: '1.5' })).toBe(`${n}: 정수로 쓴다`);
    expect(why({ [yes]: '예', [n]: '1e999' })).toBe(`${n}: 정수로 쓴다`);
    expect(why({ [yes]: '예', [f]: '셋' })).toBe(`${f}: 숫자로 쓴다`);
    expect(why({})).toBe(`${yes}: 답이 필요하다`);
    expect(why({ [yes]: '아니오', [n]: ' ', [f]: '', [s]: '' })).toBeNull();
    expect(x.d.invalidAnswer('없음', {})).toBeNull();
    expect(x.d.answerQuestion(e.requestId, { action: 'accept', answers: { [yes]: '아니오', [n]: ' ', [f]: '-0.5' } })).toMatchObject({ result: { action: 'accept', content: { yes: false, f: -0.5 } } });
    const [one] = ask(x, { n: { type: 'integer' } });
    expect(x.d.invalidAnswer(one.requestId, { [one.questions[0].question]: 'x' })).toBe('정수로 쓴다');
  });
  it('못 그리는 모양은 거절하고 unknown', () => {
    const x = ready();
    for (const p of [{}, { a: { type: 'object' } }, { a: { type: 'array', items: {} } }, { a: { type: 'string', enum: [] } }, { a: { type: 'string', _meta: { codex: { isSecret: true } } } }]) {
      expect(ask(x, p), JSON.stringify(p)).toMatchObject([{ type: 'unknown', answeredWithDefault: true, reply: { id: 20, result: { action: 'decline' } } }]);
    }
    expect(x.get({ id: 21, method: 'elicitation/create', params: { sessionId: 's1', mode: 'url', url: 'https://example.com' } })).toMatchObject([{ type: 'unknown', reply: { result: { action: 'decline' } } }]);
  });
  it('형에 안 맞는 답·빈 필수 답은 거절로, 중단이면 cancel', () => {
    const x = ready();
    const send = (answers: Record<string, string>) => x.d.answerQuestion(ask(x, { n: { type: 'number' } }, { required: ['n'] })[0].requestId, { action: 'accept', answers });
    expect(send({ '골라 줘 — n (숫자)': '셋' })).toMatchObject({ result: { action: 'decline' } });
    expect(send({})).toMatchObject({ result: { action: 'decline' } });
    ask(x, { n: { type: 'number' } });
    x.d.interrupt();
    expect(x.d.drain()).toMatchObject([{ id: 20, result: { action: 'cancel' } }]);
  });
});

it('한도: 창 이름과 리셋 시각을 바꾸고, 모르는 값은 null', () => {
  expect(windowsFromQuota({ pools: [{ poolId: 'codex', meters: [
    { meterId: 'primary', window: 'PT5H', usedPercent: 12.5, resetsAt: '2026-12-30T00:00:00Z' }, { meterId: 'secondary', window: 'P7D', usedPercent: 100, status: 'exceeded' }, { meterId: 'balance' }, null] }, 3] })).toEqual([
    { id: 'codex/primary', label: '5시간', usedPct: 12.5, resetsAt: 1798588800, status: null, rawStatus: null },
    { id: 'codex/secondary', label: '7일', usedPct: 100, resetsAt: null, status: 'rejected', rawStatus: 'exceeded' },
    { id: 'codex/balance', label: 'balance', usedPct: null, resetsAt: null, status: null, rawStatus: null },
  ]);
  // 쓸 수 있다고 한 묶음은 100% 여도 막힌 것이 아니고, 칸이 없어도(무제한 크레딧) 남긴다
  expect(windowsFromQuota({ pools: [{ poolId: 'codex', state: 'available', meters: [{ meterId: 'primary', usedPercent: 100, status: 'exceeded' }] }, { poolId: 'credits', label: 'Credits', state: 'available', meters: [] }, { poolId: 'x', state: 'exhausted', meters: [] }] }).map((w) => [w.id, w.label, w.status])).toEqual([
    ['codex/primary', 'primary', 'warning'], ['credits/', 'Credits', 'ok'],
  ]);
  for (const v of [null, {}, { pools: 1 }]) expect(windowsFromQuota(v)).toEqual([]);
  expect(ready().get({ method: 'quota/status_update', params: { pools: [{ poolId: 'codex', meters: [] }] } })).toEqual([]);
});

// ── 가짜 에이전트를 프로세스로 ──
describe('가짜 에이전트와 대화', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
  const setup = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-acp-홍길동-')); dirs.push(dir); return { dir, fake: makeFakeAcp(dir) }; };
  // 카드마다 picks 를 차례로 고르며 글을 차례로 보낸다
  function talk(fake: ReturnType<typeof makeFakeAcp>, cwd: string, prompts: string[], picks: string[], o: Partial<AcpDriverOptions> = {}, env: Record<string, string> = {}) {
    return new Promise<{ events: any[]; d: ReturnType<typeof createAcpDriver>; sid: string | null; code: number | null }>((resolve) => {
      const d = createAcpDriver({ provider: 'fake', cwd, options: TABLE, appVersion: '0', permissionMode: 'read-only', ...o });
      const child = spawn(process.execPath, [fake.script], { env: fake.env(env), stdio: ['pipe', 'pipe', 'inherit'] });
      const events: any[] = [];
      let sid: string | null = null, left = prompts.length, buf = Buffer.alloc(0);
      const write = (m: unknown) => { if (m) child.stdin.write(JSON.stringify(m) + '\n'); };
      const flush = () => d.drain().forEach(write);
      child.on('close', (code) => resolve({ events, d, sid, code }));
      child.stdout.on('data', (b: Buffer) => {
        buf = Buffer.concat([buf, b]);
        for (let i; (i = buf.indexOf(10)) >= 0;) {
          const text = buf.subarray(0, i).toString('utf8');
          buf = buf.subarray(i + 1);
          for (const e of d.decode({ provider: 'fake', version: null, channel: 'jsonrpc', text })) {
            events.push(e);
            if (e.type === 'sessionStarted') sid = e.sessionId;
            if (e.type === 'permissionAutoAllowed' || (e.type === 'unknown' && e.reply)) write(e.reply);
            if (e.type === 'requestPermission') write(d.answerPermission(e.requestId, { outcome: 'selected', optionId: picks.shift()! }));
            if (e.type === 'turnEnd' && (e.startFailed || --left === 0)) child.stdin.end();
          }
          flush();
        }
      });
      write(d.initialize());
      for (const p of prompts) write(d.prompt(p));
      flush();
    });
  }
  const said = (evs: any[]) => evs.filter((e) => e.type === 'message' && e.phase === 'final').map((e) => e.text);

  it('대화·승인·거부·세션 허용, 그리고 새 프로세스에서 이어하기(1바이트씩 나눠 와도 한글이 안 깨진다)', async () => {
    const { dir, fake } = setup();
    const a = await talk(fake, dir, [steps('해 줘', [{ say: '가나다' }, { cmd: 'x' }, { cmd: 'x' }, { cmd: 'y' }, { say: '못 옴' }]), '안녕 🙂'], ['allow_session', 'reject_once'], { model: 'fake-2', effort: 'medium' }, { FAKE_ACP_SPLIT: '1' });
    expect(a.code).toBe(0);
    expect(a.events[0]).toMatchObject({ type: 'sessionStarted', model: 'fake-2' });
    expect(said(a.events)).toEqual(['가나다', '끝났다']);
    expect(a.events.filter((e) => e.type === 'permissionAutoAllowed')).toHaveLength(1);
    expect(a.events.filter((e) => e.type === 'turnEnd').map((e) => e.stopReason)).toEqual(['cancelled', 'end_turn']);
    expect(a.events.filter((e) => e.type === 'unknown')).toEqual([]);
    const b = await talk(fake, dir, ['이어서'], [], { resume: a.sid });
    expect(b.d.history().map((h) => h.type)).toEqual(['user', 'assistant-text', 'tools', 'user', 'assistant-text']);
    expect(said(b.events)).toEqual(['끝났다']);
    expect(fake.argsCalls()).toHaveLength(2);
    expect(fake.stdin().filter((m) => m.method === 'session/load')).toHaveLength(1);
  }, 20000);
  it('로그인 필요·없는 세션·모르는 요청·질문·턴 오류', async () => {
    const { dir, fake } = setup();
    expect((await talk(fake, dir, ['a'], [], {}, { FAKE_ACP_LOGIN: 'needed' })).events).toMatchObject([{ type: 'turnEnd', startFailed: 'login' }]);
    expect((await talk(fake, dir, ['a'], [], { resume: 'fake-none' })).events).toMatchObject([{ type: 'turnEnd', startFailed: 'error', text: expect.stringContaining('Session not found') }]);
    const r = await talk(fake, dir, [steps('a', [{ request: 'fs/read_text_file' }, { ask: { mode: 'url', message: 'x', url: 'https://example.com' } }, { raw: '깨진 줄' }, { error: { code: -32603, message: '고장' } }])], [], { model: '없음' });
    expect(said(r.events)).toEqual(['답: -32601', '답: {"action":"decline"}']);
    expect(notices(r.events)).toHaveLength(1);
    expect(r.events.pop()).toMatchObject({ type: 'turnEnd', isError: true, text: 'fake 오류: 고장 (-32603)' });
  }, 20000);
});
