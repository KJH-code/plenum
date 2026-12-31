// 못 보낸 글(web/src/unsent.ts): 어느 입력창으로 돌아가고, 두 번 들어가지 않는지
import { expect, it, vi } from 'vitest';
import { chatDraft, createDrafts, NEW_DRAFT, sessionDraft } from '../web/src/drafts.ts';
import { createTaker } from '../web/src/unsent.ts';

// 서버처럼 한 번만 준다
const server = (texts: string[]) => vi.fn(async () => ({ texts: texts.splice(0) }));

it('세션이 있으면 그 세션의 글 앞에, 없으면 새 세션의 글 앞에. 그 채팅에 쓰던 글도 따라간다', async () => {
  const d = createDrafts();
  d.set(chatDraft('c1'), '쓰던 글');
  await createTaker(d, server(['하나', '둘'])).take({ chatId: 'c1', sessionId: 'S1' });
  expect([d.get(sessionDraft('s1')), d.get(chatDraft('c1')), d.get(NEW_DRAFT)]).toEqual(['하나\n둘\n쓰던 글', '하나\n둘\n쓰던 글', '']);
  d.set(chatDraft('c2'), '더 쓴 글'); d.set(NEW_DRAFT, '새 세션 글');
  await createTaker(d, server(['첫 글'])).take({ chatId: 'c2', sessionId: null });
  expect([d.get(NEW_DRAFT), d.get(chatDraft('c2'))]).toEqual(['첫 글\n새 세션 글\n더 쓴 글', '']);
});

it('채팅 화면과 목록이 함께 가져가도 한 번만 들어간다', async () => {
  const d = createDrafts(), ask = server(['하나']), t = createTaker(d, ask), u = { chatId: 'c', sessionId: null };
  await Promise.all([t.take(u), t.take(u)]);
  expect(ask).toHaveBeenCalledTimes(1);
  await t.take(u);                                        // 다음 목록 갱신: 서버는 빈 목록을 준다
  expect(d.get(NEW_DRAFT)).toBe('하나');
});

it('가져오기에 실패하면 글을 건드리지 않고 다음에 다시 가져온다. 빈 글은 넣지 않는다', async () => {
  const d = createDrafts();
  d.set(NEW_DRAFT, '쓰던 글');
  const ask = vi.fn<(id: string) => Promise<{ texts: string[] }>>().mockRejectedValueOnce(new Error('꺼짐')).mockResolvedValueOnce({ texts: ['하나'] }).mockResolvedValue({ texts: ['', ' '] });
  const t = createTaker(d, ask), u = { chatId: 'c', sessionId: null };
  await expect(t.take(u)).rejects.toThrow('꺼짐');
  expect(d.get(NEW_DRAFT)).toBe('쓰던 글');
  await t.take(u); await t.take(u);
  expect(d.get(NEW_DRAFT)).toBe('하나\n쓰던 글');
});

it('보내기가 끝나며 지우는 글에 휩쓸리지 않는다', async () => {
  const d = createDrafts();
  d.set(sessionDraft('s'), '하나'); d.begin(sessionDraft('s'));
  const p = createTaker(d, server(['하나'])).take({ chatId: 'c', sessionId: 's' });
  await new Promise((r) => setTimeout(r));
  d.sent(sessionDraft('s'), '하나'); d.end(sessionDraft('s'));
  await p;
  expect(d.get(sessionDraft('s'))).toBe('하나');
});
