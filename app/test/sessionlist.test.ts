// 왼쪽 목록 만들기(sessionList.ts)와 겹쳐 보내지 않는 읽기(live.ts serial)
import { describe, expect, it } from 'vitest';
import type { ActiveSession, ChatInfo, SessionSummary, WorkerRun } from '../server/chatTypes.ts';
import { serial } from '../web/src/live.ts';
import { newerLimits } from '../web/src/Limits.tsx';
import { buildRows, dayText, visibleRows, withoutState } from '../web/src/sessionList.ts';

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 12, 30, 15, 0); // 수요일
const iso = (t: number) => new Date(t).toISOString();
const sess = (id: string, last: number | null, o: Partial<SessionSummary> = {}): SessionSummary => ({ id, title: `제목 ${id}`, titleSource: 'first', startedAt: last === null ? null : iso(last - 1000), lastAt: last === null ? null : iso(last), messages: 2, mode: null, running: null, ...o });
const chat = (chatId: string, o: Partial<ChatInfo> = {}): ChatInfo => ({ chatId, projectId: 'p', sessionId: null, state: 'idle', mode: null, model: null, effort: null, version: null, lastSeq: 1, title: `글 ${chatId}`, startedAt: NOW - 60000, lastAt: NOW, turnAt: NOW - 60000, ...o });
const worker = (state: WorkerRun['state']): WorkerRun => ({ id: `w-${state}`, worker: 'jh-kit:w', model: null, description: null, background: false, state, startedAt: NOW, endedAt: null });
const act = (o: Partial<ActiveSession>): ActiveSession => ({ sessionId: 's', source: 'chat', chatId: null, title: null, mode: null, state: 'running', workers: [], since: NOW - 5000, ...o });

describe('날짜 글자', () => {
  it.each([
    ['오늘은 시각', at(2026, 12, 30, 9, 5), '09:05'],
    ['오늘 0시', at(2026, 12, 30, 0, 0), '00:00'],
    ['어제(24시간이 안 지났어도)', at(2026, 12, 29, 23, 59), '어제'],
    ['7일 안은 요일', at(2026, 12, 28), '월요일'],
    ['6일 전은 요일', at(2026, 12, 24), '목요일'],
    ['7일 전은 날짜', at(2026, 12, 23), '12월 23일'],
    ['같은 해', at(2026, 3, 5), '3월 5일'],
    ['다른 해', at(2025, 12, 24), '2025년 12월 24일'],
    ['미래(시계가 어긋남)', at(2027, 1, 2), '2027년 1월 2일'],
  ])('%s', (_n, t, want) => expect(dayText(t, NOW)).toBe(want));
  it('해가 바뀌어도 7일 안이면 어제·요일', () => {
    expect(dayText(at(2026, 12, 31), at(2027, 1, 1))).toBe('어제');
    expect(dayText(at(2026, 12, 30), at(2027, 1, 2))).toBe('수요일');
  });
  it('모르는 시각은 빈 글자', () => { expect(dayText(null, NOW)).toBe(''); expect(dayText(NaN, NOW)).toBe(''); });
});

describe('줄 만들기', () => {
  it('AI: 채팅 → 기록 → 없으면 claude', () => {
    const rows = buildRows([sess('a', NOW, { provider: 'codex' }), sess('b', NOW)], [chat('c1', { provider: 'codex' }), chat('c2')], [], NOW);
    expect(Object.fromEntries(rows.map((r) => [r.key, r.ai]))).toEqual({ a: 'codex', b: 'claude', c1: 'codex', c2: 'claude' });
  });
  it('빈 입력이면 줄이 없다', () => expect(buildRows([], [], [], NOW)).toEqual([]));

  it('기록과 채팅에 같은 세션이 있으면 한 줄: 제목은 기록, 주소는 채팅. 대소문자가 달라도 같다', () => {
    const rows = buildRows([sess('abc', NOW - 1000)], [chat('c1', { sessionId: 'ABC', title: null })], [], NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ chatId: 'c1', title: '제목 abc' });
  });
  it('기록 파일이 없는 새 채팅은 첫 글로 보인다. 제목이 없으면 "새 세션", 끝난 채팅은 뺀다', () => {
    const rows = buildRows([], [chat('c1'), chat('c2', { title: null, lastAt: NOW - 90000, turnAt: NOW - 90000 }), chat('c3', { state: 'ended' })], [], NOW);
    expect(rows.map((r) => [r.title, r.chatId])).toEqual([['글 c1', 'c1'], ['새 세션', 'c2']]);
  });
  it('기록이 두 번 와도 한 줄', () => expect(buildRows([sess('a', NOW), sess('a', NOW)], [], [], NOW)).toHaveLength(1));

  it('맡긴 일: 답을 기다리면 확인 필요(턴이 돌고 있어도), 턴이 끝나도 돌면 작업 중, 다 끝났으면 전과 같다', () => {
    const kind = (state: ChatInfo['state'], active: number, asking: number) => { const [r] = buildRows([], [chat('c', { state, runs: { active, asking } })], [], NOW); return `${r.status.kind} ${r.active}`; };
    expect([kind('idle', 0, 1), kind('running', 1, 1), kind('idle', 1, 0), kind('idle', 0, 0), kind('waiting', 1, 0)]).toEqual(['ask true', 'ask true', 'run true', 'idle false', 'ask true']);
  });
  it('상태 글자: 확인 필요·작업 중(starting·running)·터미널·날짜', () => {
    const text = (state: ChatInfo['state']) => buildRows([], [chat('c', { state })], [], NOW)[0].status;
    expect(text('waiting')).toEqual({ kind: 'ask', text: '확인 필요' });
    expect(text('starting')).toEqual({ kind: 'run', text: '작업 중' });
    expect(text('running')).toEqual({ kind: 'run', text: '작업 중' });
    expect(text('idle')).toEqual({ kind: 'idle', text: '15:00' });
    const term = (a: ActiveSession[]) => buildRows([sess('s', NOW, { running: 'terminal' })], [], a, NOW)[0];
    expect(term([act({ source: 'terminal' })]).status).toEqual({ kind: 'run', text: '터미널' });
    expect(term([act({ source: 'terminal', state: 'idle' })]).status).toEqual({ kind: 'idle', text: '터미널' });
    expect(term([]).status.text).toBe('터미널');
    expect(buildRows([sess('s', at(2026, 12, 29))], [], [], NOW)[0].status).toEqual({ kind: 'idle', text: '어제' });
    expect(buildRows([sess('s', null)], [], [], NOW)[0].status.text).toBe('');
  });
  it('작동 중(2초)의 상태가 채팅 목록(10초)보다 먼저다', () => {
    const f = (c: ChatInfo['state'], a: ActiveSession['state']) => buildRows([], [chat('c', { sessionId: 's', state: c })], [act({ chatId: 'c', state: a })], NOW)[0].status.kind;
    expect(f('running', 'waiting')).toBe('ask');
    expect(f('waiting', 'running')).toBe('run');
    expect(f('running', 'idle')).toBe('idle');
  });

  it('최근 순. 돌고 있는 채팅은 마지막 이벤트 시각이 바뀌어도 자리를 지킨다', () => {
    const order = (l1: number, l2: number) => buildRows(
      [sess('old', NOW - 9e6), sess('a', l1), sess('b', l2)],
      [chat('c1', { sessionId: 'a', state: 'running', turnAt: NOW - 3000, lastAt: l1 }), chat('c2', { sessionId: 'b', state: 'running', turnAt: NOW - 2000, lastAt: l2 })], [], NOW).map((r) => r.sid);
    expect(order(NOW, NOW - 500)).toEqual(['b', 'a', 'old']);
    expect(order(NOW - 500, NOW)).toEqual(['b', 'a', 'old']);
  });

  it('먼저 시작했어도 방금 쓴 채팅이 맨 위: 도는 동안은 보낸 시각, 끝나면 마지막 시각', () => {
    const later = Array.from({ length: 5 }, (_, i) => chat(`n${i}`, { startedAt: NOW - 50000 + i, turnAt: NOW - 50000 + i, lastAt: NOW - 40000 + i }));
    const top = (o: Partial<ChatInfo>) => buildRows([], [...later, chat('old', { startedAt: NOW - 9e6, turnAt: NOW - 3000, lastAt: NOW - 1000, ...o })], [], NOW)[0].chatId;
    expect(top({ state: 'running' })).toBe('old');
    expect(top({ state: 'idle' })).toBe('old');
    // 도는 채팅은 오래전에 보냈으면 마지막 이벤트가 방금이어도 올라오지 않는다
    expect(top({ state: 'running', turnAt: NOW - 9e6, lastAt: NOW })).toBe('n4');
    // 작동 중(2초)이 먼저 끝났다고 알려 와도, 채팅 목록(10초)의 옛 시각 때문에 밀리지 않는다
    expect(buildRows([sess('s', NOW - 8e6)], [...later, chat('old', { sessionId: 's', state: 'running', turnAt: NOW - 100, lastAt: NOW - 9e6 })], [act({ chatId: 'old', state: 'idle' })], NOW)[0].chatId).toBe('old');
  });
  it('상태를 모를 때: 상태 글자와 워커만 지우고 줄·순서·보이는 줄은 그대로', () => {
    const rows = buildRows([sess('t', NOW - 5, { running: 'terminal' }), sess('d', at(2026, 12, 29))], [chat('r', { state: 'running' }), chat('w', { state: 'waiting' })], [act({ chatId: 'r', workers: [worker('running')] })], NOW);
    const off = withoutState(rows);
    expect(off.map((r) => r.key)).toEqual(rows.map((r) => r.key));
    expect(off.filter((r) => r.key !== 'd').map((r) => [r.status, r.workers, r.active])).toEqual([1, 2, 3].map(() => [{ kind: 'idle', text: '' }, [], true]));
    expect(off.find((r) => r.key === 'd')!.status.text).toBe('어제');
    expect(withoutState([])).toEqual([]);
  });

  it('워커 줄: 도는 워커가 있을 때만. 기록 없는 터미널 세션도 워커가 돌면 보인다', () => {
    const f = (w: WorkerRun[]) => buildRows([], [chat('c', { sessionId: 's' })], [act({ chatId: 'c', workers: w })], NOW)[0].workers.length;
    expect(f([worker('running'), worker('done')])).toBe(2);
    expect(f([worker('done')])).toBe(0);
    expect(buildRows([], [], [act({ source: 'terminal', workers: [worker('running')] })], NOW)).toMatchObject([{ title: '터미널 세션', sid: 's' }]);
    expect(buildRows([], [], [act({ source: 'terminal' })], NOW)).toEqual([]);
  });
});

describe('처음 5개', () => {
  const many = Array.from({ length: 8 }, (_, i) => sess(`s${i}`, NOW - i * 1000));
  it('5개 이하면 더 보기가 없다', () => expect(visibleRows(buildRows(many.slice(0, 5), [], [], NOW), null, false).hidden).toBe(0));
  it('5개까지 자르고 나머지 수를 센다. 펼치면 다', () => {
    const rows = buildRows(many, [], [], NOW);
    expect(visibleRows(rows, null, false)).toMatchObject({ hidden: 3 });
    expect(visibleRows(rows, null, true)).toEqual({ shown: rows, hidden: 0 });
  });
  it('돌고 있거나 고른 세션은 5개 밖이어도 보인다', () => {
    const rows = buildRows(many, [chat('c7', { sessionId: 's7', state: 'waiting', startedAt: NOW - 9e6 })], [], NOW);
    const r = visibleRows(rows, { chatId: null, sid: 's6' }, false);
    expect(r.shown.map((x) => x.sid)).toEqual(['s0', 's1', 's2', 's3', 's4', 's6', 's7']);
    expect(r.hidden).toBe(1);
  });
});

it('serial: 겹쳐 부르지 않고, 도는 동안 부르면 끝난 뒤 한 번 더. 실패해도 다음이 돈다', async () => {
  let running = 0, max = 0, runs = 0;
  const go = serial(async () => { runs++; max = Math.max(max, ++running); await new Promise((r) => setTimeout(r, 5)); running--; if (runs === 1) throw new Error('실패'); });
  await Promise.all([go(), go(), go()]);
  expect([runs, max]).toEqual([2, 1]);
  await go();
  expect(runs).toBe(3);
});

it('한도: 더 늦게 받은 값만 남긴다(재생된 옛 이벤트·같은 시각·빈 값은 버린다)', () => {
  const l = (receivedAt: number) => ({ receivedAt, rejected: null });
  const [a, b] = [l(1), l(2)];
  expect(newerLimits(null, a)).toBe(a);
  expect(newerLimits(a, b)).toBe(b);
  expect(newerLimits(b, a)).toBe(b);
  expect(newerLimits(b, l(2))).toBe(b);
  expect(newerLimits(b, null)).toBe(b);
  expect(newerLimits(null, null)).toBeNull();
});
