// 처음 켠 사람의 흐름: 안 깔림 → 설치 중(취소·실패·새로고침) → 로그인 필요 → 준비됨 → 폴더 고르기 → 새 세션 (실패하면 종료 코드 1).
// 진짜 설치·로그인은 하지 않는다: 설치는 가짜 명령(node), 로그인 창은 launcher 가 받기만 한다. 서버의 Windows 분기는 platform 을 넣어 켠다.
// 쓰는 법: npm run e2e · 따로: npx vite build && npx tsx e2e/setup.ts [그림 폴더]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { createHandler, listen } from '../server/app.ts';
import type { Command } from '../server/open.ts';
import { makeFakeCodex } from '../test/fakecodex.ts';
import { tmpDir } from '../test/helpers.ts';

const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const root = tmpDir('홍길동 처음-');
const cfgDir = path.join(root, '설정'), projDir = path.join(root, '내 첫 폴더'), home = path.join(root, 'claude home');
for (const d of [projDir, home]) fs.mkdirSync(d);
const codex = makeFakeCodex(path.join(root, '가짜 codex'));
const off = `${codex.bin} 아직`;
fs.renameSync(codex.bin, off);                       // 아직 안 깔렸다. 가짜 설치가 제자리로 옮긴다
const env: NodeJS.ProcessEnv = { ...codex.env('unauthenticated'), CLAUDE_CONFIG_DIR: home };

// 가짜 설치: order 파일에 ok 나 실패 이름이 적힐 때까지 기다린다. 실패의 글은 한국어 Windows 의 PowerShell 모양
const order = path.join(root, 'order');
const psError = (text: string, line: number) => `${text}\n위치 줄:${line} 문자:9\n+ irm https://chatgpt.com/codex/install.ps1 | iex\n+ ~~~~~~~~\n    + CategoryInfo          : OperationStopped`;
const FAILS = {
  fail: '내려받지 못했다: 연결이 끊겼다',
  old: psError('Cannot replace older standalone install without confirmation: C:\\Users\\홍길동\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin', 514),
  other: psError('Downloaded Codex archive checksum did not match expected digest.', 233),
};
const INSTALL = `const fs = require('fs'); console.log('받는 중'); const fails = ${JSON.stringify(FAILS)}; setInterval(() => {
  let w = ''; try { w = fs.readFileSync(${JSON.stringify(order)}, 'utf8'); } catch {}
  if (fails[w]) { console.error(fails[w]); process.exit(1); }
  if (w === 'ok') { if (fs.existsSync(${JSON.stringify(off)})) fs.renameSync(${JSON.stringify(off)}, ${JSON.stringify(codex.bin)}); console.log('다 됐다'); process.exit(0); }
}, 50)`;
const say = (w: 'ok' | keyof typeof FAILS | null) => { if (w) fs.writeFileSync(order, w); else fs.rmSync(order, { force: true }); };
const W = 'C:\\Users\\홍길동';
const opened: Command[] = [];
let git = false;
const handler = createHandler({
  cfgDir, env, claudeHome: home, launcher: async (c) => { opened.push(c); return { ok: true }; },
  setupOptions: {
    platform: 'win32', env: { PATH: 'C:\\Git\\cmd', USERPROFILE: W, LOCALAPPDATA: `${W}\\AppData\\Local`, SystemRoot: 'C:\\Windows' }, addPath: true, registry: async () => [],
    isFile: (f) => /codex-acp/.test(f) || (/OpenAI\\Codex\\bin\\codex\.exe$/i.test(f) && fs.existsSync(codex.bin)) || (/git\.exe$/i.test(f) && git),
    command: () => ({ cmd: process.execPath, args: ['-e', INSTALL], env: { ...process.env } }),
    versionOf: () => ({ cmd: process.execPath, args: ['-e', "console.log('codex-cli 0.180.0')"] }),
  },
});
const { server, port } = await listen(handler, 0);
const base = `http://127.0.0.1:${port}`;
const T = { timeout: 20000 };
const browser = await chromium.launch();
const errors: string[] = [];
let picks: (string | null)[] = [];
async function open(desktop: boolean): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark', deviceScaleFactor: shots ? 2 : 1 });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  if (desktop) {
    await p.exposeFunction('testPick', () => picks.shift() ?? null);
    await p.addInitScript('window.plenumDesktop = { pickFolder: () => window.testPick() }'); // 글자로: 함수로 넘기면 tsx 가 넣는 __name 이 브라우저에 없다
  }
  return p;
}
const page = await open(true);
// 상태 확인의 답을 붙잡는다: 서버는 이미 답했고 화면은 아직 못 받았다
let held: Promise<void> | null = null, asks = 0;
await page.route('**/api/providers*', async (r) => {
  asks++;
  if (!held) return r.continue();
  // 검사가 실패해 브라우저가 닫히면 붙잡은 답은 갈 곳이 없다. 그 오류가 진짜 이유를 가리지 않게 버린다
  try { const wait = held, response = await r.fetch(); await wait; await r.fulfill({ response }); } catch (e) { if (!page.isClosed()) throw e; }
});
function hold() { let go!: () => void; held = new Promise((ok) => { go = ok; }); return () => { held = null; go(); }; }
const checking = (on: boolean) => page.locator(`.s-rows[data-checking=${on}]`).waitFor(T);
const pass = (s: string) => console.log(`  ✓ ${s}`);
const row = (id: string) => page.locator(`[data-testid=ai-row][data-ai=${id}]`);
const state = (id: string, text: string) => row(id).getByTestId('ai-state').filter({ hasText: text }).waitFor(T);
const button = (name: string) => page.getByRole('button', { name, exact: true });
const primary = () => page.locator('.btn.primary').allInnerTexts();
const back = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
const live = page.getByTestId('setup-live');
async function fits(where: string) {
  const was = page.viewportSize()!;
  for (const [width, height] of [[1280, 800], [720, 600], [390, 600]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth,
      over: [...document.querySelectorAll<HTMLElement>('.s-row, .s-cmd, .s-acts, .ai-problem, .s-inner, .dialog')].filter((e) => e.offsetWidth > 0 && (e.getBoundingClientRect().right > window.innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1)).map((e) => e.className) }));
    assert.ok(r.sw <= r.iw, `${where} ${width}px: 가로 스크롤`);
    assert.deepEqual(r.over, [], `${where} ${width}px: 칸이 넘친다`);
  }
  await page.setViewportSize(was);
}
const shot = async (name: string, width = 1280, height = 800) => {
  if (!shots) return;
  const was = page.viewportSize()!;
  await page.setViewportSize({ width, height });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  await page.setViewportSize(was);
};

try {
  // ── 안 깔림 ──
  await page.goto(base);
  await state('claude', '안 깔림');
  await state('codex', '안 깔림');
  assert.deepEqual(await primary(), ['설치', '설치']); // 하나만 있으면 된다 → 둘을 똑같이
  assert.equal(await page.getByText('Claude 한도').count(), 0, '안 깔린 AI 의 한도를 말한다');
  await page.getByText('둘 중 하나만 있으면 된다').waitFor(T);
  assert.equal(await button('폴더 고르기').isEnabled(), true);
  await fits('안 깔림');
  await shot('1-not-installed');
  await shot('1-not-installed-720', 720, 600);
  await page.setViewportSize({ width: 720, height: 600 });
  await button('폴더 고르기').focus();
  assert.ok(await button('폴더 고르기').evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }), '낮은 창에서 폴더 단추까지 못 간다');
  await page.setViewportSize({ width: 1280, height: 800 });
  // 코드 글씨: 한글은 들어 있는 글꼴, 영문은 고정폭
  await page.evaluate(() => { const e = document.createElement('pre'); e.id = 'mono'; e.textContent = '한글 abc'; document.body.append(e); });
  await page.evaluate(() => document.fonts.load("15px 'Plenum Mono KR'", '한글'));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const { root: doc } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: '#mono' });
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
  assert.deepEqual([fonts.length, fonts.filter((f) => f.isCustomFont).map((f) => [f.familyName, f.glyphCount])], [2, [['IBM Plex Sans KR', 2]]], JSON.stringify(fonts));
  await page.evaluate(() => document.getElementById('mono')!.remove());
  pass('처음 켜면 두 단계가 한 화면에: 안 깔림, 두 설치 단추가 똑같이 돋보인다, 낮은 창에서도 끝까지 간다');

  // ── kit 을 안 쓰는 사람의 설정 ──
  await page.goto(`${base}/#/settings/general`);
  const cats = page.getByRole('navigation', { name: '설정 분류' });
  const dev = page.locator('details').filter({ hasText: '개발자용' });
  await dev.waitFor(T);
  assert.deepEqual(await cats.getByRole('link').allInnerTexts(), ['일반', '프로젝트', 'AI 연결', '맡길 AI']);
  assert.equal(await page.getByTestId('version').count(), 0);
  assert.equal(await dev.getByRole('link').isVisible(), false, '개발자용이 펼쳐져 있다');
  assert.doesNotMatch(await page.locator('body').innerText(), /kit/);
  await shot('0-general');
  await dev.getByText('개발자용').click();
  await fits('개발자용');
  await shot('0-general-dev');
  await shot('0-general-dev-390', 390, 700);
  await dev.getByRole('link', { name: 'kit 레포 연결' }).click();
  await page.getByLabel('kit 레포 경로').waitFor(T);
  assert.deepEqual(await cats.getByRole('link').allInnerTexts(), ['일반', '프로젝트', 'AI 연결', '맡길 AI', 'kit']);
  await page.goto(`${base}/#/`);
  await state('codex', '안 깔림');
  pass('kit 을 연결한 적이 없으면 설정에 kit 글이 없다. 접힌 개발자용으로 들어간다');

  // ── 설치 중: 키보드로 누르고, 새로고침·다른 화면에서도 보인다 ──
  await button('Codex 설치').focus();
  await page.keyboard.press('Enter');
  await row('codex').getByTestId('installing').waitFor(T);
  await live.filter({ hasText: 'Codex 설치를 시작했다' }).waitFor({ state: 'attached', ...T });
  assert.deepEqual([await button('Claude 설치').isDisabled(), await primary()], [true, []]);
  await page.waitForFunction(() => /[2-9]초/.test(document.querySelector('[data-testid=installing]')?.textContent ?? ''), null, T);
  assert.ok(!(await live.innerText()).includes('초'), '걸린 시간을 매초 읽는다');
  await fits('설치 중');
  await shot('2-installing');
  await page.reload();
  await row('codex').getByTestId('installing').filter({ hasText: /[2-9]초|\d\d초/ }).waitFor(T);
  await page.goto(`${base}/#/settings/ai`);
  await row('codex').getByTestId('installing').waitFor(T);
  await page.goto(`${base}/#/`);
  pass('설치 중: 걸린 시간이 흐르고, 새로고침해도 다른 화면에서도 이어서 보인다');

  // ── 취소 · 실패 ──
  await button('Codex 설치 취소').click();
  await row('codex').getByText('설치를 취소했다').waitFor(T);
  say('fail');
  await button('Codex 설치 다시 하기').click();
  const failed = row('codex').getByTestId('install-failed');
  await failed.getByText('종료 코드 1').waitFor(T);
  await live.filter({ hasText: 'Codex를 설치하지 못했다' }).waitFor({ state: 'attached', ...T });
  assert.equal(await failed.getByText('연결이 끊겼다').isVisible(), false, '출력이 펼쳐져 있다');
  await failed.getByText('설치 프로그램이 남긴 글').click();
  await failed.getByText('내려받지 못했다: 연결이 끊겼다').waitFor(T);
  await failed.getByText('직접 해 보기').click();
  assert.equal(await failed.locator('.cmd').innerText(), 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"');
  await fits('실패');
  await shot('3-failed');
  await page.reload();
  await failed.getByText('종료 코드 1').waitFor(T);
  pass('취소하면 다시 하기, 실패하면 이유와 접힌 출력·직접 해 볼 명령. 새로고침해도 남는다');

  // ── 실패의 이유는 셋 ──
  assert.match(await failed.locator('.error').innerText(), /인터넷이 되는지/);
  for (const [why, text] of [['old', /예전에 깐 Codex 가 있다.*직접 해 보기/], ['other', /종료 코드 1\): Downloaded Codex archive checksum did not match expected digest\. 다시 해 보고/]] as const) {
    say(null);
    await button('Codex 설치 다시 하기').click();
    await row('codex').getByTestId('installing').waitFor(T);
    say(why);
    await failed.locator('.error').filter({ hasText: text }).waitFor(T);
    assert.doesNotMatch(await failed.locator('.error').innerText(), /인터넷/);
    // 다시 하기로 안 풀리는 것은 직접 쓸 명령을 펼쳐 두고, 그 단추를 돋보이게 하지 않는다
    const byHand = why === 'old';
    assert.deepEqual([await failed.locator('.cmd').isVisible(), await button('Codex 설치 다시 하기').getAttribute('class')], [byHand, byHand ? 'btn' : 'btn primary']);
    if (!byHand) await failed.getByText('직접 해 보기', { exact: true }).click();
    await fits(`실패 ${why}`);
    await shot(`3-failed-${why}`);
    await shot(`3-failed-${why}-390`, 390, 700);
  }
  pass('설치 실패: 연결 문제·옛 설치본·그 밖이 다른 말이다');

  // ── 설치 끝 → 저절로 로그인 필요 → 로그인 창 → 돌아오면 준비됨 ──
  say(null);
  await button('Codex 설치 다시 하기').click();
  await row('codex').getByTestId('installing').waitFor(T);
  say('ok');
  await state('codex', '로그인 필요');
  assert.deepEqual([await primary(), await failed.count()], [['로그인'], 0]);
  assert.equal(opened.length, 0);
  await checking(false);
  // 돌아오자마자 누른다: 확인하는 동안에도 단추가 그 자리에서 눌린다. 새로고침해서 작업이 ok 로 남아 있어도 같다
  for (const again of [false, true]) {
    if (again) { await page.reload(); await state('codex', '로그인 필요'); await checking(false); }
    // 새로 연 화면은 글꼴이 늦게 와서 글자 폭이 바뀐다. 그것은 확인 때문에 움직인 것이 아니다 → 다 온 뒤에 잰다
    const login = button('Codex 로그인'); await login.boundingBox(); await page.evaluate(() => document.fonts.ready);
    const at = await login.boundingBox(); const n: number = opened.length;
    const go = hold();
    await back();
    await checking(true);
    assert.deepEqual(await login.boundingBox(), at, '확인하는 동안 로그인 단추가 움직이거나 사라졌다');
    await page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2);
    await page.getByTestId('login-opened').waitFor(T);
    assert.equal(opened.length, n + 1);
    go();
    await checking(false);
  }
  assert.match(opened[0].args[3], /-NoExit -Command "& 'C:\\Users\\홍길동\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex\.exe' login; /);
  await fits('로그인');
  await shot('4-login');
  await back();                                      // 아직 로그인하지 않고 돌아왔다
  await page.locator('.s-rows[data-checking=true]').waitFor(T);
  await page.locator('.s-rows[data-checking=false]').waitFor(T);
  await state('codex', '로그인 필요');
  // 확인이 로그인 전 답을 이미 받은 뒤에 로그인하고 돌아왔다 → 끝난 뒤 한 번 더. 여러 번 와도 한 번, 그동안 글이 안 깜박인다
  await page.waitForTimeout(200);
  let go = hold();
  const before = asks;
  await back();
  await checking(true);
  await page.waitForTimeout(3000);                   // 서버가 로그인 전 답을 만들었다
  env.FAKE_ACP = 'authenticated';
  for (let i = 0; i < 3; i++) { await back(); await page.waitForTimeout(100); }
  await page.evaluate(() => { const w = window as any; w.seen = []; const e = document.querySelector('[data-testid=ai-row][data-ai=codex] [data-testid=ai-state]')!; w.watch = new MutationObserver(() => w.seen.push(e.textContent)); w.watch.observe(e, { subtree: true, characterData: true, childList: true }); });
  go();
  await state('codex', '준비됨');
  await checking(false);
  assert.deepEqual([asks - before, await page.evaluate(() => (window as any).seen)], [2, ['준비됨']]);
  await live.filter({ hasText: 'Codex 준비됨' }).waitFor({ state: 'attached', ...T });
  assert.deepEqual([await primary(), await page.getByTestId('login-opened').count()], [['폴더 고르기'], 0]);
  await shot('5-ready');
  pass('설치가 끝나면 저절로 다시 확인하고, 로그인 창을 연 뒤 돌아오면 준비됨. 주 단추가 폴더로 넘어간다');

  // ── 폴더 고르기 → 새 세션 ──
  picks = [null];
  await button('폴더 고르기').click();
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole('heading', { name: '2. 폴더 고르기' }).count(), 1, '취소했는데 넘어갔다');
  picks = [path.join(root, '없는 폴더')];
  await button('폴더 고르기').click();
  await page.getByRole('alert').filter({ hasText: '폴더가 없다' }).waitFor(T);
  picks = [projDir];
  await button('폴더 고르기').click();
  await page.waitForURL(/#\/project\/[^/]+\/new$/, T);
  await page.locator('#composer').waitFor(T);
  pass('폴더를 고르면 바로 추가되고 새 세션이 열린다. 취소하면 그대로, 없는 폴더는 이유가 나온다');

  // ── 고른 적이 없으면 준비된 AI 가 골라져 있다 ──
  assert.equal(await page.getByRole('radio', { name: 'Codex', exact: true }).isChecked(), true, '준비된 Codex 대신 안 깔린 Claude 가 골라져 있다');
  assert.equal(await page.getByTestId('ai-problem').count(), 0);
  await shot('5-new-session-ready');
  pass('새 세션은 준비된 Codex 로 열린다');

  // ── 새 세션의 안내에도 같은 단추 ──
  await page.getByRole('radio', { name: 'Claude', exact: true }).check();
  const problem = page.getByTestId('ai-problem');
  await problem.getByRole('button', { name: 'Claude 설치' }).waitFor(T);
  assert.doesNotMatch(await problem.innerText(), /PowerShell|터미널|켠 창/);
  await fits('새 세션 안내');
  await shot('6-new-session');
  await shot('6-new-session-720', 720, 600);
  pass('새 세션의 안내에도 설치 단추. 터미널을 열라는 말이 없다');

  // ── 새 세션에서 설치: 카드와 안내가 설치·확인 중이라고 한다 ──
  const card = page.locator('[data-testid=ai-card][data-ai=claude] .ai-card-st');
  const title = problem.locator('b').first();
  say(null);
  await problem.getByRole('button', { name: 'Claude 설치' }).click();
  await title.filter({ hasText: 'Claude — 설치하는 중…' }).waitFor(T);
  assert.equal(await card.innerText(), '설치하는 중…');
  assert.doesNotMatch(await problem.innerText(), /설치를 누르면|안 깔림/);
  await fits('새 세션 설치 중');
  await shot('6-new-session-installing');
  go = hold();
  say('ok');
  await title.filter({ hasText: 'Claude — 확인하는 중…' }).waitFor(T);
  assert.equal(await card.innerText(), '확인하는 중…');
  assert.doesNotMatch(await problem.innerText(), /설치를 누르면|안 깔림/);
  go();
  await title.filter({ hasText: 'Claude — 안 깔림' }).waitFor(T);   // 가짜 설치는 claude 를 놓지 않는다
  pass('새 세션에서 설치하는 동안 카드와 안내도 설치하는 중·확인하는 중');

  // ── 켜지지 않는 Claude ──
  if (process.platform === 'win32') fs.writeFileSync(path.join(codex.bin, 'claude.cmd'), '@exit /b 132\r\n'); else fs.writeFileSync(path.join(codex.bin, 'claude'), '#!/bin/sh\nexit 132\n', { mode: 0o755 });
  await problem.getByRole('button', { name: '다시 확인' }).click();
  await problem.getByText('Claude Code 가 켜지지 않는다(종료 코드 132)').waitFor(T);
  const redo = problem.getByRole('button', { name: 'Claude 다시 설치' });
  assert.equal(await redo.getAttribute('class'), 'btn');
  // 확인하는 동안 글이 바뀌어도 옆의 단추가 안 움직인다
  await page.locator('.ai-cards[data-checking=false]').waitFor(T);
  const box = await redo.boundingBox();
  go = hold();
  await problem.getByRole('button', { name: '다시 확인' }).click();
  await problem.getByRole('button', { name: '확인하는 중…' }).waitFor(T);
  assert.deepEqual(await redo.boundingBox(), box);
  go();
  await page.locator('.ai-cards[data-checking=false]').waitFor(T);
  await fits('다시 설치');
  await shot('6-broken-claude');
  await page.goto(`${base}/#/settings/ai`);
  await row('claude').getByRole('button', { name: 'Claude 다시 설치' }).waitFor(T);
  await fits('설정 다시 설치');
  await shot('7-settings-broken');
  await shot('7-settings-broken-390', 390, 700);
  pass('켜지지 않는 Claude 는 준비됨이 아니고, 다시 설치할 수 있다');

  // ── 설정 › AI 연결, git ──
  await page.goto(`${base}/#/settings/ai`);
  await state('codex', '준비됨');
  const gitRow = page.getByTestId('git-row');
  await gitRow.getByText('없음', { exact: true }).waitFor(T);
  await shot('7-settings');
  await shot('7-settings-720', 720, 600);
  await fits('설정');
  await button('git 설치').click();
  await gitRow.getByRole('alert').filter({ hasText: 'winget' }).waitFor(T);
  assert.equal(await gitRow.getByRole('link', { name: '직접 받기' }).getAttribute('href'), 'https://git-scm.com/downloads');
  git = true;
  await back();
  await gitRow.getByText('있음', { exact: true }).waitFor(T);
  assert.equal(await button('git 설치').count(), 0);
  pass('설정 › AI 연결: 같은 줄과 git. 깔고 돌아오면 있음으로 바뀐다');

  // ── 프로젝트 추가 창 ──
  await page.goto(`${base}/#/settings/projects`);
  await button('프로젝트 추가').first().click();
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getByLabel('폴더 경로').isVisible(), false, '경로 칸이 접혀 있지 않다');
  const second = path.join(root, '둘째 폴더');
  fs.mkdirSync(second);
  picks = [second];
  await dialog.getByRole('button', { name: '폴더 고르기' }).click();
  await dialog.getByRole('region', { name: '감지 결과' }).waitFor(T);
  await shot('8-add-project');
  await dialog.getByRole('button', { name: '추가', exact: true }).click();
  await dialog.waitFor({ state: 'detached', ...T });
  await page.getByTestId('tile').filter({ hasText: '둘째 폴더' }).waitFor(T);
  pass('프로젝트 추가 창: 폴더 고르기 단추, 경로 칸은 접혀 있다');

  // ── 브라우저: 폴더 고르기는 추가 창을 연다 ──
  for (const p of await (await fetch(`${base}/api/projects`)).json() as any[]) await fetch(`${base}/api/projects/${p.id}`, { method: 'DELETE', headers: { 'X-Plenum': '1' } });
  const web = await open(false);
  await web.goto(base);
  await web.getByRole('button', { name: '폴더 고르기', exact: true }).click();
  await web.getByRole('dialog').getByLabel('폴더 경로').fill(projDir);
  await web.getByRole('button', { name: '확인', exact: true }).click();
  await web.getByRole('button', { name: '추가', exact: true }).click();
  await web.waitForURL(/#\/project\/[^/]+\/new$/, T);
  pass('브라우저에서는 전처럼 추가 창에 경로를 적는다');

  assert.deepEqual(errors, []);
  console.log('setup 통과');
} finally {
  await browser.close();
  await handler.setup.shutdown();
  await Promise.all([handler.helpers.shutdown(), handler.providers.shutdown()]);
  server.closeAllConnections();
  server.close();
}
