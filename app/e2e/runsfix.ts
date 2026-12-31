// 맡길 AI 등록과 맡긴 일 화면 (실패하면 종료 코드 1). 서버의 지휘 부분은 가짜다: 진짜 서버 앞에 서서 그 라우트만 대신 답하고,
// run 이벤트는 브라우저의 EventSource 로 밀어 넣는다. 채팅은 가짜 claude 로 진짜 서버가 돈다.
// 쓰는 법: npm run e2e · 따로: npx vite build && npx tsx e2e/runsfix.ts [그림 폴더]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Locator, type Page } from 'playwright';
import { createHandler } from '../server/app.ts';
import type { Card, Change, HiredWorker, ProviderInfo, RunInfo } from '../server/chatTypes.ts';
import { makeFakeStreamClaude } from '../test/fakeclaudeStream.ts';
import { next, placeholders, say, stepsScript, turnEnd, use, used } from './chatfix.ts';

const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const root = fs.mkdtempSync(path.join(os.tmpdir(), '홍길동 맡긴 일-'));
const projDir = path.join(root, '영상 편집'), claudeHome = path.join(root, 'claude home');
for (const d of [projDir, claudeHome]) fs.mkdirSync(d);
const fake = makeFakeStreamClaude(path.join(root, '가짜'));
const env = fake.env({ extra: { CLAUDE_CONFIG_DIR: claudeHome } });
const handler = createHandler({ cfgDir: path.join(root, '설정'), env, claudeHome, launcher: async () => ({ ok: true }) as const });

// ── 가짜 지휘 서버 ──────────────────────────────────────
const model = (id: string, label: string, isDefault = false) => ({ id, label, efforts: ['low', 'medium', 'high'], isDefault });
const CLAUDE_AI: ProviderInfo = { id: 'claude', name: 'Claude Code', installed: true, version: '2.1.323', minVersion: null, login: 'ok', problem: null, hint: null, models: [], effortSelect: false, warnings: [] };
const CODEX_AI: ProviderInfo = { id: 'codex', name: 'Codex', installed: true, version: '0.180.0', minVersion: null, login: 'ok', problem: null, hint: null, models: [model('m-large', '큰 모델', true), model('m-small', '작은 모델')], effortSelect: true, warnings: [] };
const NO_CODEX: ProviderInfo = { ...CODEX_AI, installed: false, version: null, login: 'unknown', problem: 'not-installed', hint: 'Codex를 먼저 설치한다', models: [] };
let providers = [CLAUDE_AI, CODEX_AI];
let workers: HiredWorker[] = [];
let test: { ok: boolean; message: string; seconds: number } = { ok: true, message: '', seconds: 2 };
const runs = new Map<string, RunInfo>();
let log: { url: string; method: string; body: any }[] = [];
let hold: Promise<void> | null = null;         // 답을 붙들어 둔다
let refuse: { status: number; body: unknown } | null = null; // 다음 요청 하나를 거절한다
let listed = 0;                                // 맡긴 일 목록을 읽은 횟수
let down = false;                              // 서버가 꺼진 척
const sockets = new Set<import('node:net').Socket>();
let n = 0;
async function orchestra(req: http.IncomingMessage, url: URL): Promise<[number, unknown] | null> {
  const p = url.pathname.split('/').slice(2).map(decodeURIComponent), m = req.method!;
  if (p[0] === 'providers') return [200, { providers }];
  const mine = p[0] === 'workers' || p[0] === 'runs' || (p[0] === 'projects' && p[2] === 'runs') || (p[0] === 'chats' && p[1]?.startsWith('w-'));
  if (!mine) return null;
  let text = '';
  for await (const c of req) text += c;
  const body = text ? JSON.parse(text) : null;
  assert.equal(req.headers['x-plenum'], '1', `${url.pathname}: X-Plenum 헤더가 없다`);
  if (m !== 'GET') log.push({ url: url.pathname, method: m, body });
  if (hold) await hold;
  if (refuse) { const r = refuse; refuse = null; return [r.status, r.body]; }
  if (p[0] === 'workers') {
    if (p[1] === 'test') return [200, test];
    if (m === 'POST') workers = [...workers, { id: `h${++n}`, ...body }];
    if (m === 'PUT') workers = workers.map((w) => (w.id === p[1] ? { id: w.id, ...body } : w));
    if (m === 'DELETE') workers = workers.filter((w) => w.id !== p[1]);
    return [200, { workers }];
  }
  if (p[0] === 'projects') { listed++; return [200, { runs: url.searchParams.get('session') ? [...runs.values()] : [] }]; }
  if (p[0] === 'chats') return [200, {}];
  const r = runs.get(p[1]);
  if (!r) return [404, { error: '없는 일' }];
  const put = (o: Partial<RunInfo>) => { const x = { ...r, ...o }; runs.set(x.id, x); return [200, { run: x }] as [number, unknown]; };
  switch (p[2]) {
    case 'stop': return put({ state: 'stopped', reason: 'user-stopped', endedAt: Date.now(), activity: null, card: null, ask: null, chatId: null });
    case 'merge': return put({ ask: { requestId: `ask-${++n}`, kind: 'merge', changes: DIFF, more: 0 } });
    case 'reply': return put({ ask: null, ...(body.action === 'allow' && r.ask!.kind === 'merge' ? { changes: { ...r.changes!, merge: 'merged', undoable: true, conflicts: [] } } : {}) });
    case 'by-hand': return put({ changes: { ...r.changes!, merge: 'by-hand', conflicts: [] } });
    case 'open': return put({});
    case 'undo': return put({ changes: { ...r.changes!, merge: 'undone', undoable: false } });
    case 'discard': if (r.changes?.merge === 'pending' && !body?.force) return [409, { error: '안 합친 변경이 있다', reason: 'unmerged' }]; runs.delete(r.id); return [200, { ok: true }];
    case 'changes': return [200, { changes: [...DIFF, { path: 'src/뒤.ts', op: 'add', old: '', new: '마지막 파일\n' }], more: 0 }];
  }
  return [404, { error: '없는 주소' }];
}
const server = http.createServer((req, res) => {
  if (down) { req.socket.destroy(); return; }
  const url = new URL(req.url!, 'http://x');
  void (url.pathname.startsWith('/api/') ? orchestra(req, url) : Promise.resolve(null)).then((r) => {
    if (!r) return handler(req, res);
    res.writeHead(r[0], { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r[1]));
  }).catch((e) => { errors.push(`가짜 서버: ${e.stack}`); res.destroy(); });
});
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', () => ok()); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const H = { 'Content-Type': 'application/json', 'X-Plenum': '1' };
const proj = await (await fetch(`${base}/api/projects`, { method: 'POST', headers: H, body: JSON.stringify({ kind: 'local', path: projDir }) })).json();
const newUrl = `${base}/#/project/${encodeURIComponent(proj.id)}/new`;

// ── 자료 ──────────────────────────────────────────────
const DIFF: Change[] = [
  { path: 'src/자막.ts', op: 'update', old: 'const shift = 0;\n', new: 'const shift = 0.42;\n' },
  { path: 'src/자막.test.ts', op: 'add', old: '', new: "it('밀린 만큼 당긴다', () => {\n  expect(shift).toBe(0.42);\n});\n" },
];
const FILES = DIFF.map(({ path, op }) => ({ path, op: op as 'add' | 'update' }));
const run = (id: string, o: Partial<RunInfo> = {}): RunInfo => ({
  id, worker: 'Codex', provider: 'codex', model: 'm-large', permission: 'copy', title: `일 ${id}`, task: '## 할 일\n자막을 0.42초 당긴다.', state: 'running', reason: null,
  startedAt: Date.now() - 47000, endedAt: null, activity: null, message: null, chatId: `w-${id}`, card: null, ask: null, changes: null, notes: [], ...o,
});
const over = (id: string, o: Partial<RunInfo> = {}): RunInfo => { const at = Date.now(); return run(id, { state: 'done', startedAt: at - 68000, endedAt: at, chatId: null, message: '자막 312줄을 확인하고 **0.42초** 당겼다.\n\n- 테스트 3개 통과', ...o }); };
const changes = (o: Partial<NonNullable<RunInfo['changes']>> = {}) => ({ files: FILES, merge: 'pending' as const, conflicts: [], undoable: false, leftover: 0, ...o });
const permission: Card = { kind: 'permission', requestId: 'perm-1', toolName: 'execute', input: { command: 'npm install srt-parser' }, sessionRules: [], sessionAllow: false };

// ── 브라우저 ───────────────────────────────────────────
const T = { timeout: 20000 };
const browser = await chromium.launch();
const errors: string[] = [];
async function open(width = 1440): Promise<Page> {
  const p = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: 'dark', deviceScaleFactor: shots ? 2 : 1 });
  p.on('pageerror', (e) => errors.push(e.message));
  // window.push(run)·gone(지운 일): 이 대화의 이벤트로 넣는다. 번호는 마지막 진짜 번호 뒤의 소수라 진짜 이벤트를 막지 않는다
  await p.addInitScript(() => {
    let send: ((m: MessageEvent) => void) | null = null, seq = 0;
    window.EventSource = class extends EventSource {
      set onmessage(f: (m: MessageEvent) => void) {
        send = f;
        super.onmessage = (m) => { seq = Math.max(seq, JSON.parse(m.data).seq); f(m); };
      }
    };
    (window as any).put = (ev: object) => { seq += 0.0001; send!(new MessageEvent('message', { data: JSON.stringify({ seq, at: Date.now(), ...ev }) })); };
    (window as any).push = (run: unknown) => (window as any).put({ type: 'run', run });
    (window as any).gone = (runId: string) => (window as any).put({ type: 'run-gone', runId });
  });
  return p;
}
let page = await open();
let done = 0;
const pass = (s: string) => { done++; console.log(`  ✓ ${s}`); };
const push = async (...rs: RunInfo[]) => { for (const r of rs) { runs.set(r.id, r); await page.evaluate((x) => (window as any).push(x), r); } };
const row = (id: string) => page.locator(`[data-testid=run][data-run="${id}"]`);
const btn = (l: Locator, name: string) => l.getByRole('button', { name, exact: true });
const buttons = (l: Locator) => l.locator('.r-acts button').allInnerTexts();
const panel = () => page.getByTestId('runs');
const line = () => page.getByTestId('runs-line');
const calls = () => { const l = log.map((x) => `${x.method} ${x.url}${x.body && Object.keys(x.body).length ? ` ${JSON.stringify(x.body)}` : ''}`); log = []; return l; };
const until = async (f: () => boolean | Promise<boolean>, what: string) => { for (const end = Date.now() + 20000; !(await f()); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, what); };
const answer = (accept: boolean) => { const said: string[] = []; page.once('dialog', (d) => { said.push(d.message()); void (accept ? d.accept() : d.dismiss()); }); return said; };
const shot = async (name: string) => { if (!shots) return; await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(250); await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
// 가로 넘침 0, 카드 단추가 화면 안
async function fits(where: string, widths = [1440, 1200, 1199, 900, 720, 390]) {
  const was = page.viewportSize()!;
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(120);
    const narrow = await line().count() > 0 && await panel().count() === 0;
    if (narrow) await line().click();
    const r = await page.evaluate(() => {
      const w = window.innerWidth, out: string[] = [];
      for (const e of document.querySelectorAll<HTMLElement>('.r-scroll, .r-top, .r-run, .r-run .btn, .r-run .c-card, .r-text, .r-bar, .r-form, .r-form .btn, .r-perm, .r-helper, .r-helper .btn, .composer, .bar-top > *')) {
        const b = e.getBoundingClientRect();
        if (b.width && (b.right > w + 0.5 || b.left < -0.5 || (e.scrollWidth > e.clientWidth + 1 && !e.matches('.bar-top > *')))) out.push(`${e.className}: ${Math.round(b.left)}~${Math.round(b.right)}, 안 ${e.scrollWidth}/${e.clientWidth}`);
      }
      return { sw: document.documentElement.scrollWidth, w, out };
    });
    assert.ok(r.sw <= r.w, `${where} ${width}px: 가로 스크롤 (${r.sw})`);
    assert.deepEqual(r.out, [], `${where} ${width}px: 넘친다`);
    // 카드 단추는 스크롤하면 화면 안에 다 들어온다
    for (const b of await page.locator('.r-run .c-acts button').all()) {
      await b.scrollIntoViewIfNeeded();
      const x = (await b.boundingBox())!;
      assert.ok(x.x >= 0 && x.x + x.width <= width && x.y >= 0 && x.y + x.height <= 900, `${where} ${width}px: 카드 단추가 화면 밖`);
    }
    if (narrow) { await page.keyboard.press('Escape'); await panel().waitFor({ state: 'detached', ...T }); }
  }
  await page.setViewportSize(was);
  await page.waitForTimeout(120);
}
const script = (name: string, sid: string, steps: Parameters<typeof stepsScript>[2]) => { const f = path.join(root, `${name}.jsonl`); stepsScript(f, sid, steps); env.FAKE_STREAM_SCRIPT = f; };
async function start(text: string) {
  await page.goto('about:blank');
  await page.goto(newUrl);
  await page.getByLabel('메시지', { exact: true }).fill(text);
  await page.locator('.composer').getByRole('button', { name: '보내기' }).click();
}
const idle = () => page.locator('[data-testid=chat-status][data-state=idle]').waitFor({ state: 'attached', ...T });

try {
  // ── (1) 처음 상태 → 클릭 3번 안에 등록 요청 ──
  await page.goto(newUrl);
  let clicks = 0;
  const click = async (l: Locator) => { clicks++; await l.click(T); };
  await click(page.getByTestId('helper-invite').getByRole('link'));
  await btn(page.locator('.settings'), 'AI 추가').waitFor(T);
  assert.deepEqual(await page.locator('.settings nav a').allInnerTexts(), ['일반', '프로젝트', 'AI 연결', '맡길 AI', 'kit', 'kit 워커']);
  await shot('helpers-1-empty');
  await fits('등록 빈 화면');
  await click(btn(page.locator('.settings'), 'AI 추가'));
  const form = page.getByTestId('helper-form'), name = form.getByLabel('이름');
  await page.locator('.ai-cards[data-checking=false]').waitFor(T);
  assert.deepEqual([await name.inputValue(), await form.getByRole('radio', { name: 'Codex' }).isChecked(), await form.getByLabel('모델').inputValue(), await btn(form, '코드 구현').getAttribute('aria-pressed'), await form.getByRole('radio', { name: '따로 복사본에서 쓰기' }).isChecked()],
    ['Codex', true, '', 'true', true], '칸이 미리 채워지지 않았다');
  assert.ok((await form.innerText()).includes('묻지 않고 일을 시작한다'));
  await shot('helpers-2-form');
  await page.setViewportSize({ width: 1366, height: 640 });
  const foot = (await btn(form, '시험하고 추가').boundingBox())!;
  assert.ok(foot.y + foot.height <= 640, '낮은 화면에서 추가 단추가 안 보인다');
  await page.setViewportSize({ width: 1440, height: 900 });
  await fits('추가 칸');
  test = { ok: false, message: 'Codex가 답하지 않았다', seconds: 30 };
  await click(btn(form, '시험하고 추가'));
  await page.getByTestId('test-failed').filter({ hasText: 'Codex가 답하지 않았다' }).waitFor(T);
  assert.ok(clicks <= 3, `클릭 ${clicks}번`);
  for (const el of [page.getByTestId('test-failed'), btn(form, '그래도 추가')]) assert.ok(await el.evaluate((n) => {
    const r = n.getBoundingClientRect(), top = document.elementFromPoint(r.x + 20, r.y + r.height / 2);
    return r.bottom <= innerHeight && !!top && n.contains(top);
  }), '실패한 이유나 단추가 가려졌다');
  assert.deepEqual(calls(), ['POST /api/workers/test {"provider":"codex","model":null,"effort":null}']);
  await shot('helpers-3-failed');
  await fits('시험 실패');
  await btn(form, '그래도 추가').click();
  await page.getByTestId('helper').waitFor(T);
  assert.deepEqual(calls(), ['POST /api/workers {"name":"Codex","provider":"codex","model":null,"effort":null,"job":"코드 구현","permission":"copy","enabled":true}']);
  pass('(1) 처음 → 클릭 3번에 시험 요청, 실패하면 이유와 "그래도 추가"');

  // ── (2) 둘째: 이름이 겹치지 않고, 일을 고르면 권한이 따라가고, 시험을 취소할 수 있고, 되면 바로 추가 ──
  test = { ok: true, message: '', seconds: 2 };
  await btn(page.locator('.settings'), 'AI 추가').click();
  assert.equal(await name.inputValue(), 'Codex 2');
  await btn(form, '검토·조사').click();
  assert.equal(await form.getByRole('radio', { name: '읽기만' }).isChecked(), true, '검토·조사인데 권한이 읽기만이 아니다');
  await form.getByRole('radio', { name: '이 폴더에 바로 쓰기' }).check();
  await btn(form, '코드 구현').click();
  await btn(form, '검토·조사').click();
  assert.equal(await form.getByRole('radio', { name: '이 폴더에 바로 쓰기' }).isChecked(), true, '직접 고른 권한을 바꿨다');
  await form.getByRole('radio', { name: 'Claude' }).check();
  assert.equal(await name.inputValue(), 'Claude', 'AI 를 바꿨는데 이름이 그대로다');
  await form.getByRole('radio', { name: 'Codex' }).check();
  await name.fill('codex');
  await form.getByText('같은 이름이 이미 있다').waitFor(T);
  assert.equal(await btn(form, '시험하고 추가').isDisabled(), true);
  await name.fill('검토 담당');
  await btn(form, '직접 쓰기').click();
  await form.getByText('하는 일을 적는다').waitFor(T);
  await form.getByLabel('하는 일 직접 쓰기').fill('자막 검토');
  await form.getByRole('radio', { name: '읽기만' }).check();
  let free!: () => void;
  hold = new Promise((r) => { free = r; });
  await btn(form, '시험하고 추가').click();
  await form.getByText('답을 기다리는 중…').waitFor(T);
  assert.equal(await name.isDisabled(), true);
  await btn(form, '취소').click();
  free(); hold = null;
  await btn(form, '시험하고 추가').waitFor(T);
  await page.waitForTimeout(150);
  assert.equal(workers.length, 1, '취소한 시험이 끝나고 추가됐다');
  calls();
  await btn(form, '시험하고 추가').click();
  await page.getByText('"검토 담당" 추가했다. 시험도 잘 됐다').waitFor(T);
  assert.deepEqual(calls().map((x) => x.split(' ').slice(0, 2).join(' ')), ['POST /api/workers/test', 'POST /api/workers']);
  pass('(2) 이름 자동·겹침, 일 → 권한, 직접 고른 권한은 그대로, 시험 취소, 성공하면 추가');

  // ── (3) 목록: 켬·끔, 고치기(AI 가 그대로면 시험 안 함), 지우기 ──
  const helper = (t: string) => page.getByTestId('helper').filter({ hasText: t });
  await helper('검토 담당').getByRole('switch').click();
  await helper('검토 담당').getByText('끔').waitFor(T);
  assert.equal(workers[1].enabled, false);
  await shot('helpers-4-list');
  await fits('목록');
  calls();
  await page.getByRole('button', { name: '검토 담당 고치기' }).click();
  await btn(form, '저장').waitFor(T);
  await name.fill('검토');
  await btn(form, '저장').click();
  await helper('자막 검토').filter({ hasText: '검토' }).waitFor(T);
  await page.getByText('"검토" 저장했다').waitFor(T);
  assert.deepEqual(calls().map((x) => x.split(' ')[0]), ['PUT'], 'AI 를 안 바꿨는데 시험했다');
  await page.getByRole('button', { name: '검토 고치기' }).click();
  await form.getByLabel('모델').selectOption('m-small');
  await btn(form, '시험하고 저장').waitFor(T);
  await btn(form, '취소').click();
  const asked = answer(true);
  await page.getByRole('button', { name: '검토 지우기' }).click();
  await helper('자막 검토').waitFor({ state: 'detached', ...T });
  assert.match(asked[0], /"검토"/);
  assert.equal(workers.length, 1);
  await page.goto(newUrl);
  await page.locator('.ai-cards').waitFor(T);
  await page.waitForTimeout(200);
  assert.equal(await page.getByTestId('helper-invite').count(), 0, '등록했는데 안내가 남았다');
  pass('(3) 켬·끔, 고치기는 AI·모델이 바뀔 때만 시험, 지우기 확인, 등록하면 새 세션 안내가 없다');

  // ── (4) 못 쓰는 AI 는 못 고른다 ──
  providers = [CLAUDE_AI, NO_CODEX]; workers = [];
  await page.goto('about:blank');
  await page.goto(`${base}/#/settings/helpers`);
  await btn(page.locator('.settings'), 'AI 추가').click();
  await form.getByTestId('ai-problem').filter({ hasText: 'Codex — 안 깔림' }).waitFor(T);
  assert.deepEqual([await form.getByRole('radio', { name: 'Codex' }).isDisabled(), await form.getByRole('radio', { name: 'Claude' }).isChecked(), await name.inputValue()], [true, true, 'Claude']);
  await fits('못 쓰는 AI');
  providers = [{ ...CLAUDE_AI, problem: 'login', login: 'needed', hint: '터미널에서 로그인한다' }, NO_CODEX];
  await form.getByRole('button', { name: '다시 확인' }).first().click();
  await form.getByText('지금 쓸 수 있는 AI가 없다').waitFor(T);
  assert.equal(await btn(form, '시험하고 추가').isDisabled(), true);
  providers = [CLAUDE_AI, CODEX_AI];
  await form.getByRole('button', { name: '다시 확인' }).first().click();
  await until(async () => await name.inputValue() === 'Codex', '쓸 수 있게 됐는데 Codex 로 안 바뀌었다');
  pass('(4) 안 깔림·로그인 필요: 못 고르고 안내가 나온다. 되면 저절로 채워진다');

  // ── (5) 맡긴 일이 없으면 칸도 단추도 없다. 도구 줄은 하는 일로 말한다 ──
  const S = '00000005-1111-4222-8333-444444444444';
  script('five', S, [
    use('t1', 'mcp__plenum__start_worker', { worker: 'Codex', title: '자막 당기기', task: '자막' }), used('t1', '{"run":"r-1"}'),
    use('t2', 'mcp__plenum__wait_workers', {}), used('t2', '{}'), use('t3', 'mcp__plenum__merge_run', { run: 'r-1' }), used('t3', '{}'),
    say('a1', '3화 자막이 말보다 늦어서 Codex에게 맡겼다. 끝나면 확인하고 알려 줄게.'), turnEnd(), next, say('a2', '둘째 답'), turnEnd(),
  ]);
  await start('3화 자막이 말보다 늦게 나와. 맞춰 줘');
  await idle();
  assert.deepEqual([await panel().count(), await page.getByTestId('runs-button').count(), await line().count()], [0, 0, 0]);
  const tools = page.getByTestId('tools').locator('summary');
  assert.match(await tools.innerText(), /^일 맡김: 자막 당기기 · 맡긴 일을 기다림 · 합치기: r-1/);
  const chatId = (await page.evaluate(() => window.location.hash)).split('/').pop()!;

  // ── (6) 처음 맡기면 저절로 열린다. 입력창의 초점은 그대로 ──
  await page.getByLabel('메시지', { exact: true }).fill('쓰는 중');
  await push(run('r-1', { title: '자막 당기기', activity: 'src/자막.ts 고치는 중' }));
  await panel().waitFor(T);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'composer', '칸이 열리면서 초점을 빼앗았다');
  assert.match(await tools.innerText(), /합치기: 자막 당기기/, '번호 대신 제목이 나와야 한다');
  assert.match(await row('r-1').getByTestId('run-state').innerText(), /^작업 중 · 0:4\d$/);
  const t0 = await row('r-1').getByTestId('run-state').innerText();
  await until(async () => await row('r-1').getByTestId('run-state').innerText() !== t0, '시계가 안 간다');
  assert.equal(await page.getByTestId('chat-status').innerText(), '작업 중', '턴이 끝나도 맡긴 일이 돌면 작업 중이다');
  assert.deepEqual([await buttons(row('r-1')), await btn(panel(), '모두 중단').count()], [['중단'], 0]);
  // 둘째: 답을 기다린다
  await push(run('r-2', { title: '썸네일 배경 만들기', state: 'waiting', card: permission, startedAt: Date.now() - 12000 }));
  assert.equal(await row('r-2').getByTestId('run-state').innerText().then((t) => t.split(' · ')[0]), '확인 필요');
  assert.equal(await page.getByTestId('chat-status').innerText(), '확인 필요');
  assert.equal(await page.getByTestId('runs-button').innerText(), '맡긴 일 2');
  assert.equal(await panel().getByTestId('run').first().getAttribute('data-run'), 'r-2', '새 일이 위여야 한다');
  assert.match(await page.getByTestId('card-live').innerText(), /맡긴 일 확인 필요: 썸네일 배경 만들기/);
  await shot('runs-1-two-running');
  await fits('도는 중 + 답 기다림');
  calls();
  const card = row('r-2').getByTestId('permission-card');
  assert.match(await card.innerText(), /따로 만든 복사본/);
  await btn(card, '허용').click();
  await row('r-2').getByText('답을 보냈다').waitFor(T);
  assert.deepEqual(calls(), ['POST /api/chats/w-r-2/respond {"requestId":"perm-1","action":"allow"}']);
  await push(run('r-2', { title: '썸네일 배경 만들기' }));
  await row('r-2').getByText('답을 보냈다').waitFor({ state: 'detached', ...T });
  pass('(5·6) 없으면 칸이 없다. 맡기면 저절로 열리고 초점은 그대로, 카드 답은 그 일의 채팅으로');

  // ── (7) 중단: 답이 올 때까지 다시 못 누르고, 이벤트보다 늦은 답이 옛 상태로 되돌리지 않는다 ──
  hold = new Promise((r) => { free = r; });
  await btn(row('r-1'), '중단').click();
  await btn(row('r-1'), '멈추는 중…').waitFor(T);
  assert.equal(await btn(row('r-1'), '멈추는 중…').isDisabled(), true);
  const late = over('r-1', { title: '자막 당기기', changes: changes() });
  await page.evaluate((x) => (window as any).push(x), late);   // 멈추기 전에 끝났다(이벤트가 먼저)
  await btn(row('r-1'), '합치기').waitFor(T);
  free(); hold = null;                                          // 늦은 답은 "멈춤"
  await until(() => btn(row('r-1'), '합치기').isEnabled(), '단추가 안 풀린다');
  assert.match(await row('r-1').getByTestId('run-state').innerText(), /^끝남 · 1분 8초$/, '늦은 답이 새 상태를 덮었다');
  runs.set('r-1', late);
  assert.deepEqual(calls(), ['POST /api/runs/r-1/stop']);
  // 모두 중단
  await push(run('r-3', { title: '컷 목록 대조' }));
  await btn(panel(), '모두 중단').click();
  await row('r-3').getByText('중단을 눌러서 멈췄다').waitFor(T);
  await row('r-2').getByText('중단을 눌러서 멈췄다').waitFor(T);
  assert.deepEqual(calls().sort(), ['POST /api/runs/r-2/stop', 'POST /api/runs/r-3/stop']);
  assert.equal(await btn(panel(), '모두 중단').count(), 0);
  // 거절하면 그 일 아래에
  await push(run('r-3', { title: '컷 목록 대조' }));
  refuse = { status: 500, body: { error: '멈추지 못했다' } };
  await btn(row('r-3'), '중단').click();
  await row('r-3').getByTestId('run-error').filter({ hasText: '멈추지 못했다' }).waitFor(T);
  assert.equal(await btn(row('r-3'), '중단').isEnabled(), true);
  calls();
  pass('(7) 중단·모두 중단, 누른 동안 잠김, 늦은 답은 버림, 오류는 그 일 아래');

  // ── (8) 끝남 → 합치기 카드 → 합침 → 되돌리기 → 다시 → 충돌 → 지우기 ──
  await push(over('r-2', { title: '썸네일 배경 만들기', worker: 'Claude', provider: 'claude', permission: 'read', message: '배경 후보 3개를 골랐다. 두 번째가 제목이 가장 잘 보인다.' }), over('r-3', { title: '컷 목록 대조', state: 'failed', reason: 'limit', message: null }));
  assert.match(await row('r-1').getByTestId('run-merge').innerText(), /^아직 안 합침/);
  assert.deepEqual(await row('r-1').locator('.r-files li').allInnerTexts().then((l) => l.map((t) => t.replace(/\s+/g, ' '))), ['src/자막.ts 고침', 'src/자막.test.ts 새 파일']);
  assert.deepEqual(await Promise.all(['r-1', 'r-2', 'r-3'].map((id) => buttons(row(id)))), [['합치기', '지우기'], ['지우기'], ['지우기']]);
  assert.match(await row('r-3').innerText(), /실패[\s\S]*한도를 다 썼다/);
  assert.equal(await row('r-3').getByTestId('run-error').count(), 0, '상태가 바뀌었는데 옛 오류가 남았다');
  assert.equal(await row('r-1').getByTestId('run-line').innerText(), '자막 312줄을 확인하고 0.42초 당겼다.');
  await row('r-1').getByTestId('run-message').locator('summary').click();
  await row('r-1').getByText('테스트 3개 통과').waitFor(T);
  await row('r-1').getByTestId('run-message').locator('summary').click();
  await btn(row('r-1'), '합치기').click();
  const ask = row('r-1').getByTestId('run-ask');
  await ask.getByText('네 폴더에 합칠까?').waitFor(T);
  assert.match(await ask.innerText(), /const shift = 0\.42;/);
  assert.deepEqual(await buttons(row('r-1')), [], '카드가 있으면 다른 단추가 없다');
  await shot('runs-2-merge-card');
  await fits('합치기 카드');
  await btn(ask, '합치기').click();
  await row('r-1').getByTestId('run-merge').filter({ hasText: /^합침/ }).waitFor(T);
  const replied = calls();
  assert.match(replied[1], /^POST \/api\/runs\/r-1\/reply \{"requestId":"ask-\d+","action":"allow"\}$/);
  assert.deepEqual(await buttons(row('r-1')), ['되돌리기', '지우기']);
  await btn(row('r-1'), '되돌리기').click();
  await row('r-1').getByTestId('run-merge').filter({ hasText: /^되돌림/ }).waitFor(T);
  assert.deepEqual(await buttons(row('r-1')), ['다시 합치기', '지우기']);
  await push(over('r-1', { title: '자막 당기기', changes: changes({ conflicts: ['src/자막.ts'] }) }));
  await row('r-1').getByTestId('run-conflict').filter({ hasText: '서로 안 맞는다' }).waitFor(T);
  assert.deepEqual(await buttons(row('r-1')), ['합치기', '다 맞췄다', '지우기']);
  await shot('runs-3-conflict');
  await fits('충돌');
  calls();
  let said = answer(false);
  await btn(row('r-1'), '지우기').click();
  await until(() => said.length > 0, '안 합친 것을 묻지 않고 지웠다');
  assert.match(said[0], /합치지 않은 변경\(파일 2개\)/);
  assert.deepEqual(calls(), []);
  said = answer(true);
  await btn(row('r-1'), '지우기').click();
  await row('r-1').waitFor({ state: 'detached', ...T });
  assert.deepEqual(calls(), ['POST /api/runs/r-1/discard {"force":true}']);
  await page.evaluate((x) => (window as any).push(x), late);   // 늦게 온 소식
  await page.waitForTimeout(100);
  assert.equal(await row('r-1').count(), 0, '지운 일이 되살아났다');
  // 화면은 합칠 것이 없는 줄 알았는데 서버에 있다 → 물어보고 force
  runs.set('r-2', { ...runs.get('r-2')!, changes: changes() });
  said = answer(true);
  await btn(row('r-2'), '지우기').click();
  await row('r-2').waitFor({ state: 'detached', ...T });
  assert.deepEqual([said.length, calls()], [1, ['POST /api/runs/r-2/discard', 'POST /api/runs/r-2/discard {"force":true}']]);
  pass('(8) 끝남·실패·합치기 카드·합침·되돌림·충돌·지우기(안 합친 것은 확인, 409 면 다시 물음)');

  // ── (9) 닫으면 새 일에는 안 열리고, 답할 것이 생기면 열린다. 대화마다 기억한다 ──
  await btn(panel(), '맡긴 일 닫기').click();
  await panel().waitFor({ state: 'detached', ...T });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'runs-button', '닫은 뒤 초점이 단추에 없다');
  await push(run('r-4', { title: '새 일' }));
  await page.waitForTimeout(100);
  assert.equal(await panel().count(), 0, '닫았는데 저절로 열렸다');
  await push(run('r-4', { title: '새 일', state: 'waiting', ask: { requestId: 'here-1', kind: 'here', changes: [], more: 0 } }));
  const here = row('r-4').getByTestId('run-ask');
  await here.getByText('복사본을 만들 수 없다(git이 없음)').waitFor(T);
  assert.deepEqual(await here.locator('.c-acts button').allInnerTexts(), ['바로 쓰게 하기', '하지 않기']);
  await fits('바로 쓰기 카드');
  await btn(here, '하지 않기').click();
  await here.waitFor({ state: 'detached', ...T });
  assert.deepEqual(calls(), ['POST /api/runs/r-4/reply {"requestId":"here-1","action":"deny"}']);
  await btn(panel(), '맡긴 일 닫기').click();
  await push(over('r-4', { title: '새 일' }));
  await page.reload();     // 이제부터 일은 목록(GET)에서 온다
  await page.getByTestId('runs-button').waitFor(T);
  await page.waitForTimeout(150);
  assert.equal(await panel().count(), 0, '닫은 것을 잊었다');
  await page.getByTestId('runs-button').click();
  await row('r-4').waitFor(T);
  await page.reload();
  await row('r-4').waitFor(T);
  pass('(9) 닫음 기억, 답할 것이 생기면 열림, 다시 열면 또 기억, 다시 불러온 화면은 목록에서');

  // ── (9-2) 복사본에만 남은 파일, 직접 맞춘 것, 못 옮긴 것, 못 돌려놓은 것 ──
  const LEFT = Array.from({ length: 20 }, (_, i) => `out/아주-긴-이름의-영상-미리보기-폴더/render-${i}.mp4`), WIN = 'C:\\Users\\홍길동\\AppData\\Roaming\\plenum';
  const left23 = { leftover: 23, left: { dir: `${WIN}\\copies\\l-1`, files: LEFT } };
  await push(
    over('l-1', { title: '미리보기 만들기', changes: changes({ conflicts: ['src/자막.ts'], ...left23 }) }),
    over('l-2', { title: '영상만 뽑기', changes: changes({ files: [], merge: 'none', leftover: 1, left: { dir: `${WIN}\\copies\\l-2`, files: ['out/끝.mp4'] } }) }),
    over('l-3', { title: '잠긴 파일', changes: changes({ blocked: { files: ['src/자막.ts'], why: '다른 프로그램이 쓰고 있다' } }) }),
    over('l-4', { title: '반쯤 된 것', changes: changes({ stuck: { files: ['src/자막.ts'], dir: `${WIN}\\runs\\l-4\\before\\${'a1b2c3d4'.repeat(8)}` } }) }),
    over('l-5', { title: '끊긴 합치기', changes: changes({ blocked: { files: [], why: '폴더가 없다' }, unsure: { why: '합치기나 되돌리기가 끊겼는데 프로젝트 폴더가 안 보여서 어디까지 바뀌었는지 모른다', dir: `${WIN}\\runs\\l-5\\before\\a1b2c3d4e5f6` } }) }),
  );
  const leftBox = (id: string) => row(id).getByTestId('run-left');
  assert.match(await leftBox('l-1').innerText(), /파일 23개는 합치지 않는다/);
  assert.deepEqual([await leftBox('l-1').locator('li').count(), await leftBox('l-1').getByText('그 밖에').count()], [5, 0]);
  await btn(leftBox('l-1'), '파일 15개 더 보기').click();
  assert.deepEqual([await leftBox('l-1').locator('li').count(), await leftBox('l-1').getByText('그 밖에 3개').count()], [20, 1]);
  await btn(leftBox('l-1'), '접기').click();
  assert.deepEqual(await Promise.all(['l-1', 'l-2', 'l-3', 'l-4'].map((id) => buttons(row(id)))), [['합치기', '다 맞췄다', '폴더 열기', '지우기'], ['폴더 열기', '지우기'], ['합치기', '지우기'], ['합치기', '지우기']]);
  assert.match(await row('l-2').innerText(), /합칠 변경이 없다[\s\S]*out\/끝\.mp4/);
  assert.match(await row('l-3').getByTestId('run-conflict').innerText(), /네 폴더는 그대로다\. 다른 프로그램이 쓰고 있다/);
  assert.match(await row('l-4').getByTestId('run-conflict').innerText(), /돌려놓지도 못했다[\s\S]*before/);
  assert.doesNotMatch(await row('l-4').innerText(), /그대로다/);
  assert.match(await row('l-5').getByTestId('run-conflict').innerText(), /끊겼는데 프로젝트 폴더가 안 보여서[\s\S]*다시 확인한다[\s\S]*before/);
  assert.doesNotMatch(await row('l-5').innerText(), /그대로다|`/);
  assert.doesNotMatch(await row('l-1').innerText(), /`/, '단추 이름의 표시가 글자로 보인다');
  // 단추 넷이 칸 안에 있고 글자가 잘리지 않는다. 368 = 칸이 320 일 때
  for (const width of [1440, 900, 368]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(120);
    if (width < 1200) await line().click();
    const m = await page.evaluate(() => {
      const box = document.querySelector('.r-scroll')!.getBoundingClientRect(), bad: string[] = [];
      for (const e of document.querySelectorAll<HTMLElement>('.r-acts button, .r-changes, .r-changes p, .r-changes li, .r-changes .c-line > div')) {
        const b = e.getBoundingClientRect();
        if (b.left < box.left || b.right > box.right + 0.5 || e.scrollWidth > e.clientWidth + 1) bad.push(`${e.className} ${e.innerText.slice(0, 30)} ${Math.round(b.right)}/${Math.round(box.right)} ${e.scrollWidth}/${e.clientWidth}`);
      }
      return { panel: Math.round(document.querySelector('.r-panel')!.getBoundingClientRect().width), rows: new Set([...document.querySelectorAll('[data-run="l-1"] .r-acts button')].map((b) => Math.round(b.getBoundingClientRect().top))).size, bad };
    });
    assert.deepEqual(m.bad, [], `${width}px 에서 넘친다`);
    console.log(`    ${width}px: 칸 ${m.panel}px, 단추 넷이 ${m.rows}줄`);
    for (const id of ['l-1', 'l-4', 'l-5']) { await row(id).scrollIntoViewIfNeeded(); await row(id).evaluate((e) => e.scrollIntoView({ block: 'start' })); await shot(`runs-6-${id}-${width}`); }
    if (width < 1200) { await page.keyboard.press('Escape'); await panel().waitFor({ state: 'detached', ...T }); }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await fits('남은 파일·충돌', [1440, 1200, 900, 390]);
  calls();
  await btn(row('l-1'), '폴더 열기').click();
  await until(() => btn(row('l-1'), '폴더 열기').isEnabled(), '여는 단추가 안 풀린다');
  await btn(row('l-1'), '다 맞췄다').click();
  await row('l-1').getByTestId('run-merge').filter({ hasText: '따로 맞춰 넣음' }).waitFor(T);
  assert.deepEqual([calls(), await buttons(row('l-1')), await row('l-1').getByTestId('run-conflict').count()], [['POST /api/runs/l-1/open', 'POST /api/runs/l-1/by-hand'], ['폴더 열기', '지우기'], 0]);
  pass('(9-2) 복사본에만 남은 파일과 폴더 열기, 다 맞췄다, 못 옮김·못 돌려놓음. 1440·900·좁은 칸에서 안 넘친다');

  // ── (9-3) 합친 일을 지울 때도 묻는다 ──
  await push(over('m-1', { title: '합친 일', changes: changes({ merge: 'merged', undoable: true }) }));
  assert.deepEqual(await buttons(row('m-1')), ['되돌리기', '지우기']);
  said = answer(false);
  await btn(row('m-1'), '지우기').click();
  await until(() => said.length > 0, '되돌릴 수 있는 일을 묻지 않고 지웠다');
  assert.match(said[0], /이 일을 더는 되돌릴 수 없다/);
  assert.deepEqual([calls(), await row('m-1').count()], [[], 1]);
  // 서버에 화면이 모르는 것이 남아 있다(409 unmerged) → 한 번 더 묻는다. 그만두면 안 지운다
  const more: string[] = [], twice = (d: import('playwright').Dialog) => { more.push(d.message()); void (more.length === 1 ? d.accept() : d.dismiss()); };
  page.on('dialog', twice);
  refuse = { status: 409, body: { error: '안 합친 변경이 있다', reason: 'unmerged' } };
  await btn(row('m-1'), '지우기').click();
  await until(() => more.length === 2, '다시 묻지 않았다');
  await until(() => btn(row('m-1'), '지우기').isEnabled(), '단추가 안 풀린다');
  page.off('dialog', twice);
  assert.match(more[1], /합치지 않은 변경/);
  assert.deepEqual([calls(), await row('m-1').count()], [['POST /api/runs/m-1/discard {"force":true}'], 1]);
  pass('(9-3) 합친 일: 되돌릴 수 없게 된다고 묻는다. 409 면 다시 묻고, 그만두면 그대로');

  // ── (9-4) 다른 창에서 한 일 ──
  await page.evaluate(() => (window as any).gone('l-3'));
  await row('l-3').waitFor({ state: 'detached', ...T });
  runs.delete('l-3');
  // 409: 저쪽에서 먼저 되돌렸다 → 사실과 이유를 보인다
  const set = (id: string, o: Partial<NonNullable<RunInfo['changes']>>) => runs.set(id, { ...runs.get(id)!, changes: { ...runs.get(id)!.changes!, ...o } });
  set('m-1', { merge: 'undone', undoable: false });
  refuse = { status: 409, body: { error: '되돌릴 것이 없다' } };
  await btn(row('m-1'), '되돌리기').click();
  await row('m-1').getByTestId('run-error').filter({ hasText: '되돌릴 것이 없다' }).waitFor(T);
  assert.deepEqual([await row('m-1').getByTestId('run-merge').innerText().then((t) => t.split(' · ')[0]), await buttons(row('m-1'))], ['되돌림', ['다시 합치기', '지우기']]);
  // 404: 저쪽에서 지웠다
  runs.delete('m-1');
  await btn(row('m-1'), '다시 합치기').click();
  await row('m-1').waitFor({ state: 'detached', ...T });
  // 이벤트를 놓쳤어도 창으로 돌아오면 맞춘다. 도는 대화는 저절로 다시 읽지 않는다
  set('l-4', { merge: 'merged', undoable: true, stuck: null });
  const before = listed;
  await page.waitForTimeout(4500);
  assert.equal(listed, before, '이벤트가 오는 대화인데 목록을 계속 읽는다');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await btn(row('l-4'), '되돌리기').waitFor(T);
  // 앱을 다시 켠 뒤 아직 이어 말하지 않은 대화를 두 창에서 본다: 이벤트가 없다
  const main = page, pastUrl = `${base}/#/project/${encodeURIComponent(proj.id)}/session/00000099-1111-4222-8333-444444444444`;
  page = await open();
  await page.goto(pastUrl);
  await row('l-4').waitFor(T);
  const other = await open();
  await other.goto(pastUrl);
  const there = other.locator('[data-testid=run][data-run="l-4"]');
  await btn(there, '되돌리기').click();
  await btn(row('l-4'), '다시 합치기').waitFor({ timeout: 6000 });
  other.once('dialog', (d) => { void d.accept(); });
  await btn(there, '지우기').click();
  await row('l-4').waitFor({ state: 'detached', timeout: 6000 });
  await other.close();
  const from = listed;
  await page.waitForTimeout(5000);
  assert.ok(listed - from >= 1 && listed - from <= 4, `5초에 목록을 ${listed - from}번 읽었다`);
  await page.close();
  page = main;
  calls();
  pass('(9-4) 다른 창: 지움·되돌림이 보인다. 409·404 면 사실을 보인다. 이벤트가 없는 대화는 2초마다, 도는 대화는 돌아올 때만 읽는다');

  // ── (9-5) 터미널로 열기: 도는 맡긴 일도 멈춘다고 알린다 ──
  let active = 2;
  await page.route(/\/api\/projects\/[^/]+\/chats$/, async (r) => {
    const x = await r.fetch(), j = await x.json();
    if (Array.isArray(j)) for (const c of j) if (c.chatId === chatId) c.runs = { active, asking: 0 };
    await r.fulfill({ response: x, json: j });
  });
  const dialog = page.getByTestId('terminal-dialog');
  await page.getByRole('button', { name: '터미널로 열기' }).first().click();
  await dialog.getByText('맡긴 일 2개도 멈춘다.').waitFor(T);
  assert.match(await dialog.innerText(), /채팅 쪽은 먼저 끝낸다\.[\s\S]*그때까지 바꾼 것은 남는다/);
  await shot('runs-7-terminal');
  await btn(dialog, '취소').click();
  active = 0;
  await page.getByRole('button', { name: '터미널로 열기' }).first().click();
  await dialog.getByText('채팅 쪽은 먼저 끝낸다').waitFor(T);
  assert.doesNotMatch(await dialog.innerText(), /맡긴 일/);
  await btn(dialog, '취소').click();
  await page.unroute(/\/api\/projects\/[^/]+\/chats$/);
  pass('(9-5) 터미널로 열기: 도는 맡긴 일이 있을 때만 함께 멈춘다고 알린다');

  // ── (10) 왼쪽 목록: 맡긴 일이 있으면 "확인 필요"·"작업 중" ──
  let info: unknown = { active: 1, asking: 1 };
  await page.route('**/api/sessions', async (r) => {
    const x = await r.fetch(), j = await x.json();
    for (const p of j.projects) for (const c of p.chats) if (c.chatId === chatId) c.runs = info;
    await r.fulfill({ response: x, json: j });
  });
  const side = page.locator('[data-testid=session-row][aria-current=page]');
  await push(run('r-5', { title: '목록' }));    // 바뀌면 목록도 바로 다시 읽는다
  await side.filter({ hasText: '확인 필요' }).waitFor({ timeout: 5000 });
  info = { active: 1, asking: 0 };
  await push(over('r-5', { title: '목록' }));
  await side.filter({ hasText: '작업 중' }).waitFor({ timeout: 5000 });
  await page.unroute('**/api/sessions');
  pass('(10) 왼쪽 목록의 확인 필요·작업 중');

  // ── (11) 좁은 화면: 한 줄 → 겹쳐 열기, 키보드만으로 열고 답하고 닫는다 ──
  await push(run('r-5', { title: '자막 당기기', activity: 'src/자막.ts 고치는 중' }), run('r-6', { title: '썸네일 배경 만들기', state: 'waiting', card: { ...permission, requestId: 'perm-6' }, startedAt: Date.now() - 12000 }));
  await page.setViewportSize({ width: 900, height: 900 });
  await line().waitFor(T);
  assert.deepEqual([await panel().count(), await page.getByTestId('runs-button').count()], [0, 0]);
  assert.match(await line().innerText(), /^맡긴 일 2개 작업 중 · 확인 필요 1/);
  await shot('runs-4-narrow-line');
  await line().focus();
  await page.keyboard.press('Enter');
  await panel().waitFor(T);
  await shot('runs-5-narrow-open');
  const at = () => page.evaluate(() => { const e = document.activeElement as HTMLElement; return { in: !!e.closest('#runs'), text: e.innerText }; });
  assert.equal((await at()).in, true, '열었는데 초점이 안에 없다');
  calls();
  for (let i = 0; i < 12 && (await at()).text !== '허용'; i++) { await page.keyboard.press('Tab'); assert.equal((await at()).in || (await page.evaluate(() => document.activeElement === document.body)), true, '초점이 뒤쪽으로 샜다'); }
  await page.keyboard.press('Enter');
  await row('r-6').getByText('답을 보냈다').waitFor(T);
  assert.deepEqual(calls(), ['POST /api/chats/w-r-6/respond {"requestId":"perm-6","action":"allow"}']);
  await until(async () => (await at()).in, '답한 뒤 초점이 사라졌다');
  await page.keyboard.press('Escape');
  await panel().waitFor({ state: 'detached', ...T });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'runs-line', '닫은 뒤 초점이 안 돌아왔다');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('*')].filter((e) => e.inert).length), 0, '닫았는데 못 누르는 곳이 남았다');
  await line().click();
  await page.mouse.click(300, 400);   // 바깥
  await panel().waitFor({ state: 'detached', ...T });
  // 넓히면 옆 칸으로
  await line().click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('.r-panel:not(.over)').waitFor(T);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('*')].filter((e) => e.inert).length), 0);
  pass('(11) 900px: 한 줄, 겹쳐 열기, 키보드로 답하기, Esc·바깥 누르기로 닫고 초점이 돌아온다');

  // ── (12) 큰 카드와 일 20개에서 글을 쳐도 느려지지 않는다 ──
  const big: Change[] = Array.from({ length: 50 }, (_, i) => ({ path: `src/폴더/파일-${i}.ts`, op: 'update', old: `${'가'.repeat(3000)}\n${'x\n'.repeat(40)}`, new: `${'나'.repeat(3000)}\n${'y\n'.repeat(40)}` }));
  for (let i = 0; i < 20; i++) await push(over(`b-${i}`, { title: `일 ${i}`, message: '긴 말 '.repeat(3000), changes: changes({ files: big.map((c) => ({ path: c.path, op: 'update' })) }), startedAt: Date.now() - 100000 + i }));
  await push(over('b-19', { title: '큰 카드', changes: changes({ files: big.map((c) => ({ path: c.path, op: 'update' })) }), ask: { requestId: 'big', kind: 'merge', changes: big, more: 3 }, startedAt: Date.now() }));
  await row('b-19').getByText('파일 3개는 여기에 다 못 보였다').waitFor(T);
  assert.equal(await row('b-18').locator('.r-files li').count(), 5, '많은 파일을 접지 않았다');
  await btn(row('b-18'), '파일 45개 더 보기').click();
  assert.equal(await row('b-18').locator('.r-files li').count(), 50);
  const typed = await page.evaluate(async () => {
    let touched = 0;
    const seen = new MutationObserver((l) => { touched += l.length; });
    for (const e of document.querySelectorAll('.r-run[data-state=done]')) seen.observe(e, { subtree: true, childList: true, attributes: true, characterData: true });
    const a = document.getElementById('composer') as HTMLTextAreaElement, set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!, t = performance.now();
    for (let i = 0; i < 30; i++) { set.call(a, '글'.repeat(i + 1)); a.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => requestAnimationFrame(r)); }
    const ms = (performance.now() - t) / 30;
    seen.disconnect();
    return { ms, touched };
  });
  assert.equal(typed.touched, 0, '글을 칠 때 맡긴 일이 다시 그려졌다');
  assert.ok(typed.ms < 100, `글자 하나에 ${typed.ms.toFixed(0)}ms`);
  await btn(row('b-19'), '마저 보기').click();
  await row('b-19').getByText('src/뒤.ts').first().waitFor(T);
  await fits('큰 카드', [1200, 390]);
  console.log(`    글자 하나에 ${typed.ms.toFixed(1)}ms (일 ${await page.getByTestId('run').count()}개, 파일 50개 카드)`);
  pass('(12) 일 20개 + 파일 50개 카드: 글을 쳐도 다시 그리지 않는다. 못 실은 파일은 마저 불러온다');

  // ── (13) 서버가 꺼지면 단추를 끄고 시계를 멈춘다 ──
  await push(run('r-7', { title: '도는 일', startedAt: Date.now() }));
  await row('r-7').getByText(/작업 중/).waitFor(T);
  down = true;
  for (const s of sockets) s.destroy();
  await until(() => btn(row('r-7'), '중단').isDisabled(), '서버가 꺼졌는데 단추가 켜져 있다');
  assert.equal(await row('r-7').getByTestId('run-state').innerText(), '', '서버가 꺼졌는데 시계가 남았다');
  assert.equal(await btn(row('b-19'), '합치기').isDisabled(), true);
  assert.equal(await btn(row('b-18'), '파일 45개 더 보기').isEnabled(), true, '읽는 것까지 막았다');
  down = false;
  await until(() => btn(row('r-7'), '중단').isEnabled(), '다시 이어졌는데 단추가 꺼져 있다');
  pass('(13) 서버가 꺼지면 단추 끔·시계 멈춤, 이어지면 돌아온다');

  const left = await placeholders(page);
  assert.deepEqual(left, []);
  const words = await page.evaluate(() => document.querySelector('.r-panel')!.textContent!.match(/워커|worktree|MCP|diff|샌드박스/gi) ?? []);
  assert.deepEqual(words, [], '쓰지 않기로 한 말');
  assert.deepEqual(errors, []);
  console.log(`runsfix ${done}개 통과`);
} catch (e) {
  const file = path.join(os.tmpdir(), 'plenum-runsfix-fail.png');
  await page.screenshot({ path: file }).catch(() => {});
  console.error(e, `\n화면: ${file}\n오류: ${errors.join('\n')}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await (handler as any).chats.shutdownAll().catch(() => {});
  for (const s of sockets) s.destroy();
  server.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
process.exit(process.exitCode ?? 0);
