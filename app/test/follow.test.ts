// 자동 스크롤 판단 (web/src/follow.ts)
import { expect, it } from 'vitest';
import { afterScroll, atBottom, cardScroll, NEAR } from '../web/src/follow.ts';

const box = (scrollTop: number, scrollHeight = 1000, clientHeight = 400) => ({ scrollTop, scrollHeight, clientHeight });

it('맨 아래: 끝, 끝에서 조금 위, 스크롤이 없는 짧은 대화, 빈 칸', () => {
  expect([600, 600 - NEAR, 600 - NEAR - 1, 0].map((t) => atBottom(box(t)))).toEqual([true, true, false, false]);
  expect(atBottom(box(0, 100))).toBe(true);
  expect(atBottom(box(0, 0, 0))).toBe(true);
});
it('위로 올리면 멈추고, 다시 끝까지 내리면 따라간다', () => {
  const up = afterScroll({ stuck: true, top: 600 }, box(300));
  expect(up).toEqual({ stuck: false, top: 300 });
  expect(afterScroll(up, box(500)).stuck).toBe(false);
  expect(afterScroll(up, box(590)).stuck).toBe(true);
});
it('올리지 않았는데 끝이 멀어지면(글이 늘거나 칸이 줄면) 계속 따라간다. 위를 읽는 중이면 그대로 멈춰 있다', () => {
  expect(afterScroll({ stuck: true, top: 600 }, box(600, 1500)).stuck).toBe(true);
  expect(afterScroll({ stuck: true, top: 600 }, box(600, 1000, 200)).stuck).toBe(true);
  expect(afterScroll({ stuck: false, top: 300 }, box(300, 1500)).stuck).toBe(false);
});
it('카드 자리: 짧은 카드는 맨 아래, 긴 카드는 윗부분부터, 대화가 짧으면 0', () => {
  expect(cardScroll(box(0), 900)).toBe(600);
  expect(cardScroll(box(0, 2000), 900)).toBe(884);
  expect(cardScroll(box(0, 300), 50)).toBe(0);
});
