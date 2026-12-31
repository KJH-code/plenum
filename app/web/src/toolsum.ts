// 도구 기록 한 줄 (순수 함수): 이어진 도구 호출들을 "파일 2개 읽음 · 명령 1개 실행 · 9초"처럼 하는 일로 묶는다.
// 채팅(결과·시각이 있음)과 지난 기록(이름·대상·끝만 있음)이 같이 쓴다.
import type { PastToolState } from '../../server/chatTypes';

// stopped: 결과를 받기 전에 턴이 끝남, waiting·denied: 승인 카드 답을 기다림·거부함(바로 아래 카드가 말하므로 글에는 넣지 않는다)
export type RunState = 'done' | 'failed' | 'denied' | 'running' | 'waiting' | 'stopped';
// kind: 이름만으로 모를 때 부른 쪽이 정한다. files: 한 번에 여러 파일을 만졌을 때
// job: 맡긴 일 도구. 묶어 세지 않고 하나씩 말한다
export interface RunInfo { name: string; target: string; state: RunState; from?: number; to?: number; kind?: Kind; files?: string[]; job?: Job }
export interface Part { text: string; tone: '' | 'now' | 'bad' }

export type Kind = 'read' | 'find' | 'run' | 'edit' | 'other';
const KIND: Record<string, Kind> = {
  Read: 'read', Glob: 'find', Grep: 'find', LS: 'find', Bash: 'run', PowerShell: 'run',
  Edit: 'edit', Write: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit',
  // Codex 등 ACP: 어댑터가 이름을 안 주면 종류가 이름이다
  read: 'read', search: 'find', execute: 'run', edit: 'edit',
};
export const kindOf = (name: string): Kind => (Object.hasOwn(KIND, name) ? KIND[name] : 'other');
// Codex 는 읽기·찾기·명령이 모두 exec_command 로 온다. 명령이면 입력에 command 가 있고, 파일 하나를 읽으면 그 경로만, 목록·찾기는 제목만 온다
export const EXEC = 'exec_command';
export function execKind(input: unknown): Kind {
  const i = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  return typeof i.command === 'string' ? 'run' : i.file_path !== undefined || i.paths !== undefined ? 'read' : i.title !== undefined ? 'find' : 'other';
}
// 지난 기록에는 한 줄 글뿐이다. 파일은 경로를 뗀 이름이라 / 가 없고, 명령은 셸 경로로 시작한다
const execPast = (target: string): Kind => (!target ? 'find' : /[\\/\s]/.test(target) ? 'run' : 'read');
const kindIn = (r: RunInfo): Kind => r.kind ?? kindOf(r.name);
// "/bin/bash -lc 'npm test'" → "npm test". 기록 한 줄에만 쓴다(승인 카드는 명령 그대로). 따옴표가 섞여 확실하지 않으면 그대로
export function bareCommand(c: string): string {
  const m = /^(?:\/\S*\/)?(?:ba|z|da)?sh -l?c (?:'([^']+)'|"([^"\\$`]+)"|([\w./-]+))$/.exec(c);
  return m ? m[1] ?? m[2] ?? m[3] : c;
}

// ── 맡긴 일 도구 ──
// Claude 는 "mcp__plenum__<도구>" 이름으로, Codex 는 execute 의 입력 {server, tool, arguments} 로 온다
type Job = 'list_workers' | 'start_worker' | 'wait_workers' | 'review_run' | 'merge_run' | 'stop_worker';
const JOB: Record<Job, { did: string; now: string; fail: string }> = {
  list_workers: { did: '맡길 AI를 확인함', now: '맡길 AI를 확인하는 중', fail: '맡길 AI 확인' },
  start_worker: { did: '일 맡김', now: '일 맡기는 중', fail: '일 맡기기' },
  wait_workers: { did: '맡긴 일을 기다림', now: '맡긴 일을 기다리는 중', fail: '맡긴 일 기다리기' },
  review_run: { did: '바뀐 내용을 봄', now: '바뀐 내용을 보는 중', fail: '바뀐 내용 보기' },
  merge_run: { did: '합치기', now: '합치기', fail: '합치기' },
  stop_worker: { did: '맡긴 일을 멈춤', now: '맡긴 일을 멈추는 중', fail: '맡긴 일 멈추기' },
};
const isJob = (t: string): t is Job => Object.hasOwn(JOB, t);
const jobName = (name: string): Job | null => (name.startsWith('mcp__plenum__') && isJob(name.slice(13)) ? name.slice(13) as Job : null);
export function jobOf(name: string, input: unknown): { job: Job; args: Record<string, unknown> } | null {
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
  const job = jobName(name), i = obj(input);
  if (job) return { job, args: obj(input) };
  return i.server === 'plenum' && typeof i.tool === 'string' && isJob(i.tool) ? { job: i.tool, args: obj(i.arguments) } : null;
}
// 대상: 맡긴 일의 제목. 다른 도구는 그 일의 번호뿐이다 → 화면이 제목을 알면 바꾼다(withTitle)
export const jobTarget = (args: Record<string, unknown>): string => (typeof args.title === 'string' ? args.title : typeof args.run === 'string' ? args.run : '');
export type TitleOf = (run: string) => string | undefined;
export const withTitle = <R extends RunInfo>(r: R, titleOf: TitleOf): R => (r.job ? { ...r, target: titleOf(r.target) ?? r.target } : r);
export function jobText(r: RunInfo): string {
  const j = JOB[r.job!], to = r.target ? `: ${r.target}` : '';
  return r.state === 'failed' ? `${j.fail} 실패${to}` : `${r.state === 'running' ? j.now : j.did}${to}`;
}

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
const files = (rs: RunInfo[]) => new Set(rs.flatMap((r, i) => r.files ?? [r.target || `#${i}`])).size;
// ACP 의 지난 고치기는 파일이 몇 개였는지 모를 수 있다("edit"). 그때는 파일 수를 말하지 않는다
const vague = (rs: RunInfo[]) => rs.some((r) => r.name === 'edit' && !r.target && !r.files);

export function toolParts(all: RunInfo[]): Part[] {
  const runs = all.filter((r) => !r.job), jobs = all.filter((r) => r.job);
  const out: Part[] = [];
  const add = (text: string, tone: Part['tone'] = '') => { if (text) out.push({ text, tone }); };
  // 실패한 읽기·고치기는 "읽음"·"고침"이라고 하지 않는다. 실패한 명령은 실행은 한 것이다
  const did = runs.filter((r) => r.state === 'done' || (r.state === 'failed' && (kindIn(r) === 'run' || kindIn(r) === 'other')));
  const of = (k: Kind) => did.filter((r) => kindIn(r) === k);
  const read = of('read'), find = of('find'), run = of('run'), edit = of('edit');
  if (read.length) add(`파일 ${files(read)}개 읽음`);
  if (find.length) add(`${find.length}번 찾음`);
  if (run.length) add(`명령 ${run.length}개 실행`);
  if (edit.length) add(vague(edit) ? `파일 고치기 ${edit.length}번` : `파일 ${files(edit)}개 고침`);
  const others = new Map<string, number>();
  for (const r of of('other')) others.set(nameOf(r), (others.get(nameOf(r)) ?? 0) + 1);
  for (const [n, c] of others) add(`${n} ${c}번`);

  // 맡긴 일은 하나씩. 같은 말이 이어지면(여러 번 기다림) 횟수로
  const said = new Map<string, { n: number; tone: Part['tone'] }>();
  for (const r of jobs) if (r.state === 'done' || r.state === 'failed') { const t = jobText(r); said.set(t, { n: (said.get(t)?.n ?? 0) + 1, tone: r.state === 'failed' ? 'bad' : '' }); }
  const failed = runs.filter((r) => r.state === 'failed');
  if (failed.length) add(`${out.length ? '' : FAIL[kindIn(failed[0])]}실패 ${failed.length}`, 'bad');
  for (const [t, { n, tone }] of said) add(n > 1 ? `${t} ${n}번` : t, tone);
  const stopped = all.filter((r) => r.state === 'stopped').length;
  if (stopped) add(`끝나지 않음 ${stopped}`);

  const now = all.filter((r) => r.state === 'running');
  if (now.length) {
    const r = now[now.length - 1], k = kindIn(r);
    if (r.job) add(`${jobText(r)}${now.length > 1 ? ` 외 ${now.length - 1}개` : ''}`, 'now');
    else add(`${k === 'other' ? `${nameOf(r)} ` : ''}${NOW[k]}${r.target ? `: ${r.target}` : ''}${now.length > 1 ? ` 외 ${now.length - 1}개` : ''}`, 'now');
  } else add(duration(busyMs(all)));
  return out;
}
export const toolText = (runs: RunInfo[]): string => toolParts(runs).map((p) => p.text).join(' · ');

// 도구 이름을 뗀 대상 ("Bash npm test" → "npm test"). 글은 서버의 toolLabel 과 같은 규칙이다
export const targetOf = (label: string, name: string): string => (label.startsWith(`${name} `) ? label.slice(name.length + 1) : '');

// 지난 기록 한 줄: 시각은 없다. 호출마다의 끝은 서버가 알려 준다(states). 없으면(옛 서버) 된 것으로 본다
export function pastRuns(labels: string[], states: PastToolState[] = []): RunInfo[] {
  return labels.map((l, i) => {
    const name = l.split(' ')[0];
    const target = targetOf(l, name), job = jobName(name);
    if (job) return { name, target, state: states[i] ?? 'done', job };
    return { name, target, state: states[i] ?? 'done', ...(name === EXEC ? { kind: execPast(target) } : {}) };
  });
}
