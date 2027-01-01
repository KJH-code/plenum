// 설치·로그인 단추(server/setup.ts). 진짜 설치 스크립트는 받지 않는다: 가짜 명령(node)으로 돌리고, 명령의 모양은 따로 본다.
// Windows 분기는 platform·isFile 을 넣어 어디서나 보고, 맨 아래 묶음은 진짜 Windows 에서만 돈다(CI).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SetupInfo } from '../server/chatTypes.ts';
import { createAppKey } from '../server/key.ts';
import { launch, type Command } from '../server/open.ts';
import { isAlive, killTree, waitGone } from '../server/proc.ts';
import { appendPath, createSetup, failMessage, failReason, frontPath, installCommand, readableTail, registryPath, toolDir, wholeErrors, type SetupOptions } from '../server/setup.ts';
import { openPowerShell, powershellExe, terminalCommand, typedCommand } from '../server/terminal.ts';
import { inProcess, tmpDir } from './helpers.ts';

const WIN = process.platform === 'win32';
const X = { 'X-Plenum': '1' };
const HOME = 'C:\\Users\\홍길동';
const CLAUDE_EXE = `${HOME}\\.local\\bin\\claude.exe`;
const CODEX_DIR = `${HOME}\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin`;
const CODEX_EXE = `${CODEX_DIR}\\codex.exe`;
const NPM = `${HOME}\\AppData\\Roaming\\npm`;
const baseEnv = (PATH = 'C:\\Windows\\System32'): NodeJS.ProcessEnv => ({ PATH, USERPROFILE: HOME, LOCALAPPDATA: `${HOME}\\AppData\\Local`, SystemRoot: 'C:\\Windows', PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules' });
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });

// disk: 있는 척할 파일. script: 가짜 설치가 할 일(node 코드)
function make(o: { script?: string; disk?: string[]; env?: NodeJS.ProcessEnv; opts?: Partial<SetupOptions> } = {}) {
  const dir = tmpDir('홍길동 설치-');
  const disk = new Set((o.disk ?? []).map((f) => f.toLowerCase()));
  const env = o.env ?? baseEnv();
  const opened: Command[] = [];
  const options: SetupOptions = {
    cfgDir: dir, env, platform: 'win32', addPath: true, registry: async () => [],
    isFile: (f) => disk.has(f.toLowerCase()) || /codex-acp[\\/]index\.js$/.test(f),
    launcher: async (c) => { opened.push(c); return { ok: true }; },
    command: () => ({ cmd: process.execPath, args: ['-e', o.script ?? ''], env: { ...process.env } }),
    versionOf: () => ({ cmd: process.execPath, args: ['-e', "console.log('99.0.0')"] }),
    ...o.opts,
  };
  const setup = createSetup(options);
  closers.push(() => setup.shutdown());
  const done = async () => { for (const end = Date.now() + 20000; setup.busy();) { if (Date.now() > end) throw new Error('안 끝난다'); await new Promise((r) => setTimeout(r, 20)); } return setup.info().job!; };
  return { dir, disk, env, opened, options, setup, done };
}
const until = async (f: () => boolean, ms = 15000) => { for (const end = Date.now() + ms; !f();) { if (Date.now() > end) throw new Error('시간 초과'); await new Promise((r) => setTimeout(r, 30)); } };
// 손자까지 띄우고 둘의 pid 를 적은 뒤 안 끝나는 설치
const HANG = (file: string) => `const k = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(file)}, process.pid + ' ' + k.pid); console.log('받는 중'); setInterval(() => {}, 1000)`;
function hanging(opts: Partial<SetupOptions> = {}) {
  const file = path.join(tmpDir('홍길동 멈춤-'), 'pids');
  const m = make({ script: HANG(file), opts });
  const pids = async () => { await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(' ')); return fs.readFileSync(file, 'utf8').split(' ').map(Number); };
  return { ...m, pids };
}

describe('PATH', () => {
  it('없는 것만 뒤에. 대소문자·따옴표·끝의 \\ 가 달라도 같은 폴더다', () => {
    const env = { PATH: 'C:\\A;"C:\\한글 폴더\\";;C:\\b\\' };
    appendPath(env, ['c:\\a\\', 'C:\\한글 폴더', 'C:\\B', '', 'D:\\새 폴더', 'd:\\새 폴더\\']);
    expect(env.PATH).toBe('C:\\A;"C:\\한글 폴더\\";C:\\b\\;D:\\새 폴더');
    const same = { PATH: 'C:\\A;;C:\\B' };
    appendPath(same, ['c:\\b']);
    expect(same.PATH).toBe('C:\\A;;C:\\B');   // 더할 것이 없으면 안 건드린다
  });
  it('Path 키는 그 키를 고치고, 둘 다 있으면 둘 다, 없거나 비면 만든다', () => {
    const one: NodeJS.ProcessEnv = { Path: 'C:\\A' };
    appendPath(one, ['C:\\B']);
    expect(one).toEqual({ Path: 'C:\\A;C:\\B' });
    const two: NodeJS.ProcessEnv = { PATH: 'C:\\A', Path: 'C:\\옛것' };
    appendPath(two, ['C:\\B']);
    expect(two).toEqual({ PATH: 'C:\\A;C:\\B', Path: 'C:\\A;C:\\B' });
    for (const none of [{}, { PATH: '' }] as NodeJS.ProcessEnv[]) { appendPath(none, ['C:\\B']); expect(none).toEqual({ PATH: 'C:\\B' }); }
  });
  it('맨 앞으로 옮긴다: 있던 것은 빼고 한 번만', () => {
    const env = { PATH: 'C:\\npm;C:\\X\\;C:\\b;c:\\x' };
    frontPath(env, 'C:\\X');
    expect(env.PATH).toBe('C:\\X;C:\\npm;C:\\b');
  });
  it('켤 때 두 폴더를 뒤에 붙인다(아직 없어도). 다른 OS·따로 만든 env 는 그대로', () => {
    expect(make().env.PATH).toBe(`C:\\Windows\\System32;${HOME}\\.local\\bin;${CODEX_DIR}`);
    expect(make({ opts: { platform: 'linux' } }).env.PATH).toBe('C:\\Windows\\System32');
    expect(make({ opts: { addPath: undefined } }).env.PATH).toBe('C:\\Windows\\System32');
    expect(make({ env: { PATH: 'C:\\A' } }).env.PATH).toBe('C:\\A');   // USERPROFILE 이 없으면 지어내지 않는다
    expect(toolDir({ ...baseEnv(), CODEX_INSTALL_DIR: 'D:\\코덱스' }, 'codex')).toBe('D:\\코덱스');
  });
  it('다시 확인할 때 레지스트리의 PATH 를 더한다. 겹쳐 부르면 한 번만 읽고, 못 읽으면 조용히', async () => {
    let n = 0;
    const m = make({ opts: { registry: async () => { n++; return ['C:\\windows\\system32\\', 'D:\\한글 도구']; } } });
    await Promise.all([m.setup.refreshPath(), m.setup.refreshPath()]);
    expect([n, m.env.PATH!.split(';').at(-1)]).toEqual([1, 'D:\\한글 도구']);
    const bad = make({ opts: { registry: async () => { throw new Error('PowerShell 없음'); } } });
    const before = bad.env.PATH;
    await bad.setup.refreshPath();
    expect(bad.env.PATH).toBe(before);
  });
  // 가짜 powershell.exe(sh 스크립트). Windows 는 아래 진짜로 본다
  it.skipIf(WIN)('레지스트리 읽기: base64 로 받아 한글이 안 깨지고, PSModulePath 를 넘기지 않는다. 실패·빈 답은 빈 목록', async () => {
    const dir = tmpDir('홍길동 레지-');
    const env = { ...baseEnv(), PATH: `${dir}:/usr/bin:/bin` };
    const put = (body: string) => fs.writeFileSync(path.join(dir, powershellExe(env)), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const value = `C:\\Windows;;${HOME}\\도구; D:\\끝 `;
    put(`[ -z "$PSModulePath" ] && [ "$1" = -NoProfile ] && echo ${Buffer.from(value).toString('base64')}`);
    expect(await registryPath(env)).toEqual(['C:\\Windows', `${HOME}\\도구`, 'D:\\끝']);
    put('echo');
    expect(await registryPath(env)).toEqual([]);
    put('echo QQ==; exit 1');
    expect(await registryPath(env)).toEqual([]);
    expect(await registryPath({ ...env, SystemRoot: 'D:\\없음' })).toEqual([]);
  });
});

describe('설치', () => {
  it('명령 모양: 공식 명령 그대로, 시스템의 PowerShell, PSModulePath 없음', () => {
    const env: NodeJS.ProcessEnv = { ...baseEnv(), psmodulepath: 'x' };
    const claude = installCommand('claude', env), codex = installCommand('codex', env);
    expect([claude.cmd, claude.args]).toEqual(['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', wholeErrors('irm https://claude.ai/install.ps1 | iex')]]);
    expect(codex.args).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'ByPass', '-Command', wholeErrors('irm https://chatgpt.com/codex/install.ps1 | iex')]);
    for (const c of [claude, codex]) expect(Object.keys(c.env).filter((k) => /psmodulepath/i.test(k))).toEqual([]);
    expect([claude.env.CODEX_NON_INTERACTIVE, codex.env.CODEX_NON_INTERACTIVE, env.PSModulePath !== undefined]).toEqual([undefined, '1', true]);
  });

  it('설치 스크립트가 부르는 tar 는 Windows 의 것이다: System32 가 맨 앞. 우리 PATH 는 그대로', () => {
    const PATH = 'C:\\Git\\usr\\bin;C:\\Windows\\System32;D:\\도구', env = baseEnv(PATH);
    for (const ai of ['claude', 'codex'] as const) expect(installCommand(ai, env).env.PATH).toBe('C:\\Windows\\System32;C:\\Git\\usr\\bin;D:\\도구');
    expect(env.PATH).toBe(PATH);
  });

  it('성공: PATH 를 새로 읽고 진짜로 찾아진 뒤에만. 그 폴더가 맨 앞으로 온다', async () => {
    let read = 0;
    const m = make({ script: "console.log('Installation complete!')", env: baseEnv(`${NPM};C:\\Windows\\System32`), disk: [CODEX_EXE, `${NPM}\\codex.cmd`], opts: { registry: async () => { read++; return []; } } });
    const first = await m.setup.install('codex');
    expect(first).toMatchObject({ canRun: true, git: false, job: { tool: 'codex', state: 'running', message: null } });
    expect(first.job!.manual).toBe('powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"');
    expect(m.setup.busy()).toBe(true);
    expect(await m.done()).toMatchObject({ state: 'ok', message: null, output: 'Installation complete!' });
    expect([read, m.env.PATH!.split(';')[0]]).toEqual([1, CODEX_DIR]);
  });

  it('성공이라는데 못 찾으면 실패. 끝난 뒤에는 다시 할 수 있다', async () => {
    const m = make({ script: "console.log('done')" });
    await m.setup.install('claude');
    expect(await m.done()).toMatchObject({ state: 'failed', message: expect.stringContaining('프로그램을 찾지 못했다'), output: 'done' });
    m.disk.add(CLAUDE_EXE.toLowerCase());
    await m.setup.install('claude');
    expect(await m.done()).toMatchObject({ state: 'ok', message: null });
  });

  it('실패: 이유와 출력의 끝 4000자, 직접 해 볼 명령. 이미 깔려 있어도 실패는 실패다', async () => {
    const m = make({ disk: [CLAUDE_EXE], script: "process.stdout.write('가'.repeat(9000) + '\\n'); console.error('\\x1b[31m못 받았다\\x1b[0m'); process.exitCode = 7" });
    await m.setup.install('claude');
    const j = await m.done();
    expect(j).toMatchObject({ state: 'failed', message: expect.stringContaining('종료 코드 7'), manual: 'irm https://claude.ai/install.ps1 | iex' });
    expect(j.output.length).toBeLessThanOrEqual(4000);
    expect(j.output).toMatch(/못 받았다$/);
    expect(j.output).not.toContain('\ufffd');
  });

  it('켜지지도 않으면 실패, 출력이 없어도 된다', async () => {
    const m = make({ opts: { command: () => ({ cmd: path.join(tmpDir(), '없는 프로그램'), args: [], env: {} }) } });
    await m.setup.install('claude');
    expect(await m.done()).toMatchObject({ state: 'failed', message: expect.stringContaining('켜지 못했다'), output: '' });
  });

  it('시간 초과: 트리째 끝내고 실패', async () => {
    const m = hanging({ timeoutMs: 1500 });
    await m.setup.install('claude');
    const pids = await m.pids();
    expect(await m.done()).toMatchObject({ state: 'failed', message: expect.stringContaining('안 끝나서 멈췄다') });
    for (const p of pids) expect(await waitGone(p)).toBe(true);
  });

  it('도는 동안: 출력이 보이고, 겹쳐 누르면 409. 취소하면 트리째 끝나고, 또 취소해도 된다', async () => {
    const m = hanging();
    await m.setup.cancel();
    expect(m.setup.info().job).toBeNull();
    await m.setup.install('claude');
    const pids = await m.pids();
    await until(() => m.setup.info().job!.output === '받는 중');
    for (const t of ['claude', 'codex', 'git'] as const) await expect(m.setup.install(t)).rejects.toMatchObject({ status: 409 });
    await m.setup.cancel();
    for (const p of pids) expect(await waitGone(p)).toBe(true);
    expect([m.setup.busy(), m.setup.info().job]).toMatchObject([false, { state: 'cancelled', message: '설치를 취소했다' }]);
    await m.setup.cancel();
    expect(m.setup.info().job!.state).toBe('cancelled');
  });

  it('서버를 끄면 트리째 끝나고(기다리는 쪽·바로 끄는 쪽) 새로 시작하지 않는다', async () => {
    for (const how of ['shutdown', 'killNow'] as const) {
      const m = hanging();
      await m.setup.install('codex');
      const pids = await m.pids();
      await m.setup[how]();
      for (const p of pids) expect(await waitGone(p), how).toBe(true);
      expect(await m.done()).toMatchObject({ state: 'cancelled', message: 'Plenum 을 꺼서 설치를 멈췄다' });
      await expect(m.setup.install('codex')).rejects.toMatchObject({ status: 409 });
    }
  });

  it('출력 읽기: 한 줄씩 UTF-8·CP949, 색·진행 표시(\\r)를 뺀다. 앞이 잘린 첫 줄은 버린다', () => {
    const cp949 = Buffer.from([0xbc, 0xb3, 0xc4, 0xa1]); // 설치
    expect(readableTail(Buffer.concat([cp949, Buffer.from(' 1\r\n10%\r50%\r\x1b[32m끝\x1b[0m ✅\r\n#< CLIXML\r\n<Objs Version="1.1">x</Objs>\n')]))).toBe('설치 1\n끝 ✅');
    expect(readableTail(Buffer.alloc(0))).toBe('');
    expect(readableTail(Buffer.concat([Buffer.from('한').subarray(1), Buffer.alloc(16 * 1024, 'x'), Buffer.from('\n마지막')]))).toBe('마지막');
  });

  it('git: winget 이 있으면 보이는 창에 공식 명령, 없으면 받는 곳. 작업은 안 생긴다', async () => {
    const winget = `${HOME}\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe`;
    const m = make({ env: baseEnv(path.win32.dirname(winget)), disk: [winget] });
    expect(await m.setup.install('git')).toEqual({ canRun: true, git: false, job: null });
    expect(m.opened[0].args[3]).toContain('-NoExit -Command "winget install --id Git.Git -e --source winget; Write-Host');
    await expect(make().setup.install('git')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('https://git-scm.com/downloads/win') });
    expect(make({ env: baseEnv('C:\\Git\\cmd'), disk: ['C:\\Git\\cmd\\git.exe'] }).setup.info().git).toBe(true);
    const closed = make({ env: baseEnv(path.win32.dirname(winget)), disk: [winget], opts: { launcher: async () => ({ ok: false, message: 'ENOENT' }) } });
    await expect(closed.setup.install('git')).rejects.toMatchObject({ status: 500 });
  });
});

const RUN = (code: string) => () => ({ cmd: process.execPath, args: ['-e', code] });
describe('깔고 나서 켜 본다', () => {
  const install = async (opts: Partial<SetupOptions>, ai: 'claude' | 'codex' = 'codex') => { const m = make({ disk: [CODEX_EXE, CLAUDE_EXE], opts }); await m.setup.install(ai); return await m.done(); };
  it('찾은 그 프로그램을 켠다. 켜지면 성공(버전을 못 읽어도, 최소 버전과 같아도)', async () => {
    let asked: unknown;
    expect(await install({ versionOf: (p) => { asked = [p.file, p.min]; return RUN("console.log('codex-cli 0.166.0')")(); } })).toMatchObject({ state: 'ok', message: null });
    expect(asked).toEqual([CODEX_EXE, '0.166.0']);
    expect((await install({ versionOf: RUN('') })).state).toBe('ok');
  });
  it('0이 아니게 끝나거나 실행이 안 되면 실패. 백신이라고 단정하지 않는다', async () => {
    expect(await install({ versionOf: RUN('process.exit(132)') }, 'claude')).toMatchObject({ state: 'failed', message: '깔렸는데 켜지지 않는다(종료 코드 132). 백신이 막았을 수 있다' });
    expect(await install({ versionOf: () => ({ cmd: path.join(tmpDir(), '없음'), args: [] }) })).toMatchObject({ state: 'failed', message: expect.stringMatching(/^깔렸는데 켜지지 않는다\(.*실행 실패/) });
    expect(await install({ versionOf: () => { throw new Error('경로에 %'); } })).toMatchObject({ state: 'failed', message: expect.stringContaining('(경로에 %)') });
  });
  it('CODEX_PATH 가 옛 것을 가리키면 실패하고 그 경로를 말한다', async () => {
    const old = 'D:\\옛 도구\\codex.exe';
    const m = make({ env: { ...baseEnv(), CODEX_PATH: old }, disk: [old, CODEX_EXE], opts: { versionOf: RUN("console.log('codex-cli 0.165.9')") } });
    await m.setup.install('codex');
    const j = await m.done();
    expect([j.state, j.stuck, j.message]).toEqual(['failed', 'other-copy', `새로 깔았지만 Plenum 은 다른 Codex(0.165.9)를 쓴다: ${old}. 그것을 0.166.0 이상으로 올리거나 지우고 다시 확인한다`]);
  });
  it('옛 단독 설치본 때문에 멈췄으면 다시 하기로는 안 풀린다고 표시한다', async () => {
    for (const [ai, stuck] of [['codex', 'by-hand'], ['claude', undefined]] as const) {
      const m = make({ script: "console.error('Cannot replace older standalone install without confirmation: C:\\\\x\\nAt line:514 char:9'); process.exit(1)" });
      await m.setup.install(ai);
      const j = await m.done();
      expect([j.state, j.stuck]).toEqual(['failed', stuck]);
    }
  });
  it('답이 늦으면 실패로 치지 않는다. 취소·끄기에 같이 끝난다', async () => {
    for (const how of ['시간', 'cancel', 'shutdown', 'killNow'] as const) {
      const file = path.join(tmpDir('홍길동 켜기-'), 'pids');
      const m = make({ disk: [CODEX_EXE], opts: { versionOf: RUN(HANG(file)), checkMs: how === '시간' ? 1500 : 600_000 } });   // 시간이 다 돼서 끝난 것을 취소로 끝났다고 보지 않게
      await m.setup.install('codex');
      await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(' '));
      expect(m.setup.info().job!.state).toBe('running');
      if (how !== '시간') await m.setup[how]();
      expect(await m.done(), how).toMatchObject({ state: 'ok', message: null });
      for (const p of fs.readFileSync(file, 'utf8').split(' ').map(Number)) expect(await waitGone(p), how).toBe(true);
    }
  });
});

describe('설치 실패의 이유', () => {
  const ps = (text: string, at = '위치 줄:1 문자:1') => `==> 받는 중\n${text}\n${at}\n+ irm https://claude.ai/install.ps1 | iex\n+ ~~~~~~~\n    + CategoryInfo          : InvalidOperation\n    + FullyQualifiedErrorId : WebCmdletWebResponseException`;
  it.each([
    ["irm : 원격 이름을 확인할 수 없습니다.: 'claude.ai'"], ['irm : 기본 연결이 닫혔습니다. 보내기에서 예기치 않은 오류가 발생했습니다.'], ['irm : 작업 시간을 초과했습니다.'], ['irm : 요청이 중단되었습니다. SSL/TLS 보안 채널을 만들 수 없습니다.'], ['irm : 원격 서버에서 (407) 프록시 인증 필요 오류를 반환했습니다.'], ['irm : 원격 서버에 연결할 수 없습니다.'],
    ["irm : The remote name could not be resolved: 'claude.ai'"], ['irm : The underlying connection was closed: An unexpected error occurred on a send.'], ['irm : The operation has timed out.'], ['irm : Unable to connect to the remote server'], ['iex : Failed to get manifest: The request was aborted: Could not create SSL/TLS secure channel.'],
  ])('연결 문제: %s', (line) => {
    for (const at of ['위치 줄:1 문자:1', 'At line:1 char:1']) expect(failMessage('claude', 1, ps(line, at))).toBe('설치가 끝까지 되지 않았다(종료 코드 1). 인터넷이 되는지 보고 다시 한다');
  });
  it('claude 설치 프로그램이 앞에 적은 연결 오류도 본다. PowerShell 의 원문 줄에는 속지 않는다', () => {
    expect(failMessage('claude', 1, `Setting up Claude Code...\nconnect ETIMEDOUT 1.2.3.4:443\n${ps('iex : Installation failed (exit code 1)')}`)).toContain('인터넷');
    expect(failMessage('claude', 1, `${ps('iex : Installation failed (exit code 1)')}\n+ irm -Proxy x`)).toBe('설치가 끝까지 되지 않았다(종료 코드 1): Installation failed (exit code 1). 다시 해 보고, 또 안 되면 아래 "직접 해 보기"를 쓴다');
  });
  it('옛 단독 설치본: 무엇을 물어서 멈췄고 무엇이라고 답하는지. Claude 에는 없는 말', () => {
    const text = ps(`Cannot replace older standalone install without confirmation: ${CODEX_DIR}`, '위치 줄:514 문자:9');
    const m = failMessage('codex', 1, text);
    for (const x of ['예전에 깐 Codex', '물어봐야 해서 멈췄다', '직접 해 보기', 'y 를 적고']) expect(m).toContain(x);
    expect(m).not.toContain('인터넷');
    expect(failMessage('claude', 1, text)).not.toContain('예전에 깐');
  });
  it('그 밖: 뽑은 이유. 못 뽑으면 지어내지 않는다', () => {
    expect(failMessage('codex', 1, ps('Downloaded Codex archive checksum did not match expected digest.', 'At line:233 char:9'))).toBe('설치가 끝까지 되지 않았다(종료 코드 1): Downloaded Codex archive checksum did not match expected digest. 다시 해 보고, 또 안 되면 아래 "직접 해 보기"를 쓴다');
    for (const text of ['', '디스크에 자리가 없다']) expect(failMessage('codex', null, text)).toBe('설치가 끝까지 되지 않았다(종료 코드 모름). 다시 해 보고, 또 안 되면 아래 "직접 해 보기"를 쓴다');
  });
  it('이유 뽑기: 마지막 오류의 글만, 너무 길면 자른다', () => {
    expect(failReason('irm https://claude.ai/install.ps1 | iex : 첫째\nAt line:1 char:1\n+ x\n\nirm https://claude.ai/install.ps1 | iex : Checksum verification failed\nAt line:9 char:5\n+ y')).toBe('Checksum verification failed');
    const warned = `WARNING: https://releases.openai.com/codex/${'x'.repeat(60)}; retrying from GitHub Releases.`;   // 바로 앞의 긴 줄은 이유가 아니다
    expect(failReason(`${warned}\nInvoke-WebRequest : 원격 서버에서 (404) 찾을 수 없음 오류를 반환했습니다.\n위치 줄:1 문자:1`)).toBe('원격 서버에서 (404) 찾을 수 없음 오류를 반환했습니다');
    expect(failReason(`${'x'.repeat(300)}\nAt C:\\a b\\i.ps1:3 char:1`)).toBe(`${'x'.repeat(200)}…`);
    for (const none of ['', 'At line:1 char:1', '\nAt line:1 char:1', '그냥 글']) expect(failReason(none)).toBeNull();
  });
});

describe('로그인', () => {
  const line = (c: Command) => c.args[3];
  it('찾은 전체 경로로 공식 명령을 보이는 창에 연다. 끝나면 할 말이 남는다', async () => {
    const m = make({ disk: [CLAUDE_EXE, CODEX_EXE] });
    await m.setup.login('claude');
    await m.setup.login('codex');
    const [claude, codex] = m.opened;
    expect(claude).toMatchObject({ cmd: 'cmd.exe', verbatim: true, args: ['/d', '/s', '/c', expect.any(String)] });
    expect(line(claude)).toBe(`"start "" /D "${HOME}" "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NoExit -Command "& '${CLAUDE_EXE}' auth login; Write-Host ''; Write-Host '로그인이 끝났으면 이 창을 닫고 Plenum 으로 돌아간다'""`);
    expect(line(codex)).toContain(`"& '${CODEX_EXE}' login; Write-Host`);
    for (const c of m.opened) expect(c.env!.PSModulePath).toBeUndefined();
  });

  it('Codex 는 채팅이 쓰는 그 프로그램: CODEX_PATH 가 먼저, npm 의 codex.cmd 는 그 안의 codex.exe, 사용자 설정의 환경 변수도 같이', async () => {
    const arch = process.arch === 'arm64' ? ['codex-win32-arm64', 'aarch64-pc-windows-msvc'] : ['codex-win32-x64', 'x86_64-pc-windows-msvc'];
    const inner = `${NPM}\\node_modules\\@openai\\codex\\node_modules\\@openai\\${arch[0]}\\vendor\\${arch[1]}\\bin\\codex.exe`;
    const npm = make({ env: baseEnv(NPM), disk: [`${NPM}\\codex.cmd`, inner] });
    fs.mkdirSync(path.join(npm.dir, 'providers'));
    fs.writeFileSync(path.join(npm.dir, 'providers', 'codex.json'), JSON.stringify({ schema: 1, id: 'codex', command: { env: { CODEX_HOME: 'D:\\내 코덱스' } } }));
    await npm.setup.login('codex');
    expect(line(npm.opened[0])).toContain(`& '${inner}' login`);
    expect(npm.opened[0].env!.CODEX_HOME).toBe('D:\\내 코덱스');
    const mine = 'D:\\도구\\codex.exe';
    const picked = make({ env: { ...baseEnv(NPM), CODEX_PATH: mine }, disk: [mine, `${NPM}\\codex.cmd`, inner] });
    await picked.setup.login('codex');
    expect(line(picked.opened[0])).toContain(`& '${mine}' login`);
  });

  it("경로의 ' 는 두 번(둥근 따옴표도), % 와 큰따옴표·줄바꿈은 거부", async () => {
    expect(typedCommand("C:\\O'Neil ‘한글’\\a.exe", ['--resume', 'a b'])).toBe("& 'C:\\O''Neil ‘‘한글’’\\a.exe' --resume 'a b'");
    for (const bad of ['C:\\100%\\a.exe', 'C:\\a"b', 'C:\\a\nb']) expect(() => openPowerShell(typedCommand(bad, ['login']), '끝', baseEnv())).toThrow(/cmd가 해석하는 문자/);
    const dir = 'C:\\100%';
    const m = make({ env: baseEnv(dir), disk: [`${dir}\\claude.exe`] });
    await expect(m.setup.login('claude')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('cmd가 해석하는 문자') });
    expect(m.opened).toEqual([]);
    expect(openPowerShell('x', '끝', { ...baseEnv(), USERPROFILE: 'C:\\50%' }).args[3]).not.toContain('/D');
  });

  it('안 깔렸으면 400', async () => {
    const m = make();
    for (const ai of ['claude', 'codex'] as const) await expect(m.setup.login(ai)).rejects.toMatchObject({ status: 400, message: expect.stringContaining('설치하고 다시 확인한다') });
  });
});

describe('터미널로 열기(Windows)', () => {
  const SID = '76d66e6d-7e81-487d-a7c2-fa2fbb3bb61c', cwd = `${HOME}\\내 프로젝트`;
  const WT = 'C:\\W\\wt.exe';
  const open = (env: NodeJS.ProcessEnv, disk: string[], claude?: any) => terminalCommand({ cwd, sessionId: SID, platform: 'win32', env, claude, isFile: (f) => disk.some((d) => d.toLowerCase() === f.toLowerCase()) });
  const line = `& '${CLAUDE_EXE}' --resume ${SID}`;
  it('찾은 전체 경로로. 화면에 보이는 줄도 같다', () => {
    const env = baseEnv(`C:\\W;${HOME}\\.local\\bin`);
    const wt = open(env, [WT, CLAUDE_EXE]);
    expect([wt.via, wt.command!.args.at(-1), wt.display[1]]).toEqual(['wt', line, line]);
    const cmd = open(env, [CLAUDE_EXE]);
    expect([cmd.via, cmd.display[1]]).toEqual(['cmd', line]);
    expect(cmd.command!.args[3]).toBe(`"start "" /D "${cwd}" powershell -NoExit -Command "${line}""`);
  });
  it('AI 설정의 명령을 쓴다. 경로의 ; 는 cmd 로, cmd 에서 % 는 거부', () => {
    const own = { bin: 'D:\\a;b\\claude.exe', args: ['--x'], env: { CLAUDE_CONFIG_DIR: 'D:\\설정' } };
    const t = open(baseEnv('C:\\W'), [WT, own.bin], own);
    expect([t.via, t.display[1], t.command!.env!.CLAUDE_CONFIG_DIR]).toEqual(['cmd', `& 'D:\\a;b\\claude.exe' --x --resume ${SID}`, 'D:\\설정']);
    expect(() => open(baseEnv('D:\\100%'), ['D:\\100%\\claude.exe'])).toThrow(/cmd가 해석하는 문자/);
  });
});

describe('API', () => {
  async function serve(o: Parameters<typeof make>[0] = {}, extra: Record<string, unknown> = {}) {
    const m = make(o);
    const { env: _e, cfgDir: _c, ...rest } = m.options;
    const srv = await inProcess({ cfgDir: m.dir, setupOptions: { ...rest, env: m.env }, ...extra });
    closers.push(async () => { await srv.handler.setup.shutdown(); await srv.close(); });
    return { ...m, ...srv };
  }
  it('헤더가 없으면 403(GET 도), 열쇠가 없으면 401', async () => {
    const s = await serve();
    expect((await s.call('GET', '/api/setup')).status).toBe(403);
    for (const p of ['install', 'cancel', 'login']) expect((await s.call('POST', `/api/setup/${p}`, { tool: 'claude', ai: 'claude' }, { 'X-Plenum': '' })).status, p).toBe(403);
    expect(s.opened).toEqual([]);
    const dir = tmpDir();
    const locked = await serve({}, { key: createAppKey(dir) });
    for (const [method, url] of [['GET', '/api/setup'], ['POST', '/api/setup/install'], ['POST', '/api/setup/cancel'], ['POST', '/api/setup/login']]) expect((await locked.call(method, url, method === 'GET' ? undefined : { tool: 'claude' }, X)).status, url).toBe(401);
  });
  it('설치 → 202, 겹치면 409, 취소 → ok, 로그인 → ok·400. 모르는 이름은 400, 없는 주소는 404', async () => {
    const s = await serve({ script: 'setInterval(() => {}, 1000)' });
    expect(await s.call('GET', '/api/setup', undefined, X)).toEqual({ status: 200, body: { canRun: true, git: false, job: null } });
    for (const tool of ['npm', '', null, ['git'], undefined]) expect((await s.call('POST', '/api/setup/install', { tool })).status).toBe(400);
    for (const ai of ['git', undefined]) expect((await s.call('POST', '/api/setup/login', { ai })).status).toBe(400);
    const r = await s.call('POST', '/api/setup/install', { tool: 'claude' });
    expect([r.status, (r.body as SetupInfo).job!.state]).toEqual([202, 'running']);
    expect((await s.call('POST', '/api/setup/install', { tool: 'codex' })).status).toBe(409);
    expect(await s.call('POST', '/api/setup/cancel', {})).toEqual({ status: 200, body: { ok: true } });
    expect((await s.call('GET', '/api/setup', undefined, X)).body.job.state).toBe('cancelled');
    expect((await s.call('POST', '/api/setup/login', { ai: 'claude' })).status).toBe(400);
    s.disk.add(CLAUDE_EXE.toLowerCase());
    expect(await s.call('POST', '/api/setup/login', { ai: 'claude' })).toEqual({ status: 200, body: { ok: true } });
    expect((await s.call('POST', '/api/setup/nope', {})).status).toBe(404);
  });
  it('Windows 가 아니면 할 수 없다고 하고, 직접 할 곳을 알려 준다', async () => {
    const s = await serve({ opts: { platform: 'linux' } });
    expect((await s.call('GET', '/api/setup', undefined, X)).body.canRun).toBe(false);
    for (const [url, body, doc] of [['install', { tool: 'codex' }, 'https://developers.openai.com/codex/cli'], ['install', { tool: 'git' }, 'https://git-scm.com/downloads'], ['login', { ai: 'claude' }, 'https://code.claude.com/docs']] as const) {
      const r = await s.call('POST', `/api/setup/${url}`, body);
      expect([r.status, r.body.error.includes(doc)]).toEqual([400, true]);
    }
    expect([s.opened, s.setup.busy()]).toEqual([[], false]);
  });
  it('다시 확인(fresh)은 감지보다 먼저 PATH 를 읽는다. 보통 확인은 안 읽는다', async () => {
    let read = 0;
    const s = await serve({ opts: { registry: async () => { read++; return []; } } }, { env: { ...process.env, PATH: tmpDir(), Path: '', CODEX_PATH: '' } });
    await s.call('GET', '/api/providers', undefined, X);
    expect(read).toBe(0);
    await s.call('GET', '/api/providers?fresh=1', undefined, X);
    expect(read).toBe(1);
  });
});

describe.runIf(WIN)('진짜 Windows', () => {
  it('레지스트리의 PATH 를 읽는다', async () => {
    const dirs = await registryPath();
    expect(dirs.some((d) => /\\system32\\?$/i.test(d)), dirs.join(' | ')).toBe(true);
    expect(dirs.join('')).not.toMatch(/\ufffd|%SystemRoot%/i);
  });

  it('숨은 PowerShell 에서 PowerShell 7 의 PSModulePath 를 물려받아도 Get-FileHash 가 된다', async () => {
    const file = path.join(tmpDir('홍길동 해시-'), 'a.txt');
    fs.writeFileSync(file, 'abc');
    const c = installCommand('claude', { ...process.env, PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules' });
    const child = spawn(c.cmd, [...c.args.slice(0, -1), `(Get-FileHash -LiteralPath '${file}' -Algorithm SHA256).Hash`], { env: c.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    expect(await new Promise((r) => child.once('close', r)), text).toBe(0);
    expect(text.trim()).toBe('BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD');
  });

  it('안 된 이유가 창 너비에서 접히거나 앞줄과 섞이지 않는다. 종료 코드는 그대로', async () => {
    const go = async (script: string) => {
      const c = installCommand('codex', process.env);
      const child = spawn(c.cmd, [...c.args.slice(0, -1), wholeErrors(script)], { env: c.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      child.stdout.on('data', (d) => out.push(d));
      child.stderr.on('data', (d) => out.push(d));
      const code = await new Promise<number>((r) => child.once('close', r));
      return { code, text: readableTail(Buffer.concat(out)) };
    };
    const why = `Downloaded Codex archive checksum did not match expected digest. Expected: ${'a'.repeat(64)} Actual: ${'b'.repeat(20)}`;
    const thrown = await go(`Write-Warning 'https://releases.openai.com/${'x'.repeat(70)}'; throw '${why}'`);
    expect([thrown.code, failReason(thrown.text)], thrown.text).toEqual([1, why]);
    // 공식 Claude 스크립트는 이유를 Write-Error 로 말한다. 그 앞에 우리가 감싼 명령이 붙지 않는다
    const written = await go(`'$ErrorActionPreference = "Stop"; Write-Error "${why}"; exit 3' | iex`);
    expect([written.code, failReason(written.text), written.text.split('\n')[0]], written.text).toEqual([1, why, why]);
    const offline = await go('irm http://127.0.0.1:1/install.ps1 | iex');
    expect(failMessage('codex', offline.code, offline.text), offline.text).toBe('설치가 끝까지 되지 않았다(종료 코드 1). 인터넷이 되는지 보고 다시 한다');
    // 공식 스크립트가 스스로 끝낼 때의 코드와, 잘 됐을 때
    expect((await go("'exit 7' | iex")).code).toBe(7);
    expect(await go("'Write-Output ok' | iex")).toEqual({ code: 0, text: 'ok' });
  }, 60000);

  it('Git 의 tar 가 PATH 앞에 있어도 설치 스크립트는 Windows 의 tar 를 부른다', async () => {
    const git = tmpDir('git-');
    fs.copyFileSync(process.execPath, path.join(git, 'tar.exe'));
    const { PATH, Path, ...rest } = process.env;
    const c = installCommand('codex', { ...rest, PATH: `${git};${PATH ?? Path}` });
    const child = spawn(c.cmd, [...c.args.slice(0, -1), '(Get-Command tar).Source'], { env: c.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    expect(await new Promise((r) => child.once('close', r)), text).toBe(0);
    expect(text.trim()).toMatch(/\\system32\\tar\.exe$/i);
  });

  // codex.exe·claude.exe 는 node 복사본. NODE_OPTIONS 로 먼저 읽히는 파일이 무엇으로 불렸는지 적고 끝낸다
  it('로그인 창: npm 모양의 codex.cmd 와 claude.exe 가 정해진 인자로 실제로 실행된다', async () => {
    const root = tmpDir("홍길동's 로그인 (1)-");
    const exe = path.join(root, 'node_modules', '@openai', 'codex', 'vendor', process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.copyFileSync(process.execPath, exe);
    fs.copyFileSync(process.execPath, path.join(root, 'claude.exe'));
    fs.writeFileSync(path.join(root, 'codex.cmd'), '@echo off\r\nexit /b 1\r\n');
    const log = path.join(root, 'log.txt'), hook = path.join(root, 'hook.cjs');
    fs.writeFileSync(hook, `const p = require('path'); require('fs').appendFileSync(process.env.LOGIN_LOG, JSON.stringify({ exe: process.execPath, args: [p.basename(process.argv[1] ?? ''), ...process.argv.slice(2)], shell: process.ppid }) + '\\n'); process.exit(0);`);
    const PATH = `${root};${path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')}`; // cmd.exe 도 이 PATH 에서 찾는다
    const env = { ...process.env, PATH, Path: PATH, CODEX_PATH: '', LOGIN_LOG: log, NODE_OPTIONS: `--require "${hook.replace(/\\/g, '/')}"` };
    const setup = createSetup({ cfgDir: root, env, launcher: launch });
    const seen = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    closers.push(async () => { for (const s of seen()) if (isAlive(s.shell)) await killTree(s.shell); });
    await setup.login('codex');
    await until(() => seen().length === 1, 40000);
    await setup.login('claude');
    await until(() => seen().length === 2, 40000);
    const [codex, claude] = seen();
    expect([codex.exe.toLowerCase(), codex.args]).toEqual([exe.toLowerCase(), ['login']]);
    expect([claude.exe.toLowerCase(), claude.args]).toEqual([path.join(root, 'claude.exe').toLowerCase(), ['auth', 'login']]);
    expect(isAlive(codex.shell), '끝난 뒤 창이 남아 있지 않다').toBe(true);
  });
});
