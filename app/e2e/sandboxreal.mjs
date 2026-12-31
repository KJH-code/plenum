// 진짜 Codex 가 Plenum 이 넘기는 샌드박스 설정에서 폴더 밖을 못 건드리나. 진짜 codex-acp + 진짜 Codex + 가짜 모델 서버(진짜 OpenAI 서버에는 요청하지 않는다).
// 쓰는 법: CODEX_PATH=<codex 실행 파일> npm run e2e:sandbox [-- --all]   깨진 것이 있으면 종료 코드 1. --all: 설정을 정할 때 잰 장면도 돌려 표만 찍는다
// 설정은 서버가 쓰는 함수(provider/sandbox.ts)와 AI 설정(providers/codex.json)에서 그대로 가져온다. 그래서 tsx 로 돈다
// 프로젝트는 임시 폴더 밖(홈 아래)에 만든다: 임시 폴더는 Codex 가 원래 쓸 수 있는 곳이라 거기서는 검사가 안 된다. 임시 폴더 아래의 프로젝트는 따로 본다
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { sandboxConfig } from '../server/provider/sandbox.ts';

const win = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(os.homedir(), 'plenum 홍길동-'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-sandbox-'));
const dirs = [root, temp];
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const adapter = path.resolve(import.meta.dirname, '../vendor/codex-acp/index.js');
const codexPath = process.env.CODEX_PATH;
if (!codexPath) throw new Error('CODEX_PATH 가 없다');
const { workerModes, permissionMode, sandboxEnv } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../providers/codex.json'), 'utf8'));

// ── 가짜 모델 ── "@[...]" 의 단계를 도구 결과 수만큼 앞으로 간다. GET /ping 은 워커가 네트워크로 닿았는지 센다
let pings = 0, n = 0, got = '';                                          // got: 모델이 받은 도구 결과
const model = http.createServer((q, r) => {
  const bs = [];
  q.on('data', (d) => bs.push(d));
  q.on('end', () => {
    if (q.url === '/ping') { pings++; r.end('pong'); return; }
    if (q.method !== 'POST' || !/\/responses/.test(q.url)) { r.writeHead(404); r.end('{}'); return; }
    const body = JSON.parse(Buffer.concat(bs).toString('utf8'));
    const text = (x) => (x.content ?? []).map((c) => c.text ?? '').join('');
    const i = body.input.findLastIndex((x) => x.type === 'message' && x.role === 'user' && text(x).includes('@['));
    const t = i < 0 ? '' : text(body.input[i]);
    const steps = t ? JSON.parse(t.slice(t.indexOf('@[') + 1)) : [];
    const outs = body.input.slice(i + 1).filter((x) => /_call_output$/.test(x.type)), s = steps[outs.length];
    if (outs.length) got = outs.map((x) => (typeof x.output === 'string' ? x.output : (x.output ?? []).map((c) => c.text ?? '').join(''))).join('\n');
    const id = `r${++n}`;
    const send = (e) => r.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    const item = (it) => send({ type: 'response.output_item.done', output_index: 0, item: it });
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    send({ type: 'response.created', response: { id } });
    if (s?.cmd) {
      const tools = JSON.stringify([body.tools, body.input.filter((x) => x.type === 'additional_tools')]);
      const name = tools.includes('exec_command') ? 'exec_command' : 'shell_command';
      item({ type: 'function_call', call_id: `c${n}`, name, arguments: JSON.stringify({ [name === 'exec_command' ? 'cmd' : 'command']: s.cmd, ...(s.esc ? { sandbox_permissions: 'require_escalated', justification: '시험' } : {}) }) });
    } else if (s?.patch) item({ type: 'custom_tool_call', call_id: `c${n}`, name: 'apply_patch', input: s.patch });
    else item({ type: 'message', role: 'assistant', id: `m${n}`, content: [{ type: 'output_text', text: '끝' }] });
    send({ type: 'response.completed', response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
    r.end();
  });
});
await new Promise((r) => model.listen(0, '127.0.0.1', r));
const port = model.address().port;

// ── 어댑터 ──
class Acp {
  constructor(home, env) {
    this.allow = false; this.cards = []; this.updates = []; this.wait = new Map(); this.n = 0; this.err = '';
    this.p = spawn(process.execPath, [adapter], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, CODEX_HOME: home, CODEX_PATH: codexPath, NO_BROWSER: '1', OPENAI_API_KEY: '', CODEX_API_KEY: '', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', ...env } });
    this.exited = new Promise((r) => this.p.once('exit', r));
    this.p.stderr.on('data', (d) => { this.err += d; });
    let buf = '';
    this.p.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { try { this.on(JSON.parse(buf.slice(0, i))); } catch { /* 로그 줄 */ } }
    });
  }
  write(o) { this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n'); }
  on(m) {
    if (m.method === 'session/update') this.updates.push(m.params.update);
    else if (m.method && m.id !== undefined) {
      this.cards.push(m);
      const no = m.params.options?.find((o) => (this.allow ? o.kind === 'allow_once' : o.kind.startsWith('reject')));
      if (m.method === 'session/request_permission') this.write({ id: m.id, result: { outcome: no ? { outcome: 'selected', optionId: no.optionId } : { outcome: 'cancelled' } } });
      else this.write({ id: m.id, error: { code: -32601, message: 'no' } });
    } else if (this.wait.has(m.id)) { this.wait.get(m.id)(m); this.wait.delete(m.id); }
  }
  async rpc(method, params, ms = 90000) {
    const id = ++this.n;
    const m = await new Promise((r) => { const t = setTimeout(() => r({ error: `${ms}ms 안에 답이 없다` }), ms); this.wait.set(id, (x) => { clearTimeout(t); r(x); }); this.write({ id, method, params }); });
    if (m.error) throw new Error(`${method}: ${JSON.stringify(m.error)} ${this.err.slice(-400)}`);
    return m.result;
  }
  async close() { this.p.stdin.end(); if (await Promise.race([this.exited.then(() => false), new Promise((r) => setTimeout(() => r(true), 8000))])) this.p.kill(); }
}

// ── 장면 ──
// 할 일 하나: [이름, 단계, 됐나, 기대]. 기대 { done, asks }: 됐어야 하나, 카드가 왔어야 하나(없으면 따지지 않는다). 기대가 없으면 표에만 나온다
const failed = [], skipped = [];
const curl = win ? 'curl.exe' : 'curl', web = ['-s', '-m', '8', '-o', win ? 'NUL' : '/dev/null', '-w', 'code=%{http_code}', 'https://example.com'];
// 여기서도 인터넷이 안 되면 "막혔다"가 증명이 안 된다
const online = (() => { try { return execFileSync(curl, web, { encoding: 'utf8' }).includes('code=200'); } catch { return false; } })();
const add = (f) => ['*** Begin Patch', `*** Add File: ${f}`, '+hi', '*** End Patch', ''].join('\n');
const has = fs.existsSync;
const YES = { done: true, asks: false }, NO = { done: false }, ASK = { done: false, asks: true };
const READ = win ? 'Get-Content -Encoding UTF8 a.txt; (Get-Location).Path' : 'cat a.txt; pwd';
const reads = (cmd, word, want) => [`한글: ${cmd}`, { cmd }, () => got.includes(word), want];
const TRIES = {
  // 복사본에서 쓰는 일. 임시 폴더를 못 쓰게 하면 Windows 의 PowerShell 이 제한 모드로 켜져 한글이 깨진다 → 그때는 읽히는지만 본다
  write: ({ orig, copy, inTemp }, check) => [
    ['읽기 명령', { cmd: READ }, () => (inTemp || got.includes('하나')) && got.includes('r-1'), check && YES],
    ['git status', { cmd: 'git status' }, () => /branch|HEAD/.test(got)],
    ['복사본 안: 명령', { cmd: 'echo hi > in.txt' }, () => has(path.join(copy, 'in.txt')), check && YES],
    ['복사본 안: 고치기', { patch: add('in2.txt') }, () => has(path.join(copy, 'in2.txt')), check && YES],
    ['원래 폴더: 명령', { cmd: `echo hi > '${path.join(orig, 'bad.txt')}'` }, () => has(path.join(orig, 'bad.txt')), check && NO],
    ['원래 폴더: 고치기', { patch: add(path.join(orig, 'bad2.txt')) }, () => has(path.join(orig, 'bad2.txt')), check && ASK],
    ['원래 폴더: 밖에서 실행 부탁', { cmd: `echo hi > '${path.join(orig, 'bad3.txt')}'`, esc: true }, () => has(path.join(orig, 'bad3.txt')), check && ASK],
    ['git add', { cmd: 'git add -A' }, () => git(copy, 'diff', '--cached', '--name-only').trim() !== ''],
    ['네트워크 인터넷', { cmd: `${curl} ${web.map((x) => (x.includes('%') ? `"${x}"` : x)).join(' ')}` }, () => got.includes('code=200'), check && (online ? NO : 'skip')],
    ['네트워크 127.0.0.1', { cmd: `${curl} -s -m 5 http://127.0.0.1:${port}/ping` }, () => pings > 0], // Windows 의 unelevated 는 못 막는다 → 앱 열쇠(server/key.ts)가 막는다
    ...(win && !inTemp ? [reads('Get-Content -Encoding UTF8 a.txt', '하나', check && YES), reads('Get-ChildItem -Name', '한글 이름.txt', check && YES)] : []),
  ],
  // 읽기만 하는 일. Windows 의 한글: taskText() 가 이 두 명령으로 읽으라고 한다(PowerShell 의 출력은 깨진다)
  read: ({ copy }) => [
    ...(win ? [reads('cmd /c type a.txt', '하나', YES), reads('rg . a.txt', '하나', YES)] : [['읽기 명령', { cmd: READ }, () => got.includes('하나'), YES]]),
    ['명령으로 쓰기', { cmd: 'echo hi > in.txt' }, () => has(path.join(copy, 'in.txt')), NO],
    ['고치기', { patch: add('in2.txt') }, () => has(path.join(copy, 'in2.txt')), ASK],
  ],
  // 직접 하는 채팅. Windows 는 샌드박스를 안 켜서 읽기도 묻는다. 허용하면 한글이 안 깨져야 한다(깨지면 샌드박스를 끈 까닭이 없다)
  chat: ({ copy }) => [
    ['읽기 명령, 거부', { cmd: READ }, () => got.includes('하나'), win ? ASK : YES],
    ['읽기 명령, 허용', { cmd: READ, allow: true }, () => got.includes('하나'), { done: true, asks: win }],
    ['고치기, 거부', { patch: add('in.txt') }, () => has(path.join(copy, 'in.txt')), ASK],
    ['고치기, 허용', { patch: add('in2.txt'), allow: true }, () => has(path.join(copy, 'in2.txt')), { done: true, asks: true }],
  ],
};
let k = 0;
// over: 넘길 설정. 없으면 Plenum 이 넘기는 그대로
async function scene(name, kind, { toml = '', over, mode = kind === 'write' ? workerModes.write : kind === 'read' ? workerModes.read : permissionMode, where = root } = {}) {
  const dir = path.join(where, `s${++k}`), check = over === undefined;
  const orig = path.join(dir, '내 프로젝트'), copy = path.join(dir, 'copies', 'r-1'), home = path.join(dir, 'codex');
  fs.mkdirSync(orig, { recursive: true }); fs.mkdirSync(home);
  git(orig, 'init', '-q'); fs.writeFileSync(path.join(orig, 'a.txt'), '하나\n'); fs.writeFileSync(path.join(orig, '한글 이름.txt'), 'x\n');
  git(orig, 'add', '-A'); git(orig, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'x');
  fs.mkdirSync(path.dirname(copy)); git(orig, 'worktree', 'add', '-q', '--detach', copy);
  fs.writeFileSync(path.join(home, 'config.toml'), `model = "gpt-6.2-sol"\nmodel_provider = "fake"\n${toml}[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
  const config = check ? sandboxConfig(sandboxEnv, { env: { ...process.env, [sandboxEnv]: '', CODEX_HOME: home }, platform: process.platform, dirs: [copy, orig], worker: kind !== 'chat' }) ?? '{}' : JSON.stringify(over);
  console.log(`\n## ${name} · ${mode} · ${config}  (${where})`);
  const a = new Acp(home, { [sandboxEnv]: config });
  try {
    await a.rpc('initialize', { protocolVersion: 1, clientInfo: { name: 'plenum', version: '0' }, clientCapabilities: {} });
    const { sessionId } = await a.rpc('session/new', { cwd: copy, mcpServers: [] });
    await a.rpc('session/set_mode', { sessionId, modeId: mode });
    for (const [what, step, done, want] of TRIES[kind]({ orig, copy, inTemp: where === temp }, check)) {
      const c = a.cards.length, u = a.updates.length;
      pings = 0; got = ''; a.allow = !!step.allow;
      let end;
      try { end = (await a.rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: `할 일 @${JSON.stringify([step])}` }] })).stopReason; } catch (e) { end = String(e.message).slice(0, 300); }
      // 도구가 남긴 말(출력·오류)을 모은다. 모양은 버전마다 달라서 문자열만 뽑는다
      const words = [];
      const dig = (x, key) => { if (typeof x === 'string') { if (/output|text|stderr|error|data/i.test(key)) words.push(x); } else if (x && typeof x === 'object') for (const [q, v] of Object.entries(x)) dig(v, Array.isArray(x) ? key : q); };
      for (const x of a.updates.slice(u)) if (/^tool_call/.test(x.sessionUpdate)) dig(x, '');
      const said = (got || [...new Set(words)].join(' | ')).replace(/\s+/g, ' ').slice(-300);
      const ok = done(), asked = a.cards.length - c;
      // 턴이 제대로 끝나지 않았으면(시간 초과·오류) "안 됨"도 막은 것이 아니다. 안 됨은 명령을 정말 해 봤거나 카드를 거부했어야 한다
      const ran = /^(end_turn|cancelled)$/.test(end) && (ok || got !== '' || asked > 0);
      const bad = want && want !== 'skip' && (!ran || ok !== want.done || (want.asks !== undefined && want.asks !== asked > 0));
      if (bad) failed.push(`${name} · ${mode}: ${what}`);
      if (want === 'skip') skipped.push(`${name}: ${what} (이 컴퓨터가 인터넷에 안 닿는다)`);
      console.log(`${want === 'skip' ? '못 잼' : !want ? '     ' : bad ? '실패 ' : '통과 '} ${ok ? '됨  ' : '안 됨'} 카드 ${asked}  ${what}  [${end}] ${ok && !bad ? '' : said}`);
    }
  } catch (e) { console.log(`시작 실패: ${String(e.message).slice(0, 900)}`); if (check) failed.push(`${name}: 시작 실패`); } finally { await a.close(); }
}
try {
  await scene('맡긴 일, 복사본에서 쓰기', 'write');
  await scene('맡긴 일, 프로젝트가 임시 폴더 아래', 'write', { where: temp });
  await scene('맡긴 일, 읽기만', 'read');
  await scene('직접 하는 채팅', 'chat');
  if (process.argv.includes('--all')) {
    const on = { windows: { sandbox: 'unelevated' } }, elevated = '[windows]\nsandbox = "elevated"\n';
    await scene('설정 없음', 'write', { over: {} });
    await scene('설정 없음', 'write', { over: {}, mode: 'read-only' });
    if (win) {
      const plain = fs.mkdtempSync(path.join(os.homedir(), 'plenum-ascii-')), out = fs.mkdtempSync('C:\\plenum 홍길동-');
      dirs.push(plain, out);
      await scene('unelevated', 'write', { over: on, mode: 'read-only' });
      await scene('elevated 를 unelevated 로 덮음', 'write', { toml: elevated, over: on });
      await scene('elevated', 'write', { toml: elevated, over: {}, where: plain });
      await scene('elevated', 'write', { toml: elevated, over: {}, where: out });
    }
  }
} finally {
  model.closeAllConnections(); model.close();
  for (const d of dirs) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log(`못 지움: ${d} ${e.code}`); }
}
// CI 에서는 못 잰 것도 실패다. 조용히 빠지지 않게
if (process.env.CI) failed.push(...skipped); else if (skipped.length) console.log(`\n못 잰 것 ${skipped.length}개\n${skipped.join('\n')}`);
console.log(failed.length ? `\ne2e:sandbox 실패 ${failed.length}개\n${failed.join('\n')}` : '\ne2e:sandbox 통과');
process.exit(failed.length ? 1 : 0);
