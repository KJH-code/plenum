// 왼쪽 목록 만들기 (순수 함수, test/sessionlist.test.ts)
import type { ActiveSession, ChatInfo, SessionSummary, WorkerRun } from './api';

export const FIRST = 5; // 프로젝트마다 처음 보이는 줄 수

export interface Row {
  key: string;
  ai: string;                  // 어느 AI 의 세션인지(provider)
  sid: string | null;
  chatId: string | null;       // 살아 있는 채팅이면 그 채팅으로 간다
  title: string;
  status: { kind: 'ask' | 'run' | 'idle'; text: string };
  active: boolean;             // 돌고 있거나 나를 기다림 → 접혀 있어도 보인다
  at: number;                  // 순서를 정하는 시각(ms)
  workers: WorkerRun[];        // 도는 워커가 있을 때만
}
export interface Picked { chatId: string | null; sid: string | null }

const DAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

// 오늘은 시각, 어제, 7일 안은 요일, 그 밖은 날짜(다른 해면 연도까지). 모르면 빈 글자
export function dayText(at: number | null, now: number): string {
  if (at === null || !Number.isFinite(at)) return '';
  const d = new Date(at), n = new Date(now);
  const days = Math.round((midnight(n) - midnight(d)) / 86400000);
  if (days === 0) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (days === 1) return '어제';
  if (days > 1 && days < 7) return DAYS[d.getDay()];
  const md = `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return d.getFullYear() === n.getFullYear() ? md : `${d.getFullYear()}년 ${md}`;
}

const ms = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};
const same = (a: string | null, b: string | null) => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

// 지난 기록 + 살아 있는 채팅 + 작동 중 → 한 프로젝트의 줄 (최근 순).
// 작동 중(2초마다)이 채팅 목록(10초마다)보다 새것이라 상태는 그쪽을 먼저 본다.
// 쉬는 채팅은 마지막 시각으로, 도는 채팅은 마지막으로 글을 보낸 시각으로 줄을 세운다 — 도는 동안의 마지막 시각은
// 이벤트마다 바뀌어서 줄이 자리를 바꾼다. 터미널 세션은 터미널에서 시작한 시각으로.
export function buildRows(sessions: SessionSummary[], chats: ChatInfo[], activity: ActiveSession[], now: number): Row[] {
  const rows: Row[] = [];
  const live = chats.filter((c) => c.state !== 'ended');
  const usedChats = new Set<string>();
  const shownTerminals = new Set<ActiveSession>();
  const workersOf = (a: ActiveSession | undefined) => (a && a.workers.some((w) => w.state === 'running') ? a.workers : []);

  const chatRow = (c: ChatInfo, s: SessionSummary | null): Row => {
    const a = activity.find((x) => x.source === 'chat' && x.chatId === c.chatId);
    const state = a?.state ?? c.state;
    const last = Math.max(ms(s?.lastAt) ?? 0, c.lastAt, c.turnAt); // 목록(10초마다)이 기록보다 늦을 수 있어 가장 늦은 것
    // 맡긴 일: 답을 기다리면 턴이 돌고 있어도 확인이 먼저다. 턴이 끝나도 맡긴 일이 돌면 작업 중이다
    const status: Row['status'] = state === 'waiting' || !!c.runs?.asking ? { kind: 'ask', text: '확인 필요' }
      : state === 'running' || state === 'starting' || !!c.runs?.active ? { kind: 'run', text: '작업 중' }
        : { kind: 'idle', text: dayText(last, now) };
    return { key: c.chatId, ai: c.provider ?? s?.provider ?? 'claude', sid: c.sessionId ?? s?.id ?? null, chatId: c.chatId, title: s?.title || c.title || '새 세션', status, active: status.kind !== 'idle', at: status.kind === 'idle' ? last : c.turnAt, workers: workersOf(a) };
  };
  const terminalStatus = (a: ActiveSession | undefined): Row['status'] => ({ kind: a && a.state !== 'idle' ? 'run' : 'idle', text: '터미널' });

  const seen = new Set<string>();
  for (const s of sessions) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    const c = live.find((x) => same(x.sessionId, s.id));
    if (c) { usedChats.add(c.chatId); rows.push(chatRow(c, s)); continue; }
    const t = activity.find((x) => x.source === 'terminal' && same(x.sessionId, s.id));
    if (t) shownTerminals.add(t);
    const inTerminal = !!t || s.running === 'terminal';
    const last = ms(s.lastAt) ?? ms(s.startedAt);
    rows.push({
      key: s.id, ai: s.provider ?? 'claude', sid: s.id, chatId: null, title: s.title || '제목 없음',
      status: inTerminal ? terminalStatus(t) : { kind: 'idle', text: dayText(last, now) },
      active: inTerminal, at: (inTerminal ? t?.since ?? ms(s.startedAt) : last) ?? 0, workers: workersOf(t),
    });
  }
  for (const c of live) if (!usedChats.has(c.chatId)) rows.push(chatRow(c, null));
  // 기록 파일이 아직 없는 터미널 세션: 워커가 돌 때만 보인다(빈 세션은 숨김)
  for (const a of activity) {
    if (a.source !== 'terminal' || shownTerminals.has(a) || !workersOf(a).length) continue;
    rows.push({ key: a.sessionId, ai: 'claude', sid: a.sessionId, chatId: null, title: a.title || '터미널 세션', status: terminalStatus(a), active: true, at: a.since, workers: workersOf(a) });
  }
  return rows.sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// 서버가 꺼져 지금 상태를 모를 때: 상태 글자와 워커 시계만 지운다(줄과 순서는 그대로)
export const withoutState = (rows: Row[]): Row[] => rows.map((r) => (r.active ? { ...r, status: { kind: 'idle', text: '' }, workers: [] } : r));

export const isPicked = (r: Row, p: Picked | null): boolean => !!p && ((p.chatId !== null && r.chatId === p.chatId) || same(r.sid, p.sid));

// 처음 5줄 + 돌고 있거나 고른 줄. hidden 은 "더 보기 (n)"
export function visibleRows(rows: Row[], picked: Picked | null, expanded: boolean): { shown: Row[]; hidden: number } {
  const shown = expanded ? rows : rows.filter((r, i) => i < FIRST || r.active || isPicked(r, picked));
  return { shown, hidden: rows.length - shown.length };
}
