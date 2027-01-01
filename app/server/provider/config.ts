// AI(프로바이더) 설정 읽기. 1단 app/providers/<id>.json(앱과 함께 배포) 위에 2단 <설정 폴더>/providers/<id>.json(사용자)을 키 단위로 덮어쓴다.
// 키 하나가 틀리면 그 키만 버리고 경고한다. 파일을 통째로 버리는 것은 JSON 이 깨졌거나 id·driver·command 가 틀릴 때뿐이다. 모르는 키는 무시한다.
// 형식: docs/research/multi-model-step0.md I절. 같은 파일을 플러그인 스크립트도 $PLENUM_APP_DIR/providers/ 에서 읽는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OptionTable } from './acp.ts';
import type { Capabilities, DriverKind, ProviderId } from './events.ts';

// app/ 의 절대 경로. 띄우는 자식 프로세스에 PLENUM_APP_DIR 로 넘긴다
export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const APP_VERSION: string = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')).version;

export interface ProviderConfig {
  id: ProviderId;
  name: string;
  driver: DriverKind;
  command: { bin: string; args: string[]; env: Record<string, string> };
  oneshot?: { bin: string; args: string[]; sandbox: { implement: string; review: string }; output: 'jsonl-events' | 'last-message'; timeoutSec: number };
  install?: { npm: string; role: 'cli' | 'adapter' | 'schema'; watch: string }[];
  minVersion?: string;       // CLI(oneshot.bin, 없으면 command.bin)의 버전. 어댑터 버전 아님
  models: { id: string; label?: string; efforts?: string[]; default?: boolean }[];
  userModels?: true;         // models 를 사용자가 2단에 적었다(빈 목록은 안 적은 것으로 본다)
  permissionMode?: string;   // ACP 세션 모드 id. 새 세션·이어하기마다 첫 글보다 먼저 정한다. 못 정하면 채팅을 시작하지 않는다. 없으면 어댑터 기본
  workerModes?: { read: string; write: string }; // 맡긴 일(워커)의 승인 방식: 읽기만 · 도는 폴더 안에서는 안 묻고 쓰기. 없으면 워커로 쓸 수 없다
  sandboxEnv?: string;       // 샌드박스 설정을 JSON 으로 받는 환경 변수 이름(provider/sandbox.ts). Codex 어댑터만 안다
  modelArg?: string[];
  effortArg?: string[];
  capabilities?: Partial<Capabilities>;
  auth: { check?: { bin?: string; args: string[]; stream: 'stdout' | 'stderr' | 'both'; okPattern: string }; loginHint?: string; allowMethods?: string[] };
  limits: { policy: 'hard-only' | 'any' | 'never'; windows?: string[]; stopBelowPct?: number };
  worker?: { permission: 'reject-all' | 'allow-in-worktree'; worktree: boolean; timeoutSec: number };
  docs?: string[];
  warnings: string[];        // 버린 키·버린 2단 파일
}
// warnings: 어느 프로바이더에도 붙일 수 없는 경고(버린 새 파일)
export interface LoadedProviders { providers: ProviderConfig[]; warnings: string[] }

type Obj = Record<string, unknown>;
type Check = (v: unknown) => boolean;
interface Shape { [key: string]: Check | Shape }

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str: Check = (v) => typeof v === 'string' && v.trim() !== '';
const bool: Check = (v) => typeof v === 'boolean';
const strings: Check = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const positive: Check = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const oneOf = (...list: string[]): Check => (v) => typeof v === 'string' && list.includes(v);
const optional = (c: Check): Check => (v) => v === undefined || c(v);
// PATH 에서 찾을 이름이거나 절대 경로. 상대 경로는 서버 cwd 기준이 돼서 엉뚱한 곳이 된다
const bin: Check = (v) => str(v) && (!/[\\/]/.test(v as string) || path.isAbsolute(v as string));
const regex: Check = (v) => { if (!str(v)) return false; try { new RegExp(v as string); return true; } catch { return false; } };
const version: Check = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);
const models: Check = (v) => Array.isArray(v) && v.every((m) => isObj(m) && str(m.id) && optional(str)(m.label) && optional(strings)(m.efforts) && optional(bool)(m.default));
const install: Check = (v) => Array.isArray(v) && v.every((m) => isObj(m) && str(m.npm) && oneOf('cli', 'adapter', 'schema')(m.role) && str(m.watch));

const CAPABILITIES: (keyof Capabilities)[] = ['session', 'permissionCards', 'resume', 'oneshot', 'questionCards', 'interrupt', 'usageWindows', 'tokenUsage', 'allowForSession', 'modelSelect', 'effortSelect', 'jsonOutput'];

// id·driver·command 말고 나머지 키. 안쪽 키도 하나씩 본다
const SHAPE: Shape = {
  schema: (v) => v === 1,
  name: str,
  oneshot: { bin, args: strings, sandbox: { implement: str, review: str }, output: oneOf('jsonl-events', 'last-message'), timeoutSec: positive },
  install,
  minVersion: version,
  models,
  permissionMode: str,
  workerModes: { read: str, write: str },
  sandboxEnv: (v) => typeof v === 'string' && /^[A-Z][A-Z0-9_]*$/.test(v),
  modelArg: strings,
  effortArg: strings,
  capabilities: Object.fromEntries(CAPABILITIES.map((k) => [k, bool])),
  auth: { check: { bin, args: strings, stream: oneOf('stdout', 'stderr', 'both'), okPattern: regex }, loginHint: str, allowMethods: strings },
  limits: { policy: oneOf('hard-only', 'any', 'never'), windows: strings, stopBelowPct: (v) => typeof v === 'number' && v >= 0 && v <= 100 },
  worker: { permission: oneOf('reject-all', 'allow-in-worktree'), worktree: bool, timeoutSec: positive },
  docs: strings,
};
const COMMAND: Shape = { bin, args: strings, env: (v) => isObj(v) && Object.values(v).every((x) => typeof x === 'string') };
// 덮어쓴 뒤에도 이 칸이 비면 블록을 통째로 못 쓴다
const REQUIRED: [string, string[]][] = [
  ['oneshot', ['bin', 'args', 'sandbox.implement', 'sandbox.review', 'output', 'timeoutSec']],
  ['auth.check', ['args', 'stream', 'okPattern']],
  ['worker', ['permission', 'worktree', 'timeoutSec']],
  ['workerModes', ['read', 'write']],
];

// 받기만 하고 쓰는 코드가 없는 칸. 사용자가 적으면 알려 준다. 플러그인 워커가 읽는 칸(oneshot·worker·limits·auth.check)은 넣지 않는다
const UNUSED = ['install', 'modelArg', 'effortArg', ...CAPABILITIES.filter((k) => k !== 'effortSelect').map((k) => `capabilities.${k}`), 'auth.allowMethods', 'docs'];

export const PROVIDER_ID = /^[a-z0-9-]+$/;

// 아는 키만 골라 담는다. 틀린 키의 이름은 bad 에
function pick(raw: Obj, shape: Shape, bad: string[], at = ''): Obj {
  const out: Obj = {};
  for (const [key, rule] of Object.entries(shape)) {
    if (!Object.hasOwn(raw, key)) continue;
    const v = raw[key];
    if (typeof rule === 'function') { if (rule(v)) out[key] = v; else bad.push(at + key); }
    else if (isObj(v)) out[key] = pick(v, rule, bad, `${at}${key}.`);
    else bad.push(at + key);
  }
  return out;
}

// 객체는 키 단위로 합치고 배열·값은 바꾼다
function merge(base: Obj, over: Obj): Obj {
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj(out[k]) ? merge(out[k] as Obj, v) : v;
  return out;
}

const at = (o: Obj, dotted: string): unknown => dotted.split('.').reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), o);

interface Tier { id: string; value: Obj; warnings: string[] }
// base 가 있으면 driver·command 를 생략할 수 있다(덮어쓰는 키만 적는다). 파일을 버려야 하면 이유를 던진다
function readTier(file: string, id: string, hasBase: boolean): Tier {
  let raw: unknown;
  // 메모장이 붙이는 BOM 은 떼고 읽는다
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e: any) { throw new Error(e instanceof SyntaxError ? 'JSON 이 깨졌다' : `읽지 못했다(${e.code ?? e.message})`); }
  if (!isObj(raw)) throw new Error('JSON 객체가 아니다');
  if (typeof raw.id !== 'string' || !PROVIDER_ID.test(raw.id)) throw new Error('id 가 틀렸다(소문자·숫자·- 만)');
  if (raw.id !== id) throw new Error(`id "${raw.id}" 가 파일 이름과 다르다`);
  if (raw.driver === undefined ? !hasBase : !oneOf('claude-stream', 'acp')(raw.driver)) throw new Error('driver 가 틀렸다(claude-stream 또는 acp)');
  const bad: string[] = [];
  let command: Obj | undefined;
  if (raw.command !== undefined) {
    if (!isObj(raw.command)) throw new Error('command 가 틀렸다');
    command = pick(raw.command, COMMAND, bad, 'command.');
    if (bad.length) throw new Error(`${bad.join(', ')} 가 틀렸다`);
  }
  if (!hasBase && !command?.bin) throw new Error('command.bin 이 없다');
  const value = pick(raw, SHAPE, bad);
  return {
    id, warnings: bad.map((k) => `${k} 값이 틀려서 무시했다`),
    value: { ...value, id, ...(raw.driver !== undefined ? { driver: raw.driver } : {}), ...(command ? { command } : {}) },
  };
}

// <id>.options.json 은 AI 설정이 아니라 승인 선택지 표다(provider/acp.ts OptionTable)
function idsIn(dir: string): string[] {
  try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.options.json')).map((f) => f.slice(0, -5)).sort(); } catch { return []; }
}

function finish(value: Obj, warnings: string[]): ProviderConfig {
  const v = structuredClone(value) as any;
  for (const [block, keys] of REQUIRED) {
    const b = at(v, block);
    if (!isObj(b)) continue;
    const missing = keys.filter((k) => at(b, k) === undefined);
    if (!missing.length) continue;
    warnings.push(`${block} 에 ${missing.join(', ')} 가 없어서 무시했다`);
    if (block === 'auth.check') delete v.auth.check; else delete v[block];
  }
  delete v.schema;
  return {
    ...v,
    name: v.name ?? v.id,
    command: { bin: v.command.bin, args: v.command.args ?? [], env: v.command.env ?? {} },
    models: v.models ?? [],
    auth: v.auth ?? {},
    limits: { ...v.limits, policy: v.limits?.policy ?? 'hard-only' },
    warnings,
  };
}

// claude 가 맨 앞, 다음은 앱 기본, 그다음 사용자가 더한 것(각각 이름순)
export function loadProviders(cfgDir: string, appDir = APP_DIR): LoadedProviders {
  const found = new Map<string, Tier>();
  const loose: string[] = [];
  const userDir = path.join(cfgDir, 'providers');
  const dirs = [{ dir: path.join(appDir, 'providers'), label: '앱 설정' }, { dir: userDir, label: '내 설정' }];
  for (const { dir, label } of dirs) {
    for (const id of idsIn(dir)) {
      const base = found.get(id);
      const name = `${label} providers/${id}.json`;
      try {
        const t = readTier(path.join(dir, `${id}.json`), id, !!base);
        if (dir === userDir) {
          const unused = UNUSED.filter((k) => at(t.value, k) !== undefined);
          if (unused.length) t.warnings.push(`아직 쓰지 않는 칸: ${unused.join(', ')}`);
          if ((t.value.models as unknown[] | undefined)?.length) t.value.userModels = true;
        }
        const warnings = t.warnings.map((w) => `${name}: ${w}`);
        found.set(id, base ? { id, value: merge(base.value, t.value), warnings: [...base.warnings, ...warnings] } : { ...t, warnings });
      } catch (e: any) {
        (base ? base.warnings : loose).push(`${name}: ${e.message}. 이 파일을 쓰지 않는다`);
      }
    }
  }
  const providers = [...found.values()].map((t) => finish(t.value, t.warnings));
  providers.sort((a, b) => Number(b.id === 'claude') - Number(a.id === 'claude')); // 안정 정렬: 나머지 순서는 그대로
  return { providers, warnings: loose };
}

// 채팅·감지가 띄울 claude 명령(두 단을 합친 것)
export const claudeConfig = (cfgDir: string): ProviderConfig => loadProviders(cfgDir).providers.find((p) => p.id === 'claude')!;
export const claudeCommand = (cfgDir: string): ProviderConfig['command'] => claudeConfig(cfgDir).command;

// 화면의 단추로 깔고 로그인할 수 있는 곳인가(server/setup.ts 가 해 준다). 터미널을 쓰라는 말 대신 단추가 있는 곳을 알려 준다
export const SETUP_PLACE = '설정 › AI 연결에서';
export const hasSetup = (id: string, platform: NodeJS.Platform): boolean => platform === 'win32' && (id === 'claude' || id === 'codex');
// 로그인하는 법(명사로 끝난다). 모르면 null
export const loginHow = (cfg: ProviderConfig, platform: NodeJS.Platform): string | null => (hasSetup(cfg.id, platform) ? `${SETUP_PLACE} 로그인` : cfg.auth.loginHint ?? null);
// "… 을 하고 <다음에 할 일>". 로그인하는 법을 모르면 null
export function loginThen(cfg: ProviderConfig, platform: NodeJS.Platform, then: string): string | null {
  const how = loginHow(cfg, platform);
  return how && `${how}${hasSetup(cfg.id, platform) ? '' : ' '}을 하고 ${then}`;
}
// 로그인이 필요할 때 무엇을 하면 되는지 한 문장
export const loginGuide = (cfg: ProviderConfig, platform: NodeJS.Platform): string => loginThen(cfg, platform, '다시 확인한다') ?? `${cfg.name} 에 로그인하고 다시 확인한다`;

// 승인 선택지 표 app/providers/<id>.options.json. 어댑터 버전에 묶인 앱의 것이라 사용자 폴더의 같은 이름 파일은 읽지 않는다.
// 없거나 못 읽으면 null — 드라이버가 ACP 의 종류만 보고 "한 번 허용"만 보여 준다
export function loadOptionTable(id: string, appDir = APP_DIR): OptionTable | null {
  if (!PROVIDER_ID.test(id)) return null;
  try {
    const t = JSON.parse(fs.readFileSync(path.join(appDir, 'providers', `${id}.options.json`), 'utf8'));
    return isObj(t) && Array.isArray(t.options) ? t as unknown as OptionTable : null;
  } catch { return null; }
}
