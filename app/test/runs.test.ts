// 맡긴 일의 순수 함수(web/src/runlist.ts), 맡길 AI 등록 규칙(helperform.ts), run 이벤트(Chat.tsx applyEvent)
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HiredWorker, RunInfo, RunReason } from '../server/chatTypes.ts';
import { applyEvent, emptyView } from '../web/src/Chat.tsx';
import type { Ai } from '../web/src/ais.ts';
import { firstAi, freeName, mustTest, permFor, taken } from '../web/src/helperform.ts';
import { answerRun, canDo, closeRuns, problemOf, discardAsk, dropRun, eventRun, firstLine, leftText, lineOf, listRuns, mergeText, reasonText, rememberClosed, shownRuns, stateText, summary, wasClosed } from '../web/src/runlist.ts';

const run = (id: string, o: Partial<RunInfo> = {}): RunInfo => ({
  id, worker: 'Codex', provider: 'codex', model: null, permission: 'copy', title: `일 ${id}`, task: '', state: 'running', reason: null, startedAt: 1000, endedAt: null,
  activity: null, message: null, chatId: 'c', card: null, ask: null, changes: null, notes: [], ...o,
});
const changes = (o: Partial<NonNullable<RunInfo['changes']>> = {}) => ({ files: [{ path: 'a', op: 'add' as const }], merge: 'pending' as const, conflicts: [], undoable: false, leftover: 0, ...o });
const done = (o: Partial<RunInfo> = {}) => run('d', { state: 'done', endedAt: 69000, ...o });
const ask = { requestId: 'q', kind: 'merge' as const, changes: [], more: 0 };

describe('모으기', () => {
  it('이벤트로만 안 일도 끊긴 동안 다른 창에서 지웠으면 그 세션의 목록을 읽을 때 뺀다. 다른 세션의 목록으로는 안 뺀다', () => {
    const rs = eventRun(eventRun({}, run('a'), 's'), run('b'), 's');
    expect(Object.values(listRuns(rs, [], rs, '다른 세션')).map((e) => e.run?.id)).toEqual(['a', 'b']);
    expect(shownRuns(listRuns(rs, [run('b')], rs, 's')).map((r) => r.id)).toEqual(['b']);
    // 대화의 세션이 바뀐 뒤 온 소식은 처음 들은 세션을 지킨다. 물은 뒤에 소식이 온 일은 그대로 둔다
    const later = eventRun(rs, run('a', { state: 'done' }), 's2');
    expect([later.a.sid, listRuns(later, [], rs, 's').a.run?.state]).toEqual(['s', 'done']);
  });

  it('이벤트는 같은 번호를 덮고, 묻는 사이에 온 이벤트는 목록이 못 덮는다. 목록끼리는 새것이 이긴다', () => {
    const a1 = run('a'), a2 = run('a', { state: 'done' }), b1 = run('b'), b2 = run('b', { state: 'failed' });
    let rs = listRuns(eventRun({}, a2), [a1, b1], {}, 's');   // 물을 때는 없었다
    expect([rs.a.run, rs.b.run]).toEqual([a2, b1]);
    const asked = rs, a3 = run('a', { state: 'done', message: '끝' });
    rs = listRuns(eventRun(rs, a3), [a1, b2], asked, 's');
    expect([rs.a.run, rs.b.run]).toEqual([a3, b2]);
  });
  it('묻는 사이에 아무 소식도 없었으면 목록이 맞다: 다른 창에서 되돌린 것이 보인다. 같은 내용이면 다시 그리지 않는다', () => {
    const merged = done({ changes: changes({ merge: 'merged', undoable: true }) }), undone = done({ changes: changes({ merge: 'undone' }) });
    const rs = eventRun({}, merged), next = listRuns(rs, [undone], rs, 's');
    expect(next.d.run).toBe(undone);
    expect(listRuns(next, [structuredClone(undone)], next, 's')).toBe(next);
  });
  it('이 대화의 목록에 있던 일이 빠졌으면 지운 것이다. 목록에 나온 적 없는 일과 다른 세션의 일은 둔다', () => {
    const a = run('a'), b = run('b'), first = eventRun({}, a), rs = eventRun(listRuns(first, [a], first, 's'), b);
    const ids = (x: typeof rs) => shownRuns(x).map((r) => r.id);
    expect(ids(listRuns(rs, [], rs, 's'))).toEqual(['b']);
    expect(ids(listRuns(rs, [], rs, '다른 세션'))).toEqual(['b', 'a']);
    const moved = eventRun(rs, run('a', { state: 'done' }));
    expect(ids(listRuns(moved, [], rs, 's'))).toEqual(['b', 'a']);              // 묻는 사이에 소식이 왔다
    expect(ids(listRuns(moved, [], moved, 's'))).toEqual(['b']);                // 이벤트로 바뀌어도 목록에 있던 것은 안다
    expect(ids(listRuns(listRuns(rs, [], rs, 's'), [a], {}, 's'))).toEqual(['b']);
  });
  it('단추의 답: 그사이 이벤트가 왔으면 버린다. 아니면 쓰고, 뒤에 온 목록이 못 덮는다', () => {
    const before = run('a'), event = run('a', { state: 'done' }), got = run('a', { state: 'stopped' });
    const rs = eventRun({}, before);
    expect(answerRun(eventRun(rs, event), before, got).a.run).toBe(event);
    expect(listRuns(answerRun(rs, before, got), [before], rs, 's').a.run).toBe(got);
    expect(answerRun({}, before, got)).toEqual({});
  });
  it('지운 일은 늦게 온 이벤트·목록·답으로 되살아나지 않는다', () => {
    const a = run('a'), rs = dropRun(eventRun({}, a), 'a');
    expect([shownRuns(eventRun(rs, a)), shownRuns(listRuns(rs, [a], rs, 's')), shownRuns(answerRun(rs, a, a)), shownRuns(closeRuns(rs))]).toEqual([[], [], [], []]);
  });
  it('서버를 다시 켬: 돌던 것만 멈춤으로, 그 뒤 목록이 이긴다', () => {
    const rs = closeRuns(eventRun(eventRun({}, run('a', { ask })), done()));
    expect(rs.a.run).toMatchObject({ state: 'stopped', reason: 'server-closed', ask: null, chatId: null });
    expect(rs.d.run!.state).toBe('done');
    const saved = run('a', { state: 'stopped', reason: 'server-closed', changes: changes() });
    expect(listRuns(rs, [saved], rs, 's').a.run).toBe(saved);
  });
  it('새로 맡긴 일이 위. 같은 때면 번호로 늘 같은 차례', () => {
    const rs = [run('a'), run('c', { startedAt: 5 }), run('b')].reduce((all, r) => eventRun(all, r), {});
    expect(shownRuns(rs).map((r) => r.id)).toEqual(['b', 'a', 'c']);
  });
  it('대화 이벤트로 들어온다. 이미 본 번호는 버린다', () => {
    const v = emptyView();
    applyEvent(v, { seq: 2, at: 0, type: 'run', run: run('a') });
    expect(applyEvent(v, { seq: 2, at: 0, type: 'run', run: run('a', { state: 'done' }) })).toBe(false);
    expect([shownRuns(v.runs).map((r) => r.state), v.items]).toEqual([['running'], []]);
    // 다른 창에서 지웠다. 모르는 번호여도 괜찮다
    applyEvent(v, { seq: 3, at: 0, type: 'run-gone', runId: 'a' });
    applyEvent(v, { seq: 4, at: 0, type: 'run-gone', runId: 'z' });
    applyEvent(v, { seq: 5, at: 0, type: 'run', run: run('a') });
    expect([shownRuns(v.runs), v.items]).toEqual([[], []]);
  });
});

describe('말', () => {
  it('상태와 시간. 답할 것이 있으면 끝났어도 확인 필요', () => {
    const t = (r: RunInfo) => { const s = stateText(r); return `${s.text}/${s.tone}`; };
    expect([run('a', { state: 'starting' }), run('a'), run('a', { state: 'waiting' }), done({ ask }), done(), done({ state: 'failed' }), done({ state: 'stopped', endedAt: null }), done({ endedAt: 1500 })].map(t))
      .toEqual(['준비 중/run', '작업 중/run', '확인 필요/ask', '확인 필요/ask', '끝남 · 1분 8초/idle', '실패 · 1분 8초/bad', '멈춤/idle', '끝남/idle']);
  });
  it('이유마다 다른 말이 있다. 모르는 이유도 말한다. 남은 변경이 있으면 알린다', () => {
    const all: RunReason[] = ['start', 'copy', 'login', 'limit', 'denied', 'timeout', 'ai-error', 'exited', 'user-stopped', 'leader-stopped', 'leader-closed', 'server-closed'];
    expect(new Set(all.map((reason) => reasonText(done({ reason })))).size).toBe(all.length);
    expect(reasonText(done({ reason: '새 이유' as RunReason }))).toBe('왜 멈췄는지 모른다');
    expect(reasonText(done({ reason: 'timeout', changes: changes() }))).toMatch(/그때까지 바꾼 것은 남아 있다$/);
    expect(reasonText(done())).toBeNull();
  });
  it('마지막 말의 첫 줄: 마크다운 표시를 뗀다. 없으면 빈 글', () => {
    expect([null, '', '\n---\n## 한 일\n본문', '- **a.ts** 를 `고침`', '1. [글](http://x) 봄', '3개를 고침'].map(firstLine)).toEqual(['', '', '한 일', 'a.ts 를 고침', '글 봄', '3개를 고침']);
    expect([lineOf(run('a', { activity: '읽는 중', message: '옛말' })), lineOf(run('a')), lineOf(done({ message: '끝' })), lineOf(done({ message: '끝', reason: 'timeout' }))]).toEqual(['읽는 중', '', '끝', '너무 오래 걸려서 멈췄다']);
  });
  it('합침 상태와 안 맞은 파일', () => {
    expect([undefined, null, 'pending', 'merged', 'undone', 'by-hand', 'none'].map((merge) => mergeText(done({ changes: merge === undefined ? null : changes({ merge: merge as any }) }))?.text)).toEqual([undefined, '이 폴더에 바로 썼다', '아직 안 합침', '합침', '되돌림', '따로 맞춰 넣음', '합칠 변경이 없다']);
    expect(mergeText(done({ changes: changes({ merge: null, onlyRan: true }) }))).toEqual({ text: '이 폴더에서 명령을 돌렸다', hint: '파일이 바뀌었을 수 있다' });
    expect(problemOf(done({ changes: changes() }))).toBeNull();
    expect(problemOf(done({ changes: changes({ conflicts: ['a'] }) }))!.why).toMatch(/^합치지 못했다/);
    expect(problemOf(done({ changes: changes({ conflicts: ['a'], merge: 'merged' }) }))!.why).toMatch(/^되돌리지 못했다/);
    // 파일이 잠겨서 못 옮긴 것은 "네가 고쳤다"고 하지 않는다. 못 돌려놓았으면 "그대로다"라고 하지 않는다
    const locked = done({ changes: changes({ blocked: { files: ['b'], why: '다른 프로그램이 쓰고 있다' } }) }), stuck = done({ changes: changes({ conflicts: ['a'], stuck: { files: ['c'], dir: '/설정/before' } }) });
    expect([problemOf(locked)!.files, /네 폴더에서도/.test(problemOf(locked)!.why), /다른 프로그램이 쓰고 있다/.test(problemOf(locked)!.why)]).toEqual([['b'], false, true]);
    expect([problemOf(stuck)!.files, /그대로다/.test(problemOf(stuck)!.why + mergeText(stuck)!.hint), problemOf(stuck)!.todo]).toEqual([['c'], false, '원래 내용은 여기에 남겨 두었다: /설정/before']);
    expect(problemOf(done({ changes: changes({ merge: 'by-hand', stuck: { files: ['c'], dir: '/설정/before' } }) }))).toBeNull();
    // 되돌리기가 일부 안 됐으면 "합치기 전으로 돌아갔다"고도, "합치지 못했다"고도 하지 않는다
    const half = done({ changes: changes({ merge: 'undone', stuck: { files: ['c'], dir: '/설정/before' } }) });
    expect([mergeText(half), problemOf(half)!.why]).toEqual([{ text: '되돌림', hint: '' }, '아래 파일은 합치기 전으로 돌려놓지 못했다']);
    // 폴더가 사라져서 모르면 그대로라고 하지 않고, 지울 때 원래 내용이 없어진다고 말한다
    for (const [merge, word, button] of [['pending', '합치다가', '`합치기`'], ['undone', '합치다가', '`다시 합치기`'], ['merged', '되돌리다가', '`되돌리기`']] as const) {
      const lost = done({ changes: changes({ merge, blocked: { files: ['b'], why: '없다' }, unsure: { why: '폴더가 안 보인다', dir: '/설정/before' } }) }), p = problemOf(lost)!;
      expect([/그대로|돌아갔다/.test(mergeText(lost)!.hint + p.why), p.why.startsWith(word), p.todo.includes(button), p.todo.includes('/설정/before')], merge).toEqual([false, true, true, true]);
      expect(discardAsk(lost)).toMatch(/합치기 전의 원래 내용/);
    }
    expect([leftText(done()), leftText(done({ changes: changes({ leftover: 2 }) }))]).toEqual([null, 'git이 무시하는 파일 2개는 합치지 않는다. 복사본에만 있다']);
  });
  it('좁은 화면 한 줄', () => {
    expect(summary([run('a'), run('b', { state: 'waiting' }), done()])).toBe('맡긴 일 2개 작업 중 · 확인 필요 1');
    expect(summary([done({ changes: changes() }), done()])).toBe('맡긴 일 2개 · 아직 안 합침 1');
    expect(summary([done({ changes: changes(), ask })])).toBe('맡긴 일 1개 · 확인 필요 1');
    expect(summary([run('a')], true)).toBe('맡긴 일 1개');
  });
});

describe('단추', () => {
  const can = (r: RunInfo) => Object.entries(canDo(r)).filter(([, on]) => on).map(([k]) => k);
  it('상태마다 누를 수 있는 것', () => {
    expect(can(run('a'))).toEqual(['stop']);
    expect(can(run('a', { state: 'waiting' }))).toEqual(['stop']);
    expect(can(done())).toEqual(['discard']);
    expect(can(done({ changes: changes() }))).toEqual(['merge', 'discard']);
    expect(can(done({ changes: changes({ files: [] }) }))).toEqual(['discard']);
    expect(can(done({ changes: changes({ merge: 'merged', undoable: true }) }))).toEqual(['undo', 'discard']);
    expect(can(done({ changes: changes({ merge: 'undone' }) }))).toEqual(['merge', 'discard']);
    expect(can(done({ changes: changes({ merge: null }) }))).toEqual(['discard']);
    expect(can(done({ changes: changes({ conflicts: ['a'] }) }))).toEqual(['merge', 'byHand', 'discard']);
    expect(can(done({ changes: changes({ merge: 'by-hand', conflicts: ['a'] }) }))).toEqual(['discard']);
    expect(can(done({ changes: changes({ merge: 'none', files: [], leftover: 1, left: { dir: '/x', files: ['out/a'] } }) }))).toEqual(['open', 'discard']);
    expect(can(done({ changes: changes(), ask }))).toEqual([]);
  });
  it('지우기 전에: 없어지는 것이 있을 때만 묻는다', () => {
    expect(discardAsk(done())).toBeNull();
    expect(discardAsk(done({ changes: changes({ merge: 'merged' }) }))).toBeNull();
    expect(discardAsk(done({ changes: changes() }))).toMatch(/합치지 않은 변경\(파일 1개\)\. 다시/);
    expect(discardAsk(done({ changes: changes({ merge: 'merged', leftover: 2 }) }))).toMatch(/없어지는 것: 복사본에만 있는 파일 2개/);
    expect(discardAsk(done({ changes: changes({ merge: 'merged', undoable: true }) }))).toMatch(/되돌릴 수 없다/);
    expect(discardAsk(done({ changes: changes({ stuck: { files: ['a', 'b'], dir: '/x' } }) }))).toMatch(/합치기 전의 원래 내용\(파일 2개\)/);
    expect(discardAsk(done(), true)).toMatch(/합치지 않은 변경/);
  });
});

describe('닫음 기억', () => {
  afterEach(() => vi.unstubAllGlobals());
  const store = (first?: string) => { const m = new Map(first === undefined ? [] : [['plenum.runs.closed', first]]); vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }); return m; };
  it('채팅 ID 로 닫아도 세션 ID 로 찾는다. 다시 열면 잊는다. 200개까지', () => {
    const m = store();
    rememberClosed(['c1', 's1'], true);
    expect([wasClosed([null, 's1']), wasClosed(['c1', null]), wasClosed(['c2', null]), wasClosed([null, null])]).toEqual([true, true, false, false]);
    rememberClosed(['c2', 's1'], false);
    expect(wasClosed([null, 's1'])).toBe(false);
    for (let i = 0; i < 300; i++) rememberClosed([`x${i}`], true);
    expect(JSON.parse(m.get('plenum.runs.closed')!)).toHaveLength(200);
    expect(wasClosed(['x299'])).toBe(true);
  });
  it('저장된 값이 깨졌거나 저장소가 없어도 동작한다', () => {
    for (const bad of ['{', '{}', 'null', '[1,null]']) { store(bad); expect(wasClosed(['a'])).toBe(false); }
    vi.unstubAllGlobals();
    expect(() => rememberClosed(['a'], true)).not.toThrow();
  });
});

describe('맡길 AI 등록', () => {
  const w = (name: string, o: Partial<HiredWorker> = {}): HiredWorker => ({ id: name, name, provider: 'codex', model: null, effort: null, job: '코드 구현', permission: 'copy', enabled: true, ...o });
  const ai = (id: string, problem: string | null = null) => ({ id, name: id, models: [], effortSelect: false, info: { problem } }) as unknown as Ai;
  it('이름: 겹치면 번호. 대소문자·한글 조합 차이는 같은 이름, 자기 자신은 아니다', () => {
    expect(freeName('Codex', [])).toBe('Codex');
    expect(freeName('Codex', [w('codex'), w('Codex 2')])).toBe('Codex 3');
    expect(taken('검토'.normalize('NFD'), [w('검토')])).toBe(true);
    expect(taken(' CODEX ', [w('Codex')], 'Codex')).toBe(false);
  });
  it('처음 AI: Codex 먼저, 못 쓰면 다음, 하나도 없으면 null. 확인 전이면 쓸 수 있다고 본다', () => {
    expect(firstAi([ai('claude'), ai('codex')])?.id).toBe('codex');
    expect(firstAi([ai('claude'), ai('codex', 'login')])?.id).toBe('claude');
    expect(firstAi([ai('claude', 'login')])).toBeNull();
    expect(firstAi([])).toBeNull();
    expect(firstAi([{ ...ai('codex'), info: null }])?.id).toBe('codex');
  });
  it('하는 일 → 권한, 시험할 때', () => {
    expect([permFor('검토·조사', 'copy', false), permFor('코드 구현', 'read', false), permFor('검토·조사', 'here', true)]).toEqual(['read', 'copy', 'here']);
    const old = w('a');
    expect([mustTest(old, null), mustTest({ ...old, name: 'b', permission: 'read', job: 'x' }, old), mustTest({ ...old, model: 'm' }, old), mustTest({ ...old, effort: 'high' }, old), mustTest({ ...old, provider: 'claude' }, old)]).toEqual([true, false, true, true, true]);
  });
});
