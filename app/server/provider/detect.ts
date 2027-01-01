// AI 마다 깔렸는지·버전·로그인을 본다. GET /api/providers 의 목록.
// claude 는 claudecaps(--version·--help·auth status), ACP 는 CLI --version + 어댑터에 initialize → auth/status 를 물어보고 끈다.
// 세션은 만들지 않는다(session/new 는 기록을 남긴다). 로그인 파일은 열지 않는다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderInfo, ProviderLogin, ProviderModel, ProviderProblem } from '../chatTypes.ts';
import { claudeCaps, claudeLogin, createProbes, runProbe, STOPPING, type ClaudeCaps, type Probes } from '../claudecaps.ts';
import { configDir } from '../config.ts';
import { killTree, waitGone } from '../proc.ts';
import { claudeCommand, loadProviders, loginGuide, PROVIDER_ID, type ProviderConfig } from './config.ts';
import { launchFor, notInstalled, programFor, type Launch } from './launch.ts';

const TIMEOUT_MS = 20000;    // 감지 한 번 전체. 컴퓨터를 켠 뒤 처음 뜨는 Codex 는 10초를 넘긴 적이 있다(백신 검사가 끼면 더 걸린다)
const CACHE_MS = 30000;
const KILL_GRACE_MS = 2000;  // runProbe 가 시간 초과 뒤 파이프를 기다리는 시간
const MAX_LINE = 1024 * 1024;

export interface DetectOptions { cfgDir?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; timeoutMs?: number; beforeFresh?: () => Promise<void> } // beforeFresh: 새로 확인하기 전에 할 일(방금 깔린 프로그램의 PATH 읽기)
type Found = Omit<ProviderInfo, 'models' | 'effortSelect'> & { effort: boolean | null }; // effort null = 모델 목록을 보고 정한다

// ── 받아 둔 모델 목록 (<설정 폴더>/provider-models.json, { [id]: { receivedAt, models } }) ──
const MODELS_FILE = 'provider-models.json';
interface Remembered { receivedAt: number; models: ProviderModel[] }

const isModel = (m: any): m is ProviderModel => !!m && typeof m.id === 'string' && typeof m.label === 'string' && Array.isArray(m.efforts) && m.efforts.every((e: unknown) => typeof e === 'string') && typeof m.isDefault === 'boolean';

function readModels(cfgDir: string): Record<string, Remembered> {
  const out: Record<string, Remembered> = {};
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(cfgDir, MODELS_FILE), 'utf8'));
    for (const [id, v] of Object.entries<any>(raw)) {
      if (PROVIDER_ID.test(id) && v && Array.isArray(v.models)) out[id] = { receivedAt: Number(v.receivedAt) || 0, models: v.models.filter(isModel) };
    }
  } catch { /* 없거나 깨짐 */ }
  return out;
}

// 채팅을 시작해 드라이버가 받은 진짜 목록을 적어 둔다. 다음 목록부터 나온다. 빈 목록은 받은 것이 없는 것으로 보고 무시한다
export function rememberModels(id: string, models: ProviderModel[], cfgDir = configDir()): void {
  const list = models.filter(isModel).map((m) => ({ id: m.id, label: m.label, efforts: m.efforts, isDefault: m.isDefault }));
  if (!PROVIDER_ID.test(id) || !list.length) return;
  const all = { ...readModels(cfgDir), [id]: { receivedAt: Date.now(), models: list } };
  const sorted = Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.mkdirSync(cfgDir, { recursive: true });
  const file = path.join(cfgDir, MODELS_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(sorted, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

// ── ACP 에 물어보기 ─────────────────────────────────────
class RpcError extends Error {
  constructor(readonly code: unknown, message: string) { super(message); }
}

// 띄우고 → 묻고 → 어떻게 끝나든 트리째 끝낸다. 실패하면 이유를 던진다
async function askLogin(l: Launch, timeoutMs: number, probes: Probes): Promise<ProviderLogin> {
  if (probes.stopped) throw new Error(STOPPING);
  const child = spawn(l.cmd, l.args, {
    cwd: os.tmpdir(), env: l.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: !!l.verbatim,
    detached: process.platform !== 'win32', // 새 프로세스 그룹 → killTree 가 그룹째 끝낸다
  });
  if (child.pid) probes.add(child.pid);
  const waiting = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
  let fail!: (e: Error) => void;
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  failed.catch(() => {});
  const timer = setTimeout(() => fail(new Error('응답이 없다')), timeoutMs);
  child.once('error', (e) => fail(new Error(`실행이 안 된다: ${e.message}`)));
  child.once('exit', (code, signal) => fail(new Error(`바로 끝났다(${signal ?? code})`)));
  child.stdin.on('error', () => {}); // 먼저 죽은 프로세스에 쓰기 — 위 exit 가 알린다
  let buf = '';
  child.stdout.setEncoding('utf8').on('data', (d: string) => {
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop()!;
    if (buf.length > MAX_LINE) { buf = ''; fail(new Error('응답이 너무 길다')); }
    for (const line of lines) {
      let m: any;
      try { m = JSON.parse(line); } catch { continue; } // JSON 이 아닌 줄(로그)은 넘긴다. 끝내 답이 없으면 시간 초과
      if (!m || m.method !== undefined) continue;       // 알림·상대가 거는 요청
      const w = waiting.get(m.id);
      if (!w) continue;
      waiting.delete(m.id);
      if (m.error) w.reject(new RpcError(m.error.code, String(m.error.message ?? '오류'))); else w.resolve(m.result);
    }
  });
  let n = 0;
  const call = (method: string, params: unknown) => Promise.race([failed, new Promise<any>((resolve, reject) => {
    const id = ++n;
    waiting.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  })]);
  try {
    await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    try {
      const state = (await call('auth/status', {}))?.state;
      return state === 'authenticated' ? 'ok' : state === 'unauthenticated' ? 'needed' : state === 'not_required' ? 'not-required' : 'unknown';
    } catch (e) {
      if (e instanceof RpcError && e.code === -32601) return 'unknown'; // auth/status 를 모르는 하네스
      if (e instanceof RpcError && e.code === -32000) return 'needed';  // Authentication required
      throw e;
    }
  } finally {
    clearTimeout(timer);
    if (child.pid) {
      await killTree(child.pid);
      await waitGone(child.pid, 500);
      probes.delete(child.pid);
    }
    child.stdout.destroy();
  }
}

// ── 프로바이더 하나 ─────────────────────────────────────
export const parseVersion = (s: string): string | null => /(\d+\.\d+\.\d+)/.exec(s)?.[1] ?? null;
export function older(a: string, b: string): boolean {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  const i = x.findIndex((v, k) => v !== y[k]);
  return i >= 0 && x[i] < y[i];
}

// 사용자가 터미널에서 쳐 볼 명령. codex-acp 는 앱에 든 어댑터라 칠 수 없다 → 본체 이름
const typed = (cfg: ProviderConfig, args: string[]): string => {
  const words = cfg.driver === 'claude-stream' ? [cfg.command.bin, ...cfg.command.args] : [cfg.oneshot?.bin ?? (cfg.command.bin === 'codex-acp' ? 'codex' : cfg.command.bin)];
  return [...words, ...args].map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(' ');
};

async function detectOne(cfg: ProviderConfig, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, timeoutMs: number, probes: Probes): Promise<Found> {
  const deadline = Date.now() + timeoutMs;
  const found: Found = { id: cfg.id, name: cfg.name, installed: false, version: null, minVersion: cfg.minVersion ?? null, login: 'unknown', problem: null, hint: null, warnings: cfg.warnings, effort: null };
  const stop = (problem: ProviderProblem, hint: string): Found => ({ ...found, problem, hint });
  const failed = (why: string) => stop('failed', `${cfg.name} 상태를 확인하지 못했다(${why}). 터미널에서 ${typed(cfg, ['--version'])} 이 되는지 보고 다시 확인한다`);

  if (cfg.driver === 'claude-stream') {
    // 버전이 낮은 것은 문제로 치지 않는다 — 채팅이 시작할 때 알림으로 알려 준다
    const o = { command: cfg.command, deadline: deadline - Math.min(KILL_GRACE_MS, timeoutMs / 4), probes };
    const [caps, login] = await Promise.all([claudeCaps(env, platform, o), claudeLogin(env, platform, o)]);
    if (!caps.found) return { ...stop('not-installed', notInstalled(cfg, platform).hint), effort: false };
    Object.assign(found, { installed: true, version: caps.version, effort: caps.effort, login });
    if (caps.broken) return stop('failed', `${cfg.name} 가 켜지지 않는다(${caps.broken}). 터미널에서 ${typed(cfg, ['--version'])} 이 되는지 보고 다시 확인한다`);
    if (caps.timedOut) return failed('응답이 없다');
    return login === 'needed' ? stop('login', loginGuide(cfg, platform)) : found;
  }

  const l = launchFor(cfg, { env, platform });
  if ('problem' in l) return stop(l.problem, l.hint);
  found.installed = true;
  let v;
  try {
    v = await runProbe(programFor(l.cli, ['--version'], platform, l.env), { cwd: os.tmpdir(), env: l.env, timeoutMs: Math.max(1, timeoutMs - Math.min(KILL_GRACE_MS, timeoutMs / 4)), probes });
  } catch (e: any) { return failed(e.message); }
  if (v.timedOut) return failed('응답이 없다');
  if (v.error) return failed(v.error);
  if (v.code === 0) found.version = parseVersion(v.output);
  if (found.version && cfg.minVersion && older(found.version, cfg.minVersion)) {
    return stop('old-version', `${cfg.name} 를 ${cfg.minVersion} 이상으로 올린다(지금 ${found.version})`);
  }
  try {
    found.login = await askLogin(l, Math.max(1, deadline - Date.now() - Math.min(500, timeoutMs / 4)), probes);
  } catch (e: any) {
    const { check } = cfg.auth;
    const line = check ? [check.bin ?? cfg.command.bin, ...check.args].join(' ') : null;
    return stop('failed', `${cfg.name} 의 로그인을 확인하지 못했다(${e.message}). ${line ? `터미널에서 ${line} 명령으로 로그인됐는지 보고 다시 확인한다` : '잠시 뒤 다시 확인한다'}`);
  }
  if (found.login === 'needed') return stop('login', loginGuide(cfg, platform));
  return found;
}

// ── 목록 ───────────────────────────────────────────────
export interface ProviderList { providers: ProviderInfo[]; warnings?: string[] } // warnings: 통째로 버린 새 설정 파일(있을 때만)

export function createProviders(o: DetectOptions = {}) {
  const { env = process.env, cfgDir = configDir(o.env), platform = process.platform, timeoutMs = TIMEOUT_MS } = o;
  type Result = { list: { found: Found; cfg: ProviderConfig }[]; warnings: string[] };
  let cache: { at: number; result: Result } | null = null;
  let running: Promise<Result> | null = null;
  let runningFresh = false;                 // 도는 확인이 fresh 로 시작한 것
  let next: Promise<Result> | null = null;  // 도는 확인이 끝나면 이어서 할 fresh 확인
  const probes = createProbes();

  async function run(fresh: boolean): Promise<Result> {
    if (fresh) await o.beforeFresh?.();
    const { providers, warnings } = loadProviders(cfgDir);
    const list = await Promise.all(providers.map(async (cfg) => ({ cfg, found: await detectOne(cfg, env, platform, timeoutMs, probes) })));
    const result = { list, warnings };
    cache = { at: Date.now(), result };
    return result;
  }
  function start(fresh: boolean): Promise<Result> {
    if (!running) { runningFresh = fresh; running = run(fresh).finally(() => { running = null; }); }
    return running;
  }
  // 도는 확인은 로그인하기 전 상태를 봤을 수 있다 → 끝난 뒤 한 번 더. 겹친 fresh 끼리는 하나를 같이 쓴다
  function again(): Promise<Result> {
    if (!running || runningFresh) return start(true);
    const once = () => { next = null; return start(true); };
    return next ??= running.then(once, once);
  }

  return {
    claude: (): Promise<ClaudeCaps> => claudeCaps(env, platform, { command: claudeCommand(cfgDir), probes }),
    shutdown: probes.shutdown,
    killNow: probes.killNow,
    // 겹친 요청은 도는 감지 하나를 같이 기다린다. 모델 목록은 캐시하지 않고 부를 때마다 읽는다
    async list(fresh = false): Promise<ProviderList> {
      const hit = !running && !fresh && cache && Date.now() - cache.at < CACHE_MS ? cache.result : null;
      const { list, warnings } = hit ?? await (fresh ? again() : start(false));
      const remembered = readModels(cfgDir);
      const providers = list.map(({ found: { effort, ...info }, cfg }): ProviderInfo => {
        // 사용자가 설정에 적은 모델이 받아 둔 목록보다 먼저다
        const models = !cfg.userModels && remembered[cfg.id]?.models.length
          ? remembered[cfg.id].models
          : cfg.models.map((m) => ({ id: m.id, label: m.label ?? m.id, efforts: m.efforts ?? [], isDefault: m.default === true }));
        return { ...info, models, effortSelect: cfg.capabilities?.effortSelect !== false && (effort ?? models.some((m) => m.efforts.length > 0)) };
      });
      return { providers, ...(warnings.length ? { warnings } : {}) };
    },
  };
}
