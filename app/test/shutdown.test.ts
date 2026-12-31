// 서버가 꺼질 때 채팅 claude 를 고아로 남기지 않는다: shutdownAll(트리째), 다음 시작 때 cleanupOrphans.
// 가짜 claude HANG 모드는 stdin 이 닫혀도 안 끝나고 손자 프로세스 하나를 띄운다.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createChatManager } from '../server/chat.ts';
import { commandFor, resolveCommand } from '../server/open.ts';
import { addPid, cleanupOrphans, commandLine, descendants, endLeftovers, isAlive, isPlenumChatCommandLine, listProcs, procStartTime, readPids, type Proc } from '../server/proc.ts';
import { saveJson } from '../server/workers.ts';
import { addressIn, enter } from '../e2e/enter.mjs';
import { chatArgs } from '../server/chat.ts';
import { makeFakeStreamClaude, writeScript } from './fakeclaudeStream.ts';
import { APP } from './helpers.ts';

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), '홍길동 테스트-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms = 10000) {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) return false; await sleep(50); }
  return true;
}
// process.kill(pid, 0) 이 실패할 때까지 (SIGKILL 전달·회수는 비동기라 조금 기다린다)
const gone = (pid: number) => until(() => !isAlive(pid), 5000);

it('shutdownAll: HANG 가짜 claude 2개와 손자까지 10초 안에 모두 끝낸다', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const proj = path.join(dir, '프로젝트');
  fs.mkdirSync(proj);
  const fake = makeFakeStreamClaude(path.join(dir, '가짜'));
  const m = createChatManager({ cfgDir, env: fake.env({ hang: true }), closeWaitMs: 1000 });
  const a = (await m.start({ id: 'p', path: proj }, { text: '하나' })).chat.chatId;
  const b = (await m.start({ id: 'p', path: proj }, { text: '둘' })).chat.chatId;
  expect(await until(() => fake.hangPids().length === 2)).toBe(true);
  const pids = fake.hangPids().flat();
  expect(pids).toHaveLength(4);
  expect(readPids(cfgDir)).toHaveLength(2);
  // 항목: 소유 서버 = 이 프로세스, OS 시작 시각(비동기로 채움)
  expect(await until(() => readPids(cfgDir).every((e) => e.procStart !== null))).toBe(true);
  for (const e of readPids(cfgDir)) {
    expect(e.ownerPid).toBe(process.pid);
    expect(Math.abs(e.procStart! - Date.now())).toBeLessThan(60000);
  }
  for (const p of pids) expect(isAlive(p)).toBe(true);

  const t0 = Date.now();
  await m.shutdownAll();
  expect(Date.now() - t0).toBeLessThan(10000);
  expect(m.get(a)!.state).toBe('ended');
  expect(m.get(b)!.state).toBe('ended');
  for (const p of pids) expect(await gone(p), `pid ${p}`).toBe(true);
  expect(readPids(cfgDir)).toEqual([]);
});

// 지난 서버가 남긴 고아 흉내: 매니저 없이 띄운 HANG 가짜 claude (매니저처럼 POSIX 는 새 프로세스 그룹)
async function orphanClaude(dir: string) {
  const fake = makeFakeStreamClaude(path.join(dir, '가짜'));
  const env = fake.env({ hang: true });
  const resolved = resolveCommand('claude', env)!;
  expect(resolved).toBeTruthy();
  const c = commandFor(resolved, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-prompt-tool', 'stdio'], process.platform); // 진짜 채팅 claude 와 같은 인자(고아 판정이 이 명령줄을 본다)
  const child = spawn(c.cmd, c.args, { env, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, windowsVerbatimArguments: !!c.verbatim, detached: process.platform !== 'win32' });
  expect(await until(() => fake.hangPids().length === 1)).toBe(true);
  return { child, grand: fake.hangPids()[0][1] };
}
// 끝난 프로세스의 pid (소유 서버가 없어진 흉내)
async function deadPid(): Promise<number> {
  const p = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await new Promise((r) => p.once('exit', r));
  return p.pid!;
}
// 없는 소유 서버의 pid. 막 끝난 진짜 pid(deadPid)를 쓰면 OS 가 그 번호를 다른 프로세스에 다시 줄 수 있고, 그러면
// "소유 서버가 살아 있다"로 건너뛴다. 어느 OS 에도 없는 큰 번호를 쓴다.
// 2026-12-24 main 의 Windows CI 가 한 번 실패한 원인은 확정하지 못했다(이것, 시작 시각 읽기 실패, 명령줄 읽기 실패 중 하나. 로그로는 못 가린다)
const NO_OWNER = 2147483644;
const sleeper = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: process.platform !== 'win32' });
const kill = (p: ChildProcess) => { try { p.kill('SIGKILL'); } catch { /* 무시 */ } };
function rewrite(cfgDir: string, f: (e: any) => any) {
  const file = path.join(cfgDir, 'chat-pids.json');
  fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).map(f)));
}

it('procStartTime: 지금 뜬 프로세스는 지금 근처, 없는 pid 는 null', async () => {
  const p = sleeper();
  try {
    const t = await procStartTime(p.pid!);
    expect(t).not.toBeNull();
    expect(Math.abs(t! - Date.now())).toBeLessThan(10000);
    // Windows 는 막 끝난 프로세스를 잠깐 더 들고 있어 Get-Process 가 아직 답할 수 있다 → null 이 될 때까지 조금 기다린다.
    // 그래도 안 되면(pid 재사용 등) Windows 에서만 이 단언을 건너뛴다(README 한계)
    const dead = await deadPid();
    let deadT = await procStartTime(dead);
    for (let i = 0; i < 20 && deadT !== null; i++) { await sleep(250); deadT = await procStartTime(dead); }
    if (process.platform !== 'win32') expect(deadT).toBeNull();
    else if (deadT !== null) console.warn(`[shutdown] Windows: 끝난 pid ${dead} 의 시작 시각이 20번 다시 읽어도(250ms 간격) 읽힌다 — 단언 건너뜀`);
    expect(await procStartTime(0)).toBeNull();
  } finally { kill(p); }
});

it('cleanupOrphans: 소유 서버가 없고 시작 시각이 같으면 claude 를 트리째 정리, 이름에 claude 없는 pid·없는 pid 는 안 건드림', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const { child: orphan, grand } = await orphanClaude(dir);
  const other = sleeper();
  const dead = NO_OWNER;
  try {
    await addPid(cfgDir, orphan.pid!, { ownerPid: dead });
    await addPid(cfgDir, other.pid!, { ownerPid: dead });
    await addPid(cfgDir, 999999, { ownerPid: dead }); // 없는 pid
    expect(readPids(cfgDir).find((e) => e.pid === orphan.pid)!.procStart).not.toBeNull();
    expect(await cleanupOrphans(cfgDir)).toBe(1);
    expect(await gone(orphan.pid!)).toBe(true);
    expect(await gone(grand)).toBe(true);
    expect(isAlive(other.pid!)).toBe(true);
    expect(readPids(cfgDir)).toEqual([]);
    // 빈 파일·없는 파일이면 0
    expect(await cleanupOrphans(cfgDir)).toBe(0);
    expect(await cleanupOrphans(path.join(dir, '없는 폴더'))).toBe(0);
  } finally { kill(other); kill(orphan); }
});

it('cleanupOrphans: 소유 서버가 살아 있으면(같은 설정 폴더의 두 번째 서버) 안 죽이고 항목도 남긴다', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const { child: orphan, grand } = await orphanClaude(dir);
  const owner = sleeper(); // 첫 서버 흉내
  try {
    await addPid(cfgDir, orphan.pid!, { ownerPid: owner.pid! });
    const before = readPids(cfgDir);
    expect(await cleanupOrphans(cfgDir)).toBe(0);
    await sleep(300);
    expect(isAlive(orphan.pid!)).toBe(true);
    expect(isAlive(grand)).toBe(true);
    expect(readPids(cfgDir)).toEqual(before);
  } finally { kill(owner); kill(orphan); try { process.kill(grand, 'SIGKILL'); } catch { /* 무시 */ } }
});

it('cleanupOrphans: 시작 시각이 기록과 다르면(pid 재사용) 또는 기록이 없으면 안 죽인다', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const { child: orphan, grand } = await orphanClaude(dir);
  const dead = NO_OWNER;
  try {
    await addPid(cfgDir, orphan.pid!, { ownerPid: dead });
    rewrite(cfgDir, (e) => ({ ...e, procStart: e.procStart - 60000 })); // 다른 프로세스였던 기록
    expect(await cleanupOrphans(cfgDir)).toBe(0);
    await sleep(300);
    expect(isAlive(orphan.pid!)).toBe(true);
    expect(readPids(cfgDir)).toEqual([]); // 소유 서버가 없는 항목은 지운다
    // 옛 모양 항목(ownerPid·procStart 없음): 시작 시각을 대조할 수 없으니 안 죽인다
    fs.writeFileSync(path.join(cfgDir, 'chat-pids.json'), JSON.stringify([{ pid: orphan.pid, startedAt: 1 }]));
    expect(await cleanupOrphans(cfgDir)).toBe(0);
    await sleep(300);
    expect(isAlive(orphan.pid!)).toBe(true);
    expect(readPids(cfgDir).map((e) => e.pid)).toEqual([orphan.pid]); // 살아 있는 동안은 항목을 남긴다
    // 프로세스가 끝나면 그때 지운다
    kill(orphan);
    await sleep(500);
    expect(await cleanupOrphans(cfgDir)).toBe(0);
    expect(readPids(cfgDir)).toEqual([]);
  } finally { kill(orphan); try { process.kill(grand, 'SIGKILL'); } catch { /* 무시 */ } }
});

// Windows 에서 PowerShell 이 시작 시각을 못 읽는 경우(null) 흉내: 읽기 함수만 바꾸고 나머지 조건(소유 서버 없음, claude)은 같다
it('cleanupOrphans: 시작 시각을 못 읽으면(null) 소유 서버가 없고 claude 여도 안 죽이고 항목도 남긴다, 같은 값을 읽으면 죽인다(대조군)', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const { child: orphan, grand } = await orphanClaude(dir);
  const dead = NO_OWNER;
  try {
    await addPid(cfgDir, orphan.pid!, { ownerPid: dead });
    const recorded = readPids(cfgDir)[0].procStart;
    expect(recorded).not.toBeNull();
    const asked: number[] = [];
    expect(await cleanupOrphans(cfgDir, process.platform, async (pid) => { asked.push(pid); return null; })).toBe(0);
    expect(asked).toEqual([orphan.pid]); // 읽기까지 갔다(앞 조건에서 빠진 게 아님)
    await sleep(300);
    expect(isAlive(orphan.pid!)).toBe(true);
    expect(isAlive(grand)).toBe(true);
    // 항목은 남긴다(다음 정리 때 다시 본다). 프로세스가 없어지면 그때 지운다
    expect(readPids(cfgDir).map((e) => e.pid)).toEqual([orphan.pid]);

    // 대조군: 같은 항목, 읽기 함수만 기록과 같은 값
    await addPid(cfgDir, orphan.pid!, { ownerPid: dead });
    rewrite(cfgDir, (e) => ({ ...e, procStart: recorded }));
    expect(await cleanupOrphans(cfgDir, process.platform, async () => recorded)).toBe(1);
    expect(await gone(orphan.pid!)).toBe(true);
    expect(await gone(grand)).toBe(true);
    expect(readPids(cfgDir)).toEqual([]);
  } finally { kill(orphan); try { process.kill(grand, 'SIGKILL'); } catch { /* 무시 */ } }
});

// 채팅마다 다른 표시: 훅 설정 파일 이름(chat.ts 가 --settings 로 넘긴다)
const MARK = 'c65b44a5-540d-44fc-8041-5ea89357a0c0.json';
const marked = (cfgDir: string, name = MARK) => ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-prompt-tool', 'stdio', '--settings', path.join(cfgDir, 'hooks', name)];

// 2026-12-31 CI 의 Windows 에서 진짜 claude.cmd 로 나온 것: 서버가 강제로 꺼지면 적어 둔 pid(감싼 cmd.exe)만 같이 죽고 안의 claude 가 남는다
it('cleanupOrphans: 서버가 강제로 꺼진 뒤 남은 claude 를 안쪽 프로세스까지 정리한다(Windows 는 감싼 cmd.exe 가 이미 없다)', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const fake = makeFakeStreamClaude(path.join(dir, '가짜'));
  const env = fake.env({ hang: true });
  const c = commandFor(resolveCommand('claude', env)!, marked(cfgDir), process.platform);
  const o = { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, windowsVerbatimArguments: !!c.verbatim, detached: process.platform !== 'win32' }; // chat.ts 와 같다
  const server = spawn(process.execPath, ['-e', 'const [c, a, o] = JSON.parse(process.argv[1]); console.log(require("child_process").spawn(c, a, o).pid); setInterval(() => {}, 1000)', JSON.stringify([c.cmd, c.args, o])], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  server.stdout!.on('data', (d) => { out += d; });
  expect(await until(() => fake.hangPids().length === 1 && /^\d+\s/.test(out))).toBe(true);
  const pid = Number(out), all = [pid, ...fake.hangPids()[0]];
  try {
    await addPid(cfgDir, pid, { ownerPid: NO_OWNER, match: MARK });
    const over = new Promise((r) => server.once('exit', r));
    server.kill('SIGKILL');
    await over;
    if (process.platform === 'win32') expect(await gone(pid)).toBe(true);   // 이것이 살아 있으면 이 테스트가 그 상황을 못 만든 것이다
    expect(all.some(isAlive)).toBe(true);
    expect(await cleanupOrphans(cfgDir)).toBe(1);
    for (const p of all) expect(await gone(p), `pid ${p}`).toBe(true);
    expect(readPids(cfgDir)).toEqual([]);
  } finally { kill(server); for (const p of all) { try { process.kill(p, 'SIGKILL'); } catch { /* 이미 없음 */ } } }
});

it('cleanupOrphans(Windows): 적어 둔 pid 가 없으면 표시가 같은 채팅 claude 만 찾아 끝내고, 못 찾아봤으면 항목을 남긴다', async () => {
  const cfgDir = path.join(root(), '설정'), mine = sleeper(), others = [sleeper(), sleeper(), sleeper()];
  const line = (name: string, bin = 'claude.exe') => `"${bin}" ${marked('C:\\설정', name).map((a) => `"${a}"`).join(' ')}`;
  const other = MARK.replace('c65b', 'd65b');
  const lines = new Map([[mine.pid!, line(MARK)], [others[0].pid!, line(other)], [others[1].pid!, line(MARK, 'C:\\AnthropicClaude\\app-1\\claude.exe')], [others[2].pid!, `notepad ${MARK}`]]);
  const found = [...lines].map(([pid, cl]) => ({ pid, cl }));
  const killed: number[] = [];
  let scans = 0;
  const clean = (list: typeof found | null, read: (pid: number) => string | null = (pid) => lines.get(pid) ?? null) => cleanupOrphans(cfgDir, 'win32', async () => 1, async (pid) => read(pid),
    async (pid) => { killed.push(pid); process.kill(pid, 'SIGKILL'); }, async () => { scans++; return list; });
  const add = (match?: string) => addPid(cfgDir, NO_OWNER - 4, { ownerPid: NO_OWNER, platform: 'linux', ...(match ? { match } : {}) });
  try {
    await add(MARK);
    expect(await clean(null)).toBe(0);                          // 목록을 못 읽음
    expect(await clean(found, () => null)).toBe(0);             // 마지막 확인을 못 함
    expect([killed, readPids(cfgDir).length]).toEqual([[], 1]);
    expect(await clean(found)).toBe(1);
    expect([killed, readPids(cfgDir)]).toEqual([[mine.pid], []]);
    scans = 0;
    await add();                                                // 표시가 없는 옛 항목: 찾지 않고 지운다
    expect([await clean(found), scans, readPids(cfgDir)]).toEqual([0, 0, []]);
    expect(others.every((p) => isAlive(p.pid!))).toBe(true);
  } finally { for (const p of [mine, ...others]) kill(p); }
});

it('cleanupOrphans: 시작 시각을 못 적었어도 표시가 맞는 claude 는 정리하고, 표시가 다르면 안 건드린다', async () => {
  const dir = root(), cfgDir = path.join(dir, '설정');
  const fake = makeFakeStreamClaude(path.join(dir, '가짜')), env = fake.env({ hang: true });
  const c = commandFor(resolveCommand('claude', env)!, marked(cfgDir), process.platform);
  const child = spawn(c.cmd, c.args, { env, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, windowsVerbatimArguments: !!c.verbatim, detached: process.platform !== 'win32' });
  expect(await until(() => fake.hangPids().length === 1)).toBe(true);
  const all = [child.pid!, ...fake.hangPids()[0]];
  const add = async (match: string) => { await addPid(cfgDir, child.pid!, { ownerPid: NO_OWNER, match }); rewrite(cfgDir, (e) => ({ ...e, procStart: null })); };
  try {
    await add(MARK.replace('c65b', 'd65b'));
    expect(await cleanupOrphans(cfgDir)).toBe(0);
    expect([all.every(isAlive), readPids(cfgDir)]).toEqual([true, []]);
    await add(MARK);
    expect(await cleanupOrphans(cfgDir)).toBe(1);
    for (const p of all) expect(await gone(p), `pid ${p}`).toBe(true);
  } finally { for (const p of all) { try { process.kill(p, 'SIGKILL'); } catch { /* 이미 없음 */ } } }
});

it('cleanupOrphans: 시작 시각을 못 읽어 남긴 항목도 프로세스가 없으면 지운다', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const dead = NO_OWNER;
  const gonePid = NO_OWNER - 4; // 끝난 채팅: 번호를 다시 쓸 수 있어 없는 번호로
  await addPid(cfgDir, gonePid, { ownerPid: dead });
  rewrite(cfgDir, (e) => ({ ...e, procStart: Date.now() }));
  const asked: number[] = [];
  expect(await cleanupOrphans(cfgDir, process.platform, async (pid) => { asked.push(pid); return null; })).toBe(0);
  expect(asked).toEqual([]);
  expect(readPids(cfgDir)).toEqual([]);
});

// 소유 서버 pid 를 관계없는 살아 있는 프로세스가 물려받은 흉내: 소유 pid 는 살아 있고 시작 시각만 다르다
it('cleanupOrphans: 소유 pid 가 살아 있어도 시작 시각이 ownerStart 와 다르면(pid 재사용) 고아로 정리, 같으면 안 건드림', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const { child: orphan, grand } = await orphanClaude(dir);
  const owner = sleeper();
  try {
    const ownerStart = await procStartTime(owner.pid!);
    expect(ownerStart).not.toBeNull();
    // 진짜 소유(같은 시각) → 안 건드리고 항목도 그대로
    await addPid(cfgDir, orphan.pid!, { ownerPid: owner.pid!, ownerStart });
    const before = readPids(cfgDir);
    expect(before[0].ownerStart).toBe(ownerStart);
    expect(await cleanupOrphans(cfgDir)).toBe(0);
    await sleep(300);
    expect(isAlive(orphan.pid!)).toBe(true);
    expect(readPids(cfgDir)).toEqual(before);
    // 소유 서버의 시작 시각을 못 읽으면 살아 있다고 본다
    expect(await cleanupOrphans(cfgDir, process.platform, async (pid) => (pid === owner.pid ? null : procStartTime(pid)))).toBe(0);
    expect(isAlive(orphan.pid!)).toBe(true);
    expect(readPids(cfgDir)).toEqual(before);
    // 같은 pid 지만 다른 프로세스(시작 시각 1분 다름) → 소유 서버 없음 → 고아 정리
    rewrite(cfgDir, (e) => ({ ...e, ownerStart: ownerStart! - 60000 }));
    expect(await cleanupOrphans(cfgDir)).toBe(1);
    expect(await gone(orphan.pid!)).toBe(true);
    expect(await gone(grand)).toBe(true);
    expect(isAlive(owner.pid!)).toBe(true);
    expect(readPids(cfgDir)).toEqual([]);
  } finally { kill(owner); kill(orphan); try { process.kill(grand, 'SIGKILL'); } catch { /* 무시 */ } }
});

it('addPid: 기본 소유자는 이 서버, ownerStart 는 이 서버의 시작 시각', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const p = sleeper();
  try {
    await addPid(cfgDir, p.pid!);
    const [e] = readPids(cfgDir);
    expect(e.ownerPid).toBe(process.pid);
    expect(e.ownerStart).toBe(await procStartTime(process.pid));
  } finally { kill(p); }
});

it('cleanupOrphans: 명령줄을 못 읽으면(null) 안 죽이고 항목도 남긴다, 다음에 읽히면 죽인다. 그사이 끝났으면 항목만 지운다', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const { child: orphan, grand } = await orphanClaude(dir);
  try {
    await addPid(cfgDir, orphan.pid!, { ownerPid: NO_OWNER });
    const before = readPids(cfgDir);
    expect(before[0].procStart, '고아의 시작 시각을 못 읽었다(PowerShell 실패)').not.toBeNull();
    const asked: number[] = [];
    expect(await cleanupOrphans(cfgDir, process.platform, async () => before[0].procStart, async (pid) => { asked.push(pid); return null; })).toBe(0);
    expect(asked).toEqual([orphan.pid]); // 명령줄 읽기까지 갔다(앞 조건에서 빠진 게 아님)
    expect(isAlive(orphan.pid!)).toBe(true);
    expect(readPids(cfgDir)).toEqual(before);
    // 대조군: 읽히면 죽이고 지운다
    expect(await cleanupOrphans(cfgDir)).toBe(1);
    expect(await gone(orphan.pid!)).toBe(true);
    expect(readPids(cfgDir)).toEqual([]);
  } finally { kill(orphan); try { process.kill(grand, 'SIGKILL'); } catch { /* 무시 */ } }
  // 명령줄을 읽는 사이 끝난 프로세스: 남길 이유가 없다
  const p = sleeper();
  try {
    await addPid(cfgDir, p.pid!, { ownerPid: NO_OWNER });
    rewrite(cfgDir, (e) => ({ ...e, procStart: 1 }));
    let dead = false;
    expect(await cleanupOrphans(cfgDir, process.platform, async () => 1, async () => { kill(p); dead = await gone(p.pid!); return null; })).toBe(0);
    expect(dead).toBe(true);
    expect(readPids(cfgDir)).toEqual([]);
  } finally { kill(p); }
});

// Windows taskkill 이 실패하는 경우 흉내: 종료 함수만 아무것도 안 하게 바꾼다
it('cleanupOrphans: 종료를 시켰는데 안 죽으면 항목을 남기고 0 을 돌려준다, 다음에 죽으면 지운다', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const { child: orphan, grand } = await orphanClaude(dir);
  try {
    await addPid(cfgDir, orphan.pid!, { ownerPid: NO_OWNER });
    const before = readPids(cfgDir);
    expect(before[0].procStart, '고아의 시작 시각을 못 읽었다(PowerShell 실패)').not.toBeNull();
    const tried: number[] = [];
    expect(await cleanupOrphans(cfgDir, process.platform, procStartTime, commandLine, async (pid) => { tried.push(pid); })).toBe(0);
    expect(tried).toEqual([orphan.pid]);
    expect(isAlive(orphan.pid!)).toBe(true);
    expect(readPids(cfgDir)).toEqual(before);
    expect(await cleanupOrphans(cfgDir)).toBe(1);
    expect(await gone(orphan.pid!)).toBe(true);
    expect(await gone(grand)).toBe(true);
    expect(readPids(cfgDir)).toEqual([]);
  } finally { kill(orphan); try { process.kill(grand, 'SIGKILL'); } catch { /* 무시 */ } }
});

it('commandLine: 살아 있는 프로세스는 인자까지, 없는 pid 는 null(빈 글자가 아니다)', async () => {
  const p = sleeper();
  try {
    expect(await commandLine(p.pid!)).toContain('setInterval');
    expect(await commandLine(NO_OWNER)).toBeNull();
  } finally { kill(p); }
});

// PowerShell 이 한 번 실패하는 경우: PATH 앞에 가짜 powershell.exe(sh 스크립트)를 둔다. Windows 는 sh 스크립트를 .exe 로 못 띄우니 다른 OS 에서만
it.skipIf(process.platform === 'win32')('Windows 읽기: PowerShell 이 한 번 실패해도 살아 있는 pid 는 다시 읽는다, 두 번 실패하면 null, 없는 pid 는 다시 읽지 않는다', async () => {
  const dir = root();
  const count = path.join(dir, '횟수');
  const calls = () => (fs.existsSync(count) ? fs.readFileSync(count, 'utf8').length : 0);
  const fake = (failures: number, out: string) => {
    fs.rmSync(count, { force: true });
    fs.writeFileSync(path.join(dir, 'powershell.exe'), `#!/bin/sh\nprintf x >> '${count}'\n[ "$(wc -c < '${count}')" -gt ${failures} ] || exit 1\necho '${out}'\n`, { mode: 0o755 });
  };
  const saved = process.env.PATH;
  const p = sleeper();
  process.env.PATH = `${dir}${path.delimiter}${saved}`;
  try {
    const at = Date.UTC(2026, 11, 30);
    const filetime = String((BigInt(at) + 11644473600000n) * 10000n);
    fake(1, filetime);
    expect(await procStartTime(p.pid!, 'win32')).toBe(at);
    expect(calls()).toBe(2);
    fake(2, filetime);
    expect(await procStartTime(p.pid!, 'win32')).toBeNull();
    expect(calls()).toBe(2);
    fake(1, 'claude.exe -p');
    expect(await commandLine(p.pid!, 'win32')).toBe('claude.exe -p');
    fake(2, 'claude.exe -p');
    expect(await commandLine(p.pid!, 'win32')).toBeNull();
    fake(1, filetime);
    expect(await procStartTime(NO_OWNER, 'win32')).toBeNull();
    expect(calls()).toBe(1);
  } finally { process.env.PATH = saved; kill(p); }
});

it('shutdownAll: 상한을 넘겨 죽였는데 살아 있으면 PID 파일에 남긴다, killAllNow 도 기록을 지우지 않는다', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const proj = path.join(dir, '프로젝트');
  fs.mkdirSync(proj);
  const fake = makeFakeStreamClaude(path.join(dir, '가짜'));
  const m = createChatManager({ cfgDir, env: fake.env({ hang: true }), closeWaitMs: 60000 });
  await m.start({ id: 'p', path: proj }, { text: '하나' });
  expect(await until(() => fake.hangPids().length === 1)).toBe(true);
  const [pid] = readPids(cfgDir).map((e) => e.pid);
  // 신호·taskkill 이 안 듣는 흉내: 살아 있는지 보는 것(신호 0)만 진짜로 두고 종료는 막는다
  const real = process.kill;
  const savedPath = process.env.PATH;
  process.kill = ((p: number, sig?: any) => (sig === 0 ? real.call(process, p, 0) : true)) as typeof process.kill;
  process.env.PATH = dir; // taskkill 이 없는 폴더
  try {
    m.killAllNow();
    expect(readPids(cfgDir).map((e) => e.pid)).toEqual([pid]);
    await m.shutdownAll(100);
    expect(isAlive(pid)).toBe(true);
    expect(readPids(cfgDir).map((e) => e.pid)).toEqual([pid]);
  } finally { process.kill = real; process.env.PATH = savedPath; }
  // 대조군: 종료가 들으면 프로세스도 기록도 없어진다
  await m.shutdownAll(100);
  for (const x of fake.hangPids().flat()) expect(await gone(x), `pid ${x}`).toBe(true);
  expect(await until(() => readPids(cfgDir).length === 0)).toBe(true);
});

// 정리하는 동안 다른 서버가 파일을 바꾼 흉내: 시작 시각 읽기 안에서 파일을 고친다
it('cleanupOrphans: 마지막 쓰기는 파일을 다시 읽어 이번에 지운 항목만 뺀다(그사이 다른 서버의 지움·더함·procStart 채움 유지)', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  const { child: orphan, grand } = await orphanClaude(dir);
  const owner = sleeper(); // 다른 서버(살아 있음)
  const other1 = sleeper();
  const other2 = sleeper();
  const dead = NO_OWNER;
  try {
    await addPid(cfgDir, orphan.pid!, { ownerPid: dead });
    await addPid(cfgDir, other1.pid!, { ownerPid: owner.pid! });
    await addPid(cfgDir, other2.pid!, { ownerPid: owner.pid! });
    rewrite(cfgDir, (e) => (e.pid === other2.pid ? { ...e, procStart: null } : e));
    const recorded = readPids(cfgDir).find((e) => e.pid === orphan.pid)!.procStart;
    expect(recorded, '고아의 시작 시각을 못 읽었다(PowerShell 실패)').not.toBeNull();
    const file = path.join(cfgDir, 'chat-pids.json');
    const added = { pid: 4242424, startedAt: 1, ownerPid: owner.pid!, ownerStart: null, procStart: 7 };
    let touched = false;
    const startTime = async (pid: number) => {
      if (!touched) {
        touched = true;
        // 다른 서버: other1 이 끝나 지우고, other2 의 procStart 를 채우고, 새 채팅을 더한다
        const cur = JSON.parse(fs.readFileSync(file, 'utf8')).filter((e: any) => e.pid !== other1.pid).map((e: any) => (e.pid === other2.pid ? { ...e, procStart: 123 } : e));
        fs.writeFileSync(file, JSON.stringify([...cur, added]));
      }
      return pid === orphan.pid ? recorded : procStartTime(pid);
    };
    expect(await cleanupOrphans(cfgDir, process.platform, startTime)).toBe(1);
    expect(touched).toBe(true);
    expect(await gone(orphan.pid!)).toBe(true);
    const after = readPids(cfgDir);
    expect(after.map((e) => e.pid)).toEqual([other2.pid!, added.pid].sort((a, b) => a - b));
    expect(after.find((e) => e.pid === other2.pid)!.procStart).toBe(123);
    expect(after.find((e) => e.pid === added.pid)).toEqual(added);
  } finally { for (const p of [owner, other1, other2, orphan]) kill(p); try { process.kill(grand, 'SIGKILL'); } catch { /* 무시 */ } }
});

// 고아 정리는 Plenum 채팅 claude 명령줄만 건드린다 — Claude 데스크톱 앱·터미널 claude 는 이름이 claude 여도 아니다
it('isPlenumChatCommandLine: 채팅 인자가 있는 claude 만, 데스크톱 앱·터미널 claude 는 아니다', () => {
  const chat = '-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --permission-mode default';
  // Windows: winget claude.exe, npm claude.cmd 를 감싼 cmd.exe
  expect(isPlenumChatCommandLine(`"C:\\Users\\홍길동\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe" ${chat}`)).toBe(true);
  // npm claude.cmd: 진짜 commandFor 가 만드는 cmd.exe 명령줄(인자마다 따옴표) 그대로 — 손으로 쓴 따옴표 없는 명령줄로는 Windows 에서만 깨지는 걸 못 잡았다(CI #17)
  const viaCmd = commandFor('C:\\Users\\홍길동\\AppData\\Roaming\\npm\\claude.cmd', chatArgs({ model: 'haiku', hookSettingsPath: 'C:\\Users\\홍길동\\AppData\\Roaming\\plenum\\hooks\\0a1b.json' }), 'win32'); // 훅 설정은 파일 경로라 .cmd 도 거부하지 않는다
  expect(viaCmd.args.join(' ')).toContain('"--include-hook-events" "--settings" "C:\\Users\\홍길동\\AppData\\Roaming\\plenum\\hooks\\0a1b.json"');
  expect(viaCmd.args.join(' ')).toContain('"--input-format" "stream-json"');
  expect(isPlenumChatCommandLine(`C:\\Windows\\system32\\cmd.exe ${viaCmd.args.join(' ')}`)).toBe(true);
  expect(isPlenumChatCommandLine(`/usr/local/bin/node /usr/local/bin/claude ${chat}`)).toBe(true);
  // Claude 데스크톱 앱 (Windows·macOS) — 인자가 섞여 있어도 아니다
  expect(isPlenumChatCommandLine('"C:\\Users\\홍길동\\AppData\\Local\\AnthropicClaude\\app-1.2.3\\claude.exe"')).toBe(false);
  expect(isPlenumChatCommandLine('"C:\\Users\\홍길동\\AppData\\Local\\AnthropicClaude\\app-1.2.3\\claude.exe" --type=renderer --lang=ko')).toBe(false);
  expect(isPlenumChatCommandLine(`"C:\\Users\\홍길동\\AppData\\Local\\AnthropicClaude\\app-1.2.3\\claude.exe" ${chat}`)).toBe(false);
  expect(isPlenumChatCommandLine('/Applications/Claude.app/Contents/MacOS/Claude')).toBe(false);
  // 사용자가 터미널에서 띄운 claude (대화형, 이어하기)
  expect(isPlenumChatCommandLine('claude.exe')).toBe(false);
  expect(isPlenumChatCommandLine('claude --resume 11111111-2222-4333-8444-555555555555')).toBe(false);
  expect(isPlenumChatCommandLine('claude -p "요약해줘"')).toBe(false);
  expect(isPlenumChatCommandLine('')).toBe(false);
  // 채팅이 실제로 넘기는 인자가 이 판정을 통과해야 고아가 정리된다 (인자를 바꾸면 여기서 깨진다)
  expect(isPlenumChatCommandLine(`claude ${chatArgs({ model: 'haiku', resume: '11111111-2222-4333-8444-555555555555' }).join(' ')}`)).toBe(true);
});

it('cleanupOrphans: 시작 시각·소유 서버 조건이 다 맞아도 채팅 claude 명령줄이 아니면(데스크톱 앱·터미널 claude) 안 죽인다', async () => {
  const dir = root();
  const cfgDir = path.join(dir, '설정');
  // 이름에 claude 가 들어간 실행 파일(데스크톱 앱 흉내)을 채팅 인자 없이 띄운다
  const appDir = path.join(dir, 'AnthropicClaude', 'app-1.2.3');
  fs.mkdirSync(appDir, { recursive: true });
  const script = path.join(appDir, 'claude.js');
  fs.writeFileSync(script, 'setInterval(() => {}, 1000)');
  const desktop = spawn(process.execPath, [script, '--type=renderer'], { stdio: 'ignore', detached: process.platform !== 'win32' });
  const dead = NO_OWNER;
  try {
    await addPid(cfgDir, desktop.pid!, { ownerPid: dead });
    expect(readPids(cfgDir)[0].procStart).not.toBeNull(); // 시작 시각은 맞는다 — 명령줄만 다르다
    expect(await cleanupOrphans(cfgDir)).toBe(0);
    await sleep(300);
    expect(isAlive(desktop.pid!)).toBe(true);
  } finally { kill(desktop); }
});

// ── 맡은 AI 가 배경에 띄운 명령 ──
// 진짜 claude 2.1.358 은 stdin 을 닫으면 자기만 끝나고 배경 명령은 남긴다(그 명령은 claude 와 다른 프로세스 그룹이다). codex 0.180.0 은 스스로 정리한다
async function withBackground(worker: boolean, exit = false) {
  const dir = root(), proj = path.join(dir, '프로젝트'), script = path.join(dir, '대본.jsonl');
  fs.mkdirSync(proj);
  writeScript(script, [{ dir: 'in', msg: { type: 'user' } }, { dir: 'out', msg: { type: 'result', subtype: 'success', is_error: false, result: '끝', permission_denials: [] } }, { dir: 'exit', code: 0 }]);
  const fake = makeFakeStreamClaude(path.join(dir, '가짜'));
  const m = createChatManager({ cfgDir: path.join(dir, '설정'), env: fake.env({ script, extra: { FAKE_STREAM_BG: '1' } }), closeWaitMs: 5000 });
  const { chatId } = (await m.start({ id: 'p', path: proj }, { text: '하나' }, worker ? { cwd: proj, worker: { runId: 'r-1', leaderChatId: 'x' }, permission: 'copy' } : undefined)).chat;
  expect(await until(() => fake.hangPids().length === 1 && m.get(chatId)!.state === 'idle')).toBe(true);
  const [self, own, same] = fake.hangPids()[0];
  if (exit) process.kill(self, 'SIGKILL');
  return { m, chatId, self, own, same, clean: () => { for (const p of [own, same]) { try { process.kill(p, 'SIGKILL'); } catch { /* 이미 없음 */ } } } };
}

it('맡긴 일의 claude 를 닫으면 배경에 띄운 명령도 끝난다. 창 닫기 3초 안에', async () => {
  const b = await withBackground(true);
  try {
    expect([b.own, b.same].map(isAlive)).toEqual([true, true]);
    await b.m.close(b.chatId);
    for (const p of [b.self, b.own, b.same]) expect(await gone(p), `pid ${p}`).toBe(true);
  } finally { b.clean(); }
  const c = await withBackground(true);
  try {
    const t0 = Date.now();
    await c.m.shutdownAll(3000);
    if (process.platform !== 'win32') expect(Date.now() - t0).toBeLessThan(3000);
    for (const p of [c.own, c.same]) expect(await gone(p), `pid ${p}`).toBe(true);
  } finally { c.clean(); }
}, 30000);

it('직접 하는 채팅은 0.5.0 과 같다: 닫아도 AI 가 띄워 둔 프로그램은 남는다', async () => {
  const b = await withBackground(false);
  try {
    await b.m.close(b.chatId);
    expect(await gone(b.self)).toBe(true);
    await sleep(300);
    expect(isAlive(b.own)).toBe(true);
  } finally { b.clean(); }
}, 30000);

it.skipIf(process.platform === 'win32')('맡긴 일의 claude 가 갑자기 꺼지면 같은 그룹에 남은 것을 끝낸다', async () => {
  const b = await withBackground(true, true);
  try { expect(await gone(b.same)).toBe(true); } finally { b.clean(); }
});

it('descendants: 자손과 자손의 그룹만. Windows 는 죽은 부모의 번호를 물려받은 남의 것을 자손으로 보지 않는다', () => {
  const p = (pid: number, ppid: number, pgid: number | null, start = '5'): Proc => ({ pid, ppid, pgid, start });
  const ids = (l: Proc[]) => l.map((x) => x.pid).sort((a, b) => a - b);
  // 10 = claude, 11 = 셸(자기 그룹), 12 = 그 안의 명령, 13 = 부모를 잃었지만 그 그룹, 14 = 부모를 잃었지만 claude 의 그룹
  expect(ids(descendants([p(1, 0, 1), p(10, 1, 10), p(11, 10, 11), p(12, 11, 11), p(13, 1, 11), p(14, 1, 10), p(20, 1, 20)], 10))).toEqual([11, 12, 13, 14]);
  expect(ids(descendants([p(10, 1, null, '100'), p(11, 10, null, '101'), p(12, 10, null, '99'), p(13, 12, null, '100')], 10))).toEqual([11]);
  // claude 가 목록에 없다(막 끝났거나 목록을 읽은 뒤에 떴다): 그 번호를 전에 쓰던 남의 자식일 수 있다
  expect(descendants([p(7777, 10, null, '50'), p(7778, 7777, null, '60')], 10)).toEqual([]);
  expect([descendants([], 10), descendants([p(10, 10, 10)], 10)]).toEqual([[], []]);
});

it('endLeftovers: 적어 둔 것과 시작 시각이 같을 때만 끝낸다(번호를 물려받은 남의 것은 둔다). 없으면 아무것도 안 한다', async () => {
  const a = sleeper(), b = sleeper();
  try {
    const now = (await listProcs())!, mine = now.find((p) => p.pid === a.pid)!, other = now.find((p) => p.pid === b.pid)!;
    expect([mine.ppid, other.ppid]).toEqual([process.pid, process.pid]);
    await endLeftovers([mine, { ...other, start: '다른 때' }]);
    expect(await gone(a.pid!)).toBe(true);
    expect(isAlive(b.pid!)).toBe(true);
    const list = vi.fn(async () => null);
    await endLeftovers([], process.platform, list);
    await endLeftovers([{ ...mine, pid: 999999 }], process.platform, list);
    expect(list).not.toHaveBeenCalled();
    await endLeftovers([other], process.platform, list);   // 못 읽었다 → 안 건드린다
    expect(isAlive(b.pid!)).toBe(true);
  } finally { kill(a); kill(b); }
}, 30000);

// ── 디버거 ──
it.skipIf(process.platform === 'win32')('서버에 SIGUSR1 을 보내도 디버거가 안 열리고 계속 돈다', async () => {
  const env = { ...process.env, NODE_OPTIONS: '--inspect-port=0', PLENUM_CONFIG_DIR: path.join(root(), '설정'), PLENUM_PORT: '0' };
  const launch = (args: string[]) => {
    const child = spawn(process.execPath, args, { cwd: APP, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
    return { child, out: () => out };
  };
  const plain = launch(['-e', 'console.log("뜸"); setInterval(() => {}, 1000)']), server = launch(['--import', 'tsx', 'server/main.ts']);
  try {
    expect(await until(() => plain.out().includes('뜸') && !!addressIn(server.out()), 30000), server.out()).toBe(true);
    for (const p of [plain, server]) p.child.kill('SIGUSR1');
    expect(await until(() => /Debugger listening/.test(plain.out()))).toBe(true);     // 보통 프로그램은 열린다(대조)
    await sleep(500);
    expect(server.out()).not.toMatch(/Debugger/);
    const at = addressIn(server.out())!;
    expect((await fetch(`${at.base}/api/projects`, { headers: { ...await enter(at.url), 'X-Plenum': '1' } })).status).toBe(200);
  } finally { kill(plain.child); server.child.kill('SIGTERM'); await until(() => server.child.exitCode !== null || server.child.signalCode !== null); }
}, 60000);

// ── 설정 파일 바꿔치기 ──
it('saveJson: Windows 에서 파일이 잠깐 잠기면 다시 해 보고, 계속 잠겼으면 0.5초 안에 던진다. 원래 파일은 그대로다', () => {
  const file = path.join(root(), '설정', 'runs.json'), real = fs.renameSync;
  saveJson(file, { n: 1 });
  let left = 0, code = 'EPERM', tries = 0;
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => { tries++; if (left-- > 0) throw Object.assign(new Error(code), { code }); real(a, b); });
  const go = (n: number, fails: number, why: string, platform: NodeJS.Platform = 'win32') => { left = fails; code = why; tries = 0; const t0 = Date.now(); let err = null; try { saveJson(file, { n }, platform); } catch (e: any) { err = e.code; } return { err, tries, ms: Date.now() - t0, n: JSON.parse(fs.readFileSync(file, 'utf8')).n }; };
  try {
    for (const [i, why] of ['EPERM', 'EBUSY', 'EACCES'].entries()) expect(go(i + 2, 2, why)).toMatchObject({ err: null, tries: 3, n: i + 2 });
    const stuck = go(9, Infinity, 'EPERM');
    expect(stuck).toMatchObject({ err: 'EPERM', n: 4 });
    expect(stuck.tries).toBeGreaterThan(3);
    expect(stuck.ms).toBeLessThan(700);
    expect(go(9, 1, 'ENOSPC')).toMatchObject({ err: 'ENOSPC', tries: 1, n: 4 });
    expect(go(9, 1, 'EPERM', 'linux')).toMatchObject({ err: 'EPERM', tries: 1, n: 4 });   // 다른 OS 에서는 잠김이 아니라 권한이다
    expect(go(10, 0, '')).toMatchObject({ err: null, tries: 1, n: 10 });
  } finally { spy.mockRestore(); }
});

// ── 지운 맡긴 일 ──
it('dropRun: 붙어 있는 화면에 알리고 버퍼에서는 뺀다. 나중에 붙는 화면에는 안 나온다', async () => {
  const dir = root(), proj = path.join(dir, '프로젝트');
  fs.mkdirSync(proj);
  const m = createChatManager({ cfgDir: path.join(dir, '설정'), env: makeFakeStreamClaude(path.join(dir, '가짜')).env({ hang: true }), closeWaitMs: 500 });
  const { chatId } = (await m.start({ id: 'p', path: proj }, { text: '하나' })).chat;
  try {
    const run = (id: string): any => ({ id, state: 'done' });
    m.emitRun(chatId, run('r-1')); m.emitRun(chatId, run('r-2'));
    const seen: any[] = [];
    m.subscribe(chatId, m.get(chatId)!.lastSeq, (e) => seen.push(e));
    m.dropRun(chatId, 'r-1');
    expect(seen).toMatchObject([{ type: 'run-gone', runId: 'r-1', seq: m.get(chatId)!.lastSeq }]);
    const late: any[] = [];
    m.subscribe(chatId, 0, (e) => { if (e.type === 'run' || e.type === 'run-gone') late.push(e); });
    expect(late.map((e) => e.run?.id)).toEqual(['r-2']);
    expect(() => m.dropRun('없는 채팅', 'r-1')).toThrow();
  } finally { await m.shutdownAll(); }
});
