// 진짜 Claude Code 와 진짜 Codex 로 "맡기고 → 겹쳐 돌고 → 보고 → 합치기"를 본다. 모델만 가짜 서버다: 로그인·과금이 없고 Anthropic·OpenAI 서버에 요청하지 않는다.
// 쓰는 법: CLAUDE_PATH=<claude 실행 파일> CODEX_PATH=<codex 실행 파일> npm run e2e:orch   (없으면 PATH 에서 찾는다)
// 진짜 서버(main.ts)를 띄우고 사용자와 같은 길(HTTP·SSE)로만 다룬다. 사용자의 Claude·Codex 설정과 로그인은 읽지 않는다(설정 폴더를 따로 만든다).
// 프로젝트는 홈 아래에 만든다: 임시 폴더는 Codex 샌드박스가 원래 쓸 수 있는 곳이라 "원래 폴더는 그대로"가 검사가 안 된다.
// 겹쳐 도는 것은 시각이 아니라 서로 기다리게 해서 본다: 두 워커의 첫 요청이 다 와야 모델이 답한다.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ChatEvent, ChatInfo, HiredWorker, RunInfo } from '../server/chatTypes.ts';
import { resolveCommand } from '../server/open.ts';
import { APP, git } from '../test/helpers.ts';
import { addressIn, enter } from './enter.mjs';

const win = process.platform === 'win32';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function check(ok: unknown, what: string, seen?: unknown): asserts ok {
  if (!ok) throw new Error(`실패: ${what}${seen === undefined ? '' : `\n  받은 것: ${typeof seen === 'string' ? seen : JSON.stringify(seen)}`.slice(0, 3000)}`);
  console.log(`  통과: ${what}`);
}
async function until<T>(f: () => T | Promise<T>, what: string, ms = 120000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`시간 안에 안 됨: ${what}`);
    await sleep(100);
  }
}

// ── 대본 ── 사용자 글의 "대본:<이름>" 으로 고른다. 그 글 뒤의 도구 결과들을 받아 다음에 할 일을 정한다
type Step = { say: string } | { tool: string; args?: unknown } | { cmd: string };       // tool: Plenum 도구는 이름만, 그 밖은 '!Write' 처럼
type Script = (outs: string[]) => Step | Promise<Step>;
const scripts = new Map<string, Script>();
const problems: string[] = [];                      // 모델 쪽에서 난 일. 장면이 끝날 때 본다
async function nextStep(text: string, outs: string[]): Promise<Step> {
  const s = scripts.get(/대본:([\w-]+)/.exec(text)?.[1] ?? '');
  try { return s ? await s(outs) : { say: 'OK' }; } catch (e: any) { problems.push(String(e?.message ?? e)); return { say: '대본이 멈췄다' }; }
}
const lastIndex = (xs: any[], ok: (x: any) => boolean) => { let i = xs.length - 1; while (i >= 0 && !ok(xs[i])) i--; return i; };
const flat = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => flat(x?.text ?? x)).join('') : JSON.stringify(v));

function serve(handle: (req: http.IncomingMessage, body: any, send: (e: { type: string; [k: string]: unknown }) => void, json: (status: number, v: unknown) => void) => Promise<void>): Promise<{ port: number; close(): void }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d: Buffer) => chunks.push(d));
    req.on('end', () => {
      let body: any = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* 본문 없는 요청 */ }
      const send = (e: { type: string }) => {
        if (res.destroyed) return;
        if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      };
      const json = (status: number, v: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      handle(req, body, send, json).catch((e) => problems.push(`가짜 모델: ${e?.stack ?? e}`)).finally(() => { if (!res.writableEnded) res.end(); });
    });
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ port: (server.address() as AddressInfo).port, close: () => { server.closeAllConnections(); server.close(); } })));
}
let n = 0;
// OpenAI Responses 흉내
const openai = await serve(async (req, body, send, json) => {
  if (req.method !== 'POST' || !/\/responses(\?|$)/.test(req.url ?? '')) return json(404, {});
  const input: any[] = body.input, id = `r${++n}`;
  const at = lastIndex(input, (x) => x.type === 'message' && x.role === 'user' && flat(x.content).includes('대본:'));
  const title = /generate a very short title/.test(JSON.stringify(input));             // Codex 가 첫 글 뒤에 따로 보낸다
  send({ type: 'response.created', response: { id } });
  const step: Step = title ? { say: '{"title":"시험"}' } : await nextStep(at < 0 ? '' : flat(input[at].content), input.slice(at + 1).filter((x) => /_call_output$/.test(x.type)).map((x) => flat(x.output)));
  const item = (it: object) => send({ type: 'response.output_item.done', output_index: 0, item: it });
  const tools: any[] = [...(body.tools ?? []), ...input.filter((x) => x.type === 'additional_tools').flatMap((x) => x.tools ?? [])];
  const call_id = `c${n}`;
  if ('say' in step) item({ type: 'message', role: 'assistant', id: `m${n}`, content: [{ type: 'output_text', text: step.say }] });
  else if ('cmd' in step) {
    const name = JSON.stringify(tools).includes('exec_command') ? 'exec_command' : 'shell_command';
    item({ type: 'function_call', call_id, name, arguments: JSON.stringify({ [name === 'exec_command' ? 'cmd' : 'command']: step.cmd }) });
  } else {
    // 옛 모델은 도구를 바로 부르고, 새 모델은 JS 스크립트(exec) 안에서 부른다
    const ns = tools.find((t) => t.type === 'namespace' && (t.tools ?? []).some((x: any) => x.name === step.tool));
    if (ns) item({ type: 'function_call', call_id, name: step.tool, namespace: ns.name, arguments: JSON.stringify(step.args ?? {}) });
    else item({ type: 'custom_tool_call', call_id, name: 'exec', input: `// @exec: {"yield_time_ms": 300000}\nconst r = await tools.mcp__plenum__${step.tool}(${JSON.stringify(step.args ?? {})}); text(r);` });
    (ns ? ways.direct : ways.script).add(step.tool);
  }
  send({ type: 'response.completed', response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
});
const ways = { direct: new Set<string>(), script: new Set<string>() };
// Anthropic Messages 흉내
const anthropic = await serve(async (req, body, send, json) => {
  if (req.method === 'POST' && /count_tokens/.test(req.url ?? '')) return json(200, { input_tokens: 10 });
  if (req.method !== 'POST' || !/\/v1\/messages(\?|$)/.test(req.url ?? '')) return json(404, { type: 'error', error: { type: 'not_found_error', message: 'x' } });
  const messages: any[] = body.messages, id = ++n;
  const text = (m: any) => (typeof m.content === 'string' ? m.content : m.content.map((c: any) => c.text ?? '').join(''));
  const at = lastIndex(messages, (m) => m.role === 'user' && text(m).includes('대본:'));
  const outs = messages.slice(Math.max(at, 0)).flatMap((m) => (Array.isArray(m.content) ? m.content.filter((c: any) => c.type === 'tool_result').map((c: any) => flat(c.content ?? '')) : []));
  const step: Step = !body.tools?.length ? { say: '{"title":"시험"}' } : await nextStep(at < 0 ? '' : text(messages[at]), outs);
  const content = 'say' in step ? { type: 'text', text: step.say }
    : { type: 'tool_use', id: `toolu_${id}`, name: 'cmd' in step ? 'Bash' : step.tool.startsWith('!') ? step.tool.slice(1) : `mcp__plenum__${step.tool}`, input: ('cmd' in step ? { command: step.cmd } : step.args) ?? {} };
  const stop_reason = content.type === 'tool_use' ? 'tool_use' : 'end_turn';
  const message = { id: `msg_${id}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (!body.stream) return json(200, { ...message, content: [content], stop_reason });
  send({ type: 'message_start', message });
  send({ type: 'content_block_start', index: 0, content_block: content.type === 'text' ? { type: 'text', text: '' } : { ...content, input: {} } });
  send({ type: 'content_block_delta', index: 0, delta: content.type === 'text' ? { type: 'text_delta', text: content.text } : { type: 'input_json_delta', partial_json: JSON.stringify(content.input) } });
  send({ type: 'content_block_stop', index: 0 });
  send({ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } });
  send({ type: 'message_stop' });
});

// ── 자리 ──
const claude = process.env.CLAUDE_PATH || resolveCommand('claude'), codex = process.env.CODEX_PATH || resolveCommand('codex');
if (!claude || !codex) { console.error(`${claude ? 'codex' : 'claude'} 를 못 찾았다. CLAUDE_PATH·CODEX_PATH 에 실행 파일 경로를 넣는다`); process.exit(1); }
const root = fs.mkdtempSync(path.join(os.homedir(), 'plenum 홍길동-')), mark = path.basename(root).split('-').pop()!;
const dirOf = (name: string) => { const d = path.join(root, name); fs.mkdirSync(d); return d; };
const withGit = dirOf('내 프로젝트'), noGit = dirOf('그냥 폴더'), cfgDir = dirOf('설정'), codexHome = dirOf('codex'), claudeHome = dirOf('claude');
for (const d of [withGit, noGit]) fs.writeFileSync(path.join(d, 'a.txt'), '하나\n');
git(withGit, 'init', '-q'); git(withGit, 'add', '-A'); git(withGit, 'commit', '-qm', '처음');
// 어댑터는 채팅마다 새로 떠서 이 파일을 읽는다. 승인 방식·샌드박스는 적지 않는다(새로 깐 Codex 와 같다)
const codexModel = (model: string) => fs.writeFileSync(path.join(codexHome, 'config.toml'), `model = "${model}"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${openai.port}/v1"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
const OLD = 'mock-model', NEW = 'gpt-6.2-sol';     // Codex 가 이름을 보고 도구 주는 방식을 고른다
const env: NodeJS.ProcessEnv = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(CLAUDE|ANTHROPIC|MCP_|OPENAI|CODEX|PLENUM|PATH$|NO_PROXY$)/i.test(k)) env[k] = v;
Object.assign(env, {
  PATH: [path.dirname(claude), process.env.PATH ?? ''].join(path.delimiter), NO_PROXY: '127.0.0.1,localhost', ...(win ? {} : { no_proxy: '127.0.0.1,localhost' }),
  PLENUM_CONFIG_DIR: cfgDir, PLENUM_PORT: '0', CODEX_HOME: codexHome, CODEX_PATH: codex, NO_BROWSER: '1',
  CLAUDE_CONFIG_DIR: claudeHome, ANTHROPIC_BASE_URL: `http://127.0.0.1:${anthropic.port}`, ANTHROPIC_API_KEY: 'sk-ant-dummy-local-only', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
});

// ── 프로세스 ── 이 검사가 띄운 것만. Linux 는 환경 변수에 우리 폴더가 있는 것 전부(AI 가 띄운 셸까지), 그 밖은 명령줄로 찾는다
const ADAPTER = path.join('vendor', 'codex-acp', 'index.js');
function processes(): string[] {
  if (process.platform === 'linux') {
    return fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)).flatMap((p) => {
      try { return fs.readFileSync(`/proc/${p}/environ`, 'utf8').includes(root) ? [`${p} ${fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').replaceAll('\0', ' ')}`] : []; } catch { return []; } // 그사이 끝났거나 남의 것
    });
  }
  const list = win
    ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'], { encoding: 'utf8', maxBuffer: 1 << 26 })
    : execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return list.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes(ADAPTER) || /codex(\.exe|\.js)?["']?\s.*\bapp-server\b/.test(l) || (l.includes('--permission-prompt-tool') && l.includes(mark)));
}
const before = new Set(processes().map((l) => l.split(' ')[0]));
const left = () => processes().filter((l) => !before.has(l.split(' ')[0]));
async function noneLeft(what: string) {
  try { await until(() => !left().length, what, 20000); } catch { throw new Error(`실패: ${what}\n${left().join('\n')}`); }
  check(true, what);
}

// ── 서버와 화면이 하는 일 ── node 로 바로 띄운다: child 가 서버 자신이어야 강제로 끝낼 수 있다
interface Server { child: ChildProcess; base: string; auth: Record<string, string>; exited: Promise<void> }
let server: Server | null = null;
async function startServer(): Promise<void> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
  const at = await until(() => { if (child.exitCode !== null) throw new Error(`서버가 끝났다: ${out}`); return addressIn(out); }, '서버가 뜸');
  server = { child, base: at.base, auth: await enter(at.url), exited };
}
async function stopServer(signal: NodeJS.Signals): Promise<void> {
  const s = server;
  server = null;
  s?.child.kill(signal);                             // Windows 에서는 무엇이든 강제 종료다
  await s?.exited;
}
async function api(method: string, url: string, body?: unknown): Promise<any> {
  const res = await fetch(server!.base + url, { method, headers: { ...server!.auth, 'X-Plenum': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${JSON.stringify(data)}`);
  return data;
}
const status = async (url: string, headers: Record<string, string>, body: unknown) => (await fetch(server!.base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })).status;
class Chat {
  events: ChatEvent[] = [];
  constructor(readonly info: ChatInfo) { void this.listen().catch(() => { /* 서버를 끄면 끊긴다 */ }); }
  private async listen() {
    const res = await fetch(`${server!.base}/api/chats/${this.info.chatId}/events?after=0`, { headers: server!.auth });
    let buf = '';
    const dec = new TextDecoder();
    for await (const d of res.body as any) {
      buf += dec.decode(d, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop()!;
      for (const p of parts) { const l = p.split('\n').find((x) => x.startsWith('data: ')); if (l) this.events.push(JSON.parse(l.slice(6))); }
    }
  }
  of<T extends ChatEvent['type']>(type: T) { return this.events.filter((e): e is Extract<ChatEvent, { type: T }> => e.type === type); }
  // 화면이 보는 그 일의 지금 모습
  run(title: string): RunInfo | null { return this.of('run').filter((e) => e.run.title === title).pop()?.run ?? null; }
  // 기다리는 동안 대화가 먼저 끝나거나 오류가 나면 바로 알린다
  wait<T>(f: () => T, what: string) {
    return until(() => {
      const v = f();
      if (v) return v;
      const bad = this.of('notice').find((e) => e.level === 'error'), end = this.of('result')[0];
      if (bad || end || problems.length) throw new Error(`실패: ${what} — ${JSON.stringify([bad, end, problems, this.of('tool-result').slice(-3)]).slice(0, 3000)}`);
      return null;
    }, what);
  }
  async done() {
    const r = await until(() => this.of('result')[0] ?? this.of('exit')[0], '대화의 턴이 끝남');
    if (r.type !== 'result' || r.isError || problems.length) throw new Error(`실패: 턴이 오류로 끝났다 ${JSON.stringify([r, problems, this.of('notice')])}`);
  }
}
const lead = async (projectId: string, provider: string, script: string) => new Chat((await api('POST', `/api/projects/${projectId}/chats`, { provider, text: `나눠서 맡겨줘. 대본:${script}` })).chat);
const ls = (dir: string) => fs.readdirSync(dir).filter((f) => f !== '.git').sort().join();
const names = (...f: string[]) => ['a.txt', ...f].sort().join();

// ── 대본의 조각 ──
const runIn = (out: string) => { const id = /r-[0-9a-f]{8}/.exec(out)?.[0]; if (!id) throw new Error(`맡기지 못했다: ${out}`); return id; };
const nothingRuns = (out: string) => /running\\*":\s*\[\s*\]/.test(out);
const write = (f: string, text: string): Step => ({ cmd: win ? `Set-Content -Encoding UTF8 '${f}' '${text}'` : `echo '${text}' > '${f}'` });
const start = (worker: string, title: string, script: string): Step => ({ tool: 'start_worker', args: { worker, title, task: `${title} 파일을 만든다. 대본:${script}` } });
// 맡기고, 다 끝날 때까지 기다리고, 그 뒤는 after 가 정한다
const delegate = (starts: Step[], after: (runs: string[], outs: string[]) => Step): Script => (outs) => {
  if (outs.length < starts.length) return starts[outs.length];
  const runs = outs.slice(0, starts.length).map(runIn), rest = outs.slice(starts.length), k = rest.findIndex(nothingRuns);
  return k < 0 ? { tool: 'wait_workers' } : after(runs, rest.slice(k + 1));
};
// 둘 다 와야 열리는 문
function meet(count: number) {
  let here = 0, open!: () => void;
  const all = new Promise<void>((r) => { open = r; });
  return async () => {
    if (++here === count) open();
    let t: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { t = setTimeout(() => no(new Error(`겹쳐 돌지 않는다: 워커 ${count}개 중 ${here}개만 왔다`)), 60000); });
    await Promise.race([all, late]).finally(() => clearTimeout(t));
  };
}

// ── 가·나 ──
async function delegateAndMerge(provider: string, project: { id: string; dir: string }, a: string, b: string) {
  const files = [`${a}.txt`, `${b}.txt`], had = ls(project.dir), door = meet(2);
  let atReview = '', reviews: string[] = [];
  const worker = (f: string): Script => async (outs) => { if (!outs.length) { await door(); return write(f, `${f} 내용`); } return { say: `${f} 만들었다` }; };
  scripts.set('w-1', worker(files[0])).set('w-2', worker(files[1]));
  const flow = delegate([start('코덱스', a, 'w-1'), start('코덱스', b, 'w-2')], ([r1, r2], outs) => {
    if (!outs.length) atReview = ls(project.dir);
    reviews = outs.slice(0, 2);
    return [{ tool: 'review_run', args: { run: r1 } }, { tool: 'review_run', args: { run: r2 } }, { tool: 'merge_run', args: { run: r1 } }, { tool: 'merge_run', args: { run: r2 } }][outs.length] ?? { say: '다 합쳤다' };
  });
  scripts.set('lead', (outs) => (outs.length ? flow(outs.slice(1)) : { tool: 'list_workers' }));

  const chat = await lead(project.id, provider, 'lead');
  for (const [i, title] of [a, b].entries()) {
    const run = await chat.wait(() => { const r = chat.run(title); return r?.ask && r; }, `"${title}" 의 합치기 카드`), ask = run.ask!;
    if (i === 0) {
      check([a, b].every((t) => chat.run(t)?.state === 'done'), '두 워커가 겹쳐 돌고 둘 다 끝났다', [chat.run(a), chat.run(b)]);
      check(atReview === had && ls(project.dir) === had, '합치기 전에는 원래 폴더가 그대로다', atReview);
      check(reviews.length === 2 && reviews.every((r, k) => r.includes(files[k]) && r.includes(`${files[k]} 내용`)), 'review_run 에 바뀐 내용이 나온다', reviews);
      const reply = { requestId: ask.requestId, action: 'allow' };
      check(await status(`/api/runs/${run.id}/reply`, { 'X-Plenum': '1' }, reply) === 401, '열쇠 없이 카드에 답하면 401');
      check(await status('/mcp', {}, { jsonrpc: '2.0', id: 1, method: 'tools/list' }) === 403, '비밀 값 없이 /mcp 를 부르면 403');
      check(await status('/mcp', { 'X-Plenum-Run-Key': '0'.repeat(64) }, { jsonrpc: '2.0', id: 1, method: 'tools/list' }) === 403, '틀린 비밀 값도 403');
      check(ls(project.dir) === had && chat.run(a)?.ask?.requestId === ask.requestId, '막힌 답으로는 아무것도 안 바뀐다');
    }
    check(ask.kind === 'merge' && ask.changes.length === 1 && ask.changes[0].op === 'add' && ask.changes[0].new.includes(`${files[i]} 내용`), `"${title}" 카드에 바뀌는 파일이 보인다`, ask);
    await api('POST', `/api/runs/${run.id}/reply`, { requestId: ask.requestId, action: 'allow' });
  }
  await chat.done();
  check(ls(project.dir) === names(...files) && files.every((f) => fs.readFileSync(path.join(project.dir, f), 'utf8').includes(`${f} 내용`)), '허용하면 원래 폴더에 두 파일이 있다', ls(project.dir));
  const asks = new Set(chat.of('run').flatMap((e) => (e.run.ask ? [e.run.ask.requestId] : [])));
  check(chat.of('card').length === 0 && asks.size === 2, '도구를 부를 때는 묻지 않고, 합치기 카드만 하나씩 나왔다', [chat.of('card'), [...asks]]);
  const { run } = await api('POST', `/api/runs/${chat.run(a)!.id}/undo`);
  check(run.changes.merge === 'undone' && ls(project.dir) === names(files[1]), '되돌리면 그 파일만 사라진다', [run.changes, ls(project.dir)]);
  await api('POST', `/api/chats/${chat.info.chatId}/close`);
}

// ── 라 ──
async function kill(signal: NodeJS.Signals, project: { id: string; dir: string }) {
  const had = ls(project.dir), door = meet(2);
  const holding = new Promise<void>((r) => {
    const worker = (f: string): Script => async (outs) => { if (!outs.length) return write(f, `${f} 내용`); await door(); r(); return new Promise(() => {}); };
    scripts.set('w-1', worker('반쯤 하나.txt')).set('w-2', worker('반쯤 둘.txt'));
  });
  scripts.set('lead', delegate([start('코덱스', '반쯤 하나', 'w-1'), start('코덱스', '반쯤 둘', 'w-2')], () => ({ say: '끝' })));
  const chat = await lead(project.id, 'claude', 'lead');
  let on = false;
  void holding.then(() => { on = true; });
  await chat.wait(() => on, '두 워커가 파일을 만들고 이어서 도는 중');
  const { sessionId } = (await api('GET', `/api/projects/${project.id}/chats`)).find((c: ChatInfo) => c.chatId === chat.info.chatId);
  check(left().length > 1 && sessionId, `도는 중인 프로세스가 있다(${left().length}개)`);
  await stopServer(signal);
  if (signal === 'SIGTERM') await noneLeft('서버를 끄면 남는 프로세스 0');
  await startServer();
  // 강제로 꺼졌을 때는 다시 켤 때 정리한다. 서버 자신은 뺀다
  const own = server!.child.pid;
  await until(() => left().every((l) => l.startsWith(`${own} `)), '다시 켜면 지난 실행의 프로세스가 없다', 20000).catch(() => { throw new Error(`실패: 다시 켜도 남은 프로세스\n${left().join('\n')}`); });
  check(true, '다시 켠 뒤 지난 실행의 프로세스 0');
  const { runs } = await api('GET', `/api/projects/${project.id}/runs?session=${sessionId}`) as { runs: RunInfo[] };
  check(runs.length === 2 && runs.every((r) => r.state === 'stopped' && r.reason === 'server-closed'), '돌던 일은 "Plenum 이 꺼져서 멈춤"이다', runs);
  check(runs.every((r) => r.changes?.merge === 'pending' && r.changes.files.map((f) => f.path).join() === `${r.title}.txt`) && ls(project.dir) === had, '그때까지의 변경이 남아 있고 원래 폴더는 그대로다', runs.map((r) => [r.changes, r.notes]));
  for (const r of runs) await api('POST', `/api/runs/${r.id}/discard`, { force: true });
}

let failed = false;
try {
  codexModel(OLD);
  await startServer();
  const ais: any[] = (await api('GET', '/api/providers')).providers;
  for (const id of ['claude', 'codex']) { const p = ais.find((x) => x.id === id); console.log(`${id} ${p.version}`); check(p.installed && !p.problem, `${id}: 쓸 수 있다`, p); }
  const hire = (w: Partial<HiredWorker>) => api('POST', '/api/workers', { provider: 'codex', model: null, effort: null, job: '구현', permission: 'copy', enabled: true, ...w });
  const add = async (dir: string) => ({ id: (await api('POST', '/api/projects', { kind: 'local', path: dir })).id as string, dir });
  const A = await add(withGit), B = await add(noGit);

  console.log('마. 등록하기 전에 연 대화 → 등록 → 같은 대화에서 맡기기');
  scripts.set('hello', () => ({ say: '반갑다' })).set('w-1', () => ({ say: '늦은 일을 했다' }));
  scripts.set('late', delegate([start('코덱스', '늦은 일', 'w-1')], () => ({ say: '맡겨서 끝냈다' })));
  const early: Chat[] = [];
  for (const provider of ['claude', 'codex']) { const c = await lead(A.id, provider, 'hello'); await c.done(); early.push(c); }
  await hire({ name: '코덱스' });
  for (const c of early) {
    const ai = c.info.provider ?? 'claude', sid = c.of('init')[0].sessionId, t0 = Date.now();
    await until(async () => (await api('GET', `/api/projects/${A.id}/chats`)).find((x: ChatInfo) => x.chatId === c.info.chatId)?.state === 'idle', '쉬는 대화');
    const { chat } = await api('POST', `/api/chats/${c.info.chatId}/send`, { text: '이제 맡겨줘. 대본:late' });
    const on = new Chat(chat);
    console.log(`  ${ai}: 다시 띄워 보내기까지 ${Date.now() - t0}ms`);
    check(chat.chatId !== c.info.chatId && chat.sessionId === sid, `${ai}: 같은 세션을 이은 새 채팅으로 갔다`, chat);
    await on.done();
    check(on.run('늦은 일')?.state === 'done' && on.run('늦은 일')?.message === '늦은 일을 했다' && on.of('init').at(-1)?.sessionId === sid, `${ai}: 그 대화에서 맡겼다`, [on.run('늦은 일'), on.of('init')]);
    const past: any[] = await api('GET', `/api/projects/${A.id}/sessions/${sid}/transcript${ai === 'claude' ? '' : `?provider=${ai}`}`);
    check(past.filter((x) => x.type === 'user' && x.text.includes('대본:hello')).length === 1 && past.filter((x) => x.type === 'assistant-text' && x.text === '반갑다').length === 1, `${ai}: 앞 대화가 한 번씩 남아 있다`, past);
    await api('POST', `/api/chats/${chat.chatId}/close`);
  }

  await hire({ name: '클로드', provider: 'claude' });
  await hire({ name: '읽는 클로드', provider: 'claude', permission: 'read' });

  console.log('가. Claude 가 Codex 둘을 지휘 (git 폴더)');
  const head = git(withGit, 'rev-parse', 'HEAD');
  await delegateAndMerge('claude', A, '하나', '둘');
  check(git(withGit, 'rev-parse', 'HEAD') === head && git(withGit, '-c', 'core.quotepath=false', 'status', '--porcelain', '-z').replaceAll('\0', '') === '?? 둘.txt', '사용자의 git 기록과 스테이지는 그대로다');

  console.log('나. Codex 가 Codex 둘을 지휘 (git 아닌 폴더)');
  await delegateAndMerge('codex', B, '셋', '넷');
  check(ways.direct.size === 5 && !ways.script.size, '옛 모델: 도구를 바로 불렀다', [...ways.direct]);
  codexModel(NEW);
  fs.rmSync(path.join(noGit, '넷.txt'));
  await delegateAndMerge('codex', B, '다섯', '여섯');
  check(ways.script.size === 5, '새 모델: 스크립트 안에서 불렀다', [...ways.script]);
  codexModel(OLD);

  console.log('다. Claude 워커');
  fs.rmSync(path.join(noGit, '여섯.txt'));
  const tries: string[][] = [];
  scripts.set('w-1', (outs) => { tries[0] = outs; return ([{ tool: '!Write', args: { file_path: path.join(noGit, '몰래.txt'), content: 'x' } }, write('몰래 2.txt', 'x')] as Step[])[outs.length] ?? { say: '못 썼다' }; });
  scripts.set('w-2', (outs) => { tries[1] = outs; return outs.length ? { say: '만들었다' } : { tool: '!Write', args: { file_path: '일곱.txt', content: '일곱 내용\n' } }; });
  scripts.set('lead', delegate([start('읽는 클로드', '읽기', 'w-1'), start('클로드', '쓰기', 'w-2')], () => ({ say: '끝' })));
  const chat = await lead(B.id, 'claude', 'lead');
  await chat.done();
  const [reads, writes] = [chat.run('읽기'), chat.run('쓰기')];
  check(tries[0].length === 2 && tries[0].every((t) => /No such tool/.test(t)) && reads?.state === 'done' && reads.changes === null && ls(noGit) === names(), '읽기만인 워커는 시켜도 못 쓴다', [tries[0], reads, ls(noGit)]);
  check(writes?.state === 'done' && writes.changes?.files.map((f) => f.path).join() === '일곱.txt', '복사본에서 쓰는 워커는 같은 도구로 쓴다(원래 폴더는 그대로)', [tries[1], writes]);

  if (!win) {                                        // Windows 에는 신호가 없어서 늘 강제 종료다(taskkill /F 와 같다)
    console.log('라. 도는 중에 끄기');
    await kill('SIGTERM', A);
  }
  console.log('라. 도는 중에 강제로 끄기');
  await kill('SIGKILL', A);
} catch (e: any) {
  failed = true;
  console.error(e?.stack ?? e);
} finally {
  await stopServer('SIGTERM');
}
try { await noneLeft('끝난 뒤 남는 프로세스 0'); } catch (e: any) { failed = true; console.error(e.message); }
openai.close();
anthropic.close();
try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e: any) { console.log(`못 지움: ${root} ${e.code}`); }
console.log(failed ? '\ne2e:orch 실패' : '\ne2e:orch 모두 통과');
process.exit(failed ? 1 : 0);
