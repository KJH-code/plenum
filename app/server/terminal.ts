// 외부 터미널에서 `claude --resume <세션>`, 보이는 PowerShell 창(로그인·git 설치). 명령 만들기만 한다(실행은 라우트가 launcher 로).
// Windows: Windows Terminal(wt)이 있으면 셸 없이 인자 배열로, 없으면 cmd.exe start 한 줄(verbatim).
// mac·Linux: 자동으로 열지 않는다 — 화면이 두 줄(cd, claude --resume)을 복사하게 한다.
import path from 'node:path';
import type { ProviderConfig } from './provider/config.ts';
import { resolveCommand, type Command } from './open.ts';

export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// cmd 가 해석하는 문자 — open.ts editorCommand·commandFor 와 같은 검사
const CMD_UNSAFE = /["%\r\n]/;

export interface TerminalCommand { display: string[]; command: Command | null; via: 'wt' | 'cmd' | 'manual' }
export interface TerminalInput {
  cwd: string;
  sessionId: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  isFile?: (f: string) => boolean;
  claude?: ProviderConfig['command']; // AI 설정의 명령(채팅이 쓰는 것). 없으면 PATH 의 claude
}

// ── Windows PowerShell ──
export const powershellExe = (env: NodeJS.ProcessEnv): string => path.win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
// PowerShell 7 에서 켠 Plenum 은 PSModulePath 를 물려받는다. 그대로 넘기면 Windows PowerShell 이 7 의 모듈을 읽다가 Get-FileHash 같은 기본 명령을 못 찾는다
export function withoutPsModules(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/^psmodulepath$/i.test(k)));
}
// 작은따옴표 안은 $·백틱을 펼치지 않는다. 작은따옴표 자체는 두 번(PowerShell 은 ‘ ’ ‚ ‛ 도 작은따옴표로 읽는다)
const quote = (s: string) => `'${s.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
// PowerShell 에 칠 한 줄. 찾은 전체 경로로 부른다 — 공식 설치는 PATH 를 안 바꾸거나 새 창에서만 바꾼다
export const typedCommand = (file: string, args: string[]): string => ['&', quote(file), ...args.map((a) => (/^[\w-]+$/.test(a) ? a : quote(a)))].join(' ');

// 보이는 창에서 한 줄을 돌리고, 끝나면 할 말을 남긴다(창은 안 닫힌다). wt 는 ; 를 명령 구분자로 읽어서 쓰지 않는다 — Windows 11 의 start 는 어차피 Windows Terminal 로 열린다
export function openPowerShell(line: string, after: string, env: NodeJS.ProcessEnv): Command {
  const script = `${line}; Write-Host ''; Write-Host ${quote(after)}`;
  if (CMD_UNSAFE.test(script)) throw new Error(`경로에 cmd가 해석하는 문자(" % 줄바꿈)가 있어서 창을 열 수 없다. PowerShell 에 이 줄을 붙여 넣는다: ${line}`);
  // 창이 Plenum 의 설치 폴더를 붙잡지 않게 홈에서 연다
  const home = env.USERPROFILE && !CMD_UNSAFE.test(env.USERPROFILE) ? `/D "${env.USERPROFILE}" ` : '';
  const start = `start "" ${home}"${powershellExe(env)}" -NoProfile -NoExit -Command "${script}"`;
  return { cmd: 'cmd.exe', args: ['/d', '/s', '/c', `"${start}"`], verbatim: true, env: withoutPsModules(env) };
}

// 터미널 claude 의 env: 받은 env 사본에서 PLENUM_NOTIFY 만 뺀다. 터미널 세션은 훅이 Plenum 에 알리는 유일한 통로다
export function terminalEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  delete out.PLENUM_NOTIFY;
  return out;
}

export function terminalCommand({ cwd, sessionId, platform = process.platform, env = process.env, isFile, claude }: TerminalInput): TerminalCommand {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw new Error(`세션 ID 모양이 아니다: ${String(sessionId)}`);
  // win32: path.win32.isAbsolute('\\a') 는 true 지만 드라이브가 없다 → 드라이브 문자나 UNC 만
  const abs = typeof cwd === 'string' && (platform === 'win32' ? /^([A-Za-z]:[\\/]|\\\\[^\\])/.test(cwd) : path.posix.isAbsolute(cwd));
  if (typeof cwd !== 'string' || !cwd || !abs) throw new Error(`작업 폴더가 절대 경로가 아니다: ${String(cwd)}`);
  const resume = `claude --resume ${sessionId}`;

  if (platform === 'win32') {
    // 못 찾으면 이름으로 부른다(터미널에만 있는 PATH 로 될 수 있다)
    const own = { ...env, ...claude?.env };
    const found = resolveCommand(claude?.bin ?? 'claude', own, 'win32', isFile);
    const line = found ? typedCommand(found, [...(claude?.args ?? []), '--resume', sessionId]) : resume;
    const display = [`cd -LiteralPath ${quote(cwd)}`, line];
    // wt 는 ; 를 명령 구분자로 읽는다 → ; 가 든 경로는 cmd 로
    const wt = `${cwd}${line}`.includes(';') ? null : resolveCommand('wt', env, 'win32', isFile);
    if (wt) return { display, via: 'wt', command: { cmd: wt, args: ['-d', cwd, 'powershell', '-NoExit', '-Command', line], env: terminalEnv(own) } };
    if (CMD_UNSAFE.test(line)) throw new Error(`Claude Code 의 경로에 cmd가 해석하는 문자(" % 줄바꿈)가 있어서 터미널을 열 수 없다: ${line}`);
    if (CMD_UNSAFE.test(cwd)) throw new Error(`경로에 cmd가 해석하는 문자(" % 줄바꿈)가 있어서 터미널을 열 수 없다: ${cwd}`);
    // /s 는 맨 앞·맨 뒤 따옴표 한 쌍만 벗긴다. start 의 첫 따옴표 인자는 창 제목("")
    const start = `start "" /D "${cwd}" powershell -NoExit -Command "${line}"`;
    return { display, via: 'cmd', command: { cmd: 'cmd.exe', args: ['/d', '/s', '/c', `"${start}"`], verbatim: true, env: terminalEnv(own) } };
  }
  return { display: [`cd '${cwd.replace(/'/g, `'\\''`)}'`, resume], via: 'manual', command: null };
}
