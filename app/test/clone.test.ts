// GitHub 레포 받기를 도중에 끄거나 실패했을 때. 느린 가짜 git 을 진짜 프로세스로 띄운다. 잘 받는 길은 projects.test.ts 가 진짜 git 으로 본다.
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { defaultConfig, saveConfig } from '../server/config.ts';
import { createClones } from '../server/git.ts';
import { cookieName } from '../server/key.ts';
import { resolveCommand } from '../server/open.ts';
import { isAlive } from '../server/proc.ts';
import { startServer } from '../server/start.ts';
import { until } from './orchbox.ts';
import { tmpDir } from './helpers.ts';

// 진짜 git 처럼 자식이 폴더에 쓴다. 레포 이름이 bad 면 쓰다가 실패하고 ok 면 잘 끝나고, 나머지는 안 끝난다
const GIT = String.raw`
import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
const args = process.argv.slice(2), dest = args.at(-1);
if (args[0] !== 'clone') process.exit(1);
fs.mkdirSync(path.join(dest, '.git', '안 쪽'), { recursive: true });
fs.writeFileSync(path.join(dest, '.git', 'pack'), 'x', { mode: 0o444 });
if (dest.endsWith('ok')) process.exit(0);
if (dest.endsWith('bad')) { console.error('fatal: 연결이 끊겼다'); process.exit(128); }
const kid = spawn(process.execPath, ['-e', 'let n = 0; setInterval(() => require("fs").writeFileSync(require("path").join(process.argv[1], "f" + n++), "x"), 20)', dest], { stdio: 'inherit' });
fs.appendFileSync(process.env.FAKE_GIT_PIDS, process.pid + '\n' + kid.pid + '\n');
setInterval(() => {}, 1000);
`;
const URL_ = (repo: string) => `https://github.com/test-owner/${repo}`;

function box() {
  const root = tmpDir('홍길동 받기-'), bin = path.join(root, '가짜 git'), cloneDir = path.join(root, '받는 곳'), cfgDir = path.join(root, '설정'), pidFile = path.join(root, 'pids');
  fs.mkdirSync(bin);
  const script = path.join(bin, 'git.mjs');
  fs.writeFileSync(script, GIT);
  if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'git.cmd'), `@"${process.execPath}" "%~dp0git.mjs" %*\r\n`);
  else fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  saveConfig({ ...defaultConfig(), cloneDir }, cfgDir);
  // Windows 는 git.cmd 를 cmd.exe 가 돌린다 → 시스템 폴더도 있어야 한다(진짜 git 은 거기에 없다)
  const PATH = [bin, ...(process.platform === 'win32' ? [path.join(process.env.SystemRoot!, 'System32')] : [])].join(path.delimiter);
  const env: NodeJS.ProcessEnv = { ...process.env, PATH, Path: PATH, FAKE_GIT_PIDS: pidFile };
  const pids = () => { try { return fs.readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number); } catch { return []; } };
  return { root, bin, cloneDir, cfgDir, env, pids, at: (n: string) => path.join(cloneDir, n), git: resolveCommand('git', env)! };
}
const gone = (pids: number[]) => until(() => !pids.some(isAlive), '프로세스 0', 5000);

async function server(b: ReturnType<typeof box>) {
  const run = await startServer({ cfgDir: b.cfgDir, env: b.env, port: 0, keepKey: false });
  const headers = { 'X-Plenum': '1', 'Content-Type': 'application/json', Cookie: `${cookieName(run.port)}=${run.pair.cookie}`, 'X-Plenum-Page': run.pair.page };
  const add = async (repo: string) => { const r = await fetch(`http://127.0.0.1:${run.port}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ kind: 'github', url: URL_(repo) }) }); return { status: r.status, body: await r.json() as any }; };
  const post = async (to: string, body: object) => { const r = await fetch(`http://127.0.0.1:${run.port}/api/${to}`, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; };
  return { run, add, post };
}

// 받기가 실패하면 그 폴더를 지운다 → 그 전에 프로젝트로 넣어 쓰기 시작하면 쓴 것까지 사라진다
it('받는 중인 폴더는 프로젝트로 넣지 못하고, 무엇을 하는 중인지 말한다. 끝나면 넣을 수 있다', async () => {
  const b = box(), { run, add, post } = await server(b);
  const where = async () => (await post('clone-target', { url: URL_('one') })).body;
  expect(await where()).toMatchObject({ exists: false, receiving: false, listed: false });
  // 받는 곳을 가리키는 링크로도 못 비켜 간다
  const link = path.join(b.root, '링크');
  fs.mkdirSync(b.cloneDir, { recursive: true });
  fs.symlinkSync(b.cloneDir, link, 'junction');
  const one = add('one');
  await until(() => b.pids().length === 2, 'git 과 그 자식');
  expect(await where()).toMatchObject({ exists: true, receiving: true, listed: false });
  expect(await add('one')).toMatchObject({ status: 409, body: { error: `지금 받는 중이다: ${b.at('one')} — 다 받으면 목록에 들어간다` } });
  for (const dir of [b.at('one'), b.at('one') + path.sep, path.join(b.at('one'), '.git'), path.join(link, 'one')]) expect(await post('projects', { kind: 'local', path: dir })).toMatchObject({ status: 409, body: { error: expect.stringContaining('받는 중인 폴더다') } });
  // 이름이 비슷한 다른 폴더와 받는 곳 자체는 된다
  fs.mkdirSync(b.at('one-2'));
  for (const dir of [b.at('one-2'), b.cloneDir]) expect((await post('projects', { kind: 'local', path: dir })).status).toBe(201);
  await run.stop(8000);
  await Promise.allSettled([one]);
  expect(fs.readdirSync(b.cloneDir)).toEqual(['one-2']);
}, 30000);

it('둘을 받는 중에 끄면: 하는 중이라고 세고, git 이 자식까지 끝나고, 만들다 만 폴더만 지운다', async () => {
  const b = box(), { run, add } = await server(b);
  fs.mkdirSync(b.at('mine'), { recursive: true });
  fs.writeFileSync(path.join(b.at('mine'), '내 것.txt'), '그대로');
  fs.mkdirSync(b.at('empty'));
  expect(run.busy().other).toBe(false);
  const two = [add('one'), add('two')];
  await until(() => b.pids().length === 4, 'git 둘과 그 자식');
  expect(run.busy()).toEqual({ chats: 0, runs: 0, other: true });
  // 지금 받는 폴더를 한 번 더, 그리고 원래 있던 폴더
  expect((await add('one')).status).toBe(409);
  for (const n of ['mine', 'empty']) expect(await add(n)).toMatchObject({ status: 409, body: { error: expect.stringContaining('이미 있다') } });
  expect(fs.existsSync(b.at('one'))).toBe(true);
  await run.stop(8000);
  expect(run.busy().other).toBe(false);
  await gone(b.pids());
  expect(fs.readdirSync(b.cloneDir).sort()).toEqual(['empty', 'mine']);
  expect(fs.readFileSync(path.join(b.at('mine'), '내 것.txt'), 'utf8')).toBe('그대로');
  for (const r of await Promise.allSettled(two)) if (r.status === 'fulfilled') expect(r.value).toMatchObject({ status: 409, body: { error: 'Plenum 을 꺼서 받기를 멈췄다' } });
}, 30000);

it('killNow: 기다리지 않아도 git 이 자식까지 끝난다', async () => {
  const b = box(), { run, add } = await server(b);
  const one = add('one').catch(() => {});
  await until(() => b.pids().length === 2, 'git 과 그 자식');
  run.killNow();
  await gone(b.pids());
  await one;
  await run.stop(3000);
}, 30000);

it('실패하거나 시간이 넘어도 만들다 만 폴더가 안 남는다. 잘 받은 것은 남는다', async () => {
  const b = box(), { run, add } = await server(b);
  try {
    expect(await add('bad')).toEqual({ status: 502, body: { error: 'clone 실패: fatal: 연결이 끊겼다' } });
    expect(fs.readdirSync(b.cloneDir)).toEqual([]);
    expect((await add('ok')).status).toBe(201);
    expect(run.busy().other).toBe(false);
  } finally { await run.stop(3000); }
  expect(fs.readdirSync(b.cloneDir)).toEqual(['ok']);
  const clones = createClones(b.env, 1500);
  await expect(clones.clone(b.git, URL_('slow'), b.at('slow'))).rejects.toMatchObject({ status: 502, message: 'clone 실패: 1분이 지나도 안 끝나서 멈췄다' });
  expect(b.pids()).toHaveLength(2);
  await gone(b.pids());
  expect(fs.readdirSync(b.cloneDir)).toEqual(['ok']);
  await clones.shutdown();
  expect(() => clones.clone(b.git, URL_('late'), b.at('late'))).toThrow('끄는 중');
  expect(fs.existsSync(b.at('late'))).toBe(false);
}, 30000);

it('git 이 없으면 무엇을 할지 알려 주고 폴더를 안 만든다', async () => {
  const b = box();
  b.env.PATH = b.env.Path = path.join(b.root, '없는 폴더');
  const { run, add } = await server(b);
  try {
    expect(await add('one')).toEqual({ status: 400, body: { error: process.platform === 'win32' ? 'git 이 없어서 받을 수 없다. 설정 › AI 연결에서 git 을 설치한 뒤 다시 한다' : 'git 이 없어서 받을 수 없다. git 을 설치한 뒤 다시 한다' } });
    expect(fs.existsSync(b.cloneDir)).toBe(false);
  } finally { await run.stop(3000); }
});
