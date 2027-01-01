// 쓰던 글(web/src/drafts.ts): 어디에 기억하고, 보낸 뒤 무엇이 남는지
import { describe, expect, it, vi } from 'vitest';
import { afterSent, chatDraft, createDrafts, keepOverReload, NEW_DRAFT, sessionDraft } from '../web/src/drafts.ts';

it('보낸 뒤: 보낸 글만 지우고 더 쓴 글은 남긴다. 고쳐 썼으면 그대로', () => {
  expect(afterSent('둘째', '둘째')).toBe('');
  expect(afterSent('둘째 그리고 셋째', '둘째')).toBe(' 그리고 셋째');
  expect(afterSent('  둘째 \n', '  둘째 \n')).toBe('');
  expect(afterSent('둘째', '둘째\n')).toBe('');            // 보내는 사이 끝 줄바꿈만 지움
  expect(afterSent('둘째\n', '둘째')).toBe('');
  expect(afterSent('아예 다른 글', '둘째')).toBe('아예 다른 글');
  expect(afterSent('', '둘째')).toBe('');
});

it('새 세션 글은 하나, 세션·채팅은 각자', () => {
  const d = createDrafts();
  d.set(NEW_DRAFT, '새'); d.set(sessionDraft('A'), '가'); d.set(chatDraft('A'), '나');
  expect([d.get(NEW_DRAFT), d.get(sessionDraft('a')), d.get(chatDraft('A')), d.get(chatDraft('없음'))]).toEqual(['새', '가', '나', '']);
});

it('채팅의 세션 ID 를 알게 되면 같은 글로 이어지고, 양쪽에서 고칠 수 있다', () => {
  const d = createDrafts();
  d.set(chatDraft('c'), '쓰던 글');
  d.link('c', 'S1');
  expect(d.get(sessionDraft('S1'))).toBe('쓰던 글');
  d.set(sessionDraft('s1'), '고침');
  expect(d.get(chatDraft('c'))).toBe('고침');
  d.link('c', 's1');                                       // 또 알려 줘도 그대로
  expect(d.get(chatDraft('c'))).toBe('고침');
});

it('양쪽에 다른 글이 있으면 둘 다 남긴다. 같으면 하나', () => {
  const d = createDrafts();
  d.set(chatDraft('c'), '채팅 글'); d.set(sessionDraft('s'), '세션 글');
  d.link('c', 's');
  expect(d.get(sessionDraft('s'))).toBe('세션 글\n채팅 글');
  d.set(chatDraft('c2'), '같은 글'); d.set(sessionDraft('s2'), '같은 글');
  d.link('c2', 's2');
  expect(d.get(chatDraft('c2'))).toBe('같은 글');
});

it('새 세션에서 보냄: 보낸 글은 지우고 더 쓴 글은 시작된 채팅으로 옮긴다', () => {
  const d = createDrafts();
  d.set(NEW_DRAFT, '하나');
  d.begin(NEW_DRAFT);
  d.set(NEW_DRAFT, '하나 더 쓴 글');
  d.sent(NEW_DRAFT, '하나');
  d.move(NEW_DRAFT, chatDraft('c'));
  d.end(NEW_DRAFT);
  expect([d.get(NEW_DRAFT), d.get(chatDraft('c')), d.isSending(NEW_DRAFT), d.isSending(chatDraft('c'))]).toEqual(['', ' 더 쓴 글', false, false]);
});

it('보내는 중에 세션 ID 를 알게 돼도 보내는 중 표시가 따라가고 풀린다. 바뀔 때마다 알린다', () => {
  const d = createDrafts();
  const said = vi.fn();
  const off = d.subscribe(said);
  d.begin(chatDraft('c'));
  d.link('c', 's');
  expect(d.isSending(sessionDraft('s'))).toBe(true);
  d.end(chatDraft('c'));
  expect(d.isSending(sessionDraft('s'))).toBe(false);
  expect(said).toHaveBeenCalledTimes(3);
  off();
  d.set(NEW_DRAFT, 'x');
  expect(said).toHaveBeenCalledTimes(3);
});
it('되돌아온 글은 이미 쓴 글 앞에. 보내는 중이면 quiet 가 기다린다', async () => {
  const d = createDrafts();
  d.prepend(NEW_DRAFT, '못 보낸 글');
  d.set(sessionDraft('s'), '쓰던 글'); d.prepend(sessionDraft('S'), '하나\n둘');
  d.set(chatDraft('빈'), '  '); d.prepend(chatDraft('빈'), '글');
  expect([d.get(NEW_DRAFT), d.get(sessionDraft('s')), d.get(chatDraft('빈'))]).toEqual(['못 보낸 글', '하나\n둘\n쓰던 글', '글']);
  let done = false;
  d.begin(NEW_DRAFT);
  const wait = d.quiet(NEW_DRAFT).then(() => { done = true; });
  await Promise.resolve();
  expect(done).toBe(false);
  d.end(NEW_DRAFT);
  await wait;
  await d.quiet(NEW_DRAFT);
});

describe('새로고침을 넘기기', () => {
  // 한 탭: 저장소는 남고 화면(글·창)은 새로 생긴다
  function tab(first?: string) {
    const kept = new Map<string, string>(first === undefined ? [] : [['plenum.drafts', first]]);
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } };
    const load = () => {
      const d = createDrafts(), leave: (() => void)[] = [];
      keepOverReload(d, { addEventListener: (type: string, f: any) => { if (type === 'pagehide') leave.push(f); } } as any, store);
      return { d, leave: () => leave.forEach((f) => f()) };
    };
    return { kept, load };
  }
  it('쓰던 글이 그대로 돌아오고, 저장소에는 안 남는다', () => {
    const t = tab(), a = t.load();
    a.d.set(NEW_DRAFT, '새 글'); a.d.link('c1', 'S1'); a.d.set(chatDraft('c1'), '길게\n쓰던 글');
    a.leave();
    const b = t.load();
    expect([b.d.get(NEW_DRAFT), b.d.get(sessionDraft('s1'))]).toEqual(['새 글', '길게\n쓰던 글']);
    expect(t.kept.size).toBe(0);
  });
  it('보내는 중인 글은 안 넘긴다(두 번 보내지 않게). 다 지웠으면 옛 글이 살아나지 않는다', () => {
    const t = tab(), a = t.load();
    a.d.set(NEW_DRAFT, '가는 중'); a.d.begin(NEW_DRAFT); a.d.set(sessionDraft('s'), '남을 글');
    a.leave();
    const b = t.load();
    expect([b.d.get(NEW_DRAFT), b.d.get(sessionDraft('s'))]).toEqual(['', '남을 글']);
    b.leave(); b.d.set(sessionDraft('s'), ''); b.leave();   // 뒤로 가기로 되살아난 화면은 두 번 떠난다
    expect(t.kept.size).toBe(0);
  });
  it('저장소의 이상한 값·못 쓰는 저장소에도 켜진다', () => {
    for (const bad of ['{', '{}', 'null', '[1, ["new"], ["new", 3], null]']) expect(tab(bad).load().d.get(NEW_DRAFT)).toBe('');
    const no = () => { throw new Error('막힘'); }, d = createDrafts();
    let leave = () => {};
    keepOverReload(d, { addEventListener: (_: string, f: any) => { leave = f; } } as any, { getItem: no, setItem: no, removeItem: no });
    d.set(NEW_DRAFT, '가');
    expect(leave).not.toThrow();
  });
});
