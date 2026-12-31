// 진짜 codex-acp(앱에 넣은 것) + 진짜 Codex 본체를 가짜 모델 서버에 붙여, 서버 API 만으로 채팅 흐름을 본다. 진짜 OpenAI 서버에는 요청하지 않고 로그인도 없다.
// 쓰는 법: CODEX_PATH=<codex 실행 파일> npm run e2e:codex   (없으면 PATH 의 codex. 버전은 0.166.0 이상)
// Codex 설정에는 승인 방식(approval_policy·sandbox_mode)을 적지 않는다 — 새로 깐 Codex 와 같다. 그대로 두면 안 묻고 고친다(어댑터 기본 agent)
// 본 것: 대화 → 명령 승인 허용·거부·세션 허용 → 중단 → 파일 고치기 거부·허용(한글 이름·내용) → 지우기·덮어쓰기·옮기기 카드와 디스크 → 새 서버에서 이어하기(그때도 묻는다)
//   → 지난 세션 목록·기록 → 안 묻게 적은 설정에서도 묻는다 → 서버를 끈 뒤 남는 프로세스 0
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { ChatEvent, ChatInfo } from '../server/chatTypes.ts';
import { defaultConfig, saveConfig } from '../server/config.ts';
import { resolveCommand } from '../server/open.ts';
import { APP, tmpDir } from '../test/helpers.ts';
import { addressIn, enter } from './enter.mjs';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function check(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(`실패: ${what}`);
  console.log(`  통과: ${what}`);
}
async function until<T>(f: () => T | Promise<T>, what: string, ms = 60000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`시간 안에 안 됨: ${what}`);
    await sleep(100);
  }
}

// ── 가짜 Responses 서버 ──
// 마지막 사용자 글의 "@[...]" 가 할 일이다. 도구 결과가 돌아온 수만큼 앞으로 간다. 다 했으면 "끝났다"
type Step = { say?: string; cmd?: string; patch?: string; wait?: number };
const seen: string[] = [];                         // 모델이 받은 사용자 글
function fakeModel(): Promise<{ port: number; close(): void }> {
  let n = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d: Buffer) => chunks.push(d));
    req.on('end', async () => {
      if (req.method !== 'POST' || !/\/responses$/.test((req.url ?? '').split('?')[0])) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}'); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const input: any[] = body.input;
      const textOf = (x: any) => x.content.map((c: any) => c.text ?? '').join('');
      const users = input.map((x, i) => ({ x, i })).filter(({ x }) => x.type === 'message' && x.role === 'user');
      const last = users.at(-1);
      const text = last ? textOf(last.x) : '';
      if (!/generate a very short title/.test(text)) seen.push(text); // Codex 가 첫 글 뒤에 따로 보내는 제목 짓기 요청은 세지 않는다
      const at = text.lastIndexOf('@[');
      const steps: Step[] = at < 0 ? [] : JSON.parse(text.slice(at + 1));
      const step = steps[last ? input.slice(last.i + 1).filter((x) => /_call_output$/.test(x.type)).length : 0];
      const id = `r${++n}`;
      const send = (e: { type: string; [k: string]: unknown }) => { if (!res.destroyed) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      send({ type: 'response.created', response: { id } });
      if (step?.wait) await Promise.race([sleep(step.wait), new Promise((r) => res.once('close', r))]);
      const say = step ? step.say : '끝났다';
      if (say) {
        const item = { type: 'message', role: 'assistant', id: `m${n}`, content: [{ type: 'output_text', text: '' }] };
        send({ type: 'response.output_item.added', output_index: 0, item });
        for (const delta of say.match(/.{1,4}/gsu) ?? []) send({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta });
        item.content[0].text = say;
        send({ type: 'response.output_item.done', output_index: 0, item });
      }
      if (step?.cmd) {
        // 명령 도구의 이름과 칸은 OS·버전마다 다르다 → 받은 도구 설명에서 고른다. 샌드박스 밖 실행을 부탁해서 늘 승인을 묻게 한다
        const tools = JSON.stringify([body.tools, input.filter((x) => x.type === 'additional_tools')]);
        const name = tools.includes('exec_command') ? 'exec_command' : 'shell_command';
        const command = name === 'exec_command' ? { cmd: step.cmd } : { command: step.cmd };
        send({ type: 'response.output_item.done', item: { type: 'function_call', call_id: `c${n}`, name, arguments: JSON.stringify({ ...command, sandbox_permissions: 'require_escalated', justification: '파일을 만들려고' }) } });
      }
      if (step?.patch) send({ type: 'response.output_item.done', item: { type: 'custom_tool_call', call_id: `c${n}`, name: 'apply_patch', input: step.patch } });
      send({ type: 'response.completed', response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as any).port, close: () => { server.closeAllConnections(); server.close(); } })));
}
const task = (say: string, steps: Step[]) => `${say} @${JSON.stringify(steps)}`;

// ── 프로세스 ── 우리 어댑터와 Codex 본체의 pid. 시작 전에 이미 있던 것은 뺀다
const ADAPTER = path.join('vendor', 'codex-acp', 'index.js');
function codexProcesses(): string[] {
  const list = process.platform === 'win32'
    ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'], { encoding: 'utf8', maxBuffer: 1 << 26 })
    : execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return list.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes(ADAPTER) || /codex(\.exe|\.js)?["']?\s.*\bapp-server\b/.test(l));
}

// ── 서버 ── tsx 를 거치지 않고 node 로 바로 띄운다: stop 이 서버 자신을 끝내야 한다(tsx 가 감싸면 Windows 에서는 껍데기만 죽는다).
// Linux 는 SIGTERM(정리하고 끔), Windows 는 강제 종료다 — 그때도 어댑터는 stdin 이 닫혀 스스로 끝나야 한다
async function startServer(more: Record<string, string>): Promise<{ base: string; auth: Record<string, string>; stop(): Promise<void> }> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], { cwd: APP, env: { ...process.env, ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
  const at = await until(() => {
    if (child.exitCode !== null) throw new Error(`서버가 끝났다: ${out}`);
    return addressIn(out);
  }, '서버가 뜸');
  return { base: at.base, auth: await enter(at.url), stop: async () => { child.kill(); await exited; } };
}

// ── 서버 API ──
class Client {
  constructor(readonly base: string, readonly auth: Record<string, string>) {}
  async call(method: string, url: string, body?: unknown): Promise<any> {
    const res = await fetch(this.base + url, { method, headers: { ...this.auth, 'X-Plenum': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${JSON.stringify(data)}`);
    return data;
  }
  async chat(body: { text: string; resume?: string }): Promise<Chat> {
    const { chat } = await this.call('POST', '/api/projects/p1/chats', { provider: 'codex', ...body });
    return new Chat(this, chat);
  }
}
class Chat {
  events: ChatEvent[] = [];
  private stop = new AbortController();
  constructor(readonly api: Client, readonly info: ChatInfo) { void this.listen().catch(() => {}); }
  private async listen() {
    const res = await fetch(`${this.api.base}/api/chats/${this.info.chatId}/events?after=0`, { headers: this.api.auth, signal: this.stop.signal });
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
  texts() { return this.of('assistant-text').map((e) => e.text); }
  // n 번째 턴이 끝날 때까지
  async turn(n: number) {
    await until(() => { const bad = this.of('notice').find((e) => e.level === 'error'); if (bad) throw new Error(`오류 알림: ${bad.message}`); return this.of('result').length >= n; }, `${n}번째 턴 끝`);
    return this.of('result')[n - 1];
  }
  async card(n: number) {
    const e = await until(() => this.of('card')[n], `${n + 1}번째 카드`);
    if (e.card.kind !== 'permission') throw new Error(`승인 카드가 아니다: ${JSON.stringify(e.card)}`);
    return e.card;
  }
  send(text: string) { return this.api.call('POST', `/api/chats/${this.info.chatId}/send`, { text }); }
  reply(requestId: string, action: string) { return this.api.call('POST', `/api/chats/${this.info.chatId}/respond`, { requestId, action }); }
  interrupt() { return this.api.call('POST', `/api/chats/${this.info.chatId}/interrupt`); }
  done() { this.stop.abort(); }
}

const codex = process.env.CODEX_PATH || resolveCommand('codex');
if (!codex) { console.error('codex 를 못 찾았다. CODEX_PATH 에 실행 파일 경로를 넣는다'); process.exit(1); }
const before = new Set(codexProcesses().map((l) => l.split(' ')[0]));
const left = () => codexProcesses().filter((l) => !before.has(l.split(' ')[0]));
const root = tmpDir('홍길동 진짜 코덱스-');
const project = path.join(root, '내 프로젝트');
const cfgDir = path.join(root, '설정');
const codexHome = path.join(root, 'codex-home');
for (const d of [project, codexHome]) fs.mkdirSync(d);
saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: '내 프로젝트', path: project, source: 'local' }] }, cfgDir);
const model = await fakeModel();
// 어댑터는 채팅마다 새로 떠서 이 파일을 읽는다 → 서버를 다시 띄우지 않고 바꿀 수 있다
const codexConfig = (more = '') => fs.writeFileSync(path.join(codexHome, 'config.toml'), `model = "gpt-6.2-sol"
model_provider = "fake"
${more}[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${model.port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`);
codexConfig();
const env = {
  PLENUM_CONFIG_DIR: cfgDir, PLENUM_PORT: '0', CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: codexHome, CODEX_PATH: codex, PLENUM_CODEX_ACP: '',
  OPENAI_API_KEY: '', CODEX_API_KEY: '', NO_BROWSER: '1', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
};
const made = (f: string) => fs.existsSync(path.join(project, f));
const make = (f: string): Step => ({ cmd: `echo hi > ${f}` });

let server: Awaited<ReturnType<typeof startServer>> | null = null;
let failed = false;
try {
  server = await startServer(env);
  let api = new Client(server.base, server.auth);
  const p = (await api.call('GET', '/api/providers')).providers.find((x: any) => x.id === 'codex');
  console.log(`codex ${p.version} (${p.login})`);
  check(p.installed && p.problem === null, '감지: 깔림, 문제 없음');

  console.log('대화');
  const chat = await api.chat({ text: '안녕 하나' });
  await chat.turn(1);
  check(chat.texts().join() === '끝났다', '답이 온다');
  check(chat.of('init')[0]?.version === '2.18.0' && chat.of('init')[0].permissionMode === 'read-only', '어댑터 2.18.0, 승인 방식 read-only');

  console.log('승인');
  await chat.send(task('만들어', [{ say: '만들겠다', ...make('a.txt') }, { say: '만들었다' }]));
  const a = await chat.card(0);
  check(!made('a.txt') && JSON.stringify(a.input).includes('a.txt'), '허용 전에는 실행하지 않고, 카드에 명령이 보인다');
  check(a.sessionAllow === true, '이 세션 동안 허용이 있다');
  await chat.reply(a.requestId, 'allow');
  await chat.turn(2);
  check(made('a.txt') && chat.texts().includes('만들었다'), '허용하면 실행되고 이어진다');

  await chat.send(task('또 만들어', [make('b.txt')]));
  await chat.reply((await chat.card(1)).requestId, 'deny');
  await chat.turn(3);
  check(!made('b.txt'), '거부하면 실행하지 않는다');

  await chat.send(task('세 번', [make('c.txt'), make('c.txt'), make('d.txt')]));
  await chat.reply((await chat.card(2)).requestId, 'allow-session');
  const d = await chat.card(3);
  check(made('c.txt') && chat.of('autoAllowed').length === 1, '세션 허용한 같은 명령은 묻지 않는다');
  check(JSON.stringify(d.input).includes('d.txt') && !made('d.txt'), '다른 명령은 묻는다');
  await chat.reply(d.requestId, 'allow');
  await chat.turn(4);
  check(made('d.txt') && chat.of('card').length === 4, '네 번만 물었다');

  console.log('중단');
  await chat.send(task('오래', [{ wait: 120000 }]));
  await until(() => seen.at(-1)?.startsWith('오래'), '모델이 받음');
  await chat.interrupt();
  await chat.turn(5);
  const list: ChatInfo[] = await until(async () => { const l = await api.call('GET', '/api/projects/p1/chats'); return l[0]?.state === 'idle' && l; }, 'idle');
  check(list.length === 1, '중단하면 턴이 끝난다');
  await chat.send('이어서 말해');
  await chat.turn(6);
  check(chat.texts().at(-1) === '끝났다', '중단 뒤에도 이어진다');

  console.log('파일 고치기');
  const file = path.join(project, '할 일.txt');
  const was = '우유 사기\n숙제 하기\n';
  fs.writeFileSync(file, was);
  const patchOf = (...lines: string[]) => ['*** Begin Patch', ...lines, '*** End Patch', ''].join('\n');
  const patch = patchOf('*** Update File: 할 일.txt', '@@', ' 우유 사기', '-숙제 하기', '+숙제 다 했다');
  await chat.send(task('고쳐', [{ patch }]));
  const no = await chat.card(4);
  const edited = no.changes?.[0];
  check(no.changes?.length === 1 && edited?.op === 'update' && edited.old.includes('숙제 하기') && edited.new.includes('숙제 다 했다') && path.basename(edited.path) === '할 일.txt', '카드에 무엇이 어떻게 바뀌는지 보인다');
  await chat.reply(no.requestId, 'deny');
  await chat.turn(7);
  check(fs.readFileSync(file, 'utf8') === was, '거부하면 파일이 그대로다');
  await chat.send(task('다시 고쳐', [{ patch }]));
  await chat.reply((await chat.card(5)).requestId, 'allow');
  await chat.turn(8);
  check(fs.readFileSync(file, 'utf8') === '우유 사기\n숙제 다 했다\n', '허용하면 그 줄만 바뀐다');

  console.log('지우기·덮어쓰기·옮기기');
  const long = (first: string, last: string) => [first, ...Array.from({ length: 20 }, (_, i) => `줄 ${i}`), last, ''].join('\n');
  const files: Record<string, string> = { '지울 것.txt': '하나\n둘\n', '빈 것.txt': '', '덮을 것.txt': '옛것\n', '이름 전.txt': '그대로\n', '옮길 것.txt': '가\n나\n', '있던 것.txt': '없어질 내용\n', '긴 것.txt': long('처음', '끝') };
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(project, f), t);
  const disk = () => Object.fromEntries(fs.readdirSync(project).filter((f) => f in files || f === '이름 뒤.txt').map((f) => [f, fs.readFileSync(path.join(project, f), 'utf8')]));
  const same = (a: object, b: object) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
  const all = patchOf('*** Delete File: 지울 것.txt', '*** Delete File: 빈 것.txt', '*** Add File: 덮을 것.txt', '+새것', '*** Update File: 이름 전.txt', '*** Move to: 이름 뒤.txt', '@@', ' 그대로',
    '*** Update File: 옮길 것.txt', '*** Move to: 있던 것.txt', '@@', ' 가', '-나', '+다', '*** Update File: 긴 것.txt', '@@', '-처음', '+첫 줄', ' 줄 0', '@@', ' 줄 19', '-끝', '+마지막');
  await chat.send(task('여럿', [{ patch: all }]));
  const many = await chat.card(6);
  const got = Object.fromEntries((many.changes ?? []).map((c) => [path.basename(c.path), [c.op, c.from ? path.basename(c.from) : '', c.replaces ?? '', c.old, c.new]]));
  const want: Record<string, string[]> = {
    '지울 것.txt': ['delete', '', '', '하나\n둘\n', ''], '빈 것.txt': ['delete', '', '', '', ''], '덮을 것.txt': ['add', '', 'yes', '', '새것\n'],
    '이름 뒤.txt': ['move', '이름 전.txt', '', '', ''], '있던 것.txt': ['move', '옮길 것.txt', 'yes', '가\n나\n', '가\n다\n'],
  };
  const { '긴 것.txt': two, ...rest } = got;
  if (!same(rest, want)) console.error(JSON.stringify(many.changes, null, 1));
  check(same(rest, want), '카드가 지움·빈 파일 지움·덮어씀·이름만 바꿈·있는 파일 위로 옮김을 가른다');
  check(two?.[0] === 'update' && two[3].includes('처음') && two[3].includes('\n⋯\n') && two[4].includes('마지막') && !two[3].includes('줄 10'), '떨어진 두 곳을 고쳐도 파일은 하나로 보인다');
  await chat.reply(many.requestId, 'deny');
  await chat.turn(9);
  check(same(disk(), files), '거부하면 모두 그대로다');
  await chat.send(task('여럿 다시', [{ patch: all }]));
  await chat.reply((await chat.card(7)).requestId, 'allow');
  await chat.turn(10);
  check(same(disk(), { '덮을 것.txt': '새것\n', '이름 뒤.txt': '그대로\n', '있던 것.txt': '가\n다\n', '긴 것.txt': long('첫 줄', '마지막') }), '허용하면 카드에 적힌 대로 된다');

  console.log('새 서버');
  const sid = list[0].sessionId!;
  chat.done();
  await server.stop();
  server = null;
  await until(() => !left().length, '첫 서버의 프로세스가 다 끝남', 20000);
  check(true, '서버를 끄면 남는 프로세스 0');
  server = await startServer(env);
  api = new Client(server.base, server.auth);
  const row = await until(async () => (await api.call('GET', '/api/sessions')).projects[0].sessions.find((s: any) => s.id === sid), '목록에 나옴');
  check(row.provider === 'codex' && row.title === '안녕 하나' && row.running === null, '지난 세션 목록에 나온다');
  const past: any[] = await api.call('GET', `/api/projects/p1/sessions/${sid}/transcript?provider=codex`);
  check(past[0]?.text === '안녕 하나' && past.filter((x) => x.type === 'user').length === 10 && past.some((x) => x.type === 'tools'), '지난 기록이 보인다');
  check((await api.call('GET', '/api/sessions')).projects[0].sessions[0].lastAt === row.lastAt, '기록을 봐도 마지막 시각은 그대로다');
  const n = seen.length;
  const again = await api.chat({ text: '다시 왔다', resume: sid });
  await again.turn(1);
  check(again.texts().join() === '끝났다' && seen.length === n + 1, '이어하기가 된다');
  check((await api.call('GET', `/api/projects/p1/sessions/${sid}/transcript`)).length === past.length, '이어한 채팅의 앞 기록이 같다');
  check('codex' in (await api.call('GET', '/api/limits')).providers, '한도 칸이 있다');
  // 파일 고치기와 샌드박스 밖 명령이 모두 카드로 오고, 거부하면 아무것도 안 바뀐다
  const asks = async (c: Chat, turns: number, name: string) => {
    const was = fs.readFileSync(file, 'utf8');
    await c.send(task('고쳐', [{ patch: patchOf('*** Update File: 할 일.txt', '@@', '-우유 사기', '+빵 사기') }]));
    const e = await c.card(0);
    check(e.changes?.[0]?.op === 'update' && fs.readFileSync(file, 'utf8') === was, `${name}: 고치기 전에 묻는다`);
    await c.reply(e.requestId, 'deny');
    await c.turn(turns + 1);
    await c.send(task('만들어', [make('e.txt')]));
    const x = await c.card(1);
    await c.reply(x.requestId, 'deny');
    await c.turn(turns + 2);
    check(fs.readFileSync(file, 'utf8') === was && !made('e.txt') && c.of('card').length === 2, `${name}: 샌드박스 밖 명령도 묻고, 거부하면 디스크가 그대로다`);
    check(c.of('init').every((i) => i.permissionMode === 'read-only'), `${name}: 승인 방식 read-only`);
  };
  await asks(again, 1, '이어한 세션');
  again.done();

  console.log('안 묻게 적은 설정');
  codexConfig('approval_policy = "never"\nsandbox_mode = "danger-full-access"\n');
  const never = await api.chat({ text: '안녕' });
  await never.turn(1);
  await asks(never, 1, 'never + danger-full-access');
  never.done();
} catch (e: any) {
  failed = true;
  console.error(e?.stack ?? e);
} finally {
  await server?.stop();
  model.close();
}
try {
  await until(() => !left().length, '남는 프로세스 0', 20000);
  console.log('  통과: 끝난 뒤 남는 프로세스 0');
} catch { failed = true; console.error(`실패: 남은 프로세스\n${left().join('\n')}`); }
try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows: 닫히는 중인 파일 */ }
console.log(failed ? '\ne2e:codex 실패' : '\ne2e:codex 모두 통과');
process.exit(failed ? 1 : 0);
