// AI 에게 못 보낸 글 되찾기. 서버가 채팅마다 한 번만 준다 → 받은 글을 이어 쓸 입력창(세션, 없으면 새 세션)의 초안 앞에 넣는다.
// 채팅 화면(unsent 이벤트)과 왼쪽 목록(GET /api/sessions)이 함께 부른다. 동시에 불러도 한 번만 묻고 한 번만 넣는다
import { api, type UnsentChat } from './api';
import { chatDraft, drafts, NEW_DRAFT, sessionDraft, type Drafts } from './drafts';

export function createTaker(d: Drafts, ask: (chatId: string) => Promise<{ texts: string[] }>) {
  const asking = new Map<string, Promise<void>>();
  // 세션이 없는 채팅은 다시 열 수 없다 → 거기 쓰던 글도 새 세션으로 옮긴다
  const leave = async (chatId: string) => { await d.quiet(chatDraft(chatId)); d.move(chatDraft(chatId), NEW_DRAFT); };
  const take = (u: UnsentChat): Promise<void> => {
    const cur = asking.get(u.chatId);
    if (cur) return cur;
    const run = (async () => {
      const text = (await ask(u.chatId)).texts.filter((t) => t.trim()).join('\n');
      if (u.sessionId) d.link(u.chatId, u.sessionId); else await leave(u.chatId);
      if (!text) return;
      const key = u.sessionId ? sessionDraft(u.sessionId) : NEW_DRAFT;
      await d.quiet(key);   // 보내는 중이면 끝난 뒤에: 보내기가 끝나며 지우는 글에 휩쓸리지 않게
      d.prepend(key, text);
    })().finally(() => asking.delete(u.chatId));
    asking.set(u.chatId, run);
    return run;
  };
  return { take, leave };
}
const taker = createTaker(drafts, (chatId) => api.unsent(chatId));
export const takeUnsent = taker.take;
export const leaveChat = taker.leave;
