// 폴더 열기·외부 에디터. 명령 만들기와 실행을 나눠서 명령 모양을 테스트한다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// env: 실행 환경(없으면 서버 env 를 물려준다)
export interface Command { cmd: string; args: string[]; verbatim?: boolean; env?: NodeJS.ProcessEnv }
export type LaunchResult = { ok: true } | { ok: false; message: string };

export function folderCommand(dir: string, platform = process.platform): Command {
  if (platform === 'win32') return { cmd: 'explorer.exe', args: [dir] };
  if (platform === 'darwin') return { cmd: 'open', args: [dir] };
  return { cmd: 'xdg-open', args: [dir] };
}

// 에디터 명령을 PATH(+Windows PATHEXT)에서 절대 경로로 찾는다. 이미 경로면 그대로.
// 이유: Windows cmd는 배치 파일을 따옴표 붙은 이름("code")으로 PATH에서 찾아 부르면 그 안의 %~dp0 가
// 배치 파일 폴더가 아니라 현재 폴더가 된다. code.cmd 는 "%~dp0..\Code.exe" 를 부르므로 엉뚱한 곳을 찾고 9009로 끝난다.
// 절대 경로로 부르면 %~dp0 가 맞게 잡힌다.
// Windows 가 앱마다 만들어 두는 WindowsApps 의 winget.exe·wt.exe 는 진짜 파일을 가리키는 표시라 stat 이 실패할 수 있다 → 있는지만 본다
const isFileOnDisk = (f: string) => {
  try { return fs.statSync(f).isFile(); } catch { /* 아래 */ }
  if (process.platform !== 'win32' || !/[\\/]WindowsApps[\\/][^\\/]+\.exe$/i.test(f)) return false;
  try { return !fs.lstatSync(f).isDirectory(); } catch { return false; }
};

export function resolveCommand(name: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform, isFile = isFileOnDisk): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (name.includes('/') || (platform === 'win32' && name.includes('\\'))) return isFile(name) ? name : null;
  const dirs = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const exts = platform === 'win32'
    ? (p.extname(name) ? [''] : (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase()))
    : [''];
  for (const d of dirs) {
    for (const e of exts) {
      const full = p.join(d.replace(/^"|"$/g, ''), name + e);
      if (isFile(full)) return full;
    }
  }
  return null;
}

// Windows: .cmd·.bat 는 셸 없이 못 부른다 → cmd.exe /d /s /c "<한 줄>". /s 는 맨 앞·맨 뒤 따옴표 한 쌍만 벗긴다.
// verbatim(windowsVerbatimArguments)이 없으면 Node가 안쪽 따옴표를 \" 로 바꿔서 cmd가 이상한 줄을 받는다.
// .exe 는 cmd 없이 바로 부른다. Windows 경로엔 " 가 못 들어가서 따옴표로 감싸면 공백·한글이 안전하다. % 는 cmd가 변수로 펼쳐서 거부.
// 절대 경로로 찾은 프로그램 + 인자 → 실행할 명령. 에디터·npm·claude 공용.
// Windows .cmd·.bat 만 cmd.exe 를 거치고 인자마다 따옴표로 감싼다. 나머지(.exe, POSIX)는 그대로 부른다.
export function commandFor(resolved: string, args: string[], platform = process.platform, labels: string[] = []): Command {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(resolved)) {
    const parts = [resolved, ...args];
    parts.forEach((s, i) => {
      if (/["%\r\n]/.test(s)) throw new Error(`${labels[i] || (i === 0 ? '명령' : '인자')}에 cmd가 해석하는 문자(" % 줄바꿈)가 있어서 실행할 수 없다: ${s}`);
    });
    return { cmd: 'cmd.exe', args: ['/d', '/s', '/c', `"${parts.map((s) => `"${s}"`).join(' ')}"`], verbatim: true };
  }
  return { cmd: resolved, args };
}

// line 을 주면 VS Code(code)일 때만 -g <파일>:<줄> 로 그 줄을 연다. 다른 에디터는 파일만 연다.
export function isVsCode(editor: string): boolean {
  return /^code(\.(cmd|exe))?$/i.test(path.basename(editor.replace(/\\/g, '/')));
}

export function editorCommand(editor: string, dir: string, platform = process.platform, env: NodeJS.ProcessEnv = process.env, isFile = isFileOnDisk, line?: number): Command {
  const resolved = resolveCommand(editor, env, platform, isFile);
  if (!resolved) throw new Error(`에디터 명령 "${editor}"를 PATH에서 못 찾았다. 설정 › 일반에 전체 경로(예: VS Code의 bin\\code.cmd)를 넣을 수 있다`);
  if (platform === 'win32' && /["%\r\n]/.test(dir)) throw new Error(`경로에 cmd가 해석하는 문자(" % 줄바꿈)가 있어서 열 수 없다: ${dir}`);
  const args = line && line > 0 && isVsCode(editor) ? ['-g', `${dir}:${line}`] : [dir];
  return commandFor(resolved, args, platform, ['에디터 명령', ...args.map(() => '경로')]);
}

// 명령을 끝날 때까지(최대 timeoutMs) 돌려 종료 코드와 출력(stdout+stderr, decodeOutput)을 받는다. 시간이 넘으면 죽이고 timedOut. signal 을 끊어도 똑같이 죽인다.
export interface CommandResult { code: number | null; output: string; timedOut: boolean; error?: string }
export function runCommand(c: Command, opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<CommandResult> {
  return new Promise((resolve) => {
    let child;
    try {
      // POSIX는 새 프로세스 그룹으로 띄워 시간 초과 때 그룹째(-pid) 죽인다
      child = spawn(c.cmd, c.args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: !!c.verbatim, detached: process.platform !== 'win32' });
    } catch (e: any) {
      resolve({ code: null, output: '', timedOut: false, error: e.message });
      return;
    }
    const chunks: Buffer[] = [];
    child.stdout!.on('data', (d: Buffer) => chunks.push(d));
    child.stderr!.on('data', (d: Buffer) => chunks.push(d));
    let timedOut = false;
    let done = false;
    let grace: NodeJS.Timeout | undefined;
    const finish = (r: CommandResult) => { if (!done) { done = true; clearTimeout(t); if (grace) clearTimeout(grace); opts.signal?.removeEventListener('abort', kill); resolve(r); } };
    // 시간이 넘으면 프로세스 트리째 죽인다(POSIX는 프로세스 그룹). Windows에서 .cmd 는 cmd.exe 가 감싸서 child.kill() 은 cmd.exe 만 죽이고
    // 그 아래 node 등 손자 프로세스가 남아 출력 파이프를 붙잡는다 → taskkill /T /F. 그래도 파이프가 안 닫히면 2초 뒤 끊고 끝낸다.
    const kill = () => {
      if (grace) return;
      if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
      else { try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
      grace = setTimeout(() => {
        child.stdout!.destroy(); child.stderr!.destroy(); child.unref();
        finish({ code: null, output: decodeOutput(Buffer.concat(chunks)), timedOut });
      }, 2000);
    };
    const t = setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs ?? 120000);
    opts.signal?.addEventListener('abort', kill);
    child.once('error', (e) => finish({ code: null, output: decodeOutput(Buffer.concat(chunks)), timedOut, error: `${c.cmd} 실행 실패: ${e.message}` }));
    child.once('close', (code) => finish({ code, output: decodeOutput(Buffer.concat(chunks)), timedOut }));
  });
}

// cmd·Windows 프로그램의 출력은 콘솔 코드페이지(한국어 Windows는 CP949)라 UTF-8로 읽으면 깨진다.
// UTF-8로 읽어 보고 틀리면 euc-kr(WHATWG에선 windows-949와 같음)로 읽는다.
export function decodeOutput(buf: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { /* UTF-8 아님 */ }
  try { return new TextDecoder('euc-kr').decode(buf); } catch { return buf.toString('latin1'); }
}

// 폴더 열기: 탐색기는 성공해도 종료 코드 1을 내는 경우가 있어서 종료 코드를 보지 않는다. 실행 자체가 안 되면 실패.
export function launchDetached(c: Command): Promise<LaunchResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: !!c.verbatim, ...(c.env ? { env: c.env } : {}) });
    } catch (e: any) {
      resolve({ ok: false, message: e.message });
      return;
    }
    child.once('error', (e) => resolve({ ok: false, message: `${c.cmd} 실행 실패: ${e.message}` }));
    child.once('spawn', () => { child.unref(); resolve({ ok: true }); });
  });
}

// 에디터: 명령이 끝날 때까지(최대 waitMs) 기다려 종료 코드·stderr로 실패를 잡는다.
// VS Code의 code 는 창을 넘겨주고 바로 끝난다. waitMs 안에 안 끝나면(창을 붙잡는 에디터) 떠 있는 것으로 보고 성공.
export function launchAndWait(c: Command, waitMs = 15000): Promise<LaunchResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(c.cmd, c.args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: !!c.verbatim });
    } catch (e: any) {
      resolve({ ok: false, message: e.message });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const take = (d: Buffer) => { if (size < 8000) { chunks.push(d); size += d.length; } };
    child.stdout!.on('data', take);
    child.stderr!.on('data', take);
    let done = false;
    const finish = (r: LaunchResult) => { if (!done) { done = true; clearTimeout(t); resolve(r); } };
    const t = setTimeout(() => { child.stdout!.destroy(); child.stderr!.destroy(); child.unref(); finish({ ok: true }); }, waitMs);
    child.once('error', (e) => finish({ ok: false, message: `${c.cmd} 실행 실패: ${e.message}` }));
    // close: 프로세스가 끝나고 출력도 다 읽힌 뒤
    child.once('close', (code) => {
      const out = decodeOutput(Buffer.concat(chunks)).trim();
      if (code === 0) finish({ ok: true });
      else finish({ ok: false, message: `종료 코드 ${code}${out ? ` — ${out.split(/\r?\n/).slice(-3).join(' / ')}` : ''}` });
    });
  });
}

// 예전 이름 (테스트·서버가 주입하는 실행기 타입)
export type Launcher = (c: Command, kind: 'folder' | 'editor' | 'terminal') => Promise<LaunchResult>;
export const launch: Launcher = (c, kind) => (kind === 'editor' ? launchAndWait(c) : launchDetached(c));
