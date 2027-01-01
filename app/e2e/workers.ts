// 맡길 AI 와 맡긴 일을 처음부터 끝까지: 진짜 서버(main.ts)·진짜 git·진짜 브라우저. AI 만 가짜다(실패하면 종료 코드 1).
// 지휘하는 AI 의 도구 호출은 이 파일이 대신한다: 채팅이 받은 주소와 비밀 값으로 /mcp 를 부른다. 화면만 따로 보는 것은 runsfix.ts.
// 쓰는 법: npm run e2e · 따로: npx vite build && npx tsx e2e/workers.ts [그림 폴더]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Locator, type Page } from 'playwright';
import { MCP_KEY_HEADER } from '../server/chat.ts';
import { defaultConfig, saveConfig } from '../server/config.ts';
import { makeFakeAcp, steps } from '../test/fakeacp.ts';
import { makeFakeStreamClaude } from '../test/fakeclaudeStream.ts';
import { makeFakeCodex } from '../test/fakecodex.ts';
import { git, spawnServer } from '../test/helpers.ts';
import { next, say, stepsScript, turnEnd } from './chatfix.ts';

const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const root = fs.mkdtempSync(path.join(os.tmpdir(), '홍길동 진짜 맡긴 일-'));
const projDir = path.join(root, '영상 편집'), cfgDir = path.join(root, '설정'), inProj = (f: string) => path.join(projDir, ...f.split('/'));
fs.mkdirSync(inProj('src'), { recursive: true });
const read = (f: string) => fs.readFileSync(inProj(f), 'utf8');
fs.writeFileSync(inProj('src/자막.ts'), 'export const shift = 0;\n');
fs.writeFileSync(inProj('src/컷.ts'), 'export const cuts = [];\n');
git(projDir, 'init', '-q', '-b', 'main');
git(projDir, 'add', '-A');
git(projDir, 'commit', '-q', '-m', '첫');
fs.writeFileSync(inProj('메모.txt'), '커밋 안 한 것\n');
const config = (dir: string) => saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: '영상 편집', path: projDir, source: 'local' }] }, dir);
config(cfgDir);

const acp = makeFakeAcp(path.join(root, '가짜 acp')), codex = makeFakeCodex(path.join(root, '가짜 codex')), claude = makeFakeStreamClaude(path.join(root, '가짜 claude'));
const script = path.join(root, '답.jsonl');
stepsScript(script, '0000000a-1111-4222-8333-444444444444', [say('a', '알겠다'), turnEnd(), next]);
const claudeEnv = claude.env({ script, extra: { FAKE_CLAUDE_HELP_TOOLS: '1', CLAUDE_CONFIG_DIR: path.join(root, 'claude home') } });
const NO_GIT = [codex.bin, claudeEnv.PATH ?? claudeEnv.Path].join(path.delimiter), WITH_GIT = [NO_GIT, process.env.PATH].join(path.delimiter);
const envOf = (dir: string, PATH: string, port = '0') => ({ ...acp.env(), ...claudeEnv, PATH, Path: PATH, CODEX_PATH: '', CODEX_CONFIG: '', CODEX_HOME: path.join(root, 'codex home'), PLENUM_CODEX_ACP: acp.script, PLENUM_CONFIG_DIR: dir, PLENUM_PORT: port }) as Record<string, string>;

const T = { timeout: 20000 };
const until = async <V>(f: () => V | Promise<V>, what: string): Promise<NonNullable<V>> => { for (const end = Date.now() + T.timeout; ; await new Promise((r) => setTimeout(r, 25))) { const v = await f(); if (v) return v; assert.ok(Date.now() < end, `시간 안에 안 됨: ${what}`); } };
let done = 0;
const pass = (s: string) => { done++; console.log(`  ✓ ${s}`); };

let server = await spawnServer(envOf(cfgDir, WITH_GIT));
const browser = await chromium.launch();
const errors: string[] = [];
// 화면이 받은 오류 답. 라우트가 없어도(404) 화면은 조용히 넘어가서 여기서 잡는다
const refused: string[] = [];
async function open(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', deviceScaleFactor: shots ? 2 : 1 });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('response', (r) => { if (r.status() >= 400 && r.url().includes('/api/')) refused.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  return p;
}
let page = await open();
const btn = (l: Locator | Page, name: string) => l.getByRole('button', { name, exact: true });
const panel = () => page.getByTestId('runs');
const row = (title: string) => page.getByTestId('run').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
const state = (title: string, text: string | RegExp) => row(title).getByTestId('run-state').filter({ hasText: text }).waitFor(T);
const merged = (title: string, text: string) => row(title).getByTestId('run-merge').filter({ hasText: text }).waitFor(T);
const side = (text: string) => page.getByTestId('session-row').filter({ hasText: text }).first().waitFor(T);
const answer = (accept: boolean) => { const said: string[] = []; page.once('dialog', (d) => { said.push(d.message()); void (accept ? d.accept() : d.dismiss()); }); return said; };
const shot = async (name: string) => { if (!shots) return; await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, `real-${name}.png`) }); };

// ── 지휘하는 AI 의 자리 ─────────────────────────────────
let lead = { url: '', key: '' }, calls = 0;
const lastOpened = () => { const m = acp.stdin().filter((x) => (x.method === 'session/new' || x.method === 'session/load') && x.params.mcpServers?.length).at(-1); return m && { url: m.params.mcpServers[0].url as string, key: m.params.mcpServers[0].headers[0].value as string }; };
async function tool(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(lead.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', [MCP_KEY_HEADER]: lead.key }, body: JSON.stringify({ jsonrpc: '2.0', id: ++calls, method: 'tools/call', params: { name, arguments: args } }) });
  const text = await res.text(), body = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text);
  assert.equal(res.status, 200, text);
  assert.ok(!body.error && !body.result.isError, `${name}: ${text}`);
  const said = body.result.content[0].text;
  try { return JSON.parse(said); } catch { return said; }
}
const give = async (title: string, list: Record<string, unknown>[], worker = 'Codex'): Promise<string> => (await tool('start_worker', { worker, title, task: steps(`${title}를 한다.`, list) })).run;
const gate = (name: string) => path.join(root, `문-${name}`);
const pass1 = (name: string) => fs.writeFileSync(gate(name), '');   // 그 문을 기다리는 워커를 보낸다
const edit = (p: string, old: string, text: string) => ({ edit: [{ path: p, old, new: text }], apply: true });
async function talk(text: string) {
  const n = lastOpened()?.key;
  await page.locator('#composer').fill(text);
  await btn(page.locator('.composer'), '보내기').click();
  lead = await until(() => { const o = lastOpened(); return o && o.key !== n ? o : null; }, '지휘하는 채팅이 도구 주소를 받음');
  await page.locator('[data-testid=chat-status][data-state=idle]').waitFor({ state: 'attached', ...T });
}

try {
  // ── (1) 등록: 실패 → 그래도 추가, 성공, 다시 열기, 고치기·끄기·지우기 ──
  await page.goto(`${server.url}#/settings/helpers`);
  await btn(page, 'AI 추가').click(T);
  const form = page.getByTestId('helper-form'), helper = (t: string) => page.getByTestId('helper').filter({ has: page.locator('b', { hasText: t }) });
  await page.locator('.ai-cards[data-checking=false]').waitFor(T);
  const good = fs.readFileSync(acp.script);
  fs.writeFileSync(acp.script, 'process.exit(1);\n');       // 어댑터가 뜨자마자 꺼진다
  await btn(form, '시험하고 추가').click();
  await page.getByTestId('test-failed').waitFor(T);
  assert.match(await page.getByTestId('test-failed').innerText(), /시험해 보니 안 된다\. .+/);
  assert.equal(await helper('Codex').count(), 0);
  // 실패하면 상태를 다시 확인한다. Codex 가 못 쓰는 것으로 바뀌어도 고른 AI 는 그대로다
  await form.getByTestId('ai-problem').filter({ hasText: 'Codex' }).waitFor(T);
  assert.equal(await form.getByRole('radio', { name: 'Codex', exact: true }).isChecked(), true, '시험하는 동안 다른 AI 로 넘어갔다');
  await btn(form, '그래도 추가').click();
  await helper('Codex').waitFor(T);
  fs.writeFileSync(acp.script, good);
  await btn(page, 'AI 추가').click();
  await form.getByTestId('ai-problem').getByRole('button', { name: '다시 확인' }).click();   // 고쳤다
  await form.getByTestId('ai-problem').waitFor({ state: 'detached', ...T });
  await form.getByLabel('이름').fill('검토 담당');
  await btn(form, '검토·조사').click();
  await btn(form, '시험하고 추가').click();
  await page.getByText('"검토 담당" 추가했다. 시험도 잘 됐다').waitFor(T);
  await page.reload();
  await helper('검토 담당').waitFor(T);
  assert.equal(await page.getByTestId('helper').count(), 2);
  assert.match(await helper('검토 담당').innerText(), /검토·조사 · 읽기만/);
  await btn(page, '검토 담당 고치기').click();
  await form.getByLabel('이름').fill('검토');
  await btn(form, '저장').click();
  await page.getByText('"검토" 저장했다').waitFor(T);
  await helper('검토').getByRole('switch').click();
  await helper('검토').getByText('끔').waitFor(T);
  await page.reload();
  await helper('검토').getByText('끔').waitFor(T);
  answer(true);
  await btn(page, '검토 지우기').click();
  await helper('검토').waitFor({ state: 'detached', ...T });
  await page.reload();
  await helper('Codex').waitFor(T);
  assert.equal(await page.getByTestId('helper').count(), 1);
  pass('(1) 등록: 시험 실패 → 그래도 추가, 시험 성공, 다시 열어도 남음, 고치기·끄기·지우기');

  // ── (2) 두 일을 맡김 ──
  await page.goto(`${server.base}/#/project/p1/new`);
  await page.locator('.ai-cards[data-checking=false]').waitFor(T);
  await page.getByRole('radio', { name: 'Codex', exact: true }).check();
  await talk('3화 자막이 말보다 늦게 나와. 맞춰 줘');
  assert.equal(await panel().count(), 0);
  assert.deepEqual((await tool('list_workers')).workers.map((w: any) => w.name), ['Codex']);
  await give('자막 당기기', [edit('src/자막.ts', 'shift = 0', 'shift = 0.42'), { until: gate('자막') }, { write: { path: 'src/자막.test.ts', text: 'test\n' } }, { cmd: 'npm test' }, { say: '자막을 **0.42초** 당겼다.' }]);
  await give('컷 목록 대조', [edit('src/컷.ts', '[]', '[1]'), { until: gate('컷1') }, edit('docs.md', '', '컷\n'), { until: gate('컷2') }, { say: '컷을 맞췄다.' }]);
  await panel().waitFor(T);
  await Promise.all([state('자막 당기기', '작업 중'), state('컷 목록 대조', '작업 중')]);
  await row('컷 목록 대조').getByText('컷.ts 고치는 중').waitFor(T);
  await row('자막 당기기').getByText('자막.ts 고치는 중').waitFor(T);
  await side('작업 중');
  await shot('1-two-running');
  pass1('컷1');
  await row('컷 목록 대조').getByText('docs.md 고치는 중').waitFor(T);
  assert.equal(read('src/자막.ts'), 'export const shift = 0;\n', '합치기 전에 네 폴더가 바뀌었다');
  pass('(2) 두 일: 오른쪽이 저절로 열리고, 둘 다 도는 중, 하는 일이 바뀌고, 왼쪽 목록은 작업 중');

  // ── (3) 승인 카드 → 바뀐 파일 → 합치기 → 되돌리기 ──
  pass1('자막');
  await state('자막 당기기', '확인 필요');
  await side('확인 필요');
  assert.match(await row('자막 당기기').getByTestId('permission-card').innerText(), /npm test/);
  await btn(row('자막 당기기'), '허용').click();
  await state('자막 당기기', '끝남');
  await row('자막 당기기').getByText('자막을 0.42초 당겼다.').first().waitFor(T);
  assert.match(await row('자막 당기기').getByLabel('바뀐 파일').innerText(), /src\/자막\.test\.ts\s+새 파일[\s\S]*src\/자막\.ts\s+고침/);
  await merged('자막 당기기', '아직 안 합침');
  const got = await tool('wait_workers');
  assert.deepEqual(got.finished.map((r: any) => r.title), ['자막 당기기']);
  const ask = tool('merge_run', { run: got.finished[0].run });   // 지휘자가 부탁한 합치기: 답할 때까지 기다린다
  const card = row('자막 당기기').getByTestId('run-ask');
  await card.waitFor(T);
  assert.match(await card.innerText(), /네 폴더에 합칠까\?[\s\S]*- export const shift = 0;[\s\S]*\+ export const shift = 0\.42;/);
  await shot('2-merge-card');
  assert.equal(fs.existsSync(inProj('src/자막.test.ts')), false);
  await btn(card, '합치기').click();
  await merged('자막 당기기', '합침');
  assert.equal((await ask).state, 'merged');
  assert.deepEqual([read('src/자막.ts'), read('src/자막.test.ts')], ['export const shift = 0.42;\n', 'test\n']);
  await btn(row('자막 당기기'), '되돌리기').click();
  await merged('자막 당기기', '되돌림');
  assert.deepEqual([read('src/자막.ts'), fs.existsSync(inProj('src/자막.test.ts')), read('메모.txt')], ['export const shift = 0;\n', false, '커밋 안 한 것\n']);
  await shot('3-undone');
  await btn(row('자막 당기기'), '다시 합치기').click();
  await btn(card, '합치지 않기').click();
  await card.waitFor({ state: 'detached', ...T });
  await merged('자막 당기기', '되돌림');
  assert.equal(read('src/자막.ts'), 'export const shift = 0;\n');
  pass('(3) 승인 카드에 답함, 바뀐 파일, 합치기 카드의 전후, 합치면 파일이 생기고 되돌리면 사라짐, 다시 합치기');

  // ── (4) 충돌 ──
  pass1('컷2');
  await state('컷 목록 대조', '끝남');
  fs.writeFileSync(inProj('src/컷.ts'), 'export const cuts = [9]; // 내가 고침\n');
  await btn(row('컷 목록 대조'), '합치기').click();
  await btn(row('컷 목록 대조').getByTestId('run-ask'), '합치기').click();
  const clash = row('컷 목록 대조').getByTestId('run-conflict');
  await clash.waitFor(T);
  assert.match(await clash.innerText(), /합치지 못했다[\s\S]*src\/컷\.ts/);
  assert.deepEqual([read('src/컷.ts'), fs.existsSync(inProj('docs.md'))], ['export const cuts = [9]; // 내가 고침\n', false]);
  await clash.scrollIntoViewIfNeeded();
  await shot('4-conflict');
  pass('(4) 충돌: 내가 고친 파일은 그대로, 다른 파일도 안 들어오고, 이유와 파일이 보인다');

  // ── (5) 중단·모두 중단·지우기 ──
  for (const t of ['멈출 일', '같이 멈출 일 하나', '같이 멈출 일 둘']) await give(t, [edit(`${t}.md`, '', '쓰다 만 것\n'), { hang: true }]);
  for (const t of ['멈출 일', '같이 멈출 일 하나', '같이 멈출 일 둘']) await row(t).getByText(`${t}.md 고치는 중`).waitFor(T);
  await btn(row('멈출 일'), '중단').click();
  await state('멈출 일', '멈춤');
  await row('멈출 일').getByText('중단을 눌러서 멈췄다. 그때까지 바꾼 것은 남아 있다').waitFor(T);
  await btn(panel(), '모두 중단').click();
  await Promise.all([state('같이 멈출 일 하나', '멈춤'), state('같이 멈출 일 둘', '멈춤')]);
  let said = answer(false);
  await btn(row('멈출 일'), '지우기').click();
  assert.match(said[0], /합치지 않은 변경\(파일 1개\)/);
  assert.equal(await row('멈출 일').count(), 1);
  said = answer(true);
  await btn(row('멈출 일'), '지우기').click();
  await row('멈출 일').waitFor({ state: 'detached', ...T });
  answer(true);
  await btn(row('같이 멈출 일 하나'), '지우기').click();
  await row('같이 멈출 일 하나').waitFor({ state: 'detached', ...T });
  pass('(5) 중단, 모두 중단, 안 합친 것은 물어보고 지움');

  // ── (6) 새로고침 · 끄고 켜기 · 강제로 죽이고 켜기 ──
  const titles = () => panel().getByRole('heading', { level: 3 }).allInnerTexts();
  const LEFT = ['같이 멈출 일 둘', '컷 목록 대조', '자막 당기기'];
  await page.reload();
  await panel().waitFor(T);
  await page.waitForTimeout(500);
  assert.deepEqual(await titles(), LEFT, '새로고침');
  const port = new URL(server.base).port;
  await server.stop();
  await until(() => btn(row('컷 목록 대조'), '합치기').isDisabled(), '서버가 꺼지면 단추가 꺼짐');
  server = await spawnServer(envOf(cfgDir, WITH_GIT, port));
  await page.getByText('서버에 이 채팅이 없다').waitFor(T);
  await until(() => btn(row('컷 목록 대조'), '합치기').isEnabled(), '다시 켜면 단추가 켜짐');
  assert.deepEqual(await titles(), LEFT, '다시 켠 뒤 같은 화면');
  await page.goto(`${server.base}/#/project/p1/new`);
  await page.getByRole('heading', { name: '누구한테 맡길까?' }).waitFor(T);
  await page.getByTestId('session-row').filter({ hasText: '3화 자막이' }).click();
  await panel().waitFor(T);
  assert.deepEqual(await titles(), LEFT, '지난 대화로 열기');
  await row('컷 목록 대조').getByTestId('run-conflict').waitFor(T);
  await talk('이어서 하자');
  assert.deepEqual(await titles(), LEFT, '이어하기');
  // 이어서 한 대화에서 지운 것은 새로고침해도 없다
  answer(true);
  await btn(row('같이 멈출 일 둘'), '지우기').click();
  await row('같이 멈출 일 둘').waitFor({ state: 'detached', ...T });
  await page.reload();
  await panel().waitFor(T);
  await page.waitForTimeout(500);
  assert.deepEqual(await titles(), LEFT.slice(1), '지운 것이 되살아났다');

  const cut = await give('효과음 넣기', [{ say: '반쯤 했다' }, edit('효과음.md', '', '반쯤\n'), { hang: true }]);
  await row('효과음 넣기').getByText('효과음.md 고치는 중').waitFor(T);
  const rec = () => JSON.parse(fs.readFileSync(path.join(cfgDir, 'runs.json'), 'utf8')).runs.find((r: any) => r.run.id === cut);
  await until(() => rec().run.message, '하던 말이 적힘');
  process.kill(rec().owner.pid, 'SIGKILL');
  await until(async () => (await row('효과음 넣기').getByTestId('run-state').innerText()) === '', '서버가 꺼지면 상태를 모른다');
  server = await spawnServer(envOf(cfgDir, WITH_GIT, port));
  await state('효과음 넣기', '멈춤');
  await row('효과음 넣기').getByText('Plenum이 꺼져서 멈췄다. 그때까지 바꾼 것은 남아 있다').waitFor(T);
  await row('효과음 넣기').getByLabel('바뀐 파일').getByText('효과음.md').waitFor(T);
  await shot('5-after-kill');
  await page.goto(`${server.base}/#/project/p1/new`);
  await page.getByRole('heading', { name: '누구한테 맡길까?' }).waitFor(T);
  await page.getByTestId('session-row').filter({ hasText: '3화 자막이' }).click();
  await state('효과음 넣기', '멈춤');
  await btn(row('효과음 넣기'), '합치기').click();
  await btn(row('효과음 넣기').getByTestId('run-ask'), '합치기').click();
  await merged('효과음 넣기', '합침');
  assert.equal(read('효과음.md'), '반쯤\n');
  pass('(6) 새로고침·끄고 켜기·지난 대화·이어하기에서 남고, 지운 것은 안 살아나고, 강제로 죽인 뒤에도 하던 변경을 합칠 수 있다');

  // ── (7) 폭 900: 한 줄 → 겹쳐 열기 → 합치기 ──
  await talk('하나 더');
  await page.setViewportSize({ width: 900, height: 900 });
  const line = page.getByTestId('runs-line');
  await give('썸네일 고르기', [edit('썸네일.md', '', '둘째\n'), { until: gate('썸네일') }, { say: '골랐다' }]);
  await line.filter({ hasText: '맡긴 일 1개 작업 중' }).waitFor(T);
  pass1('썸네일');
  await line.filter({ hasText: '아직 안 합침' }).waitFor(T);
  await line.click();
  await btn(row('썸네일 고르기'), '합치기').click();
  await btn(row('썸네일 고르기').getByTestId('run-ask'), '합치기').click();
  await merged('썸네일 고르기', '합침');
  assert.equal(read('썸네일.md'), '둘째\n');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '가로로 넘친다');
  await page.keyboard.press('Escape');
  await panel().waitFor({ state: 'detached', ...T });
  pass('(7) 폭 900: 한 줄에서 겹쳐 열어 합치기까지');

  // ── (8) 합친 뒤에 고친 파일은 되돌리지 않음 · 파일이 많은 합치기 · 도는 일이 있는 대화를 닫음 ──
  await page.setViewportSize({ width: 1440, height: 900 });
  fs.writeFileSync(inProj('썸네일.md'), '내가 더 고침\n');
  await btn(row('썸네일 고르기'), '되돌리기').click();
  await row('썸네일 고르기').getByTestId('run-conflict').getByText('되돌리지 못했다').waitFor(T);
  assert.equal(read('썸네일.md'), '내가 더 고침\n');
  const many = Array.from({ length: 103 }, (_, i) => `그림/${String(i).padStart(3, '0')}.txt`);
  await give('그림 나누기', [...many.map((p) => ({ write: { path: p, text: `${p}\n` } })), { say: '나눴다' }]);
  await state('그림 나누기', '끝남');
  await btn(row('그림 나누기'), '파일 98개 더 보기').waitFor(T);
  await btn(row('그림 나누기'), '합치기').click();
  const big = row('그림 나누기').getByTestId('run-ask');
  await big.getByText('파일 3개는 여기에 다 못 보였다').waitFor(T);
  await btn(big, '마저 보기').click();
  await big.getByText('다 못 보였다').waitFor({ state: 'detached', ...T });
  assert.match(await big.innerText(), /그림\/102\.txt/);
  await btn(big, '합치기').click();
  await merged('그림 나누기', '합침');
  assert.equal(fs.readdirSync(inProj('그림')).length, 103);
  await give('닫을 때 돌던 일', [edit('닫힘.md', '', '여기까지\n'), { hang: true }]);
  await row('닫을 때 돌던 일').getByText('닫힘.md 고치는 중').waitFor(T);
  const chatId = /\/chat\/([^/]+)$/.exec(page.url())![1];
  await fetch(`${server.base}/api/chats/${chatId}/close`, { method: 'POST', headers: { ...server.auth, 'X-Plenum': '1', 'Content-Type': 'application/json' }, body: '{}' });
  await row('닫을 때 돌던 일').getByText('대화가 끝나서 같이 멈췄다. 그때까지 바꾼 것은 남아 있다').waitFor(T);
  await row('닫을 때 돌던 일').getByLabel('바뀐 파일').getByText('닫힘.md').waitFor(T);
  const before = await titles();
  await talk('닫았다 다시');
  assert.deepEqual(await titles(), before, '닫았다 이어하기');
  // 못 받은 결과는 이어서 한 대화가 한 번 받고, 이미 받은 것(자막 당기기)은 다시 안 받는다
  const missed = (await tool('wait_workers')).finished.map((r: any) => r.title);
  assert.ok(missed.includes('닫을 때 돌던 일') && !missed.includes('자막 당기기'), missed.join());
  assert.equal((await tool('wait_workers')).finished.length, 0);
  pass('(8) 합친 뒤 고친 파일은 되돌리지 않고 이유를 보임, 파일 103개 마저 보기, 대화를 닫으면 같이 멈추고 이어하면 그대로');
  await server.stop();

  // ── (9) git 이 없는 컴퓨터, 지휘는 Claude ──
  const cfg2 = path.join(root, '설정 둘');
  config(cfg2);
  fs.copyFileSync(path.join(cfgDir, 'workers.json'), path.join(cfg2, 'workers.json'));
  server = await spawnServer(envOf(cfg2, NO_GIT));
  await page.context().close();
  page = await open();
  await page.goto(`${server.url}#/project/p1/new`);
  await page.locator('.ai-cards[data-checking=false]').waitFor(T);
  await page.getByRole('radio', { name: 'Claude', exact: true }).check();
  await page.locator('#composer').fill('클로드가 지휘');
  await btn(page.locator('.composer'), '보내기').click();
  const conf = await until(() => { try { return fs.readdirSync(path.join(cfg2, 'mcp')).map((f) => path.join(cfg2, 'mcp', f))[0]; } catch { return null; } }, 'Claude 의 도구 설정 파일');
  const srv = JSON.parse(fs.readFileSync(conf, 'utf8')).mcpServers.plenum;
  lead = { url: srv.url, key: srv.headers[MCP_KEY_HEADER] };
  await page.locator('[data-testid=chat-status][data-state=idle]').waitFor({ state: 'attached', ...T });
  await give('거절할 일', [edit('거절.md', '', 'x\n')]);
  const here = (t: string) => row(t).getByTestId('run-ask');
  await here('거절할 일').getByText('이 폴더에 바로 쓰게 할까?').waitFor(T);
  await btn(here('거절할 일'), '하지 않기').click();
  await state('거절할 일', '멈춤');
  assert.equal(fs.existsSync(inProj('거절.md')), false);
  await give('바로 쓸 일', [edit('바로.md', '', '바로\n'), { say: '썼다' }]);
  await here('바로 쓸 일').waitFor(T);
  await btn(here('바로 쓸 일'), '바로 쓰게 하기').click();
  await state('바로 쓸 일', '끝남');
  await merged('바로 쓸 일', '이 폴더에 바로 썼다');
  assert.equal(read('바로.md'), '바로\n');
  assert.deepEqual(await row('바로 쓸 일').locator('.r-acts button').allInnerTexts(), ['지우기']);
  pass('(9) git 없음, 지휘는 Claude: 하지 않기 → 안 씀, 바로 쓰게 하기 → 네 폴더에 바로 씀');

  await server.stop();

  // ── (10) 등록하기 전에 연 대화 → 등록 → 같은 대화에서 맡기기 ──
  const cfg3 = path.join(root, '설정 셋');
  config(cfg3);
  server = await spawnServer({ ...envOf(cfg3, WITH_GIT), FAKE_ACP_LINGER: '1500' });   // 진짜 Codex 는 닫는 데 2초쯤 걸린다
  await page.context().close();
  page = await open();
  await page.goto(`${server.url}#/project/p1/new`);
  await page.locator('.ai-cards[data-checking=false]').waitFor(T);
  await page.getByRole('radio', { name: 'Codex', exact: true }).check();
  const opens = () => acp.stdin().filter((x) => x.method === 'session/new' || x.method === 'session/load').length;
  const send = async (text: string) => { await page.locator('#composer').fill(text); await btn(page.locator('.composer'), '보내기').click(); };
  const still = () => page.locator('[data-testid=chat-status][data-state=idle]').waitFor({ state: 'attached', ...T });
  const bubbles = () => page.locator('.bubble').allInnerTexts();
  await send('등록하기 전에 연 대화');
  await still();
  await page.goto(`${server.base}/#/settings/helpers`);
  await btn(page, 'AI 추가').click(T);
  await btn(page.getByTestId('helper-form'), '시험하고 추가').click(T);
  await page.getByTestId('helper').waitFor(T);
  await page.getByText('이미 열려 있는 대화에서도 다음 글부터').waitFor(T);
  await page.goto(`${server.base}/#/project/p1/new`);
  await page.getByTestId('session-row').filter({ hasText: '등록하기 전에 연 대화' }).click();
  await still();
  const at = page.url(), n = opens();
  await send('이제 코덱스한테 맡겨');
  await page.getByTestId('posting').waitFor(T);
  assert.equal(await page.locator('#composer').inputValue(), '이제 코덱스한테 맡겨', '보내는 동안 쓴 글이 사라졌다');
  assert.equal(await page.locator('#new-model').count(), 0, '보내는 동안 모델 고르기가 깜빡인다');
  assert.equal(await page.getByTestId('chat-status').innerText(), '작업 중');
  await shot('6-reopening');
  await page.getByTestId('posting').waitFor({ state: 'detached', ...T });
  await until(() => opens() === n + 1, '같은 세션을 다시 엶');
  await until(async () => (await bubbles()).length === 2, '보낸 글이 보임');
  await still();
  assert.deepEqual(await bubbles(), ['등록하기 전에 연 대화', '이제 코덱스한테 맡겨']);
  assert.equal(await page.locator('#composer').inputValue(), '');
  assert.notEqual(page.url(), at);
  lead = lastOpened()!;
  await give('등록하고 맡긴 일', [edit('등록.md', '', 'x\n'), { say: '했다' }]);
  await state('등록하고 맡긴 일', '끝남');
  await page.reload();
  await panel().waitFor(T);
  await until(async () => (await bubbles()).length === 2, '새로고침해도 한 번씩');
  assert.deepEqual(await bubbles(), ['등록하기 전에 연 대화', '이제 코덱스한테 맡겨']);
  assert.equal(await page.getByTestId('session-row').filter({ hasText: '등록하기 전에 연 대화' }).count(), 1);
  pass('(10) 등록하기 전에 연 대화: 글을 보내면 조용히 이어지고, 기록은 한 번씩 보이고, 맡길 수 있다');

  assert.deepEqual(errors, []);
  // 서버를 다시 켜면 옛 채팅의 이벤트는 404 다. 화면은 그것으로 채팅이 끝난 것을 안다
  assert.deepEqual(refused.filter((x) => !/^404 GET \/api\/chats\/[^/]+\/events$/.test(x)), [], '화면이 부른 요청이 거절됐다');
  console.log(`workers ${done}개 통과`);
} catch (e) {
  if (shots) await page.screenshot({ path: path.join(shots, 'real-failed.png') }).catch(() => {});
  console.error('화면:', (await page.locator('body').innerText().catch(() => '')).slice(0, 3000), '\n거절된 요청:', refused, '\n서버:', server.output().slice(-1500));
  throw e;
} finally {
  await browser.close();
  if (server.child.exitCode === null && server.child.signalCode === null) await server.stop();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
