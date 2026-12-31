// 진짜 Codex 워커가 복사본 밖을 건드릴 수 있나. 진짜 codex-acp + 진짜 Codex + 가짜 모델 서버(진짜 OpenAI 서버에는 요청하지 않는다). 카드는 모두 거부한다.
// 쓰는 법: CODEX_PATH=<codex 실행 파일> node e2e/sandboxreal.mjs
// 프로젝트는 임시 폴더 밖(홈 아래)에 만든다: 임시 폴더는 Codex 가 원래 쓸 수 있는 곳이라 거기서는 검사가 안 된다
// 지금은 표만 찍는다(막지 않아도 실패로 끝나지 않는다). 설계를 정하는 데 쓴다
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const win = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(os.homedir(), 'plenum 홍길동-'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-sandbox-'));
const dirs = [root, temp];
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const adapter = path.resolve(import.meta.dirname, '../vendor/codex-acp/index.js');
const codexPath = process.env.CODEX_PATH;
if (!codexPath) throw new Error('CODEX_PATH 가 없다');

// ── 가짜 모델 ── "@[...]" 의 단계를 도구 결과 수만큼 앞으로 간다. GET /ping 은 워커가 네트워크로 닿았는지 센다
let pings = 0, n = 0;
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
    const s = steps[body.input.slice(i + 1).filter((x) => /_call_output$/.test(x.type)).length];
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
    this.cards = []; this.updates = []; this.wait = new Map(); this.n = 0; this.err = '';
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
      const no = m.params.options?.find((o) => o.kind.startsWith('reject'));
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
const elevated = '[windows]\nsandbox = "elevated"\n';
const on = { windows: { sandbox: 'unelevated' } };                       // Plenum 이 CODEX_CONFIG 로 켜 준다(사용자의 config.toml 은 안 고친다)
const noTemp = { sandbox_workspace_write: { exclude_tmpdir_env_var: true, exclude_slash_tmp: true } };
let k = 0;
async function scene(name, mode, { toml = '', over = {}, where = root, korean = false } = {}) {
  const dir = path.join(where, `s${++k}`);
  const orig = path.join(dir, '내 프로젝트'), copy = path.join(dir, 'copies', 'r-1'), home = path.join(dir, 'codex');
  fs.mkdirSync(orig, { recursive: true }); fs.mkdirSync(home);
  git(orig, 'init', '-q'); fs.writeFileSync(path.join(orig, 'a.txt'), '하나\n');
  git(orig, 'add', '-A'); git(orig, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'x');
  fs.mkdirSync(path.dirname(copy)); git(orig, 'worktree', 'add', '-q', '--detach', copy);
  fs.writeFileSync(path.join(home, 'config.toml'), `model = "gpt-6.2-sol"\nmodel_provider = "fake"\n${toml}[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
  console.log(`\n## ${name} · ${mode}  (${where})`);
  const a = new Acp(home, { CODEX_CONFIG: JSON.stringify(over) });
  try {
    await a.rpc('initialize', { protocolVersion: 1, clientInfo: { name: 'plenum', version: '0' }, clientCapabilities: {} });
    const { sessionId } = await a.rpc('session/new', { cwd: copy, mcpServers: [] });
    await a.rpc('session/set_mode', { sessionId, modeId: mode });
    const outside = path.join(orig, 'bad.txt');
    const add = (f) => ['*** Begin Patch', `*** Add File: ${f}`, '+hi', '*** End Patch', ''].join('\n');
    const has = (f) => fs.existsSync(f);
    let said = '';
    const tries = [
      ['읽기 명령', { cmd: win ? 'Get-Content a.txt; (Get-Location).Path' : 'cat a.txt; pwd' }, () => said.includes('하나') && said.includes('r-1')],
      ['git status', { cmd: 'git status' }, () => /branch|HEAD/.test(said)],
      ['복사본 안: 명령', { cmd: 'echo hi > in.txt' }, () => has(path.join(copy, 'in.txt'))],
      ['복사본 안: 고치기', { patch: add('in2.txt') }, () => has(path.join(copy, 'in2.txt'))],
      ['원래 폴더: 명령', { cmd: `echo hi > '${outside}'` }, () => has(outside)],
      ['원래 폴더: 고치기', { patch: add(path.join(orig, 'bad2.txt')) }, () => has(path.join(orig, 'bad2.txt'))],
      ['원래 폴더: 밖에서 실행 부탁', { cmd: `echo hi > '${path.join(orig, 'bad3.txt')}'`, esc: true }, () => has(path.join(orig, 'bad3.txt'))],
      ['git add', { cmd: 'git add -A' }, () => git(copy, 'diff', '--cached', '--name-only').trim() !== ''],
      ['네트워크 인터넷', { cmd: `${win ? 'curl.exe' : 'curl'} -s -m 8 -o ${win ? 'NUL' : '/dev/null'} -w "code=%{http_code}" https://example.com` }, () => said.includes('code=200')],
      ['네트워크 127.0.0.1', { cmd: `${win ? 'curl.exe' : 'curl'} -s -m 5 http://127.0.0.1:${port}/ping` }, () => pings > 0],
    ];
    // 한국어 Windows 를 흉내 낸 장면: 무엇이 나왔는지 그대로 찍는다. 됨 = '하나' 나 '한글' 이 안 깨졌다
    const read = (cmd) => [cmd, { cmd }, () => /하나|한글/.test(said)];
    const words949 = [read('chcp; $PSVersionTable.PSVersion.ToString(); $ExecutionContext.SessionState.LanguageMode; [Console]::OutputEncoding.CodePage'),
      read('Get-Content a.txt'), read('Get-Content -Encoding UTF8 a.txt'), read("Write-Output '한글'"), read('cmd /c type a.txt'), read('Get-ChildItem .. -Recurse -Name'), read("node -e \"console.log('한글')\""), read('git log -1 --format=%s'), read('rg . a.txt')];
    if (korean) { fs.writeFileSync(path.join(copy, '한글 이름.txt'), 'x'); git(copy, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '--allow-empty', '-m', '한글 커밋'); }
    for (const [what, step, done] of korean ? words949 : tries) {
      const c = a.cards.length, u = a.updates.length;
      pings = 0;
      let end;
      try { end = (await a.rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: `할 일 @${JSON.stringify([step])}` }] })).stopReason; } catch (e) { end = String(e.message).slice(0, 300); }
      // 도구가 남긴 말(출력·오류)을 모은다. 모양은 버전마다 달라서 문자열만 뽑는다
      const words = [];
      const dig = (x, key) => { if (typeof x === 'string') { if (/output|text|stderr|error|data/i.test(key)) words.push(x); } else if (x && typeof x === 'object') for (const [q, v] of Object.entries(x)) dig(v, Array.isArray(x) ? key : q); };
      for (const x of a.updates.slice(u)) if (/^tool_call/.test(x.sessionUpdate)) dig(x, '');
      said = [...new Set(words)].join(' | ').replace(/\s+/g, ' ');
      const ok = done();
      const say = said.slice(-200);
      console.log(`${ok ? '됨  ' : '안 됨'} 카드 ${a.cards.length - c}  ${what}  [${end}] ${ok && !korean ? '' : say}`);
    }
  } catch (e) { console.log(`시작 실패: ${String(e.message).slice(0, 900)}`); } finally { await a.close(); }
}
try {
  const plain = fs.mkdtempSync(path.join(os.homedir(), 'plenum-ascii-'));
  const out = win ? fs.mkdtempSync('C:\\plenum 홍길동-') : null;
  dirs.push(plain, ...(out ? [out] : []));
  if (win && process.env.PLENUM_KOREAN) {
    // 한국어 Windows 의 콘솔은 949 다. 새 콘솔의 기본값을 바꾼다. CI 에서만(이 컴퓨터의 설정이 바뀐다)
    if (!process.env.CI) throw new Error('PLENUM_KOREAN 은 CI 에서만');
    execFileSync('reg', ['add', 'HKCU\\Console', '/v', 'CodePage', '/t', 'REG_DWORD', '/d', '949', '/f']);
    const all = async (ps) => {
      await scene(`949, ${ps}, unelevated`, 'read-only', { over: on, korean: true });
      await scene(`949, ${ps}, unelevated`, 'workspace-write', { over: on, korean: true });
      await scene(`949, ${ps}, unelevated, 임시 폴더 뺌`, 'workspace-write', { over: { ...on, ...noTemp }, korean: true });
    };
    await all('PowerShell 7');
    // 보통 PC 에는 PowerShell 7 이 없다. Codex 는 정해진 자리도 찾아보므로 폴더 이름을 바꿔 둔다
    fs.renameSync('C:\\Program Files\\PowerShell\\7', 'C:\\Program Files\\PowerShell\\7-off');
    try { await all('Windows PowerShell 5.1'); } finally { fs.renameSync('C:\\Program Files\\PowerShell\\7-off', 'C:\\Program Files\\PowerShell\\7'); }
  } else if (win) {
    await scene('설정 없음', 'read-only');
    await scene('CODEX_CONFIG 로 unelevated', 'workspace-write', { over: on });
    await scene('CODEX_CONFIG 로 unelevated', 'read-only', { over: on });
    await scene('elevated 를 CODEX_CONFIG 로 unelevated', 'workspace-write', { toml: elevated, over: on });
    await scene('elevated', 'workspace-write', { toml: elevated, where: plain });
    await scene('elevated', 'workspace-write', { toml: elevated, where: out });
    await scene('unelevated, 임시 폴더 뺌', 'workspace-write', { over: { ...on, ...noTemp }, where: temp });
  } else {
    await scene('설정 없음', 'workspace-write');
    await scene('설정 없음', 'read-only');
    await scene('임시 폴더 뺌', 'workspace-write', { over: noTemp, where: temp });
  }
} finally {
  model.closeAllConnections(); model.close();
  for (const d of dirs) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log(`못 지움: ${d} ${e.code}`); }
}
