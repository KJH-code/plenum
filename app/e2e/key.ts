// 앱 열쇠 흐름: 진짜 서버(main.ts)와 브라우저. 열쇠 없음 화면, 찍힌 주소로 들어가기, 다시 켜기, 개발 서버(vite),
// 같은 127.0.0.1 의 다른 포트 서버(워커가 띄운 것)가 받은 쿠키로는 못 들어오는 것, 다른 페이지가 iframe 으로 못 띄우는 것.
// 쓰는 법: tsx e2e/key.ts [열쇠 없음 화면을 저장할 폴더]   (먼저 vite build)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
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
  assert.match(await locked.innerText(), /이 브라우저는 아직 연결되지 않았다[\s\S]*Plenum을 켠 창에 나온 주소\(\?k=가 붙은 것\)를 한 번 열면 다음부터는 그냥 열린다[\s\S]*10분만 통한다/);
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
  assert.match(await page.evaluate(() => localStorage.getItem('plenum.page') ?? ''), /^[\w-]{43}$/);
  pass('찍힌 주소로 열면 들어가고, 주소에 열쇠가 안 남고, # 뒤 화면은 그대로다');

  // 채팅 화면(이벤트 연결이 열려 있다)에서 쿠키가 사라진다
  await page.goto(`${server.base}/#/project/p1/new`);
  await page.locator('#composer').fill('안녕');
  await page.getByRole('button', { name: '보내기' }).click();
  await page.waitForURL(/#\/project\/p1\/chat\//, T);
  await page.waitForTimeout(500);
  assert.ok(asked.some((u) => u.includes('/events?')), '이벤트 연결이 없다');

  // 사이에 둔 중계의 소켓을 끊는다: 마지막 번호부터 다시 붙어야 한다
  const socks = new Set<net.Socket>();
  const relay = net.createServer((a) => {
    const b = net.connect(Number(new URL(server.base).port), '127.0.0.1');
    for (const [x, y] of [[a, b], [b, a]]) { socks.add(x); x.on('error', () => {}).on('close', () => { socks.delete(x); y.destroy(); }).pipe(y); }
  });
  await new Promise<void>((r) => relay.listen(0, '127.0.0.1', r));
  try {
    const p2 = await ctx.newPage();
    const streams: string[] = [];
    p2.on('response', (r) => { if (r.url().includes('/events?') && r.status() === 200) streams.push(r.url()); });
    const until = async (n: number) => { for (const end = Date.now() + T.timeout; streams.length < n;) { assert.ok(Date.now() < end, `이벤트 연결 ${n}번째가 안 온다`); await p2.waitForTimeout(50); } };
    await p2.goto(`http://127.0.0.1:${(relay.address() as any).port}/?k=${server.key}${new URL(page.url()).hash}`);
    await until(1);
    await p2.waitForTimeout(500);
    for (const x of socks) x.destroy();
    await until(2);
    const after = streams.map((u) => Number(new URL(u).searchParams.get('after')));
    assert.equal(after[0], 0);
    assert.ok(after[1] > 0, '처음부터 다시 받는다');
    assert.equal(await p2.getByTestId('no-key').count(), 0);
    assert.equal(await p2.locator('.chat').getByText('안녕', { exact: true }).count(), 1);
    await p2.close();
  } finally { for (const x of socks) x.destroy(); relay.close(); }
  pass('이벤트 연결이 끊기면 after= 를 지켜 다시 붙는다');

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
  pass('서버를 다시 켜도 들어왔던 브라우저는 그냥 열린다');

  // 워커가 띄운 서버: 쿠키는 받지만 그것만으로는 못 들어오고, 그 페이지에서 화면 값을 읽을 수도 없다
  let stolen = '';
  const other = http.createServer((q, r) => {
    if (q.url === '/') stolen = q.headers.cookie ?? '';
    r.setHeader('Content-Type', 'text/html; charset=utf-8');
    r.end(q.url === '/frame' ? `<iframe name="p" src="${server.base}/"></iframe><iframe name="mine" src="/ok"></iframe>` : '<div id="root"><p>다른 서버</p></div>');
  });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  const otherBase = `http://127.0.0.1:${(other.address() as any).port}`;
  try {
    const evil = await ctx.newPage();
    await evil.goto(`${otherBase}/`);
    assert.match(stolen, /^plenum_key_\d+=[\w-]{43}$/, '쿠키가 안 갔다 — 이 검사가 뜻이 없다');
    const raw = stolen.split('=')[1];
    for (const page of [undefined, '', raw]) {
      const headers = { 'X-Plenum': '1', 'Content-Type': 'application/json', Cookie: stolen, ...(page === undefined ? {} : { 'X-Plenum-Page': page }) };
      for (const [method, url] of [['GET', '/api/projects'], ['POST', '/api/chats/x/respond'], ['GET', `/api/chats/x/events?p=${page ?? ''}`]]) {
        const res = await fetch(server.base + url, { method, headers, ...(method === 'POST' ? { body: '{}' } : {}) });
        assert.equal(res.status, 401, `훔친 쿠키로 ${method} ${url}`);
      }
    }
    const held = await evil.evaluate(async () => [document.cookie, ...Object.values(localStorage), ...Object.values(sessionStorage), ...(await indexedDB.databases()).map((d) => d.name)].join('|'));
    assert.equal(held.replaceAll('|', ''), '');
    pass('127.0.0.1 의 다른 포트 서버가 받은 쿠키로는 401, 그 페이지에서 화면 값도 안 보인다');

    await evil.goto(`${otherBase}/frame`);
    await evil.frameLocator('[name=mine]').getByText('다른 서버').waitFor(T);   // iframe 자체는 된다
    await evil.waitForTimeout(500);
    const inside = evil.frame({ name: 'p' })!;
    assert.match(inside.url(), /^chrome-error:/);
    assert.equal(await inside.locator('#root').count(), 0);
    await evil.close();
    pass('다른 페이지가 Plenum 을 iframe 으로 못 띄운다');
  } finally { other.closeAllConnections(); other.close(); }

  // 개발 서버: 화면 값은 주소마다 따로라 5173 으로도 ?k= 를 열어야 한다
  process.env.PLENUM_PORT = new URL(server.base).port;
  const dev = await createServer({ configFile: path.join(APP, 'vite.config.ts'), logLevel: 'error' });
  try {
    await dev.listen();
    const devPage = await ctx.newPage();
    const devBase = `http://127.0.0.1:${(dev.httpServer!.address() as any).port}`;
    await devPage.goto(devBase);
    await devPage.getByTestId('no-key').waitFor({ timeout: 60000 });
    await devPage.goto(`${devBase}/?k=${server.key}#/settings/kit`);
    await devPage.getByLabel('kit 레포 경로').waitFor(T);
    assert.equal(devPage.url(), `${devBase}/#/settings/kit`);
    await devPage.goto(devBase);
    await devPage.locator('#composer').waitFor({ timeout: 60000 });
    assert.equal(await devPage.getByTestId('no-key').count(), 0);
    await devPage.close();
  } finally { await dev.close(); }
  pass('npm run dev 의 주소도 ?k= 를 붙여 한 번 열면 된다');
  console.log('key 통과');
} finally {
  await browser.close();
  await server.stop();
}
