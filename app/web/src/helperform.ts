// 맡길 AI 등록 칸의 규칙 (순수 함수, test/runs.test.ts)
import type { Ai } from './ais';
import type { HiredWorker, WorkerPermission } from './api';

export type Draft = Omit<HiredWorker, 'id'>;
export const JOBS = ['코드 구현', '검토·조사'];   // 그 밖은 직접 쓴다
const REVIEW = JOBS[1];

export const PERMS: { id: WorkerPermission; name: string; desc: string; warn?: true }[] = [
  { id: 'read', name: '읽기만', desc: '파일을 못 바꾼다. 읽고 찾아본 것을 글로 알려 준다' },
  { id: 'copy', name: '따로 복사본에서 쓰기', desc: '복사본 안에서는 묻지 않고 고친다. 네 파일은 합치기를 허락할 때만 바뀐다' },
  { id: 'here', name: '이 폴더에 바로 쓰기', desc: '네 파일을 바로 고친다. 고치기 전에 묻지 않는다', warn: true },
];
export const permName = (p: WorkerPermission): string => PERMS.find((x) => x.id === p)?.name ?? p;

// 이름 비교: 대소문자와 한글 조합 차이는 같은 이름(서버와 같은 규칙)
const same = (s: string) => s.trim().normalize('NFC').toLowerCase();
export const taken = (name: string, list: HiredWorker[], self?: string): boolean => list.some((w) => w.id !== self && same(w.name) === same(name));
export function freeName(base: string, list: HiredWorker[]): string {
  for (let n = 1; ; n++) { const name = n === 1 ? base : `${base} ${n}`; if (!taken(name, list)) return name; }
}
// 처음 고를 AI: 쓸 수 있는 것 중 Codex 먼저. 아직 확인 중인 것은 쓸 수 있다고 본다
export const usable = (a: Ai): boolean => !a.info?.problem;
export const firstAi = (list: Ai[]): Ai | null => list.find((a) => a.id === 'codex' && usable(a)) ?? list.find(usable) ?? null;

// 하는 일을 고르면 권한도 따라간다. 권한을 직접 골랐으면 그대로 둔다
export const permFor = (job: string, now: WorkerPermission, chosen: boolean): WorkerPermission => (chosen ? now : job === REVIEW ? 'read' : 'copy');
// 시험해야 하는지: 새로 만들거나, AI·모델·노력도가 바뀌었다
export const aiKey = (d: Pick<HiredWorker, 'provider' | 'model' | 'effort'>): string => JSON.stringify([d.provider, d.model, d.effort]);
export const mustTest = (d: Draft, old: HiredWorker | null): boolean => !old || aiKey(d) !== aiKey(old);
