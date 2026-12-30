// PATH 의 claude 가 무엇을 지원하는지. 노트북 2.1.248 에 --effort 가 없을 수 있다 → 없으면 화면이 노력도 칸을 숨긴다.
// --version·--help 를 셸 없이 돌린다(각 15초). 결과는 (찾은 경로 + 버전) 키로 캐시한다 — 업데이트하면 버전이 바뀌어 다시 본다.
import { commandFor, resolveCommand, runCommand } from './open.ts';

// hookEvents: --include-hook-events 가 있음(세션 허용 자동 허용의 폴더 훅, chat.ts). 노트북 2.1.248 에 있음(help 확인)
export interface ClaudeCaps { found: boolean; version: string | null; effort: boolean; hookEvents: boolean; timedOut?: true } // timedOut: deadline 을 준 호출이 시간을 넘김

const cache = new Map<string, ClaudeCaps>();
const TIMEOUT_MS = 15000;

// o.bin: 찾을 이름·경로(기본 claude). o.deadline: 두 명령을 합쳐 이 시각까지만 돌린다(프로바이더 감지, provider/detect.ts)
export async function claudeCaps(env: NodeJS.ProcessEnv = process.env, platform = process.platform, o: { bin?: string; deadline?: number } = {}): Promise<ClaudeCaps> {
  const resolved = resolveCommand(o.bin ?? 'claude', env, platform);
  if (!resolved) return { found: false, version: null, effort: false, hookEvents: false };
  const timeoutMs = () => (o.deadline === undefined ? TIMEOUT_MS : Math.min(TIMEOUT_MS, Math.max(1, o.deadline - Date.now())));
  let v, h;
  try {
    v = await runCommand(commandFor(resolved, ['--version'], platform), { env, timeoutMs: timeoutMs() });
  } catch { return { found: true, version: null, effort: false, hookEvents: false }; }
  if (o.deadline !== undefined && v.timedOut) return { found: true, version: null, effort: false, hookEvents: false, timedOut: true };
  const version = /(\d+\.\d+\.\d+)/.exec(v.output)?.[1] ?? null;
  const key = `${resolved}\0${version ?? ''}`;
  const hit = cache.get(key);
  if (hit) return { ...hit };
  try {
    h = await runCommand(commandFor(resolved, ['--help'], platform), { env, timeoutMs: timeoutMs() });
  } catch { return { found: true, version, effort: false, hookEvents: false }; }
  const caps: ClaudeCaps = { found: true, version, effort: /(^|\s)--effort\b/m.test(h.output), hookEvents: /(^|\s)--include-hook-events\b/m.test(h.output) };
  if (o.deadline !== undefined && h.timedOut) return { ...caps, timedOut: true };
  // 실패(시간 초과·오류)는 캐시하지 않는다 — 다음에 다시 본다
  if (version && h.code === 0 && !h.timedOut) cache.set(key, caps);
  return { ...caps };
}
