// 채팅이 띄운 claude 프로세스 관리: 트리째 종료, PID 파일, 지난 실행이 남긴 고아 정리.
// PID 파일(<cfgDir>/chat-pids.json, [{pid, kind, match?, startedAt, ownerPid, ownerStart, procStart}])은 띄울 때 추가하고 끝나면 지운다.
// kind: 'claude' 또는 'acp'(codex-acp 등. 채팅과 도우미). 종류가 없는 옛 항목은 claude 로 본다. match = 프로세스를 알아볼 글자(ACP 는 launch.ts pidMatch, claude 는 훅 설정 파일 이름 <chatId>.json).
// ownerPid = 띄운 서버 pid, ownerStart = 그 서버의 OS 시작 시각, procStart = 그 claude 프로세스의 OS 시작 시각(ms, 못 읽으면 null).
// 서버가 강제로 꺼져서 지우지 못한 pid 는 다음 시작 때 cleanupOrphans 가 본다:
// 소유 서버가 살아 있으면(같은 설정 폴더로 띄운 두 번째 서버) 건드리지 않고, pid 재사용이면(시작 시각이 다름) 안 죽인다.
// 소유 서버도 pid 만으로 보지 않는다 — 그 pid 를 다른 프로세스가 물려받았으면(시작 시각이 다름) 소유 서버는 없다.
// 외부 명령은 셸 없이 execFile·spawn 에 배열로 넘긴다.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type PidKind = 'claude' | 'acp';
export interface PidEntry { pid: number; kind?: PidKind; match?: string; startedAt: number; ownerPid: number | null; ownerStart: number | null; procStart: number | null }

const PID_FILE = 'chat-pids.json';
const START_SLACK_MS = 2000; // 기록한 시작 시각과 지금 시작 시각이 이만큼 안이면 같은 프로세스

const posInt = (v: unknown): number | null => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : null);
const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function readPids(cfgDir: string): PidEntry[] {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(cfgDir, PID_FILE), 'utf8'));
    return Array.isArray(v)
      ? v.filter((e) => e && posInt(e.pid)).map((e) => ({ pid: e.pid, ...(e.kind === 'acp' || e.kind === 'claude' ? { kind: e.kind as PidKind } : {}), ...(typeof e.match === 'string' ? { match: e.match } : {}), startedAt: Number(e.startedAt) || 0, ownerPid: posInt(e.ownerPid), ownerStart: finite(e.ownerStart), procStart: finite(e.procStart) }))
      : [];
  } catch { return []; }
}
function writePids(cfgDir: string, list: PidEntry[]) {
  fs.mkdirSync(cfgDir, { recursive: true });
  const file = path.join(cfgDir, PID_FILE);
  const tmp = path.join(cfgDir, `${PID_FILE}.${process.pid}.tmp`);
  const sorted = [...list].sort((a, b) => a.pid - b.pid);
  fs.writeFileSync(tmp, JSON.stringify(sorted, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}
// 이 서버의 시작 시각. 처음 부를 때 한 번 읽어 둔다(채팅 매니저를 만들 때 미리 부른다)
let ownStart: Promise<number | null> | null = null;
export function ownerStartTime(): Promise<number | null> {
  ownStart ??= procStartTime(process.pid);
  return ownStart;
}

// 항목을 바로 쓰고(procStart·ownerStart null), 시작 시각을 읽으면 채운다. 그사이 지워졌으면(이미 끝남) 다시 넣지 않는다.
// ownerPid·ownerStart 는 테스트가 다른 서버 흉내로 바꾼다. ownerPid 만 주면 ownerStart 는 null(대조 못 함)
export async function addPid(cfgDir: string, pid: number, opts: { ownerPid?: number; ownerStart?: number | null; platform?: NodeJS.Platform; kind?: PidKind; match?: string } = {}): Promise<void> {
  const ownerPid = opts.ownerPid ?? process.pid;
  writePids(cfgDir, [...readPids(cfgDir).filter((e) => e.pid !== pid), { pid, kind: opts.kind ?? 'claude', ...(opts.match !== undefined ? { match: opts.match } : {}), startedAt: Date.now(), ownerPid, ownerStart: opts.ownerStart ?? null, procStart: null }]);
  const t = await procStartTime(pid, opts.platform);
  const os0 = opts.ownerStart !== undefined ? opts.ownerStart : ownerPid === process.pid ? await ownerStartTime() : null;
  if (t === null && os0 === null) return;
  const list = readPids(cfgDir);
  const e = list.find((x) => x.pid === pid && x.ownerPid === ownerPid);
  if (!e) return;
  if (t !== null) e.procStart = t;
  if (os0 !== null) e.ownerStart = os0;
  writePids(cfgDir, list);
}
export function removePid(cfgDir: string, pid: number) {
  const list = readPids(cfgDir);
  if (list.some((e) => e.pid === pid)) writePids(cfgDir, list.filter((e) => e.pid !== pid));
}

export function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e && e.code === 'EPERM'; }
}

// 트리째 종료. Windows: taskkill /T /F (.cmd 는 cmd.exe 가 감싸서 그 아래 node 까지 죽여야 한다).
// POSIX: 띄울 때 detached 로 새 프로세스 그룹을 만들었으므로 그룹째(-pid). 그룹이 아니면 그 pid 만.
export function killTree(pid: number, platform = process.platform): Promise<void> {
  if (platform === 'win32') {
    return new Promise((resolve) => {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    });
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 이미 없음 */ } }
  return Promise.resolve();
}

// pid 가 사라질 때까지 기다린다(최대 ms). 사라졌으면 true. 종료 신호·taskkill 은 실패해도 조용하니 이걸로 확인한다
export async function waitGone(pid: number, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (isAlive(pid)) {
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
}

// 두 번째 신호 등 기다릴 수 없을 때. Windows 는 taskkill 을 띄우기만 한다
export function killTreeNow(pid: number, platform = process.platform) {
  if (platform === 'win32') {
    try { spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {}); } catch { /* 무시 */ }
    return;
  }
  void killTree(pid, platform);
}

// ── AI 가 배경에 띄운 명령 ──
// claude 는 끝날 때 배경 명령(Bash run_in_background)을 남긴다. 그 명령은 자기 프로세스 그룹이라 그룹째 죽여도 안 죽고,
// claude 가 끝나면 부모가 바뀌어 찾을 수 없다. 그래서 끝내기 전에 자손을 적어 두고, 끝난 뒤 아직 있는 것만 끝낸다.
// 띄운 셸이 먼저 끝난 것(`cmd &`)은 claude 의 자손이 아니게 돼서 못 찾는다.
export interface Proc { pid: number; ppid: number; pgid: number | null; start: string }  // start: 같은 프로세스인지 대조할 글자. Windows 는 FileTime 숫자, 그 밖은 lstart
let reading: Promise<Proc[] | null> | null = null;
// 지금 도는 프로세스 모두. 못 읽으면 null. 동시에 부르면 한 번만 읽는다(Windows PowerShell 은 1초쯤 걸린다)
export function listProcs(platform: NodeJS.Platform = process.platform): Promise<Proc[] | null> {
  return reading ??= (async () => {
    const win = platform === 'win32';
    const out = win
      ? await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.CreationDate } | ForEach-Object { '' + $_.ProcessId + ' ' + $_.ParentProcessId + ' 0 ' + $_.CreationDate.ToFileTimeUtc() }"])
      : await run('ps', ['-A', '-o', 'pid=,ppid=,pgid=,lstart='], { ...process.env, LC_ALL: 'C', LANG: 'C' });
    const list = out.split(/\r?\n/).flatMap((l) => { const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(l); return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: win ? null : Number(m[3]), start: m[4] }] : []; });
    return list.length ? list : null;
  })().finally(() => { reading = null; });
}
// root 의 자손과, 그 자손의 그룹에 남은 것. Windows 는 부모가 죽어도 부모 번호가 그대로라, 부모보다 먼저 뜬 것은 번호를 물려받은 남의 부모다.
// 부모가 목록에 없으면(막 끝났거나 목록을 읽은 뒤에 떴다) 대조할 수 없으니 아무것도 고르지 않는다
export function descendants(all: Proc[], root: number): Proc[] {
  const mine = new Map<number, Proc | null>([[root, all.find((p) => p.pid === root) ?? null]]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of all) {
      if (mine.has(p.pid)) continue;
      const parent = mine.get(p.ppid);
      const child = mine.has(p.ppid) && (p.pgid !== null || (!!parent && Number(p.start) >= Number(parent.start)));
      if (child || (p.pgid !== null && mine.has(p.pgid))) { mine.set(p.pid, p); grew = true; }
    }
  }
  mine.delete(root);
  return [...mine.values()].filter((p) => p !== null);
}
// 적어 둔 것 중 아직 있는 것만 끝낸다. 그사이 번호를 물려받은 남의 것은 시작 시각이 달라서 안 건드린다. 못 읽으면 아무것도 안 한다
export async function endLeftovers(was: Proc[], platform: NodeJS.Platform = process.platform, list = listProcs): Promise<void> {
  if (!was.some((p) => isAlive(p.pid))) return;
  const now = new Map((await list(platform) ?? []).map((p) => [p.pid, p.start]));
  for (const p of was) if (now.get(p.pid) === p.start) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* 그사이 끝남 */ } }
}

// Windows PowerShell 한 줄 읽기. PC 가 바쁘면 실패(빈 값)할 수 있어, 그 pid 가 살아 있으면 한 번 더 읽는다
async function readPowerShell(pid: number, command: string): Promise<string> {
  const read = async () => (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command])).trim();
  return (await read()) || (isAlive(pid) ? await read() : '');
}

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, encoding: 'utf8', timeout: 15000, ...(env ? { env } : {}) }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

// Linux 클록 틱(/proc/N/stat 의 시작 시각 단위). getconf 를 한 번만 부른다(없으면 100)
let clkTck: Promise<number> | null = null;
function linuxClkTck(): Promise<number> {
  clkTck ??= run('getconf', ['CLK_TCK']).then((o) => { const n = parseInt(o.trim(), 10); return n > 0 ? n : 100; });
  return clkTck;
}

// 그 pid 의 OS 시작 시각(유닉스 ms). 못 읽으면 null(없는 pid 포함).
// Linux: /proc/stat btime + /proc/N/stat 22번째 칸(부팅 뒤 클록 틱). mac: ps -o lstart=.
// Windows: PowerShell (Get-Process).StartTime.ToFileTimeUtc() (1601년부터 100ns).
export async function procStartTime(pid: number, platform = process.platform): Promise<number | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (platform === 'win32') {
    const out = await readPowerShell(pid, `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToFileTimeUtc()`);
    if (!/^\d+$/.test(out)) return null;
    return Number(BigInt(out) / 10000n - 11644473600000n);
  }
  if (platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' '); // 3번째 칸(state)부터
      const ticks = Number(rest[22 - 3]);
      const btime = /^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat', 'utf8'));
      if (!Number.isFinite(ticks) || !btime) return null;
      return Number(btime[1]) * 1000 + Math.round((ticks * 1000) / (await linuxClkTck()));
    } catch { return null; }
  }
  const out = (await run('ps', ['-p', String(pid), '-o', 'lstart='], { ...process.env, LC_ALL: 'C', LANG: 'C' })).trim();
  const t = out ? Date.parse(out) : NaN;
  return Number.isFinite(t) ? t : null;
}

// 그 pid 가 claude 인가 (pid 재사용으로 남의 프로세스를 죽이지 않게).
// Linux: /proc/N/cmdline 전체(npm 설치는 node …/claude-code/cli.js). mac: ps comm.
// Windows: tasklist 이미지 이름. npm 설치 claude.cmd 는 우리가 띄운 pid 가 cmd.exe 라 이름에 claude 가 없다 →
// cmd.exe 일 때만 PowerShell 로 명령줄을 읽어 claude 가 들어 있는지 본다.
// Plenum 채팅 claude 의 명령줄인가: 채팅만 쓰는 인자(stream-json 입력 + --permission-prompt-tool stdio)가 있고,
// Claude 데스크톱 앱(Windows %LOCALAPPDATA%\AnthropicClaude\app-*\claude.exe, macOS Claude.app)이 아니다.
// 이름만 claude 인 프로세스(데스크톱 앱, 사용자가 터미널에서 띄운 claude)는 고아 정리가 절대 건드리지 않는다(재혁 요구 2026-11-13).
export function isPlenumChatCommandLine(cl: string): boolean {
  if (!cl) return false;
  if (/AnthropicClaude|Claude\.app\/Contents/i.test(cl)) return false;
  // 인자와 값 사이: 공백·= 뿐 아니라 따옴표도 — Windows .cmd(npm claude.cmd)는 commandFor 가 인자마다 따옴표로 감싸 cmd.exe 명령줄이 "--input-format" "stream-json" 꼴이 된다(CI #17 windows 에서 잡힘)
  return /--input-format["'\s=]+stream-json/.test(cl) && /--permission-prompt-tool["'\s=]+stdio/.test(cl);
}

// 우리가 붙인 표시(launch.ts chatMark). 채팅마다 다른 UUID 라 이 글자가 명령줄에 있으면 우리가 띄운 그 프로세스다
const isMark = (match: string | undefined): match is string => /^--plenum-chat=[\w-]{8,}$/.test(match ?? '');
// claude 의 표시: 채팅마다 다른 UUID 가 이름인 훅 설정 파일(--settings …/hooks/<chatId>.json)
const CLAUDE_MARK = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/i;
const hasMark = (e: PidEntry) => (e.kind === 'acp' ? isMark(e.match) : CLAUDE_MARK.test(e.match ?? ''));
// PID 기록의 프로세스가 맞는 명령줄인가
function isOurs(e: PidEntry, cl: string): boolean {
  return e.kind === 'acp' ? !!e.match && cl.includes(e.match) : isPlenumChatCommandLine(cl) && (!e.match || cl.includes(e.match));
}

// Windows: 지금 도는 채팅 claude 모두. 못 읽으면 null. 명령줄은 ASCII 만 남긴다(PowerShell 출력은 UTF-8 이 아니다. 대조하는 글자는 모두 ASCII)
export interface Found { pid: number; cl: string }
export async function runningChats(): Promise<Found[] | null> {
  const command = "Get-CimInstance Win32_Process -Filter 'CommandLine LIKE ''%--permission-prompt-tool%''' -ErrorAction Stop | Where-Object { $_.ProcessId -ne $PID } | ForEach-Object { [string]$_.ProcessId + ' ' + ($_.CommandLine -replace '[^\\x20-\\x7e]', '?') }; 'end'";
  for (let i = 0; i < 2; i++) {
    const lines = (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command])).split(/\r?\n/).filter((l) => l.trim());
    if (lines.pop()?.trim() !== 'end') continue;     // 끝 표시가 없으면 못 읽은 것이다("하나도 없다"와 구분)
    return lines.flatMap((l) => { const m = /^(\d+) (.*)$/.exec(l); return m ? [{ pid: Number(m[1]), cl: m[2] }] : []; });
  }
  return null;
}

// 못 읽으면(명령 실패·빈 값) null — "claude 가 아니다"와 구분한다
export async function commandLine(pid: number, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform === 'win32') {
    return (await readPowerShell(pid, `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`)) || null;
  }
  if (platform === 'linux') {
    try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim() || null; } catch { return null; }
  }
  return (await run('ps', ['-p', String(pid), '-o', 'command='])).trim() || null;
}

// 소유 서버가 살아 있나: pid 가 살아 있고 지금 그 pid 의 시작 시각이 ownerStart 와 같다(±2초).
// 기록이 없거나 지금 시각을 못 읽으면 살아 있다고 본다(남의 채팅을 죽이지 않게)
async function ownerAlive(e: PidEntry, platform: NodeJS.Platform, startTime: (pid: number, platform: NodeJS.Platform) => Promise<number | null>): Promise<boolean> {
  if (e.ownerPid === null || e.ownerPid === process.pid || !isAlive(e.ownerPid)) return false;
  if (e.ownerStart === null) return true;
  const now = await startTime(e.ownerPid, platform);
  return now === null || Math.abs(now - e.ownerStart) <= START_SLACK_MS;
}

// PID 파일의 고아를 정리한다. 정리한 수를 돌려준다.
// - 소유 서버가 살아 있으면 건너뛰고 항목도 남긴다(그 서버의 채팅)
// - 소유 서버가 없으면: 지금 시작 시각이 기록과 같고(±2초) claude 일 때만 트리째 종료하고 항목을 지운다
// - 지금 시작 시각이나 명령줄을 못 읽으면 죽이지 않고 항목도 남긴다(다음 정리 때 다시 본다)
// - 종료를 시켰는데 안 죽었으면(taskkill 실패) 항목을 남기고 정리한 수에도 안 센다
// - 표시(ACP --plenum-chat=…, claude 훅 설정 파일 이름)가 명령줄에 있으면 정리한다(시작 시각을 못 적었어도). ACP 인데 표시를 못 붙이는 것은 이름만으로 알 수 없으니
//   적어 둔 시작 시각이 지금과 같을 때만 정리하고, 못 적었거나 다르면 기록만 지운다
// - Windows 의 claude: 적어 둔 pid 가 없어졌어도 표시가 있는 claude 를 찾아 정리한다. npm 설치 claude.cmd 는 적어 둔 pid 가 감싼 cmd.exe 이고,
//   서버가 강제로 꺼지면 바로 아래 자식(cmd.exe)만 같이 죽고 그 안의 claude.exe 는 남는다(node 의 job 은 자식까지만 묶는다)
// - 프로세스가 없거나, 기록이 없거나, 시작 시각이 다르거나(pid 재사용), claude 가 아니면 죽이지 않고 항목만 지운다
// 마지막에 파일을 다시 읽어 이번에 지우기로 한 항목만 뺀다 — 그사이 다른 서버가 바꾼 것(지움·더함·procStart 채움)은 그대로
// startTime·cmdLine·kill·scan 은 테스트가 바꾼다(Windows PowerShell 이 못 읽는 경우, taskkill 이 실패하는 경우 흉내)
export async function cleanupOrphans(
  cfgDir: string, platform = process.platform,
  startTime: (pid: number, platform: NodeJS.Platform) => Promise<number | null> = procStartTime,
  cmdLine: (pid: number, platform: NodeJS.Platform) => Promise<string | null> = commandLine,
  kill: (pid: number, platform: NodeJS.Platform) => Promise<void> = killTree,
  scan: () => Promise<Found[] | null> = runningChats,
): Promise<number> {
  const list = readPids(cfgDir);
  const key = (e: PidEntry) => `${e.pid}:${e.ownerPid}`;
  const drop = new Set<string>();
  let n = 0;
  let chats: Promise<Found[] | null> | null = null;   // 필요할 때 한 번만 읽는다
  // 적어 둔 pid 는 우리 프로세스가 아니다(없어졌거나 남이 물려받음). 감싼 cmd.exe 만 죽었을 수 있으니 안의 것을 찾아본다
  const wrapperGone = async (e: PidEntry) => {
    if (platform === 'win32' && e.kind !== 'acp' && hasMark(e)) {
      const all = await (chats ??= scan());
      if (!all) return;                              // 못 읽었다 → 항목을 남기고 다음 정리 때 다시
      let killed = false;
      for (const c of all.filter((x) => isOurs(e, x.cl))) {
        const cl = isAlive(c.pid) ? await cmdLine(c.pid, platform) : null;   // 죽이기 직전 마지막 확인(아래와 같다)
        if (cl === null && isAlive(c.pid)) return;
        if (cl === null || !isOurs(e, cl)) continue;
        await kill(c.pid, platform);
        if (!(await waitGone(c.pid))) return;
        killed = true;
      }
      if (killed) n++;
    }
    drop.add(key(e));
  };
  for (const e of list) {
    if (await ownerAlive(e, platform, startTime)) continue;
    if (e.pid === process.pid || !isAlive(e.pid)) { await wrapperGone(e); continue; }
    // 시작 시각 기록이 없고(띄울 때 못 읽음·옛 모양) 표시도 없다: 대조할 수 없으니 안 죽이고 항목도 남긴다. 프로세스가 끝나면 위에서 지운다(재혁 결정)
    const marked = hasMark(e);
    if (e.procStart === null && !marked) { if (e.kind === 'acp') drop.add(key(e)); continue; }
    if (e.procStart !== null) {
      const now = await startTime(e.pid, platform);
      if (now === null && !marked) continue;
      if (now !== null && Math.abs(now - e.procStart) > START_SLACK_MS) { await wrapperGone(e); continue; }
    }
    // 죽이기 직전 마지막 확인: 지금 우리가 띄운 명령줄인가(npm 설치 claude.cmd 는 cmd.exe 가 감싸지만 명령줄에 인자가 그대로 있다).
    // 못 읽었으면 항목을 남긴다 — 지우면 살아 있는 고아를 다시는 못 찾는다
    const cl = await cmdLine(e.pid, platform);
    if (cl === null) { if (!isAlive(e.pid)) await wrapperGone(e); continue; }
    if (!isOurs(e, cl)) { await wrapperGone(e); continue; }
    await kill(e.pid, platform);
    if (!(await waitGone(e.pid))) continue; // 안 죽었다 → 다음 정리 때 다시
    drop.add(key(e));
    n++;
  }
  if (drop.size) writePids(cfgDir, readPids(cfgDir).filter((e) => !drop.has(key(e))));
  return n;
}
