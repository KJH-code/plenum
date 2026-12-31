// 화면의 단추로 Claude Code·Codex·git 을 깔고 로그인 창을 연다. Windows 만(다른 OS 는 아무것도 안 바뀐다).
// 설치: 숨은 PowerShell 에서 공식 스크립트를 한 번에 하나 돌린다. 로그인·git: 보이는 터미널에 공식 명령을 열기만 한다.
// 그 창의 글은 읽지 않고, 로그인 정보를 받지도 저장하지도 않는다. 명령은 이 파일에 박은 것만 쓴다(설정 파일에서 받지 않는다).
import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { SetupInfo, SetupJob, SetupTool } from './chatTypes.ts';
import { UserError } from './errors.ts';
import { decodeOutput, resolveCommand, type Command, type Launcher } from './open.ts';
import { isAlive, killTree, killTreeNow, waitGone } from './proc.ts';
import { loadProviders } from './provider/config.ts';
import { launchFor, notInstalled } from './provider/launch.ts';
import { run } from './run.ts';
import { openPowerShell, powershellExe, typedCommand, withoutPsModules } from './terminal.ts';

type Env = NodeJS.ProcessEnv;
type Ai = Exclude<SetupTool, 'git'>;
export const TOOLS: SetupTool[] = ['claude', 'codex', 'git'];
const AI_NAME: Record<Ai, string> = { claude: 'Claude Code', codex: 'Codex' };

const TIMEOUT_MS = 20 * 60 * 1000;
const PIPE_GRACE_MS = 2000;    // 설치가 끝난 뒤 남은 프로세스가 출력 파이프를 붙잡고 있을 때 기다리는 시간
const KILL_WAIT_MS = 5000;
const KEEP_BYTES = 16 * 1024;  // 들고 있는 출력. 화면에는 끝 MAX_OUTPUT 글자만
const MAX_OUTPUT = 4000;

// ── PATH ──────────────────────────────────────────────
// env 는 process.env 자신이다. 채팅·감지·도우미가 모두 이것을 보므로 여기만 고치면 된다. 이름은 PATH·Path 어느 쪽이든 있는 것을 고친다
const pathKeys = (env: Env) => Object.keys(env).filter((k) => /^path$/i.test(k));
const readPath = (env: Env) => env.PATH ?? env.Path ?? pathKeys(env).map((k) => env[k]).find((v) => v !== undefined) ?? '';
function writePath(env: Env, value: string) {
  const keys = pathKeys(env);
  for (const k of keys.length ? keys : ['PATH']) env[k] = value;
}
const split = (v: string) => v.split(';').map((s) => s.trim()).filter(Boolean);
// 같은 폴더인지: 대소문자·따옴표·끝의 \ 를 가리지 않는다
const same = (d: string) => d.replace(/"/g, '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

// 없는 것만 뒤에 붙인다
export function appendPath(env: Env, dirs: string[]): void {
  const now = split(readPath(env)), seen = new Set(now.map(same));
  const more = dirs.map((d) => d.trim()).filter((d) => d && same(d) && !seen.has(same(d)) && seen.add(same(d)));
  if (more.length) writePath(env, [...now, ...more].join(';'));
}
export function frontPath(env: Env, dir: string): void {
  writePath(env, [dir, ...split(readPath(env)).filter((d) => same(d) !== same(dir))].join(';'));
}

const valueOf = (env: Env, name: string) => env[name] ?? env[Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name];
// 공식 스크립트가 프로그램을 놓는 폴더(2026-12-31 확인). Claude 의 것은 PATH 에 안 들어가고, Codex 의 것은 레지스트리에만 들어간다
export function toolDir(env: Env, ai: Ai): string | null {
  const [base, ...rest] = ai === 'claude' ? [valueOf(env, 'USERPROFILE'), '.local', 'bin'] : [valueOf(env, 'LOCALAPPDATA'), 'Programs', 'OpenAI', 'Codex', 'bin'];
  return (ai === 'codex' && valueOf(env, 'CODEX_INSTALL_DIR')?.trim()) || (base ? path.win32.join(base, ...rest) : null);
}

// 레지스트리의 컴퓨터·사용자 PATH. 방금 깐 프로그램의 폴더는 이미 떠 있는 Plenum 의 env 에 없다. 못 읽으면 빈 목록.
// 콘솔 글자표를 거치면 한글이 깨져서 base64 로 받는다
const READ_PATH = "$p = @('Machine', 'User') | ForEach-Object { [Environment]::GetEnvironmentVariable('Path', $_) }; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($p -join ';')))";
export async function registryPath(env: Env = process.env): Promise<string[]> {
  const r = await run(powershellExe(env), ['-NoProfile', '-NonInteractive', '-Command', READ_PATH], { env: withoutPsModules(env), timeoutMs: 15000 });
  return r.code === 0 ? split(Buffer.from(r.stdout.trim(), 'base64').toString('utf8')) : [];
}

// ── 설치 명령 ───────────────────────────────────────────
// 공식 문서의 명령 그대로
const OFFICIAL: Record<Ai, { args: string[]; script: string; manual: string }> = {
  claude: { args: [], script: 'irm https://claude.ai/install.ps1 | iex', manual: 'irm https://claude.ai/install.ps1 | iex' },
  codex: { args: ['-ExecutionPolicy', 'ByPass'], script: 'irm https://chatgpt.com/codex/install.ps1 | iex', manual: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"' },
};
const GIT_COMMAND = 'winget install --id Git.Git -e --source winget';
const GIT_PAGE = 'https://git-scm.com/downloads/win';
const DOCS: Record<SetupTool, string> = { claude: 'https://code.claude.com/docs/en/setup', codex: 'https://developers.openai.com/codex/cli', git: 'https://git-scm.com/downloads' };

export function installCommand(ai: Ai, env: Env): Command & { env: Env } {
  const { args, script } = OFFICIAL[ai], exe = powershellExe(env);
  const own: Env = { ...withoutPsModules(env), ...(ai === 'codex' ? { CODEX_NON_INTERACTIVE: '1' } : {}) }; // 묻지 않게
  // 스크립트는 tar 를 이름으로 부른다. Git·MSYS2 의 tar 가 먼저 잡히면 C:\… 를 다른 컴퓨터의 이름으로 읽고 실패한다 → Windows 의 것이 먼저
  frontPath(own, path.win32.resolve(exe, '..', '..', '..'));
  return { cmd: exe, args: ['-NoProfile', '-NonInteractive', ...args, '-Command', script], env: own };
}

// 줄마다 따로 읽는다: PowerShell 은 콘솔 글자표(한국어 Windows 는 CP949), 설치 프로그램은 UTF-8 로 쓴다. 줄바꿈 바이트는 두 글자표에서 같다
export function readableTail(buf: Buffer): string {
  const lines: string[] = [];
  // 앞이 잘렸으면 첫 줄은 글자 중간부터일 수 있다
  for (let at = buf.length >= KEEP_BYTES ? buf.indexOf(10) + 1 : 0; at < buf.length;) {
    const nl = buf.indexOf(10, at), end = nl < 0 ? buf.length : nl;
    lines.push(decodeOutput(buf.subarray(at, end)));
    at = end + 1;
  }
  return lines
    .map((l) => l.replace(/\r+$/, '').split('\r').pop()!.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|[\x00-\x08\x0b-\x1f\x7f]/g, ''))
    .filter((l) => !/^(#< CLIXML|<Objs )/.test(l)) // PowerShell 이 진행 표시를 오류 출력에 XML 로 쓴 것
    .join('\n').trim().slice(-MAX_OUTPUT).replace(/^[\udc00-\udfff]/, '');
}

// ── 작업 ────────────────────────────────────────────────
export interface SetupOptions {
  cfgDir: string; env: Env; launcher: Launcher; platform?: NodeJS.Platform;
  // 아래는 테스트가 바꾼다
  addPath?: boolean;  // PATH 에 폴더를 더할지. 없으면 env 가 process.env 자신일 때만 — 따로 만든 env(테스트)에 이 컴퓨터의 진짜 프로그램이 끼지 않게
  timeoutMs?: number; isFile?: (f: string) => boolean;
  registry?: (env: Env) => Promise<string[]>;
  command?: (ai: Ai, env: Env) => Command & { env: Env };
}
type Stop = 'cancel' | 'timeout' | 'quit';
interface Running { child: ChildProcess | null; stop: Stop | null; done: Promise<void> }

export function createSetup(o: SetupOptions) {
  const { env, isFile, platform = process.platform, timeoutMs = TIMEOUT_MS, registry = registryPath, command = installCommand } = o;
  const win = platform === 'win32';
  const addPath = win && (o.addPath ?? env === process.env);
  let job: Omit<SetupJob, 'output'> | null = null;
  let out: Buffer = Buffer.alloc(0);
  let running: Running | null = null;
  let stopped = false;
  let reading: Promise<void> | null = null;

  // 폴더가 아직 없어도 붙인다: 사용자가 터미널에서 깔면 그때 생긴다
  if (addPath) appendPath(env, (['claude', 'codex'] as const).map((t) => toolDir(env, t)).filter((d) => d !== null));

  function refreshPath(): Promise<void> {
    if (!addPath) return Promise.resolve();
    return reading ??= registry(env).then((dirs) => appendPath(env, dirs)).catch(() => { /* 못 읽으면 지금 것으로 */ }).finally(() => { reading = null; });
  }

  // 채팅이 띄울 바로 그 프로그램(AI 설정의 명령, CODEX_PATH, npm 의 codex.cmd 안의 codex.exe 까지 같게 찾는다)
  function programOf(ai: Ai): { file: string; args: string[]; env: Env } | { hint: string } {
    const cfg = loadProviders(o.cfgDir).providers.find((p) => p.id === ai);
    if (!cfg) return { hint: `${AI_NAME[ai]} 의 설정을 읽지 못했다` };
    const childEnv = { ...env, ...cfg.command.env };
    if (cfg.driver === 'claude-stream') {
      const file = resolveCommand(cfg.command.bin, childEnv, platform, isFile);
      return file ? { file, args: cfg.command.args, env: childEnv } : notInstalled(cfg);
    }
    const l = launchFor(cfg, { env, platform, isFile });
    return 'problem' in l ? l : { file: l.cli, args: [], env: childEnv };
  }

  const info = (): SetupInfo => ({ canRun: win, git: !!resolveCommand('git', env, platform, isFile), job: job && { ...job, output: readableTail(out) } });

  // 끝날 때까지 기다린다. 스스로 실패를 던지지 않는다
  async function work(ai: Ai, me: Running): Promise<void> {
    const finish = (state: SetupJob['state'], message: string | null) => { job = { ...job!, state, message }; };
    const c = command(ai, env);
    const end = await new Promise<{ code: number | null; error?: string }>((resolve) => {
      let child: ChildProcess;
      try {
        // POSIX(테스트)는 새 프로세스 그룹 → killTree 가 그룹째 끝낸다
        child = spawn(c.cmd, c.args, { cwd: os.tmpdir(), env: c.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: !!c.verbatim, detached: process.platform !== 'win32' });
      } catch (e: any) { resolve({ code: null, error: e.message }); return; }
      me.child = child;
      const take = (d: Buffer) => { out = Buffer.concat([out, d]).subarray(-KEEP_BYTES); };
      child.stdout!.on('data', take);
      child.stderr!.on('data', take);
      const timer = setTimeout(() => { me.stop ??= 'timeout'; if (child.pid) void killTree(child.pid); }, timeoutMs);
      child.once('error', (e) => { clearTimeout(timer); resolve({ code: null, error: e.message }); });
      child.once('exit', (code) => {
        clearTimeout(timer);
        me.child = null; // 끝난 번호를 남이 물려받을 수 있다. 이 뒤로는 끝내지 않는다
        const grace = setTimeout(() => { child.stdout!.destroy(); child.stderr!.destroy(); }, PIPE_GRACE_MS);
        child.once('close', () => { clearTimeout(grace); resolve({ code }); });
      });
    });
    if (me.stop === 'cancel') return finish('cancelled', '설치를 취소했다');
    if (me.stop === 'quit') return finish('cancelled', 'Plenum 을 꺼서 설치를 멈췄다');
    if (me.stop === 'timeout') return finish('failed', `${Math.max(1, Math.round(timeoutMs / 60000))}분이 지나도 안 끝나서 멈췄다`);
    if (end.error) return finish('failed', `설치 프로그램을 켜지 못했다: ${end.error}`);
    if (end.code !== 0) return finish('failed', `설치가 끝까지 되지 않았다(종료 코드 ${end.code ?? '모름'}). 인터넷이 되는지 보고 다시 한다`);
    await refreshPath();
    const dir = toolDir(env, ai);
    if (dir) frontPath(env, dir); // 옛 npm 설치본이 먼저 잡히지 않게
    const found = programOf(ai);
    if ('hint' in found) return finish('failed', '설치는 끝났다고 나왔는데 프로그램을 찾지 못했다');
    finish('ok', null);
  }

  function needWindows(tool: SetupTool) {
    if (!win) throw new UserError(400, `Plenum 이 대신 해 주는 것은 Windows 에서만 된다. 이 안내대로 직접 한다: ${DOCS[tool]}`);
  }

  // 새로 뜬 창의 글은 읽지 않는다. 끝났는지는 사용자가 돌아왔을 때 다시 확인해서 안다
  async function openWindow(c: Command) {
    const r = await o.launcher(c, 'terminal');
    if (!r.ok) throw new UserError(500, `창을 열지 못했다: ${r.message}`);
  }

  return {
    info, refreshPath,
    async install(tool: SetupTool): Promise<SetupInfo> {
      needWindows(tool);
      if (stopped) throw new UserError(409, 'Plenum 을 끄는 중이다');
      if (running) throw new UserError(409, '이미 설치하는 중이다. 끝난 뒤에 다시 한다');
      if (tool === 'git') {
        if (!resolveCommand('winget', env, platform, isFile)) throw new UserError(400, `이 컴퓨터에는 자동으로 설치하는 프로그램(winget)이 없다. 여기에서 받아서 설치한다: ${GIT_PAGE}`);
        // 약관과 관리자 확인은 사용자가 그 창에서 답한다
        await openWindow(openPowerShell(GIT_COMMAND, '설치가 끝났으면 이 창을 닫고 Plenum 으로 돌아간다', env));
        return info();
      }
      out = Buffer.alloc(0);
      job = { tool, state: 'running', startedAt: Date.now(), message: null, manual: OFFICIAL[tool].manual };
      const me: Running = { child: null, stop: null, done: Promise.resolve() };
      running = me;
      me.done = work(tool, me).catch((e: any) => { job = { ...job!, state: 'failed', message: `서버 오류: ${e?.message ?? e}` }; }).finally(() => { running = null; });
      return info();
    },
    // 트리째 끝난 것을 보고 답한다. 도는 것이 없으면(그사이 끝났다) 그대로 둔다
    async cancel(): Promise<void> {
      const me = running;
      if (!me) return;
      const pid = me.child?.pid;
      if (pid) {
        me.stop ??= 'cancel';
        await killTree(pid);
        if (!(await waitGone(pid, KILL_WAIT_MS))) { me.stop = null; throw new UserError(500, '설치를 멈추지 못했다. 잠시 뒤 다시 취소한다'); }
      }
      await me.done;
    },
    async login(ai: Ai): Promise<void> {
      needWindows(ai);
      const p = programOf(ai);
      if ('hint' in p) throw new UserError(400, p.hint);
      let c;
      try { c = openPowerShell(typedCommand(p.file, [...p.args, ...(ai === 'claude' ? ['auth', 'login'] : ['login'])]), '로그인이 끝났으면 이 창을 닫고 Plenum 으로 돌아간다', p.env); } catch (e: any) { throw new UserError(400, e.message); }
      await openWindow(c);
    },
    busy: (): boolean => running !== null,
    async shutdown(): Promise<void> {
      stopped = true;
      const pid = running?.child?.pid;
      if (!running || !pid) return;
      running.stop ??= 'quit';
      await killTree(pid);
      await waitGone(pid);
    },
    killNow() {
      stopped = true;
      const pid = running?.child?.pid;
      if (running && pid && isAlive(pid)) { running.stop ??= 'quit'; killTreeNow(pid); }
    },
  };
}
export type Setup = ReturnType<typeof createSetup>;
