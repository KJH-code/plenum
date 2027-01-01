// AI 감지(GET /api/providers)·띄우는 명령·앱에 넣은 어댑터 원본 대조
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { ProviderInfo } from '../server/chatTypes.ts';
import { APP_DIR, loadProviders } from '../server/provider/config.ts';
import { createProviders, rememberModels } from '../server/provider/detect.ts';
import { codexExe, launchFor, type Launch, type LaunchOptions } from '../server/provider/launch.ts';
import { isAlive } from '../server/proc.ts';
import { makeFakeCodex } from './fakecodex.ts';
import { APP, inProcess, tmpDir } from './helpers.ts';

const X = { 'X-Plenum': '1' };
const VENDOR = path.join(APP, 'vendor', 'codex-acp');
const setup = (version?: string) => {
  const dir = tmpDir('홍길동 감지-');
  return { dir, cfgDir: path.join(dir, 'cfg'), fake: makeFakeCodex(dir, version) };
};
const codexOf = (l: { providers: ProviderInfo[] }) => l.providers.find((p) => p.id === 'codex')!;
async function expectGone(pids: number[]) {
  const end = Date.now() + 5000;
  while (pids.some(isAlive) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  expect(pids.filter(isAlive)).toEqual([]);
}

// ── 감지 ──
test.each<[string, Partial<ProviderInfo>]>([
  ['authenticated', { login: 'ok', problem: null, hint: null }],
  ['not_required', { login: 'not-required', problem: null, hint: null }],
  ['unauthenticated', { login: 'needed', problem: 'login', hint: process.platform === 'win32' ? '설정 › AI 연결에서 로그인을 하고 다시 확인한다' : '터미널에서 codex login 을 하고 다시 확인한다' }],
  ['required', { login: 'needed', problem: 'login' }],
  ['old-method', { login: 'unknown', problem: null }],
  ['새 상태', { login: 'unknown', problem: null }],
])('어댑터 답 %s → 로그인 상태, 남는 프로세스 0', async (mode, want) => {
  const { cfgDir, fake } = setup();
  const got = codexOf(await createProviders({ cfgDir, env: fake.env(mode) }).list());
  expect(got).toMatchObject({ installed: true, version: fake.version, minVersion: '0.166.0', models: [], effortSelect: false, warnings: [], ...want });
  expect(fake.calls()).toEqual(['initialize', 'auth/status']); // 세션을 만들지 않는다
  expect(fake.pids()).toHaveLength(2);
  await expectGone(fake.pids());
});

test.each([['hang', '응답이 없다'], ['garbage', '응답이 없다'], ['die', '바로 끝났다(3)']])('어댑터가 %s → failed, 남는 프로세스 0', async (mode, why) => {
  const { cfgDir, fake } = setup();
  const t0 = Date.now();
  const got = codexOf(await createProviders({ cfgDir, env: fake.env(mode), timeoutMs: 5000 }).list());
  expect(Date.now() - t0).toBeLessThan(7000);
  expect(got).toMatchObject({ installed: true, login: 'unknown', problem: 'failed' });
  expect(got.hint).toBe(`Codex 의 로그인을 확인하지 못했다(${why}). 터미널에서 codex login status 명령으로 로그인됐는지 보고 다시 확인한다`);
  expect(fake.pids().length).toBeGreaterThan(0);
  await expectGone(fake.pids());
});

test('안 깔림: codex·claude 가 PATH 에 없으면 not-installed 이고 어댑터를 띄우지 않는다', async () => {
  const { dir, cfgDir, fake } = setup();
  const env = { ...fake.env('authenticated'), PATH: path.join(dir, '빈 폴더'), Path: path.join(dir, '빈 폴더') };
  const at = process.platform === 'win32' ? '설정 › AI 연결에서 ' : '';
  const { providers } = await createProviders({ cfgDir, env }).list();
  expect(providers.map((p) => [p.id, p.installed, p.version, p.problem, p.hint])).toEqual([
    ['claude', false, null, 'not-installed', `${at}Claude Code 를 설치하고 다시 확인한다`],
    ['codex', false, null, 'not-installed', `${at}Codex 를 설치하고 다시 확인한다`],
  ]);
  expect(fake.pids()).toEqual([]);
});

test('버전 낮음: 어댑터를 띄우지 않고 old-version', async () => {
  const { cfgDir, fake } = setup('0.165.9');
  // Windows 가짜 codex.exe 는 node 버전을 내므로 최소 버전을 올려서 같은 상황을 만든다
  const min = process.platform === 'win32' ? '999.0.0' : '0.166.0';
  fs.mkdirSync(path.join(cfgDir, 'providers'), { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'providers', 'codex.json'), JSON.stringify({ id: 'codex', minVersion: min }));
  const got = codexOf(await createProviders({ cfgDir, env: fake.env('authenticated') }).list());
  expect(got).toMatchObject({ installed: true, version: fake.version, problem: 'old-version', hint: `Codex 를 ${min} 이상으로 올린다(지금 ${fake.version})` });
  expect(fake.pids()).toEqual([]);
});

test.skipIf(process.platform === 'win32')('버전 경계: 최소 버전과 같으면 된다. 명령이 멈추면 시간 안에 failed(claude 도)', async () => {
  const { cfgDir, fake } = setup('0.166.0');
  expect(codexOf(await createProviders({ cfgDir, env: fake.env('authenticated') }).list()).problem).toBeNull();
  for (const n of ['codex', 'claude']) fs.writeFileSync(path.join(fake.bin, n), '#!/bin/sh\nexec /bin/sleep 30\n', { mode: 0o755 });
  const t0 = Date.now();
  const { providers } = await createProviders({ cfgDir, env: fake.env('authenticated'), timeoutMs: 1000 }).list();
  expect(Date.now() - t0).toBeLessThan(1500);
  const hint = (name: string, cmd: string) => `${name} 상태를 확인하지 못했다(응답이 없다). 터미널에서 ${cmd} --version 이 되는지 보고 다시 확인한다`;
  expect(providers.map((p) => [p.id, p.installed, p.problem, p.hint])).toEqual([['claude', true, 'failed', hint('Claude Code', 'claude')], ['codex', true, 'failed', hint('Codex', 'codex')]]);
});

test('겹친 요청은 한 번만 돌고, 30초 캐시, fresh 면 새로 본다', async () => {
  const { cfgDir, fake } = setup();
  const p = createProviders({ cfgDir, env: fake.env('authenticated') });
  await Promise.all([p.list(), p.list()]);
  expect(fake.pids()).toHaveLength(2);
  await p.list();
  expect(fake.pids()).toHaveLength(2);
  await Promise.all([p.list(true), p.list(true)]);
  expect(fake.pids()).toHaveLength(4);
  await expectGone(fake.pids());
});

test('rememberModels: 캐시 중에도 다음 목록부터 나온다. 빈 목록·깨진 파일·틀린 id', async () => {
  const { cfgDir, fake } = setup();
  const p = createProviders({ cfgDir, env: fake.env('authenticated') });
  await p.list();
  const models = [{ id: 'm1', label: '모델 1', efforts: ['low', 'high'], isDefault: true }];
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'provider-models.json'), '{깨짐');
  expect(codexOf(await p.list()).models).toEqual([]);
  rememberModels('codex', models, cfgDir);
  rememberModels('codex', [], cfgDir);
  rememberModels('../x', models, cfgDir);
  expect(codexOf(await p.list())).toMatchObject({ models, effortSelect: true });
  const saved = JSON.parse(fs.readFileSync(path.join(cfgDir, 'provider-models.json'), 'utf8'));
  expect(Object.keys(saved)).toEqual(['codex']);
  expect(Math.abs(saved.codex.receivedAt - Date.now())).toBeLessThan(60000);
});

test('사용자가 설정에 적은 모델은 받아 둔 목록보다 먼저다. 빈 목록이면 받아 둔 것', async () => {
  const { cfgDir, fake } = setup();
  const user = (models: unknown[]) => fs.writeFileSync(path.join(cfgDir, 'providers', 'codex.json'), JSON.stringify({ id: 'codex', models }));
  fs.mkdirSync(path.join(cfgDir, 'providers'), { recursive: true });
  rememberModels('codex', [{ id: 'm1', label: '모델 1', efforts: ['low'], isDefault: true }], cfgDir);
  const p = createProviders({ cfgDir, env: fake.env('authenticated') });
  user([{ id: 'mine', default: true }]);
  expect(codexOf(await p.list())).toMatchObject({ models: [{ id: 'mine', label: 'mine', efforts: [], isDefault: true }], effortSelect: false });
  user([]);
  expect(codexOf(await p.list(true)).models.map((m) => m.id)).toEqual(['m1']);
});

test('GET /api/providers: 헤더가 없으면 403, 버린 새 설정 파일은 warnings', async () => {
  const { cfgDir, fake } = setup();
  fs.mkdirSync(path.join(cfgDir, 'providers'), { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'providers', 'bad.json'), '{');
  const srv = await inProcess({ cfgDir, env: fake.env('authenticated') });
  try {
    expect((await srv.call('GET', '/api/providers')).status).toBe(403);
    expect(fake.pids()).toEqual([]);
    const r = await srv.call('GET', '/api/providers', undefined, X);
    expect(r.status).toBe(200);
    expect(r.body.providers.map((p: ProviderInfo) => p.id)).toEqual(['claude', 'codex']);
    expect(r.body.warnings).toHaveLength(1);
    await srv.call('GET', '/api/providers?fresh=1', undefined, X);
    expect(fake.pids()).toHaveLength(4);
  } finally { await srv.close(); }
  await expectGone(fake.pids());
});

// ── 띄우는 명령 ──
const codexCfg = loadProviders(path.join(tmpDir(), '없음')).providers.find((p) => p.id === 'codex')!;
const acmeCfg = { ...codexCfg, id: 'acme', name: 'Acme', command: { bin: 'acme', args: ['acp'], env: { ACME: '1' } }, oneshot: undefined };
const has = (...files: string[]) => (f: string) => files.includes(f);
const vendorJs = path.join(APP_DIR, 'vendor', 'codex-acp', 'index.js');
const linux = (o: LaunchOptions = {}) => launchFor(codexCfg, { platform: 'linux', env: { PATH: '/opt/bin', KEEP: 'x' }, isFile: has('/opt/bin/codex', vendorJs), chatId: 'c1', ...o });

test('launchFor: 지금 Node 로 앱에 넣은 어댑터를 띄우고 표시·환경을 붙인다', () => {
  expect(linux()).toEqual({
    cmd: process.execPath, args: [vendorJs, '--plenum-chat=c1'], cli: '/opt/bin/codex',
    env: { PATH: '/opt/bin', KEEP: 'x', PLENUM_APP_DIR: APP_DIR, CODEX_PATH: '/opt/bin/codex' },
  });
  expect(path.isAbsolute(APP_DIR)).toBe(true);
  expect((linux({ chatId: undefined }) as Launch).args).toEqual([vendorJs]);
  expect((linux({ electron: true }) as Launch).env.ELECTRON_RUN_AS_NODE).toBe('1');
});

test('launchFor: CODEX_PATH 를 정해 두면 그것, 없는 파일이면 PATH 에서', () => {
  const isFile = has('/my/codex', '/opt/bin/codex', vendorJs);
  expect((linux({ isFile, env: { PATH: '/opt/bin', CODEX_PATH: '/my/codex' } }) as Launch).env.CODEX_PATH).toBe('/my/codex');
  expect((linux({ isFile, env: { PATH: '/opt/bin', CODEX_PATH: '/gone/codex' } }) as Launch).env.CODEX_PATH).toBe('/opt/bin/codex');
});

test('launchFor: 못 띄우는 경우의 이유', () => {
  expect(linux({ isFile: has(vendorJs) })).toMatchObject({ problem: 'not-installed' });
  expect(linux({ isFile: has('/opt/bin/codex') })).toMatchObject({ problem: 'failed' });
  expect(linux({ env: { PATH: '/opt/bin', PLENUM_CODEX_ACP: '/gone.js' } })).toMatchObject({ problem: 'failed' });
  expect(launchFor({ ...codexCfg, driver: 'claude-stream' })).toMatchObject({ problem: 'failed' });
});

test('launchFor: 다른 ACP 하네스에는 표시 인자·CODEX_PATH 를 붙이지 않는다. Windows .cmd 는 cmd.exe 로', () => {
  expect(launchFor(acmeCfg, { platform: 'linux', env: { PATH: '/b' }, isFile: has('/b/acme'), chatId: 'c1' })).toEqual({ cmd: '/b/acme', args: ['acp'], cli: '/b/acme', env: { PATH: '/b', ACME: '1', PLENUM_APP_DIR: APP_DIR } });
  const cmd = 'C:\\Users\\홍길동\\npm\\acme.cmd';
  expect(launchFor(acmeCfg, { platform: 'win32', env: { Path: 'C:\\Users\\홍길동\\npm' }, isFile: has(cmd) })).toMatchObject({ cmd: 'cmd.exe', verbatim: true, args: ['/d', '/s', '/c', `""${cmd}" "acp""`] });
});

// ── Windows 의 codex 찾기 ──
const NPM = 'C:\\Users\\홍길동\\AppData\\Roaming\\npm';
const SCOPE = `${NPM}\\node_modules\\@openai`;
const X64 = 'vendor\\x86_64-pc-windows-msvc';
test.each<[string, string, string, string]>([
  ['npm 전역(안쪽 패키지)', `${NPM}\\codex.cmd`, 'x64', `${SCOPE}\\codex\\node_modules\\@openai\\codex-win32-x64\\${X64}\\bin\\codex.exe`],
  ['npm 전역(옆 패키지)', `${NPM}\\codex.cmd`, 'x64', `${SCOPE}\\codex-win32-x64\\${X64}\\bin\\codex.exe`],
  ['옛 배치', `${NPM}\\codex.cmd`, 'x64', `${SCOPE}\\codex\\${X64}\\codex\\codex.exe`],
  ['arm64', `${NPM}\\codex.cmd`, 'arm64', `${SCOPE}\\codex\\node_modules\\@openai\\codex-win32-arm64\\vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe`],
  ['프로젝트 설치(.bin)', 'C:\\Users\\홍길동\\p\\node_modules\\.bin\\codex.cmd', 'x64', `C:\\Users\\홍길동\\p\\node_modules\\@openai\\codex-win32-x64\\${X64}\\bin\\codex.exe`],
  ['bin\\codex.js', `${SCOPE}\\codex\\bin\\codex.js`, 'x64', `${SCOPE}\\codex-win32-x64\\${X64}\\bin\\codex.exe`],
])('codexExe: %s', (_name, found, arch, exe) => {
  expect(codexExe(found, 'win32', arch, has(exe))).toBe(exe);
  expect(codexExe(found, 'win32', arch, has())).toBeNull();
});

test('Windows: codex.cmd 에서 찾은 codex.exe 를 CODEX_PATH 로, 못 찾으면 안 깔림, .exe 는 그대로', () => {
  const exe = `${SCOPE}\\codex\\node_modules\\@openai\\codex-win32-x64\\${X64}\\bin\\codex.exe`;
  const win = (dir: string, ...files: string[]) => launchFor(codexCfg, { platform: 'win32', arch: 'x64', env: { Path: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' }, isFile: has(vendorJs, ...files) });
  expect(win(NPM, `${NPM}\\codex.cmd`, exe)).toMatchObject({ cmd: process.execPath, args: [vendorJs], env: { CODEX_PATH: exe } });
  expect(win(NPM, `${NPM}\\codex.cmd`)).toMatchObject({ problem: 'not-installed' });
  const direct = 'C:\\Users\\홍길동\\bin\\codex.exe';
  expect(win('C:\\Users\\홍길동\\bin', direct)).toMatchObject({ env: { CODEX_PATH: direct } });
});

// ── 앱에 넣은 어댑터 ──
test('vendor/codex-acp/index.js 는 원본 그대로다(sha256, README 와도 같음)', () => {
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(VENDOR, 'index.js'))).digest('hex');
  expect(sha).toBe('7ea64affa5f661e208d8a13edc14283d557331ccc0ca0f67daa721d1e787301f');
  const readme = fs.readFileSync(path.join(VENDOR, 'README.md'), 'utf8');
  expect(readme).toContain(sha);
  expect(readme).toContain(`# codex-acp ${JSON.parse(fs.readFileSync(path.join(VENDOR, 'package.json'), 'utf8')).version}\n`);
});

test('git 이 어댑터 원본의 줄바꿈을 바꾸지 않는다', () => {
  const out = execFileSync('git', ['check-attr', 'text', 'app/vendor/codex-acp/index.js'], { cwd: path.join(APP, '..'), encoding: 'utf8' });
  expect(out.trim()).toBe('app/vendor/codex-acp/index.js: text: unset');
});

test('어댑터에 묶인 패키지마다 라이선스 전문이 있다', () => {
  const names = new Set([...fs.readFileSync(path.join(VENDOR, 'index.js'), 'utf8').matchAll(/^\/\/ node_modules\/((?:@[^/]+\/)?[^/]+)\//gm)].map((m) => m[1]));
  const text = fs.readFileSync(path.join(VENDOR, 'THIRD-PARTY.txt'), 'utf8');
  expect(names.size).toBeGreaterThan(6);
  expect([...names].filter((n) => !text.includes(`\n${n} `))).toEqual([]);
});
