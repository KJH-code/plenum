import { useEffect, useState } from 'react';
import type { ChatInfo } from './api';

// 해시 라우팅: #/ · #/project/<id>[/new | /chat/<chatId> | /session/<sid>] · #/settings/<분류>
export type ProjectRoute = { page: 'project'; id: string } & (
  | { view: 'auto' }                      // 돌고 있는 채팅이 있으면 그 채팅, 없으면 새 세션
  | { view: 'new' }
  | { view: 'chat'; chatId: string }
  | { view: 'session'; sid: string }
);
export type Route = { page: 'home' } | ProjectRoute | { page: 'settings'; cat: string };

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } }; // 깨진 % 주소로 화면이 죽지 않게

export function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decode);
  if (parts[0] === 'project' && parts[1]) {
    const id = parts[1];
    if (parts[2] === 'new') return { page: 'project', id, view: 'new' };
    if (parts[2] === 'chat' && parts[3]) return { page: 'project', id, view: 'chat', chatId: parts[3] };
    if (parts[2] === 'session' && parts[3]) return { page: 'project', id, view: 'session', sid: parts[3] };
    return { page: 'project', id, view: 'auto' };
  }
  if (parts[0] === 'settings') return { page: 'settings', cat: parts[1] || 'general' };
  return { page: 'home' };
}

const P = (id: string) => `#/project/${encodeURIComponent(id)}`;
export const href = {
  home: '#/',
  project: P,
  newSession: (id: string) => `${P(id)}/new`,
  chat: (id: string, chatId: string) => `${P(id)}/chat/${encodeURIComponent(chatId)}`,
  session: (id: string, sid: string) => `${P(id)}/session/${encodeURIComponent(sid)}`,
  settings: (cat: string) => `#/settings/${encodeURIComponent(cat)}`,
};

export function useRoute(): Route {
  const [r, setR] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const on = () => setR(parse(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return r;
}

// 뒤로 가기 목록에 새 칸을 만들지 않고 주소만 바꾼다 (replaceState 는 hashchange 를 내지 않아서 직접 알린다)
export function replaceRoute(hash: string) {
  if (window.location.hash === hash) return;
  window.history.replaceState(null, '', hash);
  window.dispatchEvent(new Event('hashchange'));
}

// 주소 → 무엇을 보일지. chats 는 그 프로젝트의 살아 있는 채팅, sidOf 는 전에 본 채팅의 세션 ID
//   check: 가진 목록에 없는 채팅이라 서버에 한 번 더 물어야 한다
export type Plan = { do: 'show' } | { do: 'go'; hash: string } | { do: 'check' };
export function planRoute(r: ProjectRoute, chats: ChatInfo[], sidOf: (chatId: string) => string | null, checked = false): Plan {
  const live = chats.filter((c) => c.state !== 'ended');
  switch (r.view) {
    case 'new': return { do: 'show' };
    case 'auto': {
      const last = live[live.length - 1];
      return { do: 'go', hash: last ? href.chat(r.id, last.chatId) : href.newSession(r.id) };
    }
    case 'session': {
      const c = live.find((x) => x.sessionId === r.sid);
      return c ? { do: 'go', hash: href.chat(r.id, c.chatId) } : { do: 'show' };
    }
    case 'chat': {
      if (live.some((c) => c.chatId === r.chatId)) return { do: 'show' };
      if (!checked) return { do: 'check' };
      const sid = sidOf(r.chatId);
      return { do: 'go', hash: sid ? href.session(r.id, sid) : href.newSession(r.id) };
    }
  }
}
