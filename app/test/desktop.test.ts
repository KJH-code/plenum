// 데스크톱 프로그램이 쓰는 서버 쪽과, 메인의 Electron 없이 도는 부분. 진짜 창은 desktop/e2e/installed.ts 가 본다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { busyCount, isOurs, openLog, opensOutside, placeWindow, readJson, withKey } from '../../desktop/lib.ts';
import { defaultConfig, saveConfig } from '../server/config.ts';
import { cookieName, createAppKey, keysPath, OPEN_MS, pairOf } from '../server/key.ts';
import { ASNODE, asNode, programFor } from '../server/provider/launch.ts';
import { startServer, trackBusy } from '../server/start.ts';
import { makeFakeStreamClaude } from './fakeclaudeStream.ts';
import { APP, tmpDir } from './helpers.ts';

const HERE = [process.execPath, '--disable-sigusr1', ASNODE];

// ── 열쇠 ──
it('createAppKey(null): 디스크를 읽지도 쓰지도 않고 이번 열쇠 하나만 통한다', () => {
  const cfgDir = tmpDir('홍길동 열쇠-');
  const old = pairOf(createAppKey(cfgDir).value);
  const was = fs.readFileSync(keysPath(cfgDir), 'utf8');
  const disk = (['readFileSync', 'writeFileSync', 'openSync', 'renameSync', 'mkdirSync'] as const).map((f) => vi.spyOn(fs, f));
  let t = 0;
  const key = createAppKey(null, () => t), mine = pairOf(key.value), other = pairOf(createAppKey(null).value);
  expect(key.check(mine.cookie, mine.page)).toBe(true);
  t = OPEN_MS * 10;   // 기억해 둘 때가 돼도 안 쓴다
  expect(key.check(mine.cookie, mine.page)).toBe(true);
  for (const [c, p] of [[old.cookie, old.page], [other.cookie, other.page], [mine.cookie, old.page], [mine.page, mine.cookie], ['', '']]) expect(key.check(c, p)).toBe(false);
  const used = disk.flatMap((d) => d.mock.calls);
  for (const d of disk) d.mockRestore();
  expect(used).toEqual([]);
  expect(fs.readFileSync(keysPath(cfgDir), 'utf8')).toBe(was);
});

// ── Electron 안팎의 명령 ──
it('asNode·programFor: Electron 밖에서는 그대로, 안에서는 asnode.js 를 앞세우고 환경 변수는 그 명령에만', () => {
  expect(asNode('/a b/x', ['1'], { K: 'v' }, false)).toEqual({ cmd: process.execPath, args: ['/a b/x', '1'] });
  const env = { K: 'v' };
  expect(asNode('/a b/x', ['1'], env, true)).toEqual({ cmd: process.execPath, args: ['--disable-sigusr1', ASNODE, '/a b/x', '1'], env: { K: 'v', ELECTRON_RUN_AS_NODE: '1' } });
  expect(env).toEqual({ K: 'v' });
  expect(process.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  expect(programFor('/x.mjs', ['1'], 'linux', env, true).args).toEqual(['--disable-sigusr1', ASNODE, '/x.mjs', '1']);
  expect(programFor('/bin/codex', ['1'], 'linux', env, true)).toEqual({ cmd: '/bin/codex', args: ['1'] });   // 스크립트가 아니면 안팎이 같다
  expect(programFor('/x.mjs', ['1'])).toEqual({ cmd: process.execPath, args: ['/x.mjs', '1'] });
});

it('asnode.js: 환경 변수를 지우고 argv 를 맞추고 콘솔 창을 숨긴다. 부른 쪽이 정한 것은 그대로', () => {
  const dir = tmpDir('홍길동 노드 #-');
  // 진짜 함수 자리에 기록만 하는 것을 먼저 끼운다 → asnode 가 넘긴 옵션이 보인다
  fs.writeFileSync(path.join(dir, 'spy.mjs'), `import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module'; import { promisify } from 'node:util';
globalThis.got = [];
for (const n of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'exec', 'execSync']) { const real = cp[n]; const spy = (...a) => { got.push([n, a.map((x) => typeof x === 'function' ? 'cb' : x)]); }; if (real[promisify.custom]) spy[promisify.custom] = async (...a) => { got.push([n + ' promise', a]); }; cp[n] = spy; }
syncBuiltinESMExports();`);
  fs.writeFileSync(path.join(dir, '스크립트.mjs'), `import { spawn, spawnSync, execFile, execFileSync, fork, exec, execSync } from 'node:child_process'; import { promisify } from 'node:util';
const opts = { cwd: '/' };
spawn('a'); spawn('a', ['1']); spawn('a', ['1'], opts); spawn('a', opts); spawn('a', undefined, opts); spawn('a', ['1'], { windowsHide: false }); spawnSync('a', ['1']);
execFile('a', () => {}); execFile('a', ['1'], () => {}); execFile('a', ['1'], opts, () => {}); execFile('a', opts, () => {}); execFileSync('a', ['1'], opts); fork('a', ['1']);
exec('a', () => {}); exec('a', opts, () => {}); execSync('a');
await promisify(execFile)('a', ['1']); await promisify(exec)('a');
console.log(JSON.stringify({ env: process.env.ELECTRON_RUN_AS_NODE ?? null, argv: process.argv, opts, got }));`);
  const script = path.join(dir, '스크립트.mjs'), H = { windowsHide: true }, C = { cwd: '/', windowsHide: true };
  const r = spawnSync(HERE[0], ['--import', `./spy.mjs`, ...HERE.slice(1), script, '하나', '--plenum-chat=x'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  expect(r.stderr).toBe('');
  const v = JSON.parse(r.stdout);
  expect([v.env, v.argv, v.opts]).toEqual([null, [process.execPath, script, '하나', '--plenum-chat=x'], { cwd: '/' }]);
  expect(v.got).toEqual([
    ['spawn', ['a', H]], ['spawn', ['a', ['1'], H]], ['spawn', ['a', ['1'], C]], ['spawn', ['a', C]], ['spawn', ['a', null, C]], ['spawn', ['a', ['1'], { windowsHide: false }]], ['spawnSync', ['a', ['1'], H]],
    ['execFile', ['a', H, 'cb']], ['execFile', ['a', ['1'], H, 'cb']], ['execFile', ['a', ['1'], C, 'cb']], ['execFile', ['a', C, 'cb']], ['execFileSync', ['a', ['1'], C]], ['fork', ['a', ['1'], H]],
    ['exec', ['a', H, 'cb']], ['exec', ['a', C, 'cb']], ['execSync', ['a', H]], ['execFile promise', ['a', ['1'], H]], ['exec promise', ['a', H]],
  ]);
});

it('asnode.js: 진짜로 띄운 자식은 환경 변수를 안 물려받고, promisify·확장자 없는 스크립트·오류 코드도 보통 node 와 같다', () => {
  const dir = tmpDir('홍길동 노드-');
  const script = path.join(dir, 'plenum-compile');   // 컴파일러처럼 확장자가 없는 CommonJS
  fs.writeFileSync(script, `const cp = require('child_process'); require('util').promisify(cp.execFile)(process.execPath, ['-p', 'String(process.env.ELECTRON_RUN_AS_NODE)']).then((r) => { console.log(r.stdout.trim()); process.exit(3); });`);
  const run = (f: string) => spawnSync(HERE[0], [...HERE.slice(1), f], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  const r = run(script);
  expect([r.stdout.trim(), r.status], r.stderr).toEqual(['undefined', 3]);
  expect(run(path.join(dir, '없는 것.js')).status).toBe(1);
});

// ── 켜기·끄기 ──
it('trackBusy: 답하는 중·카드로 기다리는 채팅과 도는 맡긴 일만 센다. 맡긴 일의 채팅은 두 번 세지 않는다', () => {
  let tell!: (chat: any, ev: any) => void, other = false;
  const at = { moving: false, setup: false, clones: false };
  const chats: Record<string, string> = {}, runs: Record<string, string> = {};
  const busy = trackBusy({
    chats: { onEvent: (f: any) => { tell = f; return () => {}; }, get: (id: string) => (id in chats ? { state: chats[id] } : null) },
    orchestra: { get: (id: string) => (id in runs ? { state: runs[id] } : null), moving: () => at.moving },
    setup: { busy: () => at.setup }, clones: { busy: () => at.clones },
  } as any, () => other);
  expect(busy()).toEqual({ chats: 0, runs: 0, other: false });
  for (const s of ['starting', 'running', 'waiting', 'idle', 'ended']) { chats[s] = s; tell({ chatId: s }, { type: 'state' }); tell({ chatId: s }, { type: 'init' }); }
  chats.worker = 'running'; tell({ chatId: 'worker', worker: { runId: 'r1' } }, { type: 'state' });
  for (const s of ['starting', 'running', 'waiting', 'done', 'failed', 'stopped']) { runs[s] = s; tell({ chatId: 'idle' }, { type: 'run', run: { id: s } }); }
  expect(busy()).toEqual({ chats: 3, runs: 3, other: false });
  delete chats.running; delete runs.running; chats.waiting = 'idle'; other = true;   // 지운 것, 끝난 것
  expect(busy()).toEqual({ chats: 1, runs: 2, other: true });
  expect(busyCount(busy())).toBe(4);
  other = false;   // AI 설치·레포 받기·맡긴 일 합치기 가운데 하나만 돌아도
  for (const k of ['moving', 'setup', 'clones'] as const) { at[k] = true; expect(busy().other, k).toBe(true); at[k] = false; }
  expect(busy().other).toBe(false);
});

it('startServer: 디스크에 열쇠를 안 남기고, 도는 채팅을 세고, 끄면 채팅과 서버가 끝난다', async () => {
  const root = tmpDir('홍길동 시작-'), cfgDir = path.join(root, '설정'), proj = path.join(root, '프로젝트');
  fs.mkdirSync(proj);
  saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: 'p', path: proj, source: 'local' }] }, cfgDir);
  const run = await startServer({ cfgDir, env: makeFakeStreamClaude(path.join(root, '가짜')).env({ hang: true }), port: 0, keepKey: false });
  const base = `http://127.0.0.1:${run.port}`, headers = { 'X-Plenum': '1', 'Content-Type': 'application/json', Cookie: `${cookieName(run.port)}=${run.pair.cookie}`, 'X-Plenum-Page': run.pair.page };
  try {
    expect(run.busy()).toEqual({ chats: 0, runs: 0, other: false });
    expect((await fetch(`${base}/api/settings`)).status).toBe(401);
    expect((await fetch(`${base}/api/projects/p1/chats`, { method: 'POST', headers, body: JSON.stringify({ text: '안녕' }) })).status).toBe(201);
    expect(run.busy()).toEqual({ chats: 1, runs: 0, other: false });
    expect(readJson(path.join(cfgDir, 'server.json'))).toMatchObject({ port: run.port, pid: process.pid });
  } finally { await run.stop(4000); }
  expect(run.busy().chats).toBe(0);
  await expect(fetch(`${base}/api/settings`)).rejects.toThrow();
  expect(fs.existsSync(keysPath(cfgDir))).toBe(false);
});

// ── 메인의 순수 함수 ──
it('withKey: 화면이 보낸 같은 이름의 헤더는 대소문자가 달라도 갈아 끼운다', () => {
  expect(withKey({ cookie: 'a=1', COOKIE: 'b', 'x-plenum-page': '', 'X-Plenum': '1' }, 'k=v', 'p')).toEqual({ 'X-Plenum': '1', Cookie: 'k=v', 'X-Plenum-Page': 'p' });
});

it('주소: 우리 서버 안에만 머물고, http(s) 만 밖에서 연다', () => {
  const ours = (u: string, port: number | null = 4317) => [isOurs(u, port), opensOutside(u, port)];
  for (const u of ['http://127.0.0.1:4317/', 'http://127.0.0.1:4317/#/settings']) expect(ours(u)).toEqual([true, false]);
  for (const u of ['http://localhost:4317/', 'https://127.0.0.1:4317/', 'http://[::1]:4317/', 'file:///C:/x', 'javascript:alert(1)', 'ms-settings:', 'data:text/html,x', '', '없는 주소']) expect(ours(u), u).toEqual([false, false]);
  for (const u of ['https://example.com/', 'http://127.0.0.1:43170/', 'http://127.0.0.1:4317.evil.example/', 'http://127.0.0.1:4317@evil.example/']) expect(ours(u)[0], u).toBe(false);
  expect(ours('https://example.com/')).toEqual([false, true]);
  expect(ours('http://127.0.0.1:5173/')).toEqual([false, true]);        // 사용자가 띄운 개발 서버
  expect(ours('http://127.0.0.1:4317/', null)[0]).toBe(false);          // 아직 서버가 없다
});

it('placeWindow: 화면 안이면 그 자리, 밖이거나 이상하면 기본값', () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: 0, width: 1280, height: 1000 }];
  const box = { x: 100, y: 50, width: 1000, height: 700 }, base = placeWindow(null, screens);
  expect(base).toEqual({ width: 1280, height: 860, maximized: false });
  expect(placeWindow({ ...box, maximized: true }, screens)).toEqual({ ...box, maximized: true });
  expect(placeWindow({ ...box, x: 2000 }, screens)).toMatchObject({ x: 2000 });
  for (const bad of [{ ...box, x: 5000 }, { ...box, y: -200 }, { ...box, y: 1030 }, { ...box, x: -950 }, { ...box, width: 10 }, { ...box, x: 'a' }, { width: 900 }, 'x', [], { ...box, x: NaN }]) expect(placeWindow(bad, screens), JSON.stringify(bad)).toEqual(base);
  expect(placeWindow({ ...box, x: 2000 }, screens.slice(0, 1))).toEqual(base);   // 모니터를 뺐다
  expect(placeWindow({ ...box, width: 9999 }, screens).width).toBe(1920);
});

it('openLog: 켤 때 앞 기록을 옮기고, 너무 커지면 넘기고, 못 써도 던지지 않는다', () => {
  const dir = path.join(tmpDir('홍길동 기록-'), '설정'), at = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
  openLog(dir).write('첫째\n');
  const log = openLog(dir, 20);
  log.write('1234567890\n');
  expect([at('plenum.old.log'), at('plenum.log')]).toEqual(['첫째\n', '1234567890\n']);
  log.write('abcdefghij\n');
  expect([at('plenum.old.log'), at('plenum.log')]).toEqual(['1234567890\n', 'abcdefghij\n']);
  log.write('x'.repeat(1000));
  expect(at('plenum.log')).toHaveLength(20);
  const file = path.join(dir, '파일');
  fs.writeFileSync(file, '');
  expect(() => openLog(path.join(file, '아래')).write('x')).not.toThrow();
});

it('창의 첫 배경색은 theme.css 의 --bg-base 와 같다', () => {
  const base = /--bg-base: (#\w+);/.exec(fs.readFileSync(path.join(APP, 'web', 'src', 'theme.css'), 'utf8'))![1];
  expect(fs.readFileSync(path.join(APP, '..', 'desktop', 'main.ts'), 'utf8')).toContain(`const BACKGROUND = '${base}';`);
});
