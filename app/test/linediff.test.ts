// 승인 카드의 바뀌는 내용(web/src/linediff.ts): 안 바뀐 줄은 지움·더함으로 보이지 않고, 빠지는 줄이 없다
import { expect, it } from 'vitest';
import { diffRows } from '../web/src/linediff';

const show = (a: string, b: string) => diffRows(a, b).map((r) => `${r.sign}${r.text}`);

it('바뀐 줄만 -·+, 앞뒤와 사이의 같은 줄은 그대로', () => {
  expect(show('하나\n둘\n셋\n', '하나\n두울\n셋\n')).toEqual([' 하나', '-둘', '+두울', ' 셋']);
  expect(show('a\nb\nc\nd\ne\n', 'a\nB\nc\nD\ne\n')).toEqual([' a', '-b', '+B', ' c', '-d', '+D', ' e']);
  expect(show('a\na\n', 'a\na\na\n')).toEqual([' a', ' a', '+a']);
});
it('새 글·지운 글·빈 줄', () => {
  expect(show('', 'x\n\ny')).toEqual(['+x', '+', '+y']);
  expect(show('x\n\n', '')).toEqual(['-x', '-']);
  expect(show('', '')).toEqual([]);
  expect(show('', '\n')).toEqual(['+']);
});
it('줄바꿈만 달라도 바뀐 줄이다', () => {
  expect(show('a\r\nb\r\n', 'a\nb\r\n')).toEqual(['-a', '+a', ' b']);
  expect(show('a\nb', 'a\nb\n')).toEqual([' a', '-b', '+b']);
});
it('빠지는 줄이 없다: 그대로+지움 = 앞 글, 그대로+더함 = 뒤 글 (작은 글, 아주 긴 글)', () => {
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const make = (n: number) => Array.from({ length: n }, () => 'abcd'[rnd(4)]);
  const sizes = [...Array.from({ length: 200 }, () => [rnd(9), rnd(9)]), [900, 900], [3000, 2]];
  for (const [n, m] of sizes) {
    const a = make(n), b = make(m);
    const rows = diffRows(a.map((l) => `${l}\n`).join(''), b.map((l) => `${l}\n`).join(''));
    expect(rows.filter((r) => r.sign !== '+').map((r) => r.text)).toEqual(a);
    expect(rows.filter((r) => r.sign !== '-').map((r) => r.text)).toEqual(b);
  }
});
