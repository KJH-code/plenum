// claude 가 무엇을 지원하는지와 로그인. 노트북 2.1.248 에 --effort 가 없을 수 있다 → 없으면 화면이 노력도 칸을 숨긴다.
// --version·--help 를 셸 없이 돌린다(각 15초). 결과는 (찾은 경로 + 명령 설정 + 버전) 키로 캐시한다 — 업데이트하면 버전이 바뀌어 다시 본다.
import { spawn } from 'node:child_process';
import os from 'node:os';
import type { ProviderLogin } from './chatTypes.ts';
import { decodeOutput, resolveCommand, type Command, type CommandResult } from './open.ts';
import { killTree, killTreeNow, waitGone } from './proc.ts';
import type { ProviderConfig } from './provider/config.ts';
import { programFor } from './provider/launch.ts';

// hookEvents: --include-hook-events 가 있음(세션 허용 자동 허용의 폴더 훅, chat.ts). 노트북 2.1.248 에 있음(help 확인)
export interface ClaudeCaps { found: boolean; version: string | null; effort: boolean; hookEvents: boolean; tools?: true; timedOut?: true; broken?: string } // broken: --version 이 실패했다(까닭). 감지만 본다 — 채팅은 막지 않는다. tools: --tools 가 있음(읽기만 워커). timedOut: deadline 을 준 호출이 시간을 넘김

const cache = new Map<string, ClaudeCaps>();
const TIMEOUT_MS = 15000;
const PIPE_GRACE_MS = 2000; // 트리를 끝낸 뒤 출력 파이프가 닫히기를 기다리는 시간

// ── 확인하려고 잠깐 띄우는 프로세스 ──
// 서버를 끌 때 도는 것을 트리째 끝내고, 그 뒤로는 새로 띄우지 않는다
export function createProbes() {
  const pids = new Set<number>();
  let stopped = false;
  return {
    get stopped() { return stopped; },
    add(pid: number) { pids.add(pid); },
    delete(pid: number) { pids.delete(pid); },
    async shutdown(): Promise<void> {
      stopped = true;
      await Promise.all([...pids].map(async (pid) => { await killTree(pid); await waitGone(pid); }));
    },
    killNow() { stopped = true; for (const pid of pids) killTreeNow(pid); },
  };
}
export type Probes = ReturnType<typeof createProbes>;
export const STOPPING = '끄는 중이다';

// open.ts runCommand 처럼 끝까지(최대 timeoutMs) 돌린다. 다른 점: 도는 pid 를 probes 에 올려 두고, stdout 을 따로 준다
export function runProbe(c: Command, o: { cwd?: string; env: NodeJS.ProcessEnv; timeoutMs: number; probes?: Probes }): Promise<CommandResult & { stdout: string }> {
  return new Promise((resolve) => {
    const none = { code: null, output: '', stdout: '', timedOut: false };
    if (o.probes?.stopped) { resolve({ ...none, error: STOPPING }); return; }
    let child: ReturnType<typeof spawn>;
    try {
      // POSIX 는 새 프로세스 그룹 → killTree 가 그룹째 끝낸다
      child = spawn(c.cmd, c.args, { cwd: o.cwd, env: c.env ?? o.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: !!c.verbatim, detached: process.platform !== 'win32' });
    } catch (e: any) { resolve({ ...none, error: e.message }); return; }
    const { pid } = child;
    if (pid) o.probes?.add(pid);
    const all: Buffer[] = [];
    const out: Buffer[] = [];
    child.stdout!.on('data', (d: Buffer) => { all.push(d); out.push(d); });
    child.stderr!.on('data', (d: Buffer) => all.push(d));
    let timedOut = false;
    let grace: NodeJS.Timeout | undefined;
    const finish = (code: number | null, error?: string) => {
      clearTimeout(timer);
      clearTimeout(grace);
      if (pid) o.probes?.delete(pid);
      resolve({ code, output: decodeOutput(Buffer.concat(all)), stdout: decodeOutput(Buffer.concat(out)), timedOut, ...(error ? { error } : {}) });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      if (pid) void killTree(pid);
      grace = setTimeout(() => { child.stdout!.destroy(); child.stderr!.destroy(); child.unref(); finish(null); }, PIPE_GRACE_MS);
    }, o.timeoutMs);
    child.once('error', (e) => finish(null, `${c.cmd} 실행 실패: ${e.message}`));
    child.once('close', (code) => finish(code));
  });
}

// ── claude ──
// command: AI 설정의 명령(기본은 PATH 의 claude). deadline: 이 시각까지만 돌린다(프로바이더 감지, provider/detect.ts)
export interface ClaudeOptions { command?: ProviderConfig['command']; deadline?: number; probes?: Probes }
const DEFAULT: ProviderConfig['command'] = { bin: 'claude', args: [], env: {} };
const timeLeft = (deadline: number | undefined) => (deadline === undefined ? TIMEOUT_MS : Math.min(TIMEOUT_MS, Math.max(1, deadline - Date.now())));

export async function claudeCaps(baseEnv: NodeJS.ProcessEnv = process.env, platform = process.platform, o: ClaudeOptions = {}): Promise<ClaudeCaps> {
  const command = o.command ?? DEFAULT;
  const env = { ...baseEnv, ...command.env };
  const resolved = resolveCommand(command.bin, env, platform);
  if (!resolved) return { found: false, version: null, effort: false, hookEvents: false };
  const ask = (arg: string) => runProbe(programFor(resolved, [...command.args, arg], platform, env), { env, timeoutMs: timeLeft(o.deadline), probes: o.probes });
  let v, h;
  try { v = await ask('--version'); } catch (e: any) { return { found: true, version: null, effort: false, hookEvents: false, broken: e.message }; }
  if (o.deadline !== undefined && v.timedOut) return { found: true, version: null, effort: false, hookEvents: false, timedOut: true };
  const broken = v.timedOut || v.code === 0 ? {} : { broken: v.error ?? `종료 코드 ${v.code ?? '모름'}` };
  const version = /(\d+\.\d+\.\d+)/.exec(v.output)?.[1] ?? null;
  const key = JSON.stringify([resolved, command.args, command.env, version]);
  const hit = cache.get(key);
  if (hit) return { ...hit, ...broken };
  try { h = await ask('--help'); } catch { return { found: true, version, effort: false, hookEvents: false, ...broken }; }
  const caps: ClaudeCaps = { found: true, version, effort: /(^|\s)--effort\b/m.test(h.output), hookEvents: /(^|\s)--include-hook-events\b/m.test(h.output), ...(/^\s+--tools\b/m.test(h.output) ? { tools: true as const } : {}) };
  if (o.deadline !== undefined && h.timedOut) return { ...caps, ...broken, timedOut: true };
  // 실패(시간 초과·오류)는 캐시하지 않는다 — 다음에 다시 본다
  if (version && h.code === 0 && !h.timedOut) cache.set(key, caps);
  return { ...caps, ...broken };
}

// claude auth status 의 loggedIn 칸만 본다. 답에는 이메일 등이 같이 온다 → 다른 칸은 읽지도 남기지도 않는다.
// 답을 못 알아보면(모르는 명령·시간 초과·JSON 아님) unknown — 막지 않는다
export async function claudeLogin(baseEnv: NodeJS.ProcessEnv, platform: NodeJS.Platform, o: ClaudeOptions = {}): Promise<ProviderLogin> {
  const command = o.command ?? DEFAULT;
  const env = { ...baseEnv, ...command.env };
  const resolved = resolveCommand(command.bin, env, platform);
  if (!resolved) return 'unknown';
  try {
    const r = await runProbe(programFor(resolved, [...command.args, 'auth', 'status'], platform, env), { cwd: os.tmpdir(), env, timeoutMs: timeLeft(o.deadline), probes: o.probes });
    const loggedIn: unknown = JSON.parse(r.stdout)?.loggedIn;
    return loggedIn === true ? 'ok' : loggedIn === false ? 'needed' : 'unknown';
  } catch { return 'unknown'; }
}
