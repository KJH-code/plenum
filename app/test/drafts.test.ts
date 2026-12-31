// 쓰던 글(web/src/drafts.ts): 어디에 기억하고, 보낸 뒤 무엇이 남는지
import { expect, it, vi } from 'vitest';
import { afterSent, chatDraft, createDrafts, NEW_DRAFT, sessionDraft } from '../web/src/drafts.ts';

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
