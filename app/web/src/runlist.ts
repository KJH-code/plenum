// 맡긴 일(대화의 run 이벤트와 지난 대화의 목록)을 모으고 말로 바꾼다 (순수 함수, test/runs.test.ts)
// 화면은 Runs.tsx. 이름을 runs.ts 로 하면 대소문자를 안 가리는 Windows 에서 './Runs' 가 이 파일로 풀린다
import type { RunFile, RunInfo, RunReason } from './api';
import { duration } from './toolsum';

// ── 모으기 ────────────────────────────────────────────
// run 이 null 이면 지운 일(늦게 온 소식으로 되살리지 않는다). sid: 이 일을 맡긴 세션(목록에 있었거나, 처음 들었을 때 이 대화의 세션) → 그 목록에서 빠지면 지운 것이다
export interface RunEntry { run: RunInfo | null; sid?: string }
export type Runs = Record<string, RunEntry>;
const put = (rs: Runs, run: RunInfo): Runs => ({ ...rs, [run.id]: { ...rs[run.id], run } });

export function eventRun(rs: Runs, run: RunInfo, sid?: string | null): Runs {
  const cur = rs[run.id];
  if (cur?.run === null) return rs;
  const at = cur?.sid ?? sid;
  return { ...rs, [run.id]: at ? { run, sid: at } : { run } };
}
// 목록은 물은 때(asked)보다 새것이다. 그 뒤로 이벤트나 단추의 답이 온 일은 어느 쪽이 새것인지 모르니 그대로 둔다(이벤트는 또 온다).
// 달라진 것이 없으면 rs 를 그대로 돌려준다(다시 그리지 않게)
export function listRuns(rs: Runs, list: RunInfo[], asked: Runs, sid: string): Runs {
  const next = { ...rs }, listed = new Set(list.map((r) => r.id));
  const quiet = (id: string) => rs[id]?.run === asked[id]?.run;
  let changed = false;
  const set = (id: string, e: RunEntry) => { next[id] = e; changed = true; };
  for (const r of list) {
    const cur = rs[r.id];
    if (cur?.run === null) continue;
    const run = cur && (!quiet(r.id) || JSON.stringify(cur.run) === JSON.stringify(r)) ? cur.run : r;
    if (run !== cur?.run || cur.sid !== sid) set(r.id, { run, sid });
  }
  for (const [id, e] of Object.entries(rs)) if (e.run && e.sid === sid && !listed.has(id) && quiet(id)) set(id, { run: null });
  return changed ? next : rs;
}
// 단추를 누를 때(before)와 지금이 다르면 그사이 이벤트가 왔다. 답이 더 옛것이라 버린다
export const answerRun = (rs: Runs, before: RunInfo, got: RunInfo): Runs => (rs[before.id]?.run === before ? put(rs, got) : rs);
export const dropRun = (rs: Runs, id: string): Runs => ({ ...rs, [id]: { run: null } });
// 서버를 다시 켰다: 돌던 일은 멈췄다
export function closeRuns(rs: Runs): Runs {
  return Object.fromEntries(Object.entries(rs).map(([id, e]) => [id, e.run && isActive(e.run)
    ? { ...e, run: { ...e.run, state: 'stopped', reason: 'server-closed', activity: null, chatId: null, card: null, ask: null } } satisfies RunEntry : e]));
}
// 새로 맡긴 일이 위
export const shownRuns = (rs: Runs): RunInfo[] => Object.values(rs).flatMap((e) => (e.run ? [e.run] : []))
  .sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? 1 : -1));

// ── 상태 ─────────────────────────────────────────────
export const isActive = (r: RunInfo): boolean => r.state === 'starting' || r.state === 'running' || r.state === 'waiting';
// 답할 것의 번호. 없으면 null
export const askId = (r: RunInfo): string | null => r.ask?.requestId ?? r.card?.requestId ?? null;
export const isAsking = (r: RunInfo): boolean => askId(r) !== null || r.state === 'waiting';
const unmerged = (r: RunInfo): boolean => r.changes?.merge === 'pending' || r.changes?.merge === 'undone';

export type Tone = 'ask' | 'run' | 'bad' | 'idle';
// 시간은 도는 동안 따로 붙인다(1초마다 그 글자만 다시 그린다)
export function stateText(r: RunInfo): { text: string; tone: Tone } {
  if (isAsking(r)) return { text: '확인 필요', tone: 'ask' };
  if (r.state === 'starting') return { text: '준비 중', tone: 'run' };
  if (r.state === 'running') return { text: '작업 중', tone: 'run' };
  const took = r.endedAt === null ? '' : duration(r.endedAt - r.startedAt), end = (t: string) => (took ? `${t} · ${took}` : t);
  if (r.state === 'failed') return { text: end('실패'), tone: 'bad' };
  return { text: end(r.state === 'stopped' ? '멈춤' : '끝남'), tone: 'idle' };
}

const REASON: Record<RunReason, string> = {
  start: 'AI를 켜지 못했다',
  copy: '일할 복사본을 만들지 못했다',
  login: 'AI에 로그인이 안 되어 있다. 로그인한 뒤 다시 맡긴다',
  limit: 'AI의 한도를 다 썼다. 다시 채워진 뒤에 맡긴다',
  denied: '허락받지 못한 것이 있어서 멈췄다',
  timeout: '너무 오래 걸려서 멈췄다',
  'ai-error': 'AI 쪽에서 오류가 났다',
  exited: 'AI가 갑자기 꺼졌다',
  'user-stopped': '중단을 눌러서 멈췄다',
  'leader-stopped': '일을 맡긴 AI가 멈췄다',
  'leader-closed': '대화가 끝나서 같이 멈췄다',
  'server-closed': 'Plenum이 꺼져서 멈췄다',
};
export const reasonText = (r: RunInfo): string | null => (!r.reason ? null : (REASON[r.reason] ?? '왜 멈췄는지 모른다') + (unmerged(r) ? '. 그때까지 바꾼 것은 남아 있다' : ''));

// 끝난 일의 마지막 말에서 첫 줄. 마크다운 표시는 뗀다
export function firstLine(message: string | null): string {
  const line = (message ?? '').slice(0, 600).split('\n').find((l) => /[^\s#>*`|_~-]/.test(l)) ?? '';
  return line.replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').trim();
}
// 제목 아래 한 줄
export const lineOf = (r: RunInfo): string => (isActive(r) ? r.activity ?? '' : reasonText(r) ?? firstLine(r.message));

// ── 바뀐 파일 ──────────────────────────────────────────
export const FILES_OPEN = 5;   // 이보다 많으면 접는다
const OP: Record<RunFile['op'], string> = { add: '새 파일', update: '고침', delete: '지움', move: '옮김' };
export const opText = (f: RunFile): string => OP[f.op] ?? '바꿈';
export function mergeText(r: RunInfo): { text: string; hint: string } | null {
  const half = !!r.changes?.stuck || !!r.changes?.unsure;   // 일부만 바뀌었을 수 있다
  switch (r.changes?.merge) {
    case undefined: return null;
    case null: return r.changes!.onlyRan ? { text: '이 폴더에서 명령을 돌렸다', hint: '파일이 바뀌었을 수 있다' } : { text: '이 폴더에 바로 썼다', hint: '' };
    case 'none': return { text: '합칠 변경이 없다', hint: '' };
    case 'by-hand': return { text: '따로 맞춰 넣음', hint: '' };
    case 'pending': return { text: '아직 안 합침', hint: half ? '' : '네 폴더는 그대로다' };
    case 'merged': return { text: '합침', hint: '' };
    case 'undone': return { text: '되돌림', hint: half ? '' : '네 폴더는 합치기 전으로 돌아갔다' };
  }
}
// 합치기·되돌리기가 안 됐을 때: 무슨 일인지, 어느 파일인지, 무엇을 하면 되는지
export function problemOf(r: RunInfo): { why: string; files: string[]; todo: string } | null {
  const c = r.changes, back = c?.merge === 'merged', what = back ? '되돌리지' : '합치지';
  if (!c || c.merge === 'by-hand') return null;
  if (c.unsure) return { why: `${back ? '되돌리다가' : '합치다가'} 끊겼다. ${c.unsure.why}`, files: [], todo: `그 문제가 풀린 뒤 \`${back ? '되돌리기' : c.merge === 'undone' ? '다시 합치기' : '합치기'}\`를 누르면 먼저 원래대로 돌려놓는다. 원래 내용은 여기에 있다: ${c.unsure.dir}` };
  if (c.stuck) return { why: c.merge === 'undone' ? '아래 파일은 합치기 전으로 돌려놓지 못했다' : `${what} 못했고, 아래 파일은 원래대로 돌려놓지도 못했다`, files: c.stuck.files, todo: `원래 내용은 여기에 남겨 두었다: ${c.stuck.dir}` };
  if (c.blocked) return { why: `${what} 못했다. 네 폴더는 그대로다. ${c.blocked.why}`, files: c.blocked.files, todo: '그 파일을 연 프로그램이 있으면 닫고 다시 누른다' };
  if (!c.conflicts.length) return null;
  return back
    ? { why: '되돌리지 못했다. 합친 뒤에 아래 파일이 또 바뀌었다. 네 폴더는 그대로다', files: c.conflicts, todo: '' }
    : { why: '합치지 못했다. 맡긴 뒤에 네 폴더에서도 아래 파일이 바뀌어서 서로 안 맞는다. 네 폴더는 그대로다', files: c.conflicts, todo: '대화창에 "안 맞는 파일을 맞춰서 합쳐 줘"라고 쓰면 된다. 네가 직접 맞췄으면 `다 맞췄다`를 누른다' };
}
// 복사본에만 남은 파일. 합쳐도 네 폴더에 안 들어온다
export function leftText(r: RunInfo): string | null {
  const n = r.changes?.leftover ?? 0;
  return n ? `git이 무시하는 파일 ${n}개는 합치지 않는다. 복사본에만 있다` : null;
}

// ── 단추 ─────────────────────────────────────────────
export interface Can { stop: boolean; merge: boolean; byHand: boolean; undo: boolean; open: boolean; discard: boolean }
export function canDo(r: RunInfo): Can {
  const still = !isActive(r) && !isAsking(r);
  return {
    stop: isActive(r), merge: still && unmerged(r) && r.changes!.files.length > 0, byHand: still && unmerged(r) && r.changes!.conflicts.length > 0,
    undo: still && !!r.changes?.undoable, open: still && !!r.changes?.left, discard: still,
  };
}
// 지우기 전에 물을 말. 없어지는 것이 없으면 null
export function discardAsk(r: RunInfo, force = false): string | null {
  const lost = [
    ...(force || unmerged(r) ? [`합치지 않은 변경${r.changes?.files.length ? `(파일 ${r.changes.files.length}개)` : ''}`] : []),
    ...(r.changes?.leftover ? [`복사본에만 있는 파일 ${r.changes.leftover}개`] : []),
    ...(r.changes?.stuck ? [`합치기 전의 원래 내용(파일 ${r.changes.stuck.files.length}개)`] : []),
    ...(r.changes?.unsure ? ['합치기 전의 원래 내용(네 폴더가 바뀐 채로 남았을 수 있다)'] : []),
    ...(r.changes?.undoable ? ['되돌리기에 쓰는 기록(이 일을 더는 되돌릴 수 없다)'] : []),
  ];
  return lost.length ? `"${r.title}" 일을 지울까? 같이 없어지는 것: ${lost.join(', ')}. 다시 살릴 수 없다.` : null;
}

// ── 한 줄 요약(좁은 화면) ─────────────────────────────────
// off: 서버가 꺼져 지금 상태를 모른다
export function summary(runs: RunInfo[], off = false): string {
  if (off) return `맡긴 일 ${runs.length}개`;
  const active = runs.filter(isActive).length, asking = runs.filter(isAsking).length;
  const left = active ? 0 : runs.filter((r) => unmerged(r) && !isAsking(r)).length;
  return [active ? `맡긴 일 ${active}개 작업 중` : `맡긴 일 ${runs.length}개`, ...(asking ? [`확인 필요 ${asking}`] : []), ...(left ? [`아직 안 합침 ${left}`] : [])].join(' · ');
}

// ── 여닫음 기억 ─────────────────────────────────────────
// 닫은 대화만 적는다(세션 ID 와 채팅 ID). 최근 것이 뒤
const CLOSED = 'plenum.runs.closed';
const MAX_CLOSED = 200;
const read = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(CLOSED) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
};
export const wasClosed = (keys: (string | null)[]): boolean => { const all = read(); return keys.some((k) => k !== null && all.includes(k)); };
export function rememberClosed(keys: (string | null)[], closed: boolean) {
  const mine = keys.filter((k): k is string => k !== null);
  const next = [...read().filter((k) => !mine.includes(k)), ...(closed ? mine : [])].slice(-MAX_CLOSED);
  try { localStorage.setItem(CLOSED, JSON.stringify(next)); } catch { /* 저장 못 해도 동작 */ }
}
