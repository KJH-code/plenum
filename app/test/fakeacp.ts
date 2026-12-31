// 가짜 ACP 에이전트. makeFakeAcp(dir) 이 node 로 바로 실행되는 스크립트(fake-acp.js)를 만든다: `node <script>` 를 어댑터 대신 띄운다.
// 줄 단위 JSON-RPC 로 진짜 codex-acp 2.18.0 과 같은 모양을 낸다(test/fixtures/providers/codex/2.18.0).
// 세션은 FAKE_ACP_STATE 폴더에 <세션 id>.json 으로 남아 새 프로세스에서도 session/list·session/load 가 된다.
//
// 보내는 글로 할 일을 정한다. 글 안의 "@[...]" 가 JSON 단계 목록이다(없으면 "끝났다" 한마디):
//   {say:"글"}                 글(한 글자씩 조각)
//   {cmd:"명령", cwd?}         명령 승인 요청(allow_once·accept_execpolicy_amendment·cancel) → 허용이면 실행한 척하고, 거부면 턴이 cancelled 로 끝난다
//   {edit:[{path,old,new,kind?,from?,big?}]}  파일 변경 승인 요청(allow_once·allow_for_session·cancel). 승인 방식이 agent·workspace-write·agent-full-access 면 안 묻는다(진짜와 같다)
//      apply:true 를 함께 주면 허용된 변경을 디스크에 진짜로 한다(없으면 말뿐이다)
//      kind 가 없으면 old 가 있을 때 update, 없으면 add. from = 옮기기 전 경로. big = 1MB 가 넘어 내용 없이 경로만 온다
//   {mode:"이름"}              승인 방식을 스스로 바꾼다(config_option_update)
//   {options:[...], cmd}       승인 선택지를 바꾼다
//   {ask:{...}}                elicitation/create 를 그 params 로 보내고 답을 글로 적는다
//   {request:"메서드"}         모르는 요청을 보내고 오류 코드를 글로 적는다
//   {update:{...}} {raw:"줄"}  update 나 줄을 그대로 낸다
//   {wait:ms} {hang:true}      기다린다 / 중단될 때까지 기다린다
//   {touch:"경로"} {until:"경로"}  빈 파일을 만든다 / 그 파일이 생길 때까지 기다린다(두 워커가 겹쳐 도는지 볼 때)
//   {atExit:{path,text}}       프로세스가 끝나는 순간에 파일을 쓴다(끝나기 전에 거두면 놓친다)
//   {write:{path,text}}        묻지 않고 파일을 쓴다(샌드박스 안에서 도는 명령처럼)
//   {cmd, bg:"경로"}         허용되면 뒤에서 도는 명령: 턴은 끝나고, 그 파일이 생기면 명령이 끝났다고 알린다(진짜 codex 와 같다)
//   {cmd, withdraw:true}       승인 요청을 보냈다가 바로 거둬들인다($/cancel_request)
//   {error:{code,message}}     턴을 오류로 끝낸다 · {exit:n} 프로세스를 끝낸다
// 한 세션은 한 프로세스만 연다: 다른 살아 있는 프로세스가 연 세션의 session/load 는 thread_active_writer 로 거절한다(진짜 codex 와 같다). session/close 로는 안 놓고 프로세스가 끝나야 놓는다.
// 환경 변수: FAKE_ACP_LOG(받은 줄 기록), FAKE_ACP_ARGS({args,cwd,pid,env} 한 줄), FAKE_ACP_NO_MCP=1(도구 서버를 http 로 못 붙이는 어댑터), FAKE_ACP_LOGIN=needed(session/new·load 가 -32000),
//   FAKE_ACP_STUCK=<메서드>(그 요청에 답하지 않음), FAKE_ACP_EXIT=<메서드>(그 요청을 받으면 종료 1), FAKE_ACP_SPLIT=1(출력을 1바이트씩 나눠 씀),
//   FAKE_ACP_MCP_TAKEN=1(사용자의 설정에 같은 이름의 도구 서버가 있다: 우리 것을 건너뛰고 알린다),
//   FAKE_ACP_QUOTA=<JSON>(quota/status 의 pools. 턴이 시작될 때 quota/status_update 로도 보낸다),
//   FAKE_ACP_LINGER=<ms>(stdin 이 닫힌 뒤 이만큼 있다가 끝난다. 진짜는 약 2초),
//   FAKE_ACP_REJECT_CONFIG=1(session/set_config_option 거절), FAKE_ACP_REJECT_MODE=1(session/set_mode 거절. 정하기 전의 승인 방식은 agent), FAKE_ACP_STEPS=<JSON>(글에 @[...] 가 없을 때 할 일. 화면을 찍을 때 글을 깨끗하게)
import fs from 'node:fs';
import path from 'node:path';

const SCRIPT = String.raw`'use strict';
const fs = require('fs');
const path = require('path');
const env = process.env;
const STATE = env.FAKE_ACP_STATE;
if (env.FAKE_ACP_ARGS) fs.appendFileSync(env.FAKE_ACP_ARGS, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), pid: process.pid, env: Object.fromEntries(Object.entries(env).filter(([k, v]) => k === 'CODEX_CONFIG' || v.includes('RUNKEY'))) }) + '\n');

// ── 줄 쓰기 ──
let writing = Promise.resolve();
function line(s) {
  const b = Buffer.from(s + '\n', 'utf8');
  if (env.FAKE_ACP_SPLIT !== '1') { process.stdout.write(b); return; }
  writing = writing.then(async () => { for (const x of b) { process.stdout.write(Buffer.from([x])); await new Promise((r) => setImmediate(r)); } });
}
const send = (o) => line(JSON.stringify({ jsonrpc: '2.0', ...o }));
let requestN = 0;
const waits = new Map();
const request = (method, params, withdraw) => new Promise((r) => { const id = requestN++; waits.set(id, r); send({ id, method, params }); if (withdraw) send({ method: '$/cancel_request', params: { requestId: id } }); });

// ── 세션 ──
const fileOf = (sid) => path.join(STATE, sid + '.json');
const saved = (sid) => (/^[A-Za-z0-9-]+$/.test(sid) && fs.existsSync(fileOf(sid)) ? JSON.parse(fs.readFileSync(fileOf(sid), 'utf8')) : null);
const save = (s) => fs.writeFileSync(fileOf(s.sessionId), JSON.stringify(s));
const lockOf = (sid) => path.join(STATE, sid + '.lock');
const holder = (sid) => { try { const p = Number(fs.readFileSync(lockOf(sid), 'utf8')); process.kill(p, 0); return p; } catch { return null; } };
const POOLS = env.FAKE_ACP_QUOTA ? JSON.parse(env.FAKE_ACP_QUOTA) : null;
const live = new Map();       // sid → { model, effort, cancel, log }
const MODELS = { 'fake-1': ['low', 'high'], 'fake-2': ['low', 'medium'] };
const MODE_IDS = ['read-only', 'workspace-write', 'agent', 'agent-full-access'];
const configOf = (s) => [
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: s.mode, options: MODE_IDS.map((m) => ({ value: m, name: m })) },
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: s.model, options: Object.keys(MODELS).map((m) => ({ value: m, name: 'Fake ' + m.slice(5), description: null })) },
  { id: 'reasoning_effort', name: 'Reasoning effort', category: 'thought_level', type: 'select', currentValue: s.effort, options: MODELS[s.model].map((e) => ({ value: e, name: e })) },
];
const opened = (s) => ({
  models: { currentModelId: s.model + '[' + s.effort + ']', availableModels: Object.keys(MODELS).flatMap((m) => MODELS[m].map((e) => ({ modelId: m + '[' + e + ']', name: m }))) },
  modes: { currentModeId: s.mode, availableModes: MODE_IDS.map((id) => ({ id, name: id })) }, configOptions: configOf(s),
});
const update = (sid, u) => send({ method: 'session/update', params: { sessionId: sid, update: u } });

const setMode = (s, mode) => { if (s.mode === mode) return; s.mode = mode; update(s.sessionId, { sessionUpdate: 'config_option_update', configOptions: configOf(s) }); };

const COMMAND_OPTIONS = [
  { optionId: 'allow_once', name: 'Yes, proceed', kind: 'allow_once' },
  { optionId: 'accept_execpolicy_amendment', name: "Yes, and don't ask again for commands that start with this", kind: 'allow_always' },
  { optionId: 'cancel', name: 'No, and tell Codex what to do differently', kind: 'reject_once' },
];
const FILE_OPTIONS = [COMMAND_OPTIONS[0], { optionId: 'allow_for_session', name: "Yes, and don't ask again for these files", kind: 'allow_always' }, COMMAND_OPTIONS[2]];

let callN = 0;
async function runTurn(s, text) {
  const cancelled = new Promise((r) => { s.cancel = () => { s.stopped = true; r('cancelled'); }; });
  s.stopped = false;
  const record = (u) => { s.log.push(u); update(s.sessionId, u); };
  const say = (t) => {
    const messageId = 'm-' + process.pid + '-' + (++callN);
    for (const ch of t) update(s.sessionId, { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: ch } });
    s.log.push({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: t } });
  };
  s.log.push({ sessionUpdate: 'user_message_chunk', messageId: 'u-' + process.pid + '-' + (++callN), content: { type: 'text', text } });
  const at = text.indexOf('@[');
  const steps = at < 0 ? (env.FAKE_ACP_STEPS ? JSON.parse(env.FAKE_ACP_STEPS) : [{ say: '끝났다' }]) : JSON.parse(text.slice(at + 1));
  const allowed = async (toolCall, options, withdraw) => {
    const r = await Promise.race([request('session/request_permission', { sessionId: s.sessionId, toolCall, options }, withdraw), cancelled]);
    const o = r === 'cancelled' || r.error ? null : r.result.outcome;
    return !!o && o.outcome === 'selected' && (options.find((x) => x.optionId === o.optionId) || { kind: 'reject_once' }).kind.startsWith('allow');
  };
  for (const st of steps) {
    if (s.stopped) return { stopReason: 'cancelled' };
    if (st.say) say(st.say);
    if (st.wait) await Promise.race([new Promise((r) => setTimeout(r, st.wait)), cancelled]);
    if (st.hang) await cancelled;
    if (st.touch) fs.writeFileSync(st.touch, '');
    if (st.atExit) process.on('exit', () => fs.writeFileSync(st.atExit.path, st.atExit.text));
    if (st.write) { fs.mkdirSync(path.dirname(path.resolve(st.write.path)), { recursive: true }); fs.writeFileSync(st.write.path, st.write.text); }
    while (st.until && !s.stopped && !fs.existsSync(st.until)) await new Promise((r) => setTimeout(r, 10));
    if (st.exit !== undefined) { await writing; process.exit(st.exit); }
    if (st.error) return { error: st.error };
    if (st.mode) setMode(s, st.mode);
    if (st.update) update(s.sessionId, st.update);
    if (st.raw) line(st.raw);
    if (st.request) { const r = await request(st.request, { sessionId: s.sessionId }); say('답: ' + (r.error ? r.error.code : 'ok')); }
    if (st.ask) { const r = await Promise.race([request('elicitation/create', { sessionId: s.sessionId, ...st.ask }), cancelled]); if (r !== 'cancelled') say('답: ' + JSON.stringify(r.result)); }
    if (st.cmd || st.edit) {
      const toolCallId = 'c-' + process.pid + '-' + (++callN);
      let call, start;
      if (st.cmd) {
        const rawInput = { command: st.cmd, cwd: st.cwd || s.cwd };
        call = { toolCallId, kind: 'execute', title: Array.isArray(st.cmd) ? st.cmd.join(' ') : st.cmd, status: 'pending', rawInput };
        start = { ...call, sessionUpdate: 'tool_call', status: 'in_progress', content: [{ type: 'terminal', terminalId: toolCallId }], _meta: { terminal_info: { cwd: rawInput.cwd, terminal_id: toolCallId } } };
      } else {
        const locations = [...new Set(st.edit.flatMap((e) => (e.from ? [e.from, e.path] : [e.path])))].map((p) => ({ path: p }));
        const kindOf = (e) => e.kind || (e.from || e.old ? 'update' : 'add');
        call = { toolCallId, kind: 'edit', title: 'Edit files', status: 'pending', locations };
        start = { ...call, sessionUpdate: 'tool_call', status: 'in_progress', content: st.edit.filter((e) => !e.big).map((e) => ({ type: 'diff', path: e.path, oldText: kindOf(e) === 'add' ? null : e.old || '', newText: e.new || '', _meta: { kind: kindOf(e) } })) };
      }
      record(start);
      const ok = (st.edit && s.mode !== 'read-only') || await allowed(call, st.options || (st.cmd ? COMMAND_OPTIONS : FILE_OPTIONS), st.withdraw);
      if (ok && st.edit && st.apply) for (const e of st.edit) {
        if (e.kind === 'delete') { fs.unlinkSync(e.path); continue; }
        if (e.from) fs.renameSync(e.from, e.path);
        if (e.old) fs.writeFileSync(e.path, fs.readFileSync(e.path, 'utf8').split(e.old).join(e.new || ''));
        else if (!e.from) fs.writeFileSync(e.path, e.new || '');
      }
      if (ok && st.bg) {
        const t = setInterval(() => { if (fs.existsSync(st.bg)) { clearInterval(t); record({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' }); } }, 10);
        t.unref();
        continue;
      }
      if (!ok && st.edit) return { stopReason: 'cancelled' };   // 진짜 codex-acp 는 거부한 파일 고치기에 끝났다는 말을 안 보낸다
      record({ sessionUpdate: 'tool_call_update', toolCallId, status: ok ? 'completed' : 'failed', ...(ok && st.cmd ? { _meta: { terminal_output_delta: { data: '실행: ' + st.cmd + '\n', terminal_id: toolCallId } } } : {}) });
      if (!ok) return { stopReason: 'cancelled' };
    }
  }
  return { stopReason: s.stopped ? 'cancelled' : 'end_turn' };
}

const AUTH = { code: -32000, message: 'Authentication required' };
function handle(m) {
  const p = m.params || {};
  const ok = (result) => send({ id: m.id, result });
  const no = (error) => send({ id: m.id, error });
  if (m.method === env.FAKE_ACP_STUCK) return;
  if (m.method === env.FAKE_ACP_EXIT) process.exit(1);
  const login = env.FAKE_ACP_LOGIN === 'needed';
  switch (m.method) {
    case 'initialize':
      return ok({ protocolVersion: 1, agentInfo: { name: 'fake-acp', title: 'Fake', version: '2.18.0' }, authMethods: [],
        agentCapabilities: { loadSession: true, ...(env.FAKE_ACP_NO_MCP === '1' ? {} : { mcpCapabilities: { acp: true, http: true, sse: false } }), auth: { status: {} }, quota: {}, sessionCapabilities: { resume: {}, list: {}, close: {} } } });
    case 'auth/status': return ok({ state: login ? 'unauthenticated' : 'not_required' });
    case 'quota/status': return login ? no(AUTH) : ok({ pools: POOLS || [{ poolId: 'codex', meters: [{ meterId: 'primary', window: 'PT5H', usedPercent: 12, status: 'ok' }] }] });
    case 'session/new': {
      if (login) return no(AUTH);
      const s = { sessionId: 'fake-' + process.pid + '-' + Date.now().toString(36) + '-' + live.size, cwd: p.cwd, title: null, model: 'fake-1', effort: 'low', mode: 'agent', log: [] };
      live.set(s.sessionId, s);
      fs.writeFileSync(lockOf(s.sessionId), String(process.pid));
      ok({ sessionId: s.sessionId, ...opened(s) });
      if (env.FAKE_ACP_MCP_TAKEN === '1') for (const x of p.mcpServers) update(s.sessionId, { sessionUpdate: 'tool_call', toolCallId: 'mcp_startup.' + x.name + '.1', kind: 'other', title: 'mcp__' + x.name + '__startup', status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: '[codex-acp] MCP server ' + x.name + ' was not started, because the Codex config already defines an MCP server with this name.' } }] });
      return;
    }
    case 'session/list': {
      if (login) return no(AUTH);
      const all = fs.readdirSync(STATE).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(STATE, f), 'utf8')));
      return ok({ sessions: all.filter((s) => !p.cwd || s.cwd === p.cwd).map((s) => ({ sessionId: s.sessionId, cwd: s.cwd, title: s.title, updatedAt: s.updatedAt })), nextCursor: null });
    }
    case 'session/load': case 'session/resume': {
      if (login) return no(AUTH);
      const s = saved(String(p.sessionId));
      if (!s) return no({ code: -32002, message: 'Session not found: ' + p.sessionId });
      const other = holder(s.sessionId);
      if (other && other !== process.pid) return no({ code: -32600, message: 'Invalid request: in use', data: { reason: 'thread_active_writer', threadId: s.sessionId } });
      s.mode = 'agent';
      live.set(s.sessionId, s);
      fs.writeFileSync(lockOf(s.sessionId), String(process.pid));
      if (m.method === 'session/load') for (const u of s.log) update(s.sessionId, u);
      return ok(opened(s));
    }
    case 'session/close': { live.delete(p.sessionId); return ok({}); }
    case 'session/set_mode': {
      const s = live.get(p.sessionId);
      if (env.FAKE_ACP_REJECT_MODE === '1' || !s || !MODE_IDS.includes(p.modeId)) return no({ code: -32602, message: 'Invalid params' });
      setMode(s, p.modeId);
      return ok({});
    }
    case 'session/set_config_option': {
      const s = live.get(p.sessionId);
      const o = s && configOf(s).find((x) => x.id === p.configId);
      if (env.FAKE_ACP_REJECT_CONFIG === '1' || !o || !o.options.some((x) => x.value === p.value)) return no({ code: -32602, message: 'Invalid params' });
      if (p.configId === 'model') { s.model = p.value; if (!MODELS[s.model].includes(s.effort)) s.effort = 'low'; } else s.effort = p.value;
      return ok({ configOptions: configOf(s) });
    }
    case 'session/prompt': {
      const s = live.get(p.sessionId);
      if (!s) return no({ code: -32002, message: 'Session not found: ' + p.sessionId });
      if (s.cancel) return no({ code: -32600, message: 'turn already running' });
      const text = p.prompt.map((x) => x.text || '').join('');
      if (s.title === null) s.title = text.split('\n')[0].slice(0, 80);
      if (POOLS) send({ method: 'quota/status_update', params: { pools: POOLS } });
      runTurn(s, text).then((r) => {
        s.cancel = null;
        const { cancel, stopped, ...keep } = s;
        save({ ...keep, updatedAt: new Date().toISOString() });
        if (r.error) no(r.error); else ok(r);
      }, (e) => { s.cancel = null; no({ code: -32603, message: String(e && e.message) }); });
      return;
    }
    default: return m.id === undefined ? undefined : no({ code: -32601, message: 'Method not found: ' + m.method });
  }
}

let buf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  for (let i; (i = buf.indexOf(10)) >= 0;) {
    const l = buf.subarray(0, i).toString('utf8');
    buf = buf.subarray(i + 1);
    if (!l.trim()) continue;
    if (env.FAKE_ACP_LOG) fs.appendFileSync(env.FAKE_ACP_LOG, l + '\n');
    let m;
    try { m = JSON.parse(l); } catch { continue; }
    if (!m || typeof m !== 'object') continue;
    if (m.method === 'session/cancel') { const s = live.get(m.params.sessionId); if (s && s.cancel) s.cancel(); continue; }
    if (m.method) { handle(m); continue; }
    const w = waits.get(m.id);
    if (w) { waits.delete(m.id); w(m); }
  }
});
process.stdin.on('end', () => { writing.then(() => setTimeout(() => process.exit(0), Number(env.FAKE_ACP_LINGER) || 0)); });
`;

export interface FakeAcp {
  script: string;                             // node 로 실행할 파일
  stateDir: string; logFile: string; argsFile: string;
  env(extra?: Record<string, string>): NodeJS.ProcessEnv;
  stdin(): any[];                             // 받은 줄
  argsCalls(): { args: string[]; cwd: string; pid: number; env: Record<string, string> }[]; // env: CODEX_CONFIG 와, 시험용 비밀 값(RUNKEY)이 든 것만
}
export function makeFakeAcp(dir: string): FakeAcp {
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const script = path.join(dir, 'fake-acp.js');
  fs.writeFileSync(script, SCRIPT);
  const logFile = path.join(dir, 'stdin.log');
  const argsFile = path.join(dir, 'args.log');
  const lines = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    script, stateDir, logFile, argsFile,
    env: (extra = {}) => ({ ...process.env, FAKE_ACP_STATE: stateDir, FAKE_ACP_LOG: logFile, FAKE_ACP_ARGS: argsFile, ...extra }),
    stdin: () => lines(logFile),
    argsCalls: () => lines(argsFile),
  };
}
// 보내는 글: 말 + 할 일
export const steps = (say: string, list: Record<string, unknown>[]) => `${say} @${JSON.stringify(list)}`;
