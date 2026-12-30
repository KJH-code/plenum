// 주소 읽기·만들기 왕복과, 주소 → 무엇을 보일지(planRoute)
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { ChatInfo } from '../server/chatTypes.ts';
import { href, parse, planRoute, type ProjectRoute } from '../web/src/route.ts';
import { APP } from './helpers.ts';

it('왕복: 한글·공백·/·% 가 있는 ID 도 그대로 돌아온다', () => {
  for (const id of ['p1', '영상 편집', 'a/b', '100%', '#?&']) {
    expect(parse(href.project(id))).toEqual({ page: 'project', id, view: 'auto' });
    expect(parse(href.newSession(id))).toEqual({ page: 'project', id, view: 'new' });
    expect(parse(href.chat(id, id))).toEqual({ page: 'project', id, view: 'chat', chatId: id });
    expect(parse(href.session(id, id))).toEqual({ page: 'project', id, view: 'session', sid: id });
    expect(parse(href.settings(id))).toEqual({ page: 'settings', cat: id });
  }
  expect(parse(href.home)).toEqual({ page: 'home' });
});

it('모자라거나 깨진 주소', () => {
  for (const h of ['', '#', '#/', '#/project', '#/없는화면/x']) expect(parse(h)).toEqual({ page: 'home' });
  for (const h of ['#/project/p/chat', '#/project/p/session/', '#/project/p/모름']) expect(parse(h)).toEqual({ page: 'project', id: 'p', view: 'auto' });
  expect(parse('#/settings')).toEqual({ page: 'settings', cat: 'general' });
  expect(parse('#/project/%E0%A4%A')).toEqual({ page: 'project', id: '%E0%A4%A', view: 'auto' });
});

const c = (chatId: string, sessionId: string | null, state: ChatInfo['state'] = 'idle') => ({ chatId, sessionId, state }) as ChatInfo;
const plan = (h: string, chats: ChatInfo[], sid: string | null = null, checked = false) => planRoute(parse(h) as ProjectRoute, chats, () => sid, checked);
it('프로젝트 주소: 돌고 있는 채팅이 있으면 마지막 채팅, 없거나 끝났으면 새 세션', () => {
  expect(plan('#/project/p', [c('a', null), c('b', null)])).toEqual({ do: 'go', hash: '#/project/p/chat/b' });
  expect(plan('#/project/p', [c('a', null, 'ended')])).toEqual({ do: 'go', hash: '#/project/p/new' });
  expect(plan('#/project/p', [])).toEqual({ do: 'go', hash: '#/project/p/new' });
});
it('세션 주소: 살아 있는 채팅이면 그 채팅, 아니면 지난 기록', () => {
  expect(plan('#/project/p/session/s', [c('a', 's')])).toEqual({ do: 'go', hash: '#/project/p/chat/a' });
  expect(plan('#/project/p/session/s', [c('a', 's', 'ended')])).toEqual({ do: 'show' });
});
it('채팅 주소: 없어졌으면 서버에 확인한 뒤 아는 세션, 모르면 새 세션', () => {
  expect(plan('#/project/p/chat/a', [c('a', null)])).toEqual({ do: 'show' });
  expect(plan('#/project/p/chat/x', [], 's')).toEqual({ do: 'check' });
  expect(plan('#/project/p/chat/x', [], 's', true)).toEqual({ do: 'go', hash: '#/project/p/session/s' });
  expect(plan('#/project/p/chat/x', [], null, true)).toEqual({ do: 'go', hash: '#/project/p/new' });
});

it('옛 자리표시 문구가 화면 소스에 없다', () => {
  const src = path.join(APP, 'web', 'src');
  const old = ['[작동 중인 세션', '세션 [n]', '[n%]', '[브랜치', '[레포 파일 트리]', '[해시 없음]', '[워커]', '이후 단계]'];
  for (const f of fs.readdirSync(src).filter((x) => /\.tsx?$/.test(x))) {
    const s = fs.readFileSync(path.join(src, f), 'utf8');
    expect(old.filter((o) => s.includes(o)), f).toEqual([]);
  }
});
