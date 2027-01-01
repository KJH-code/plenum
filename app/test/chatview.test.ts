// 세션 화면 작은 함수: 지난 카드 글(answeredLabel), 이어할 세션(resumeTarget)
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { answeredLabel, applyEvent, beforeChat, emptyView, ModelChip, PermissionBadge, resumeTarget } from '../web/src/Chat.tsx';

it('지난 카드: outcome 으로 접두어를 고른다, 없으면(옛 서버) summary 그대로', () => {
  expect(answeredLabel({ summary: 'a.txt', outcome: 'answered' })).toBe('답함: a.txt');
  expect(answeredLabel({ summary: 'Bash rm a.txt', outcome: 'denied' })).toBe('거부함: Bash rm a.txt');
  expect(answeredLabel({ summary: '답함: a.txt' })).toBe('답함: a.txt');
  expect(answeredLabel({ summary: '' , outcome: 'answered' })).toBe('답함: ');
});

it('이어할 세션: 지난 세션 ID 가 먼저(채팅이 init 전에 끝나 세션 ID 가 없어도), 없으면 채팅 세션, 둘 다 없으면 null', () => {
  const A = 'aaaaaaaa-1111-4222-8333-444444444444';
  const B = 'bbbbbbbb-1111-4222-8333-444444444444';
  expect(resumeTarget(A, null)).toBe(A);
  expect(resumeTarget(A, B)).toBe(A);
  expect(resumeTarget(null, B)).toBe(B);
  expect(resumeTarget(null, null)).toBeNull();
});

it('이어하기로 시작한 채팅의 앞 기록: 채팅이 시작된 뒤의 글은 뺀다(두 번 보이지 않게). 시각을 모르면 앞 기록으로 본다', () => {
  const t0 = Date.parse('2026-12-30T00:00:00.000Z');
  const user = (text: string, at: string | null) => ({ type: 'user' as const, text, at });
  const tools = { type: 'tools' as const, names: ['Bash'], count: 1 };
  const old = [user('옛 글', '2026-12-29T00:00:00.000Z'), tools, user('시각 모름', null)];
  expect(beforeChat([...old, user('새 글', '2026-12-30T00:00:00.000Z'), tools], t0)).toEqual(old);
  expect(beforeChat(old, t0)).toEqual(old);
  expect(beforeChat([], t0)).toEqual([]);
});

it('모델 칩: 워커 표·작동 중이 같이 쓴다. null 이면 안 그린다', () => {
  expect(renderToStaticMarkup(createElement(ModelChip, { model: 'haiku' }))).toBe('<span class="chip" data-testid="model-chip">haiku</span>');
  expect(renderToStaticMarkup(createElement(ModelChip, { model: null }))).toBe('');
  expect(renderToStaticMarkup(createElement(ModelChip, { model: '' }))).toBe('');
});

it('못 보낸 글: 이 채팅의 마지막 글들에 표시하고, 끝난 것으로 본다. 앞 채팅의 글은 건드리지 않는다', () => {
  const v = { ...emptyView(), gen: 1, items: [{ k: 'user' as const, key: 'e0.1', text: '앞 채팅' }] };
  const evs = [{ type: 'user', text: '간 글' }, { type: 'state', state: 'running' }, { type: 'user', text: '밀린 1' }, { type: 'user', text: '밀린 2' }, { type: 'unsent', count: 2 }];
  evs.forEach((e, i) => applyEvent(v, { seq: i + 1, at: 0, ...e } as any));
  expect(v.items.filter((x) => x.k === 'user').map((x: any) => [x.text, !!x.unsent])).toEqual([['앞 채팅', false], ['간 글', false], ['밀린 1', true], ['밀린 2', true]]);
  expect(v.items.at(-1)).toMatchObject({ k: 'notice', level: 'warn', message: 'AI에게 못 보낸 글 2개를 입력창으로 되돌렸다' });
  expect(v.state).toBe('ended');
  const w = { ...emptyView(), gen: 1, items: [{ k: 'user' as const, key: 'e0.1', text: '앞 채팅' }] };
  applyEvent(w, { seq: 1, at: 0, type: 'unsent', count: 9 });
  expect((w.items[0] as any).unsent).toBeUndefined();
});

it('승인 방식 배지: init 에서 받고, 묻지 않는 방식과 모르는 방식은 경고 색', () => {
  const v = emptyView();
  applyEvent(v, { seq: 1, at: 0, type: 'init', sessionId: 's', version: null, model: null, permissionMode: 'read-only' });
  expect(v.permission).toBe('read-only');
  const draw = (mode: string) => { const h = renderToStaticMarkup(createElement(PermissionBadge, { mode })); return [h.replace(/<[^>]+>/g, ''), h.includes('badge warn')]; };
  expect(['read-only', 'workspace-write', 'agent', 'agent-full-access', '새 방식', 'constructor'].map(draw)).toEqual([['고치기 전에 물어봄', false], ['프로젝트 안은 안 묻고 고침', true], ['AI가 대신 심사', true], ['모두 안 묻고 실행', true], ['새 방식', true], ['constructor', true]]);
});

it('로그인 때문에 거절당하면 표시하고, 다음 글을 보내면 내린다', () => {
  const v = emptyView();
  const put = (seq: number, e: object) => { applyEvent(v, { seq, at: 0, ...e } as any); return v.loginLost; };
  expect([put(1, { type: 'notice', level: 'error', code: 'other', message: 'x' }), put(2, { type: 'notice', level: 'error', code: 'login', message: 'x' }), put(3, { type: 'state', state: 'idle' }), put(4, { type: 'user', text: '다시' })]).toEqual([false, true, true, false]);
});
