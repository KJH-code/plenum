// 도구 기록 한 줄 (순수 함수): 이어진 도구 호출들을 "파일 2개 읽음 · 명령 1개 실행 · 9초"처럼 하는 일로 묶는다.
// 채팅(결과·시각이 있음)과 지난 기록(이름과 대상만 있음)이 같이 쓴다.

// stopped: 결과를 받기 전에 턴이 끝남, waiting·denied: 승인 카드 답을 기다림·거부함(바로 아래 카드가 말하므로 글에는 넣지 않는다)
export type RunState = 'done' | 'failed' | 'denied' | 'running' | 'waiting' | 'stopped';
export interface RunInfo { name: string; target: string; state: RunState; from?: number; to?: number }
export interface Part { text: string; tone: '' | 'now' | 'bad' }

type Kind = 'read' | 'find' | 'run' | 'edit' | 'other';
const KIND: Record<string, Kind> = {
  Read: 'read', Glob: 'find', Grep: 'find', LS: 'find', Bash: 'run', PowerShell: 'run',
  Edit: 'edit', Write: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit',
};
export const kindOf = (name: string): Kind => (Object.hasOwn(KIND, name) ? KIND[name] : 'other');
const NOW: Record<Kind, string> = { read: '읽는 중', find: '찾는 중', run: '실행 중', edit: '고치는 중', other: '쓰는 중' };
const FAIL: Record<Kind, string> = { read: '읽기 ', find: '찾기 ', run: '', edit: '고치기 ', other: '' };
const nameOf = (r: RunInfo) => r.name || '이름 모를 도구';

export function duration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (!(s >= 1)) return '';
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분${s % 60 ? ` ${s % 60}초` : ''}`;
}

// 도구가 돈 시간. 같이 돈 것은 한 번만 세고, 도구 사이에 AI 가 생각한 시간과 승인을 기다린 시간은 넣지 않는다
export function busyMs(runs: RunInfo[]): number {
  const spans = runs.flatMap((r) => (r.from !== undefined && r.to !== undefined && r.to > r.from ? [[r.from, r.to]] : [])).sort((a, b) => a[0] - b[0]);
  let sum = 0, end = -Infinity;
  for (const [a, b] of spans) { sum += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); }
  return sum;
}

// 같은 파일을 여러 번 만지면 한 개로 센다. 파일을 모르면 호출마다 하나
const files = (rs: RunInfo[]) => new Set(rs.map((r, i) => r.target || `#${i}`)).size;

export function toolParts(runs: RunInfo[]): Part[] {
  const out: Part[] = [];
  const add = (text: string, tone: Part['tone'] = '') => { if (text) out.push({ text, tone }); };
  // 실패한 읽기·고치기는 "읽음"·"고침"이라고 하지 않는다. 실패한 명령은 실행은 한 것이다
  const did = runs.filter((r) => r.state === 'done' || (r.state === 'failed' && (kindOf(r.name) === 'run' || kindOf(r.name) === 'other')));
  const of = (k: Kind) => did.filter((r) => kindOf(r.name) === k);
  const read = of('read'), find = of('find'), run = of('run'), edit = of('edit');
  if (read.length) add(`파일 ${files(read)}개 읽음`);
  if (find.length) add(`${find.length}번 찾음`);
  if (run.length) add(`명령 ${run.length}개 실행`);
  if (edit.length) add(`파일 ${files(edit)}개 고침`);
  const others = new Map<string, number>();
  for (const r of of('other')) others.set(nameOf(r), (others.get(nameOf(r)) ?? 0) + 1);
  for (const [n, c] of others) add(`${n} ${c}번`);

  const failed = runs.filter((r) => r.state === 'failed');
  if (failed.length) add(`${out.length ? '' : FAIL[kindOf(failed[0].name)]}실패 ${failed.length}`, 'bad');
  const stopped = runs.filter((r) => r.state === 'stopped').length;
  if (stopped) add(`끝나지 않음 ${stopped}`);

  const now = runs.filter((r) => r.state === 'running');
  if (now.length) {
    const r = now[now.length - 1], k = kindOf(r.name);
    add(`${k === 'other' ? `${nameOf(r)} ` : ''}${NOW[k]}${r.target ? `: ${r.target}` : ''}${now.length > 1 ? ` 외 ${now.length - 1}개` : ''}`, 'now');
  } else add(duration(busyMs(runs)));
  return out;
}
export const toolText = (runs: RunInfo[]): string => toolParts(runs).map((p) => p.text).join(' · ');

// 도구 이름을 뗀 대상 ("Bash npm test" → "npm test"). 글은 서버의 toolLabel 과 같은 규칙이다
export const targetOf = (label: string, name: string): string => (label.startsWith(`${name} `) ? label.slice(name.length + 1) : '');

// 지난 기록 한 줄: 결과와 시각은 없다. 바로 뒤에 거부한 카드가 있으면 그 호출은 실행한 것으로 세지 않는다
export function pastRuns(labels: string[], denied: string[] = []): RunInfo[] {
  const left = [...denied];
  return labels.map((l) => {
    const name = l.split(' ')[0];
    const i = left.findIndex((d) => d === l || (l.endsWith('…') && d.startsWith(l.slice(0, -1))));
    if (i >= 0) left.splice(i, 1);
    return { name, target: targetOf(l, name), state: i >= 0 ? 'denied' : 'done' };
  });
}
