// 맡길 AI 등록 목록: <설정 폴더>/workers.json = { version: 1, workers: HiredWorker[] }.
// config.json 에 넣지 않는다. loadConfig 가 모르는 칸을 버려서 옛 버전이 저장하면 사라진다.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HiredWorker, WorkerPermission } from './chatTypes.ts';
import { UserError } from './errors.ts';
import { loadProviders, type ProviderConfig } from './provider/config.ts';

const PERMISSIONS: WorkerPermission[] = ['read', 'copy', 'here'];
const NAME_MAX = 40, JOB_MAX = 500, VALUE_MAX = 200;
const CONTROL = /[\p{Cc}\u2028\u2029]/u;               // 줄바꿈·제어 문자

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
// 지휘하는 AI 가 부르는 이름. 대소문자·한글 조합·앞뒤 공백 차이는 같은 이름이다
export const nameKey = (s: string): string => s.normalize('NFC').trim().toLowerCase();

// ── JSON 파일 ── (runs.json 도 같이 쓴다)
// Windows 는 바이러스 검사기가 막 쓴 파일을 잠깐 잡고 있으면 바꿔치기가 막힌다(copies.ts patient 와 같다). 동기 함수라 서버가 멈추므로 모두 0.45초까지만
const LOCKED = ['EPERM', 'EBUSY', 'EACCES'], RETRIES = 9, RETRY_MS = 50;
export function saveJson(file: string, value: unknown, platform: NodeJS.Platform = process.platform): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e: any) {
      if (platform !== 'win32' || i >= RETRIES || !LOCKED.includes(e?.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
  }
}
// 깨진 파일은 옆에 남긴다. 다음에 저장할 때 덮어써서 사용자의 것을 잃지 않게
function keepBroken(file: string): void {
  const text = fs.readFileSync(file);
  for (let n = 1; ; n++) {
    const to = `${file}.broken${n > 1 ? `-${n}` : ''}`;
    try { if (fs.readFileSync(to).equals(text)) return; } catch { fs.writeFileSync(to, text); return; }
  }
}
// { version: 1, [key]: [...] } 의 목록. 없으면 빈 목록, 깨졌으면 옆에 남기고 빈 목록
export function readList(file: string, key: string, ok: (v: unknown) => boolean = () => true): unknown[] {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e: any) {
    if (e?.code === 'ENOENT') return [];
    throw new UserError(500, `${path.basename(file)} 을 읽지 못했다(${e?.code ?? e?.message ?? e})`);
  }
  let list: unknown[] | null = null;
  try { const v = JSON.parse(text.replace(/^\uFEFF/, '')); if (isObj(v) && Array.isArray(v[key])) list = v[key] as unknown[]; } catch { /* 깨짐 */ }
  const good = (list ?? []).filter(ok);
  if (!list || good.length !== list.length) keepBroken(file);
  return good;
}

// ── 등록 ──
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max && !CONTROL.test(v);
const isWorker = (v: unknown): boolean => isObj(v) && text(v.id, 64) && text(v.name, NAME_MAX * 2) && text(v.provider, VALUE_MAX) && [v.model, v.effort].every((x) => x === null || text(x, VALUE_MAX))
  && typeof v.job === 'string' && PERMISSIONS.includes(v.permission as WorkerPermission) && typeof v.enabled === 'boolean';
const fileOf = (cfgDir: string) => path.join(cfgDir, 'workers.json');

export const readWorkers = (cfgDir: string): HiredWorker[] => readList(fileOf(cfgDir), 'workers', isWorker) as HiredWorker[];
const save = (cfgDir: string, workers: HiredWorker[]) => { saveJson(fileOf(cfgDir), { version: 1, workers }); return workers; };

// 이 AI 에게 일을 맡길 수 있나. 권한을 약속할 수 없으면(workerModes 가 없는 ACP AI) 안 된다
export function hireable(cfgDir: string, id: unknown): ProviderConfig {
  const cfg = loadProviders(cfgDir).providers.find((p) => p.id === id);
  if (!cfg) throw new UserError(400, `모르는 AI 다: ${typeof id === 'string' ? id.slice(0, 60) : '없음'}`);
  if (cfg.id !== 'claude' && (cfg.driver !== 'acp' || !cfg.workerModes)) throw new UserError(400, `${cfg.name} 에게는 아직 일을 맡길 수 없다. 어디까지 고쳐도 되는지 정해 줄 방법이 없다`);
  return cfg;
}
export function checkChoice(body: unknown, cfgDir: string): Pick<HiredWorker, 'provider' | 'model' | 'effort'> {
  const b = isObj(body) ? body : {};
  const pick = (v: unknown, what: string): string | null => {
    if (v === undefined || v === null || v === '') return null;
    if (!text(v, VALUE_MAX)) throw new UserError(400, `${what} 이름이 이상하다`);
    return v.trim();
  };
  return { provider: hireable(cfgDir, b.provider).id, model: pick(b.model, '모델'), effort: pick(b.effort, '노력도') };
}
function check(body: unknown, cfgDir: string, others: HiredWorker[]): Omit<HiredWorker, 'id'> {
  const b = isObj(body) ? body : {};
  const name = typeof b.name === 'string' ? b.name.normalize('NFC').trim() : '';
  if (!name || [...name].length > NAME_MAX) throw new UserError(400, `이름은 1~${NAME_MAX}자로 적는다`);
  if (CONTROL.test(name)) throw new UserError(400, '이름에 줄바꿈이나 보이지 않는 글자를 넣을 수 없다');
  if (others.some((w) => nameKey(w.name) === nameKey(name))) throw new UserError(409, `같은 이름이 이미 있다: ${name}`);
  const job = typeof b.job === 'string' ? b.job.trim() : '';
  if (!job) throw new UserError(400, '하는 일을 적는다');
  if (job.length > JOB_MAX || CONTROL.test(job)) throw new UserError(400, `하는 일은 한 줄, ${JOB_MAX}자까지 적는다`);
  if (!PERMISSIONS.includes(b.permission as WorkerPermission)) throw new UserError(400, '모르는 권한이다');
  if (b.enabled !== undefined && typeof b.enabled !== 'boolean') throw new UserError(400, '켬·끔 값이 이상하다');
  return { name, ...checkChoice(b, cfgDir), job, permission: b.permission as WorkerPermission, enabled: b.enabled ?? true };
}
export function addWorker(cfgDir: string, body: unknown): HiredWorker[] {
  const all = readWorkers(cfgDir), w = check(body, cfgDir, all);
  let id: string;
  do id = randomBytes(4).toString('hex'); while (all.some((x) => x.id === id));
  return save(cfgDir, [...all, { id, ...w }]);
}
export function saveWorker(cfgDir: string, id: string, body: unknown): HiredWorker[] {
  const all = readWorkers(cfgDir);
  if (!all.some((w) => w.id === id)) throw new UserError(404, '목록에 없는 AI 다');
  const w = check(body, cfgDir, all.filter((x) => x.id !== id));
  return save(cfgDir, all.map((x) => (x.id === id ? { id, ...w } : x)));
}
export function removeWorker(cfgDir: string, id: string): HiredWorker[] {
  const all = readWorkers(cfgDir);
  if (!all.some((w) => w.id === id)) throw new UserError(404, '목록에 없는 AI 다');
  return save(cfgDir, all.filter((w) => w.id !== id));
}
