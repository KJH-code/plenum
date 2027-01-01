// Claude 로그인 확인(claude auth status), AI 설정의 command, 도는 감지에 겹친 "다시 확인", 감지 중에 서버 끄기.
import fs from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import type { ProviderInfo } from '../server/chatTypes.ts';
import { defaultConfig, saveConfig } from '../server/config.ts';
import { isAlive } from '../server/proc.ts';
import { createProviders } from '../server/provider/detect.ts';
import { fakeEnv } from './fakeclaude.ts';
import { makeFakeStreamClaude } from './fakeclaudeStream.ts';
import { makeFakeCodex } from './fakecodex.ts';
import { inProcess, spawnServer, tmpDir } from './helpers.ts';

const WIN = process.platform === 'win32';
const X = { 'X-Plenum': '1' };
const SECRET = 'someone@example.com';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, what: string, ms = 10000) {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error(`시간 안에 안 됨: ${what}`); await sleep(20); }
}

// auth status 에 FAKE_AUTH_FILE 의 {out, err, code, hang} 대로 답한다. FAKE_VERSION_HANG=1 이면 --version 이 멈춘다. 멈출 때는 손자를 띄운다.
// FAKE_AUTH_FILE 은 띄울 때 읽고 FAKE_AUTH_WAIT ms 뒤에 답한다
const SCRIPT = String.raw`'use strict';
const fs = require('fs');
const a = process.argv.slice(2).join(' ');
const env = process.env;
fs.appendFileSync(env.FAKE_LOG, a + '\n');
const hang = () => {
  const kid = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
  fs.appendFileSync(env.FAKE_PIDS, process.pid + '\n' + kid.pid + '\n');
  setInterval(() => {}, 1000);
};
if (a === '--version') { if (env.FAKE_VERSION_HANG) hang(); else if (env.FAKE_VERSION_EXIT) process.exitCode = Number(env.FAKE_VERSION_EXIT); else console.log('2.1.358 (Claude Code)'); }
else if (a === '--help') console.log('  --effort <level>');
else if (a === 'auth status') {
  const r = JSON.parse(fs.readFileSync(env.FAKE_AUTH_FILE, 'utf8'));
  if (r.hang) hang();
  else setTimeout(() => { if (r.err) console.error(r.err); process.stdout.write(r.out || ''); process.exitCode = r.code || 0; }, Number(env.FAKE_AUTH_WAIT || 0));
} else process.exitCode = 64;
`;
interface Answer { out?: string; err?: string; code?: number; hang?: true }
function setup(answer: Answer) {
  const dir = tmpDir('홍길동 로그인-');
  const bin = path.join(dir, 'bin 폴더');
  fs.mkdirSync(bin);
  const script = path.join(dir, 'fake.js');
  fs.writeFileSync(script, SCRIPT);
  if (WIN) fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "%~dp0..\\fake.js" %*\r\n`);
  else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, { mode: 0o755 });
  const [auth, log, pids] = ['auth.json', 'claude-log', 'claude-pids'].map((f) => path.join(dir, f));
  const say = (a: Answer) => fs.writeFileSync(auth, JSON.stringify(a));
  say(answer);
  const lines = (f: string) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const cfgDir = path.join(dir, '설정');
  return {
    dir, bin, script, cfgDir, say,
    env: (extra: Record<string, string> = {}) => fakeEnv(WIN ? [bin, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')] : [bin], { FAKE_AUTH_FILE: auth, FAKE_LOG: log, FAKE_PIDS: pids, CODEX_PATH: '', ...extra }),
    calls: () => lines(log), pids: () => lines(pids).map(Number),
    user(name: string, v: unknown) { fs.mkdirSync(path.join(cfgDir, 'providers'), { recursive: true }); fs.writeFileSync(path.join(cfgDir, 'providers', name), JSON.stringify(v)); },
  };
}
const claudeOf = (l: { providers: ProviderInfo[] }) => l.providers.find((p) => p.id === 'claude')!;
const json = (v: object) => JSON.stringify({ ...v, email: SECRET }, null, 2);
const LOGIN: Partial<ProviderInfo> = { login: 'needed', problem: 'login', hint: WIN ? '설정 › AI 연결에서 로그인을 하고 다시 확인한다' : '터미널에서 claude auth login 을 하고 다시 확인한다' };
const UNKNOWN: Partial<ProviderInfo> = { login: 'unknown', problem: null, hint: null };

test.each<[string, Answer, Partial<ProviderInfo>]>([
  ['로그인 안 됨(종료 1)', { out: json({ loggedIn: false }), code: 1 }, LOGIN],
  ['로그인됨', { out: json({ loggedIn: true }), err: '경고 한 줄' }, { login: 'ok', problem: null, hint: null }],
  ['칸이 없음', { out: json({}) }, UNKNOWN],
  ['글자 "false"', { out: json({ loggedIn: 'false' }), code: 1 }, UNKNOWN],
  ['null', { out: 'null' }, UNKNOWN],
  ['JSON 아님', { out: `Not logged in ${SECRET}`, code: 1 }, UNKNOWN],
  ['빈 답·모르는 명령', { err: "error: unknown command 'auth'", code: 1 }, UNKNOWN],
])('claude auth status — %s', async (_n, answer, want) => {
  const s = setup(answer);
  const list = await createProviders({ cfgDir: s.cfgDir, env: s.env() }).list();
  expect(claudeOf(list)).toMatchObject({ installed: true, version: '2.1.358', effortSelect: true, ...want });
  expect(s.calls()).toContain('auth status');
  expect(JSON.stringify(list)).not.toContain(SECRET);
  expect(fs.existsSync(s.cfgDir)).toBe(false); // 아무것도 적어 두지 않는다
});

test('켜지지 않는 claude 는 준비됨이 아니다: 0이 아니게 끝남·실행 안 됨. 채팅이 보는 값(found)은 그대로다', async () => {
  const s = setup({ out: json({ loggedIn: true }) });
  const ask = async (env: NodeJS.ProcessEnv) => { const p = createProviders({ cfgDir: s.cfgDir, env }); return [claudeOf(await p.list()), await p.claude()] as const; };
  const [info, caps] = await ask(s.env({ FAKE_VERSION_EXIT: '132' }));
  expect(info).toMatchObject({ installed: true, version: null, problem: 'failed', hint: 'Claude Code 가 켜지지 않는다(종료 코드 132). 터미널에서 claude --version 이 되는지 보고 다시 확인한다' });
  expect(caps).toMatchObject({ found: true, effort: true, broken: '종료 코드 132' });
  if (!WIN) {
    fs.writeFileSync(path.join(s.bin, 'claude'), '#!/없는/프로그램\n', { mode: 0o755 });
    expect((await ask(s.env()))[0]).toMatchObject({ installed: true, problem: 'failed', hint: expect.stringMatching(/^Claude Code 가 켜지지 않는다\(.*실행 실패/) });
  }
});

test('claude auth status 가 멈추면 시간 안에 unknown 이고 막지 않는다. 남는 프로세스 0', async () => {
  const s = setup({ hang: true });
  const t0 = Date.now();
  expect(claudeOf(await createProviders({ cfgDir: s.cfgDir, env: s.env(), timeoutMs: 4000 }).list())).toMatchObject({ ...UNKNOWN, version: '2.1.358' });
  expect(Date.now() - t0).toBeLessThan(5500);
  expect(s.pids()).toHaveLength(2);
  await until(() => !s.pids().some(isAlive), '모두 끝남');
});

// electron: 설치된 프로그램 안. 이 프로그램이 node 가 아니라 Plenum.exe 라서, 환경 변수 없이 띄우면 스크립트 대신 창이 하나 더 뜬다
test.each(WIN ? [false] : [false, true])('claude.json 의 command(bin·args·env)를 감지·capabilities·채팅이 다 쓴다 (설치된 프로그램 안: %s)', async (electron) => {
  const s = setup({ out: json({ loggedIn: true }) });
  if (electron) {
    const exe = path.join(s.dir, 'plenum'), real = { execPath: process.execPath, versions: process.versions };
    fs.writeFileSync(exe, `#!/bin/sh\n[ "$ELECTRON_RUN_AS_NODE" = 1 ] || exit 9\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
    const set = (v: typeof real) => { process.execPath = v.execPath; Object.defineProperty(process, 'versions', { value: v.versions, configurable: true, enumerable: true }); };
    set({ execPath: exe, versions: { ...process.versions, electron: '45.0.0' } });
    onTestFinished(() => set(real));
  }
  const project = path.join(s.dir, '내 프로젝트');
  fs.mkdirSync(project);
  saveConfig({ ...defaultConfig(), projects: [{ id: 'p1', name: 'p', path: project, source: 'local' }] }, s.cfgDir);
  const stream = makeFakeStreamClaude(path.join(s.dir, '가짜'));
  const seen = path.join(s.dir, 'seen');
  // 앞 인자 하나를 떼고 채팅은 stream 가짜, 나머지는 위 스크립트에 넘긴다
  const wrap = path.join(s.dir, '내 claude.js');
  fs.writeFileSync(wrap, `require('fs').appendFileSync(${JSON.stringify(seen)}, JSON.stringify([process.env.MARK, ...process.argv.slice(2)]) + '\\n');
process.argv.splice(2, 1);
require(process.argv[2] === '-p' ? ${JSON.stringify(path.join(s.dir, '가짜', 'fake-claude-stream.js'))} : ${JSON.stringify(s.script)});\n`);
  s.user('claude.json', { id: 'claude', command: { bin: wrap, args: ['--mine'], env: { MARK: '표시' } } });
  const env = { ...stream.env(), ...s.env(), PATH: path.join(s.dir, '없음') };
  const srv = await inProcess({ cfgDir: s.cfgDir, env });
  try {
    expect((await srv.call('GET', '/api/claude/capabilities', undefined, X)).body).toEqual({ found: true, version: '2.1.358', effort: true, hookEvents: false });
    expect(claudeOf((await srv.call('GET', '/api/providers', undefined, X)).body)).toMatchObject({ installed: true, login: 'ok', problem: null });
    const r = await srv.call('POST', '/api/projects/p1/chats', { text: '안녕', effort: 'high' });
    expect(r.status).toBe(201);
    await until(() => stream.argsCalls().length === 1, '채팅이 뜸');
    const calls = fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    for (const c of calls) expect(c.slice(0, 2)).toEqual(['표시', '--mine']);
    expect(calls.some((c) => c[2] === '-p')).toBe(true);
    // 파일을 지우면 바로 기본(PATH 의 claude)으로 돌아간다
    fs.rmSync(path.join(s.cfgDir, 'providers', 'claude.json'));
    const gone = await srv.call('POST', '/api/projects/p1/chats', { text: '안녕' });
    expect([gone.status, gone.body.error]).toEqual([400, WIN ? 'claude 를 찾지 못했다 — 설정 › AI 연결에서 Claude Code 를 설치하고 다시 보낸다' : 'claude 를 PATH 에서 못 찾았다 — Claude Code 를 설치하고 Plenum 을 다시 시작']);
  } finally { await srv.handler.chats.shutdownAll(); await srv.close(); }
});

test('다시 확인: 도는 확인이 끝난 뒤 한 번 더 본 결과를 준다. 겹친 것끼리는 하나', async () => {
  const s = setup({ out: json({ loggedIn: false }), code: 1 });
  const p = createProviders({ cfgDir: s.cfgDir, env: s.env({ FAKE_AUTH_WAIT: '700' }) });
  const first = p.list();
  await until(() => s.calls().includes('auth status'), '첫 확인이 뜸');
  await sleep(400); // 첫 확인은 로그인 전 답을 이미 읽었다
  s.say({ out: json({ loggedIn: true }) });
  const again = [p.list(true), p.list(true)];
  expect(claudeOf(await first).login).toBe('needed');
  expect((await Promise.all(again)).map((l) => claudeOf(l).login)).toEqual(['ok', 'ok']);
  expect(s.calls().filter((c) => c === 'auth status')).toHaveLength(2);
  expect(claudeOf(await p.list()).login).toBe('ok');
  expect(s.calls().filter((c) => c === 'auth status')).toHaveLength(2);
});

// 감지 두 단계(claude 명령·어댑터)가 다 멈춘 채로 끈다
test.each(['shutdown', 'killNow'] as const)('감지 중에 %s: 손자까지 끝내고 새로 띄우지 않는다', async (how) => {
  const s = setup({ hang: true });
  const codex = makeFakeCodex(s.dir);
  const env = { ...codex.env('hang'), ...s.env({ FAKE_VERSION_HANG: '1' }) };
  env.PATH = env.Path = [codex.bin, env.PATH].join(path.delimiter);
  const p = createProviders({ cfgDir: s.cfgDir, env });
  const list = p.list();
  await until(() => s.pids().length === 4 && codex.pids().length === 2, '모두 뜸');
  const pids = [...s.pids(), ...codex.pids()];
  await p[how]();
  await until(() => !pids.some(isAlive), '모두 끝남', 5000);
  await list;
  await p.list(true);
  expect([s.pids().length, codex.pids().length]).toEqual([4, 2]);
  await p.shutdown(); // 두 번 불러도 된다
});

// Windows 의 child.kill 은 신호 처리 없이 바로 끝낸다
test.skipIf(WIN)('진짜 서버: 감지 중에 SIGTERM 이면 감지용 프로세스를 남기지 않는다', async () => {
  const s = setup({ hang: true });
  const srv = await spawnServer({ ...s.env({ FAKE_VERSION_HANG: '1' }) as Record<string, string>, PLENUM_CONFIG_DIR: s.cfgDir, PLENUM_PORT: '0' });
  const asked = fetch(`${srv.base}/api/providers`, { headers: { ...X, ...srv.auth } }).catch(() => null);
  await until(() => s.pids().length === 4, '모두 뜸');
  await srv.stop();
  await asked;
  await until(() => !s.pids().some(isAlive), '모두 끝남', 3000);
});
