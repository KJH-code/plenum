// 승인 카드 흐름: 넘침 안내, 안 보이는 문자, 허용할 때 원문 그대로 보내기 (실패하면 종료 코드 1).
// 가짜 claude 와 임시 폴더로만 돈다. 쓰는 법: npm run e2e · 따로: npx vite build && npx tsx e2e/cards.ts [카드 그림 폴더]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Locator } from 'playwright';
import { createHandler, listen } from '../server/app.ts';
import { makeFakeStreamClaude } from '../test/fakeclaudeStream.ts';
import { askRules, say, stepsScript, turnEnd } from './chatfix.ts';

const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const root = fs.mkdtempSync(path.join(os.tmpdir(), '홍길동 카드-'));
const projDir = path.join(root, '내 프로젝트');
const claudeHome = path.join(root, 'claude home');
fs.mkdirSync(projDir);
fs.mkdirSync(claudeHome);
const fake = makeFakeStreamClaude(path.join(root, '가짜'));
const env = fake.env({ extra: { CLAUDE_CONFIG_DIR: claudeHome } });
const handler = createHandler({ cfgDir: path.join(root, '설정'), env, claudeHome, launcher: async () => ({ ok: true }) as const });
const { server, port } = await listen(handler, 0);
const base = `http://127.0.0.1:${port}`;
const proj = await (await fetch(`${base}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plenum': '1' }, body: JSON.stringify({ kind: 'local', path: projDir }) })).json();

const seq = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i + 1)).join('\n');
// 12줄이지만 줄이 접혀서 넘친다(줄 수로는 알 수 없다)
const LONG = `set -e\n${seq(10, (i) => `echo "${i}단계: 의존성을 설치하고 캐시를 정리한 뒤 다음 단계로 넘어간다. 로그는 build 폴더에 남기고 마지막에 한 번 더 확인한다"`)}\nrm -rf ~/문서`;
// 넓으면 다 보이고 좁으면 넘친다
const MID = seq(9, (i) => `echo "${i}: 넓은 창에서는 한 줄에 들어가고 좁은 창에서는 두 줄로 접히는 길이의 글이다. 여기가 끝이다"`);
const BIDI = 'npm test #\u202E ;~ fr- mr ;\u2066 عربي\u2069 no\u200Btes.txt';
const EDIT = { file_path: '/p/README.md', old_string: '# 옛 제목\n같은 줄', new_string: '# 새 제목\n같은 줄', replace_all: true };
type C = { id: string; tool: string; input: unknown; rules?: { toolName: string; ruleContent?: string }[]; desc?: string };
const CARDS: C[] = [
  { id: 'long', tool: 'Bash', input: { command: LONG, description: '정리' } },
  { id: 'write', tool: 'Write', input: { file_path: '/p/a.js', content: `${seq(40, (i) => `const a${i} = ${i};`)}\nlastLine();` }, desc: 'a.js' },
  { id: 'mid', tool: 'Bash', input: { command: MID } },
  { id: 'bidi', tool: 'Bash', input: { command: BIDI, timeout: 600000 } },
  { id: 'rule', tool: 'Bash', input: { command: 'cp a.txt /srv/x' }, rules: [{ toolName: 'Write', ruleContent: '//srv/**' }, { toolName: 'Read', ruleContent: '//etc/hosts' }] },
  { id: 'edit', tool: 'Edit', input: EDIT, desc: 'README.md' },
  { id: 'mcp', tool: 'mcp__ssh__exec', input: { host: 'db.example.com', user: 'root', command: 'systemctl stop x' } },
  { id: 'nb-replace', tool: 'NotebookEdit', input: { notebook_path: '/p/분석.ipynb', cell_id: 'c3', cell_type: 'code', edit_mode: 'replace', new_source: 'import os\nos.getcwd()' }, desc: '분석.ipynb' },
  { id: 'nb-delete', tool: 'NotebookEdit', input: { notebook_path: '/p/분석.ipynb', cell_id: 'c3', edit_mode: 'delete', new_source: '' }, desc: '분석.ipynb' },
  { id: 'multi', tool: 'MultiEdit', input: { file_path: '/p/a.txt', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd', replace_all: true }] } },
  { id: 'other', tool: 'Bash', input: { command: 'ls', env: { A: seq(30, (i) => `값${i}`), B: Array.from({ length: 30 }, (_, i) => i) } } },
];
const QUESTION = '자막 파일이 여러 개인데 어느 것부터 맞출까? 3화와 4화는 말보다 늦고 5화는 중간부터 벌어진다. 한 번에 다 하면 시간이 오래 걸릴 수 있다.';
const q = [
  { dir: 'out', msg: { type: 'control_request', request_id: 'ask-q', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 'q', input: { questions: [{ question: QUESTION, header: '순서', multiSelect: false, options: [{ label: '3화부터 (추천)', description: '가장 많이 밀렸다' }, { label: '한 번에 모두 맞추고 나서 결과를 확인한다' }] }] } } } },
  { dir: 'in', msg: { type: 'control_response', response: { request_id: 'ask-q' } } },
] as const;
const file = path.join(root, 'cards.jsonl');
stepsScript(file, '00000001-1111-4222-8333-444444444444', [...CARDS.flatMap((c) => askRules(c.id, c.tool, c.input, c.rules ?? [], c.desc)), ...q, say('end', '다 됐다'), turnEnd()]);
env.FAKE_STREAM_SCRIPT = file;

const T = { timeout: 20000 };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
const pass = (s: string) => console.log(`  ✓ ${s}`);
const cards = page.getByTestId('permission-card');
const MORE = '아래에 더 있다';
const snap = async (name: string, c: Locator) => {
  if (!shots) return;
  const was = page.viewportSize()!;
  for (const [width, height] of [[1440, 900], [720, 900], [400, 800]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    await c.screenshot({ path: path.join(shots, `${name}-${width}.png`) });
  }
  await page.setViewportSize(was);
  await page.waitForTimeout(100);
};
// 답한 카드의 "허용"은 명령이 아무리 길어도 한 줄이다(글자마다 꺾이지 않는다)
const allow = async (c: Locator) => {
  await c.getByRole('button', { name: '허용', exact: true }).click();
  const done = c.getByTestId('card-result');
  await done.waitFor(T);
  if (await done.innerText() === '허용') assert.ok((await done.boundingBox())!.height < 30, `"허용"이 꺾였다: ${(await c.innerText()).slice(0, 60)}`);
};
// 칸의 마지막 글자가 칸 안쪽(보이는 곳)에 있는지
const lastVisible = (box: Locator) => box.evaluate((e) => {
  const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
  let last: Node | null = null;
  while (w.nextNode()) last = w.currentNode;
  const r = document.createRange();
  r.setStart(last!, last!.textContent!.length - 1);
  r.setEnd(last!, last!.textContent!.length);
  const t = r.getBoundingClientRect(), b = e.getBoundingClientRect();
  return t.bottom <= b.bottom + 1 && t.top >= b.top - 1;
});
const noHScroll = async (where: string) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${where}: 가로 스크롤`);
async function clipFlow(c: Locator, box: Locator, name: string) {
  await c.getByText(MORE).waitFor(T);
  assert.equal(await lastVisible(box), false, `${name}: 넘치지 않는 카드로 시험하고 있다`);
  assert.equal(await box.getAttribute('tabindex'), '0', `${name}: 넘친 칸을 키보드로 못 고른다`);
  await box.focus();
  await page.keyboard.press('End');
  await c.getByText(MORE).waitFor({ state: 'detached', ...T });
  assert.equal(await lastVisible(box), true, `${name}: 끝까지 내렸는데 마지막 줄이 안 보인다`);
  const open = c.getByRole('button', { name: '전부 펼치기' });
  assert.equal(await open.count(), 1, `${name}: 끝까지 내리면 단추가 없어진다`);
  await page.keyboard.press('Home');
  await c.getByText(MORE).waitFor(T);
  await snap(`${name}-clip`, c);
  await open.click();
  await open.waitFor({ state: 'detached', ...T });
  assert.equal(await lastVisible(box), true, `${name}: 전부 펼쳤는데 마지막 줄이 안 보인다`);
  assert.equal(await box.evaluate((e) => e.scrollHeight <= e.clientHeight + 1), true);
  assert.equal(await c.getByText(MORE).count(), 0);
}

try {
  await page.goto(`${base}/#/project/${encodeURIComponent(proj.id)}/new`);
  await page.getByLabel('메시지', { exact: true }).fill('시작');
  await page.locator('.composer').getByRole('button', { name: '보내기' }).click();
  const at = async (id: string) => { const c = cards.nth(CARDS.findIndex((x) => x.id === id)); await c.locator('.c-acts').waitFor(T); return c; };

  let c = await at('long');
  await clipFlow(c, c.locator('.cmd'), 'long');
  await allow(c);
  // 답한 카드를 펼쳐도 넘치면 안내가 나온다
  assert.equal(await c.getByText(MORE).isVisible(), false);
  await c.locator('summary').click();
  await c.getByText(MORE).waitFor(T);
  await c.locator('summary').click();
  pass('12줄 명령: 접혀서 넘치면 안내 → 끝까지 내리면 안내 없음 → 전부 펼치면 마지막 줄 보임, 답한 카드를 펼쳐도 안내');

  c = await at('write');
  assert.equal(await c.locator('details').evaluate((d) => (d as HTMLDetailsElement).open), false, '41줄 diff 가 펼쳐져 있다');
  assert.equal(await c.getByText(MORE).isVisible(), false, '접힌 diff 에 안내가 보인다');
  await c.getByText('바뀌는 내용 보기 +41줄').click();
  await clipFlow(c, c.locator('.diff'), 'write');
  await allow(c);
  pass('41줄 Write diff: 접힘 → 펼치면 안내 → 전부 펼치면 마지막 줄 보임');

  c = await at('mid');
  await page.waitForTimeout(300);
  assert.equal(await c.getByText(MORE).count(), 0, '안 넘치는데 안내가 있다');
  assert.equal(await c.getByRole('button', { name: '전부 펼치기' }).count(), 0);
  assert.equal(await c.locator('.cmd').getAttribute('tabindex'), null);
  await page.setViewportSize({ width: 720, height: 900 });
  await c.getByText(MORE).waitFor(T);
  await page.setViewportSize({ width: 1280, height: 900 });
  await c.getByText(MORE).waitFor({ state: 'detached', ...T });
  await allow(c);
  pass('안 넘치는 명령은 안내 없음 → 창 폭 1280→720 이면 생기고 되돌리면 사라짐');

  c = await at('bidi');
  const shown = await c.locator('.cmd').innerText();
  assert.equal(shown, 'npm test #[U+202E] ;~ fr- mr ;[U+2066] عربي[U+2069] no[U+200B]tes.txt');
  await c.getByTestId('hidden-warn').waitFor(T);
  // 화면 왼쪽부터의 글자 순서 = 원문 순서
  const order = await c.locator('.cmd').evaluate((e) => {
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    const out: { ch: string; x: number; y: number }[] = [];
    const r = document.createRange();
    while (w.nextNode()) for (let i = 0; i < w.currentNode.textContent!.length; i++) {
      r.setStart(w.currentNode, i); r.setEnd(w.currentNode, i + 1);
      const b = r.getBoundingClientRect();
      out.push({ ch: w.currentNode.textContent![i], x: b.left, y: Math.round((b.top + b.bottom) / 2 / 8) });
    }
    return out.sort((a, b) => a.y - b.y || a.x - b.x).map((o) => o.ch).join('');
  });
  assert.equal(order, shown, '글자 순서가 원문과 다르다');
  assert.match(await c.innerText(), /timeout: 600000/);
  await snap('bidi', c);
  await allow(c);
  assert.match(await c.locator('.c-done-what').innerText(), /\[U\+202E\]/);
  pass('U+202E 명령: 표시로 보이고 글자 순서가 원문과 같다, 경고 줄');

  c = await at('rule');
  assert.match(await c.innerText(), /이 세션 동안 허용되는 것\s+쓰기 {2}\/\/srv\/\*\*\s+읽기 {2}\/\/etc\/hosts\s+\* 자리에는 무엇이든 들어간다/);
  await snap('rule', c);
  await c.getByRole('button', { name: '이 세션 동안 허용', exact: true }).click();
  await c.getByTestId('card-result').filter({ hasText: '쓰기 //srv/**, 읽기 //etc/hosts' }).waitFor(T);
  await snap('rule-done', c);
  pass('세션 허용 규칙: 무엇이 허용되는지 목록, 답한 줄에도');

  for (const id of ['edit', 'mcp', 'nb-replace', 'nb-delete', 'multi', 'other']) {
    c = await at(id);
    if (id === 'edit') assert.equal((await c.innerText()).split('README.md').length - 1, 2, 'README.md 는 제목과 경로에만');
    if (id === 'other') {
      // 안내 줄은 카드로 내려간 뒤에 붙는다. 그래도 허용 단추가 대화 칸 안에 다 보인다
      await c.getByText(MORE).waitFor(T);
      await page.waitForTimeout(200);
      const [scrolls, hidden] = await c.locator('.c-acts').evaluate((e) => { const b = document.querySelector('.chat')!; return [b.scrollHeight > b.clientHeight, e.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom]; });
      assert.ok(scrolls, '대화가 짧아서 스크롤되지 않는다: 이 검사가 뜻이 없다');
      assert.ok(hidden <= 0, `넘치는 카드의 단추가 화면 아래로 ${hidden}px 밀렸다`);
    }
    await snap(id, c);
    await allow(c);
  }

  const qc = page.getByTestId('question-card');
  await qc.getByRole('button', { name: /^3화부터/ }).waitFor(T);
  await snap('question', qc);
  await qc.getByRole('button', { name: /^한 번에/ }).click();
  await qc.getByTestId('card-result').waitFor(T);
  await snap('question-done', qc);
  for (const width of [720, 400]) {
    await page.setViewportSize({ width, height: 900 });
    await noHScroll(`${width}폭`);
    const [a, b] = await Promise.all([qc.locator('.c-qa > span').first().boundingBox(), qc.getByTestId('card-result').boundingBox()]);
    assert.ok(b!.y >= a!.y + a!.height - 1 && Math.abs(b!.x - a!.x) < 1, `${width}폭: 답이 질문 아래 줄이 아니다`);
  }
  pass('긴 질문의 답은 질문 아래 줄(720·400폭), 가로 스크롤 없음');

  await page.getByTestId('assistant-text').filter({ hasText: '다 됐다' }).waitFor(T);
  const got = fake.stdin().filter((x) => x.type === 'control_response' && x.response.request_id !== 'ask-q').map((x) => x.response);
  assert.deepEqual(got.map((x) => x.request_id), CARDS.map((x) => `ask-${x.id}`));
  CARDS.forEach((x, i) => { assert.equal(got[i].response.behavior, 'allow'); assert.deepEqual(got[i].response.updatedInput, x.input, `${x.id}: 받은 입력이 원문과 다르다`); });
  assert.deepEqual(got[4].response.updatedPermissions, [{ type: 'addRules', rules: CARDS[4].rules, behavior: 'allow', destination: 'session' }]);
  assert.deepEqual(errors, []);
  pass('허용할 때 가짜 claude 가 받은 입력·규칙이 원문과 같다');
} catch (e) {
  const f = path.join(os.tmpdir(), 'plenum-cards-fail.png');
  await page.screenshot({ path: f }).catch(() => {});
  console.error(`실패 화면: ${f}`);
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
  await (handler as any).chats.shutdownAll().catch(() => {});
  server.closeAllConnections();
  server.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
