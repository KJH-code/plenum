// 앱 열쇠(server/key.ts): /api/* 는 주소(?k=…)로 들어온 브라우저만. 디스크에는 해시만.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultConfig, saveConfig } from '../server/config.ts';
import { cookieName, createAppKey, hashKey, keysPath, MAX_KEYS, readHashes, type AppKey } from '../server/key.ts';
import { makeFakeStreamClaude } from './fakeclaudeStream.ts';
import { makeFakeCodex } from './fakecodex.ts';
import { APP, git, inProcess, spawnServer, tmpDir } from './helpers.ts';

const WIN = process.platform === 'win32';
const X = { 'X-Plenum': '1' };
const WRONG = 'A'.repeat(43);
const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });

async function serve(cfgDir = tmpDir('홍길동 열쇠-'), key: AppKey = createAppKey(cfgDir)) {
  const srv = await inProcess({ cfgDir, key });
  closers.push(srv.close);
  const port = Number(new URL(srv.base).port);
  const cookie = (k: string) => ({ Cookie: `${cookieName(port)}=${k}` });
  const status = async (url: string, headers: Record<string, string> = {}, method = 'GET') => {
    const r = await fetch(srv.base + url, { method, headers });
    const body = await r.json() as any;
    return [r.status, body.reason];
  };
  const open = (q: string, headers: Record<string, string> = {}) => fetch(`${srv.base}/${q}`, { redirect: 'manual', headers });
  return { ...srv, cfgDir, key, port, cookie, status, open };
}
const filesUnder = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.join(dir, e.name)]));

describe('들어가기 GET /?k=', () => {
  it('맞는 열쇠: 쿠키를 주고 / 로 303. 그 쿠키로 API 가 된다', async () => {
    const s = await serve();
    const r = await s.open(`?k=${s.key.value}`);
    expect([r.status, r.headers.get('location'), r.headers.get('referrer-policy'), r.headers.get('cache-control')]).toEqual([303, '/', 'no-referrer', 'no-store']);
    const [pair, ...attrs] = r.headers.get('set-cookie')!.split('; ');
    expect(pair).toBe(`plenum_key_${s.port}=${s.key.value}`);
    expect(attrs.sort()).toEqual(['HttpOnly', 'Max-Age=34560000', 'Path=/', 'SameSite=Strict']);
    expect(await s.status('/api/settings', { Cookie: pair })).toEqual([200, undefined]);
  });

  it('틀림·빈 값·이상한 값: 쿠키 없이 / 로', async () => {
    const s = await serve();
    for (const k of [WRONG, '', 'x', `${s.key.value}x`, encodeURIComponent('a;b\r\nX: 1'), 'k'.repeat(5000)]) {
      const r = await s.open(`?k=${k}`);
      expect([r.status, r.headers.get('location'), r.headers.get('set-cookie')], k.slice(0, 50)).toEqual([303, '/', null]);
      expect([r.headers.get('referrer-policy'), r.headers.get('cache-control')]).toEqual(['no-referrer', 'no-store']);
    }
  });
});

describe('/api 문지기', () => {
  it('열쇠 없음·틀림·다른 포트의 이름은 401 no-key, 맞으면 된다. 다른 쿠키가 섞여 있어도 된다', async () => {
    const s = await serve();
    const no = [401, 'no-key'];
    expect(await s.status('/api/settings')).toEqual(no);
    expect(await s.status('/api/settings', X)).toEqual(no);
    for (const c of ['', ';;=', `plenum_key_${s.port}`, `plenum_key_${s.port}=`, `plenum_key_${s.port}=${WRONG}`, `plenum_key_${s.port + 1}=${s.key.value}`, `plenum_key_${s.port}=${hashKey(s.key.value)}`]) {
      expect(await s.status('/api/settings', { Cookie: c }), c).toEqual(no);
    }
    expect(await s.status(`/api/settings?k=${s.key.value}`)).toEqual(no);   // 주소로는 / 에서만
    expect(await s.status('/api/settings', s.cookie(s.key.value))).toEqual([200, undefined]);
    expect(await s.status('/api/settings', { Cookie: `a=b; plenum_key_1=x; plenum_key_${s.port}=${s.key.value}; c=d` })).toEqual([200, undefined]);
  });

  it('바꾸는 요청·카드 답·없는 API·SSE 도 401', async () => {
    const s = await serve();
    for (const [method, url] of [['POST', '/api/chats/x/respond'], ['PUT', '/api/settings'], ['DELETE', '/api/projects/x'], ['GET', '/api/chats/x/events?after=0'], ['GET', '/api/none'], ['GET', '/api/'], ['GET', '/api/hook'], ['POST', '/api/hook/x'], ['PUT', '/api/hook'], ['POST', '/api/./settings']]) {
      expect(await s.status(url, X, method), `${method} ${url}`).toEqual([401, 'no-key']);
    }
  });

  it('SSE 는 맞는 쿠키로 열린다', async () => {
    const root = tmpDir('홍길동 열쇠-');
    const cfgDir = path.join(root, '설정');
    const proj = path.join(root, '프로젝트');
    fs.mkdirSync(proj);
    saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: 'p', path: proj, source: 'local' }] }, cfgDir);
    const key = createAppKey(cfgDir);
    const srv = await inProcess({ cfgDir, key, env: makeFakeStreamClaude(path.join(root, '가짜')).env({ hang: true }) });
    closers.push(srv.close, () => srv.handler.chats.shutdownAll());
    const Cookie = `${cookieName(Number(new URL(srv.base).port))}=${key.value}`;
    const { body } = await srv.call('POST', '/api/projects/p1/chats', { text: '안녕' }, { Cookie });
    const url = `${srv.base}/api/chats/${body.chat.chatId}/events?after=0`;
    const no = await fetch(url);
    expect([no.status, (await no.json() as any).reason]).toEqual([401, 'no-key']);
    const stop = new AbortController();
    const yes = await fetch(url, { headers: { Cookie }, signal: stop.signal });
    expect([yes.status, yes.headers.get('content-type')]).toEqual([200, expect.stringContaining('text/event-stream')]);
    stop.abort();
  });

  it('원래 있던 검사는 그대로: 열쇠가 맞아도 X-Plenum 없으면 403, Host 가 다르면 403', async () => {
    const s = await serve();
    const c = s.cookie(s.key.value);
    expect((await s.status('/api/install', c, 'POST'))[0]).toBe(403);
    const code = await new Promise((r) => { http.get({ host: '127.0.0.1', port: s.port, path: `/?k=${s.key.value}`, headers: { Host: 'evil.example' } }, (res) => { res.resume(); r([res.statusCode, res.headers['set-cookie']]); }); });
    expect(code).toEqual([403, undefined]);
  });

  it('POST /api/hook 은 열쇠 없이 된다. 화면 파일도 열쇠 없이 온다', async () => {
    const s = await serve();
    const r = await s.call('POST', '/api/hook', { event: 'SessionStart', session_id: '11111111-2222-4333-8444-555555555555', cwd: '/a' });
    expect([r.status, r.body]).toEqual([200, { ok: true }]);
    expect([200, 503]).toContain((await fetch(`${s.base}/`)).status);   // 503 = 웹을 안 빌드했다
  });

  it('key 를 안 넘기면 검사하지 않는다(단위 테스트용)', async () => {
    const srv = await inProcess({ cfgDir: tmpDir() });
    closers.push(srv.close);
    expect((await srv.call('GET', '/api/settings')).status).toBe(200);
  });
});

describe('keys.json', () => {
  it('해시만 남는다. 다시 켜도 옛 쿠키가 된다', async () => {
    const cfgDir = tmpDir('홍길동 열쇠-');
    const old = createAppKey(cfgDir);
    expect(JSON.parse(fs.readFileSync(keysPath(cfgDir), 'utf8'))).toEqual({ version: 1, keys: [hashKey(old.value)] });
    const s = await serve(cfgDir);
    expect(s.key.value).not.toBe(old.value);
    expect(await s.status('/api/settings', s.cookie(old.value))).toEqual([200, undefined]);
    for (const f of filesUnder(cfgDir)) for (const k of [old, s.key]) expect(fs.readFileSync(f, 'utf8')).not.toContain(k.value);
    expect(fs.readdirSync(cfgDir)).toEqual(['keys.json']);   // 임시·잠금 파일이 안 남는다
    if (!WIN) expect(fs.statSync(keysPath(cfgDir)).mode & 0o777).toBe(0o600);
  });

  it('11번째 열쇠가 오면 가장 오래 안 쓴 것이 밀려난다', () => {
    const cfgDir = tmpDir();
    const first = createAppKey(cfgDir);
    for (let i = 1; i < MAX_KEYS; i++) createAppKey(cfgDir);
    expect(readHashes(cfgDir)).toHaveLength(10);
    expect(readHashes(cfgDir)).toContain(hashKey(first.value));
    const last = createAppKey(cfgDir);
    expect(readHashes(cfgDir)).toHaveLength(10);
    expect(readHashes(cfgDir)[0]).toBe(hashKey(last.value));
    expect(JSON.parse(fs.readFileSync(keysPath(cfgDir), 'utf8')).keys).toHaveLength(10);
    expect(readHashes(cfgDir)).not.toContain(hashKey(first.value));
    expect(createAppKey(cfgDir).check(first.value)).toBe(false);
  });

  it('쓰는 쿠키는 앞으로 옮겨져 몇 번을 다시 켜도 안 밀려난다', () => {
    const cfgDir = tmpDir();
    const mine = createAppKey(cfgDir).value;
    for (let i = 0; i < MAX_KEYS * 2 + 1; i++) {
      expect(createAppKey(cfgDir).check(mine), `${i}번째`).toBe(true);
      expect(readHashes(cfgDir)[0]).toBe(hashKey(mine));
    }
  });

  it('도는 서버의 쿠키는 다른 서버가 10번 켜져 밀려나도 계속 되고, 다음에 쓸 때 목록에 돌아온다', () => {
    const cfgDir = tmpDir();
    let t = 0;
    const a = createAppKey(cfgDir, () => t);
    expect(a.check(a.value)).toBe(true);
    for (let i = 0; i < MAX_KEYS; i++) createAppKey(cfgDir);
    expect(readHashes(cfgDir)).not.toContain(hashKey(a.value));
    expect(a.check(a.value)).toBe(true);
    t = 10 * 60 * 1000;
    expect(a.check(a.value)).toBe(true);
    expect(readHashes(cfgDir)[0]).toBe(hashKey(a.value));
  });

  it('깨진 파일은 새로 쓴다. 알아볼 수 있는 해시는 살린다', () => {
    const good = hashKey('x');
    for (const [text, kept] of [['', []], ['{깨짐', []], ['null', []], ['[]', []], ['{"keys":"abc"}', []], [JSON.stringify({ keys: [1, 'zz', good, good, null] }), [good]]] as [string, string[]][]) {
      const cfgDir = tmpDir();
      fs.writeFileSync(keysPath(cfgDir), text);
      const k = createAppKey(cfgDir);
      expect(k.check(k.value)).toBe(true);
      expect(JSON.parse(fs.readFileSync(keysPath(cfgDir), 'utf8')).keys, text).toEqual([hashKey(k.value), ...kept]);
    }
  });

  it('도는 동안 파일에 끼워 넣은 해시는 통하지 않는다', () => {
    const cfgDir = tmpDir();
    const k = createAppKey(cfgDir);
    fs.writeFileSync(keysPath(cfgDir), JSON.stringify({ keys: [hashKey(WRONG)] }));
    expect(k.check(WRONG)).toBe(false);
  });

  it('저장할 수 없어도 이번 열쇠는 된다', () => {
    const file = path.join(tmpDir(), '파일');
    fs.writeFileSync(file, '');
    const k = createAppKey(path.join(file, '설정'));   // 폴더를 만들 수 없는 자리
    expect(k.check(k.value)).toBe(true);
  });

  it('죽은 서버가 남긴 잠금은 치우고 쓴다', () => {
    const cfgDir = tmpDir();
    const lock = `${keysPath(cfgDir)}.lock`;
    fs.writeFileSync(lock, '');
    fs.utimesSync(lock, new Date(0), new Date(0));
    const k = createAppKey(cfgDir);
    expect(readHashes(cfgDir)).toEqual([hashKey(k.value)]);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('프로세스 여럿이 동시에 켜져도 서로의 해시를 지우지 않는다', async () => {
    const cfgDir = tmpDir('홍길동 열쇠-');
    const code = `import { createAppKey } from './server/key.ts'; const at = Number(process.argv[1]); while (Date.now() < at); createAppKey(process.argv[2]); createAppKey(process.argv[2]);`;
    const at = Date.now() + 4000;
    await Promise.all(Array.from({ length: 5 }, () => new Promise<void>((resolve, reject) => {
      const c = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code, String(at), cfgDir], { cwd: APP, stdio: ['ignore', 'inherit', 'inherit'] });
      c.once('exit', (n) => (n === 0 ? resolve() : reject(new Error(`종료 ${n}`))));
    })));
    expect(readHashes(cfgDir)).toHaveLength(10);
  });
});

describe('진짜 서버(main.ts)', () => {
  it('열쇠 없이 401, 찍힌 주소로 들어가면 되고, 같은 포트로 다시 켜면 옛 쿠키가 된다. 두 서버가 떠도 된다', async () => {
    const cfgDir = tmpDir('홍길동 열쇠-');
    const env = { PLENUM_CONFIG_DIR: cfgDir, PLENUM_PORT: '0' };
    const get = async (s: { base: string }, Cookie = '') => (await fetch(`${s.base}/api/settings`, { headers: Cookie ? { Cookie } : {} })).status;
    const a = await spawnServer(env);
    const b = await spawnServer(env);
    try {
      expect([await get(a), await get(b)]).toEqual([401, 401]);
      expect((await fetch(`${a.base}/api/chats/x/respond`, { method: 'POST', headers: X })).status).toBe(401);
      expect([await get(a, `${a.cookie}; ${b.cookie}`), await get(b, `${a.cookie}; ${b.cookie}`)]).toEqual([200, 200]);
      expect(readHashes(cfgDir).sort()).toEqual([a, b].map((s) => hashKey(s.key)).sort());
    } finally { await a.stop(); await b.stop(); }
    const again = await spawnServer({ ...env, PLENUM_PORT: new URL(a.base).port });
    try {
      const Cookie = `${cookieName(Number(new URL(again.base).port))}=${a.key}`;
      expect(again.key).not.toBe(a.key);
      expect(await get(again, Cookie)).toBe(200);
    } finally { await again.stop(); }
    for (const s of [a, b, again]) expect(s.output().split(s.key)).toHaveLength(2);   // 처음 주소 줄 한 번만
  });

  it('자식(claude·codex 도우미·git·에디터)의 환경 변수·명령줄과 디스크에 열쇠 원문이 없다', async () => {
    const root = tmpDir('홍길동 열쇠-');
    const cfgDir = path.join(root, '설정');
    const proj = path.join(root, '프로젝트');
    const seen = path.join(root, '본 것');
    const tools = path.join(root, '도구');
    for (const d of [proj, seen, tools]) fs.mkdirSync(d);
    git(proj, 'init', '-q');
    saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: 'p', path: proj, source: 'local' }] }, cfgDir);
    // node 로 도는 자식은 모두 시작할 때 자기 환경과 명령줄을 적는다
    const spy = path.join(root, 'spy.cjs');
    fs.writeFileSync(spy, `require('fs').writeFileSync(require('path').join(process.env.KEY_SPY, 'node-' + process.pid), JSON.stringify([process.argv, process.env]))`);
    if (!WIN) for (const n of ['git', 'code']) fs.writeFileSync(path.join(tools, n), `#!/bin/sh\n{ echo "$@"; /usr/bin/env; } > "$KEY_SPY/${n}-$$"\n`, { mode: 0o755 });
    const claude = makeFakeStreamClaude(path.join(root, '가짜'));
    const codex = makeFakeCodex(path.join(root, '코덱스'));
    const { PATH: _p, Path: _q, ...codexEnv } = codex.env('authenticated');
    const base = claude.env({ hang: true });
    const s = await spawnServer({
      ...codexEnv, ...base, CODEX_PATH: '', PATH: [tools, codex.bin, base.PATH].join(path.delimiter),
      PLENUM_CONFIG_DIR: cfgDir, PLENUM_PORT: '0', KEY_SPY: seen, NODE_OPTIONS: `--require "${spy.replace(/\\/g, '/')}"`,
    } as Record<string, string>);
    const headers = { ...X, 'Content-Type': 'application/json', Cookie: s.cookie };
    try {
      expect((await fetch(`${s.base}/api/providers`, { headers })).status).toBe(200);
      expect((await fetch(`${s.base}/api/projects`, { headers })).status).toBe(200);
      if (!WIN) expect((await fetch(`${s.base}/api/projects/p1/open-editor`, { method: 'POST', headers })).status).toBe(200);
      expect((await fetch(`${s.base}/api/projects/p1/chats`, { method: 'POST', headers, body: '{"text":"안녕"}' })).status).toBe(201);
      for (let i = 0; i < 200 && !claude.hangPids().length; i++) await new Promise((r) => setTimeout(r, 50));
    } finally { await s.stop(); for (const p of [...claude.hangPids().flat(), ...codex.pids()]) try { process.kill(p, 'SIGKILL'); } catch { /* 이미 끝났다 */ } }
    const dumps = fs.readdirSync(seen).map((f) => fs.readFileSync(path.join(seen, f), 'utf8'));
    expect(dumps.some((d) => d.includes('stream-json')), '채팅 claude 를 못 봤다').toBe(true);
    expect(codex.calls().length, '코덱스 도우미가 안 떴다').toBeGreaterThan(0);
    if (!WIN) for (const n of ['git', 'code']) expect(fs.readdirSync(seen).some((f) => f.startsWith(n)), `${n} 이 안 불렸다`).toBe(true);
    for (const f of filesUnder(root)) if (!f.endsWith('.exe')) expect(fs.readFileSync(f, 'latin1').includes(s.key), f).toBe(false);
  });
});
