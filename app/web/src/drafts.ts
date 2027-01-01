// 쓰던 글: 화면을 옮겨 다녀도 남고, 새로고침(서버가 죽어서 다시 켰을 때도)을 넘긴다. 창을 닫으면 사라진다.
//   'new' 새 세션(프로젝트와 상관없이 하나) · 's:<세션 ID>' · 'c:<채팅 ID>'(세션 ID 를 아직 모르는 채팅)
// 채팅의 세션 ID 를 알게 되면 link 로 잇는다. 그 뒤로 'c:' 로 물어도 그 세션의 글이 나온다.
import { useSyncExternalStore } from 'react';

export const NEW_DRAFT = 'new';
export const sessionDraft = (sid: string) => `s:${sid.toLowerCase()}`;
export const chatDraft = (chatId: string) => `c:${chatId}`;

// 보내기가 성공한 뒤 남길 글: 보낸 글로 시작하면 그 뒤에 더 쓴 것만, 아니면(고쳐 썼으면) 그대로
export function afterSent(now: string, sent: string): string {
  const t = sent.trim(), body = now.trimStart();
  const rest = now.startsWith(sent) ? now.slice(sent.length) : body.startsWith(t) ? body.slice(t.length) : now;
  return rest.trim() ? rest : '';
}

export function createDrafts() {
  const texts = new Map<string, string>();
  const sessions = new Map<string, string>();   // 'c:…' → 's:…'
  const sending = new Set<string>();
  const listeners = new Set<() => void>();
  const at = (key: string) => sessions.get(key) ?? key;
  const tell = () => { for (const l of [...listeners]) l(); };
  const put = (key: string, text: string) => { if (text) texts.set(key, text); else texts.delete(key); };
  // 두 곳에 다른 글이 있으면 잃지 않게 이어 붙인다
  const carry = (from: string, to: string) => {
    if (from === to) return;
    const a = texts.get(to) ?? '', b = texts.get(from) ?? '';
    put(to, !a || a === b ? b : !b ? a : `${a}\n${b}`);
    texts.delete(from);
  };
  return {
    get: (key: string): string => texts.get(at(key)) ?? '',
    set(key: string, text: string) { put(at(key), text); tell(); },
    // 보낸 글만 지운다. 그 화면이 이미 사라졌어도 된다
    sent(key: string, text: string) { const k = at(key); put(k, afterSent(texts.get(k) ?? '', text)); tell(); },
    // 되돌아온 글: 이미 쓴 글이 있으면 그 앞에
    prepend(key: string, text: string) { const k = at(key), cur = texts.get(k) ?? ''; put(k, cur.trim() ? `${text}\n${cur}` : text); tell(); },
    move(from: string, to: string) { carry(at(from), at(to)); tell(); },
    link(chatId: string, sid: string) {
      const c = chatDraft(chatId), was = at(c), to = sessionDraft(sid);
      if (was === to) return;
      sessions.set(c, to);
      carry(was, to);
      if (sending.delete(was)) sending.add(to);
      tell();
    },
    // 보내는 중 표시: 다른 화면에 갔다 와도 같은 글을 두 번 보내지 않게 한다
    begin(key: string) { sending.add(at(key)); tell(); },
    end(key: string) { sending.delete(at(key)); tell(); },
    isSending: (key: string): boolean => sending.has(at(key)),
    // 그 글을 보내는 중이면 끝날 때까지 기다린다
    quiet: (key: string): Promise<void> => new Promise((ok) => {
      const look = () => { if (sending.has(at(key))) return; listeners.delete(look); ok(); };
      listeners.add(look);
      look();
    }),
    // 새로고침을 넘길 글. 보내는 중인 것은 뺀다(이미 갔을 수 있어서 남기면 두 번 보내게 된다)
    entries: (): [string, string][] => [...texts].filter(([k]) => !sending.has(k)),
    going: (): [string, string][] => [...texts].filter(([k]) => sending.has(k)),
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}
export type Drafts = ReturnType<typeof createDrafts>;
export const drafts = createDrafts();

// 화면을 떠날 때 이 탭의 저장소에 두고, 다시 켜지면 꺼내고 지운다
const KEEP = 'plenum.drafts';
export function keepOverReload(d: Drafts, win: Pick<Window, 'addEventListener'>, store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): void {
  try {
    const saved: unknown = JSON.parse(store.getItem(KEEP) ?? '[]');
    store.removeItem(KEEP);
    if (Array.isArray(saved)) for (const e of saved) if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') d.set(e[0], e[1]);
  } catch { /* 저장소를 못 쓰면 새로고침 때 사라질 뿐이다 */ }
  // 브라우저는 떠나기 전에 가던 요청부터 끊는다. 그러면 보내기가 실패한 것으로 끝나서 pagehide 때는 보내던 글인지 모른다 → 떠나기 시작할 때 적어 둔다
  let going = new Map<string, string>();
  win.addEventListener('beforeunload', () => { going = new Map(d.going()); });
  win.addEventListener('pagehide', () => {
    const now = d.entries().filter(([k, text]) => going.get(k) !== text);
    try { if (now.length) store.setItem(KEEP, JSON.stringify(now)); else store.removeItem(KEEP); } catch { /* 무시 */ }
  });
}
if (typeof window !== 'undefined') { try { keepOverReload(drafts, window, window.sessionStorage); } catch { /* 저장소가 막힌 브라우저 */ } }

export function useDraft(key: string): { text: string; sending: boolean } {
  const text = useSyncExternalStore(drafts.subscribe, () => drafts.get(key));
  const sending = useSyncExternalStore(drafts.subscribe, () => drafts.isSending(key));
  return { text, sending };
}
