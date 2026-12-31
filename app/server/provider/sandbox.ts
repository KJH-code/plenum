// Codex 샌드박스 설정 덮어쓰기. AI 설정의 sandboxEnv(Codex 는 CODEX_CONFIG) 환경 변수에 JSON 으로 넘긴다. 사용자의 config.toml 은 고치지 않는다.
// 잰 것(codex 0.180.0, windows-latest, e2e/sandboxreal.mjs):
// - Windows 에서 windows.sandbox 가 없으면(새로 깐 상태) 읽기 명령까지 모두 승인을 묻고 workspace-write 도 읽기만이 된다 → 맡긴 일에는 unelevated 를 켠다
// - 직접 하는 채팅(read-only)에는 안 켠다: 임시 폴더에 못 써서 PowerShell 이 제한 모드로 켜지고, 출력이 콘솔 글자표로 나와 한글이 깨진 채 모델에 간다.
//   깨진 글을 읽고 고치면 파일이 망가진다. 읽을 때마다 묻는 쪽이 낫다. 읽기만 하는 워커도 깨지지만 묻는 카드가 거절되므로 켜 두고, 안 깨지는 명령을 지시문에 적는다
// - 임시 폴더는 늘 쓸 수 있는 곳이다. 프로젝트가 그 아래면 샌드박스가 못 막는다 → 그때만 뺀다(늘 빼면 PowerShell 한글이 깨지고 npm·pytest 가 막힌다)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { insidePath } from '../pathkey.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

// config.toml 에 windows.sandbox 가 적혀 있나. toml 을 다 읽지 않고 그 칸만 찾는다: [windows] 절의 sandbox, 맨 위의 windows.sandbox·windows = { sandbox }
export function hasWindowsSandbox(toml: string): boolean {
  let section = '';
  for (const raw of toml.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const header = /^\[\s*([^[\]]+?)\s*\]\s*(#.*)?$/.exec(line);
    if (header) { section = header[1].replace(/["']/g, ''); continue; }
    if (line.startsWith('[[')) { section = '[['; continue; }
    if (section === 'windows' && /^["']?sandbox["']?\s*=/.test(line)) return true;
    if (section === '' && (/^["']?windows["']?\s*\.\s*["']?sandbox["']?\s*=/.test(line) || /^["']?windows["']?\s*=\s*\{(.*[\s,])?["']?sandbox["']?\s*=/.test(line))) return true;
  }
  return false;
}

// 못 읽으면(없는 것 말고) 적혀 있는지 모른다 → 적힌 것으로 보고 건드리지 않는다
function userSetSandbox(env: NodeJS.ProcessEnv, homedir: string): boolean {
  try { return hasWindowsSandbox(fs.readFileSync(path.join(env.CODEX_HOME || path.join(homedir, '.codex'), 'config.toml'), 'utf8')); } catch (e: any) { return e?.code !== 'ENOENT'; }
}

// 짧은 이름(RUNNER~1)·심볼릭 링크를 푼다. 없는 폴더면 받은 그대로
const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return p; } };
export function inTemp(dirs: string[], env: NodeJS.ProcessEnv, platform: NodeJS.Platform, tmpdir = os.tmpdir()): boolean {
  const lib = platform === 'win32' ? path.win32 : path.posix;
  const temps = [tmpdir, env.TMPDIR, env.TEMP, env.TMP, platform === 'win32' ? undefined : '/tmp'].filter((t): t is string => !!t && lib.isAbsolute(t));
  return dirs.some((d) => temps.some((t) => insidePath(real(t), real(d), platform)));
}

export interface SandboxOptions { env: NodeJS.ProcessEnv; platform: NodeJS.Platform; dirs: string[]; worker: boolean; homedir?: string; tmpdir?: string } // dirs: 도는 폴더와 프로젝트. worker: 맡긴 일인가

// 환경 변수 name 에 넣을 새 값. 바꿀 것이 없거나 있던 값을 읽을 수 없으면 null(그대로 둔다)
export function sandboxConfig(name: string, o: SandboxOptions): string | null {
  const { env, platform, dirs, worker, homedir = os.homedir(), tmpdir = os.tmpdir() } = o;
  let config: unknown = {};
  if (env[name]?.trim()) { try { config = JSON.parse(env[name]!); } catch { return null; } }
  if (!isObj(config)) return null;
  const add: Obj = {};
  if (worker && platform === 'win32' && !Object.keys(config).some((k) => k === 'windows' || k.startsWith('windows.')) && !userSetSandbox(env, homedir)) add.windows = { sandbox: 'unelevated' };
  if (inTemp(dirs, env, platform, tmpdir)) {
    const was = config.sandbox_workspace_write;
    add.sandbox_workspace_write = { ...(isObj(was) ? was : {}), exclude_tmpdir_env_var: true, exclude_slash_tmp: true };
  }
  return Object.keys(add).length ? JSON.stringify({ ...config, ...add }) : null;
}
