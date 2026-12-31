// 앱 열쇠 흐름: 진짜 서버(main.ts)와 브라우저. 열쇠 없음 화면, 찍힌 주소로 들어가기, 다시 켜기, 개발 서버(vite).
// 쓰는 법: tsx e2e/key.ts [열쇠 없음 화면을 저장할 폴더]   (먼저 vite build)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { defaultConfig, saveConfig } from '../server/config.ts';
import { makeFakeStreamClaude } from '../test/fakeclaudeStream.ts';
import { APP, spawnServer, tmpDir } from '../test/helpers.ts';

const root = tmpDir('홍길동 열쇠-');
const cfgDir = path.join(root, '설정');
const projDir = path.join(root, '프로젝트');
fs.mkdirSync(projDir);
saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: '프로젝트', path: projDir, source: 'local' }] }, cfgDir);
const env = { ...makeFakeStreamClaude(path.join(root, '가짜')).env({ hang: true }), CODEX_PATH: '', PLENUM_CONFIG_DIR: cfgDir, PLENUM_PORT: '0' } as Record<string, string>;
const T = { timeout: 15000 };
const pass = (s: string) => console.log(`  ✓ ${s}`);

let server = await spawnServer(env);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
const page = await ctx.newPage();
let asked: string[] = [];
page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/')) asked.push(r.url()); });
const locked = page.getByTestId('no-key');
const side = page.locator('#side');
// 안내가 뜬 뒤에는 요청도 이벤트 연결도 더 하지 않는다(가장 긴 되풀이는 10초마다)
const quiet = async (ms: number) => { await page.waitForTimeout(500); asked = []; await page.waitForTimeout(ms); assert.deepEqual(asked, [], '열쇠가 없는데 계속 부른다'); };

try {
  await page.goto(`${server.base}/#/settings/kit`);
  await locked.waitFor(T);
  assert.match(await locked.innerText(), /이 브라우저는 아직 연결되지 않았다[\s\S]*Plenum을 켠 창에 나온 주소\(\?k=가 붙은 것\)를 한 번 열면 다음부터는 그냥 열린다/);
  assert.equal(await side.count(), 0);
  await quiet(11000);
  if (process.argv[2]) { fs.mkdirSync(process.argv[2], { recursive: true }); await page.screenshot({ path: path.join(process.argv[2], 'no-key.png') }); }
  pass('열쇠 없이 열면 안내만 나오고 요청을 되풀이하지 않는다');

  await page.goto(`${server.base}/?k=${'A'.repeat(43)}`);
  await locked.waitFor(T);
  assert.equal(page.url(), `${server.base}/`);
  pass('틀린 열쇠 → 주소에서 지우고 같은 안내');

  await page.goto(`${server.url}#/settings/kit`);
  await page.getByLabel('kit 레포 경로').waitFor(T);
  assert.equal(page.url(), `${server.base}/#/settings/kit`);
  assert.equal(await page.evaluate(() => document.cookie), '', '화면의 코드가 열쇠를 읽을 수 있다');
  pass('찍힌 주소로 열면 들어가고, 주소에 열쇠가 안 남고, # 뒤 화면은 그대로다');

  // 채팅 화면(이벤트 연결이 열려 있다)에서 쿠키가 사라진다
  await page.goto(`${server.base}/#/project/p1/new`);
  await page.locator('#composer').fill('안녕');
  await page.getByRole('button', { name: '보내기' }).click();
  await page.waitForURL(/#\/project\/p1\/chat\//, T);
  await page.waitForTimeout(500);
  assert.ok(asked.some((u) => u.includes('/events?')), '이벤트 연결이 없다');
  await ctx.clearCookies();
  await locked.waitFor(T);
  await quiet(4000);
  await page.reload();
  await locked.waitFor(T);
  await quiet(4000);
  pass('채팅 화면에서 쿠키가 사라져도 안내로 바뀌고 이벤트 연결을 되풀이하지 않는다');

  await page.goto(server.url);
  await side.waitFor(T);
  await server.stop();
  server = await spawnServer({ ...env, PLENUM_PORT: new URL(server.base).port });
  await page.goto(server.base);
  await page.locator('#composer').waitFor(T);
  assert.equal(await locked.count(), 0);
  pass('서버를 다시 켜도 옛 쿠키로 그냥 열린다');

  // 개발 서버: 쿠키는 포트를 안 가려서 127.0.0.1:5173 에도 간다
  process.env.PLENUM_PORT = new URL(server.base).port;
  const dev = await createServer({ configFile: path.join(APP, 'vite.config.ts'), logLevel: 'error' });
  try {
    await dev.listen();
    const devPage = await ctx.newPage();
    await devPage.goto(`http://127.0.0.1:${(dev.httpServer!.address() as any).port}/`);
    await devPage.locator('#composer').waitFor({ timeout: 60000 });
    assert.equal(await devPage.getByTestId('no-key').count(), 0);
    await devPage.close();
  } finally { await dev.close(); }
  pass('npm run dev 의 127.0.0.1 주소도 같은 쿠키로 열린다');
  console.log('key 통과');
} finally {
  await browser.close();
  await server.stop();
}
