// 승인 카드의 바뀌는 내용(web/src/linediff.ts): 안 바뀐 줄은 지움·더함으로 보이지 않고, 빠지는 줄이 없다
import { expect, it } from 'vitest';
import { diffRows, eolChanged } from '../web/src/linediff';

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
it('줄바꿈 문자(CRLF·LF)가 바뀌는지: 섞인 파일에서 줄마다 바뀌는 것도 안다', () => {
  const e = (a: string, b: string) => eolChanged(diffRows(a, b));
  expect(e('a\nb\n', 'a\r\nb\r\n')).toBe(true);
  expect(e('a\r\nb\n', 'a\nb\r\n')).toBe(true);              // 서로 뒤바뀜: 둘 다 CRLF 와 LF 가 섞여 있다
  expect(e('a\r\nb\n', 'a\r\nb\r\n')).toBe(true);
  expect(e('a\r\nb\nc\n', 'a\r\nB\r\nc\n')).toBe(true);     // 글도 함께 바뀐 줄
  expect(e('a\r\nb\nc\n', 'a\r\nx\ny\nb\r\nc\n')).toBe(true); // 줄 수가 달라도 같은 글이면
  expect(e('a\r\nb\r\n', 'a\r\nb\r\nc\n')).toBe(true);      // 새 줄만 다른 줄 끝
  for (const [a, b] of [['a\r\nb\n', 'a\r\nB\n'], ['a\r\nb\nc', 'a\r\nb\nd'], ['a\r\nb\n', 'a\r\nb\nc\n'], ['', 'a\r\n'], ['a\n', ''], ['a', 'b'], ['', '']]) expect(e(a, b), JSON.stringify([a, b])).toBe(false);
});
it('서버가 조각 사이에 넣은 ⋯ 줄은 줄 끝을 견줄 때 뺀다. 화면에서는 안 바뀐 줄이다', () => {
  const e = (a: string, b: string) => eolChanged(diffRows(a, b));
  expect(show('a\n⋯\nb\n', 'A\n⋯\nB\n')).toEqual(['-a', '+A', ' ⋯', '-b', '+B']);
  for (const [a, b] of [['a\r\n⋯\nb\r\n', 'A\r\n⋯\nB\r\n'], ['⋯\n', 'x\r\n⋯\ny\r\n'], ['⋯\nb\r\n', 'x\r\n⋯\nB\r\n']]) expect(e(a, b), JSON.stringify([a, b])).toBe(false);
  expect(e('a\r\n⋯\nb\r\n', 'a\r\n⋯\nb\n')).toBe(true);
  expect(e('a\n⋯\nb\n', 'a\r\n⋯\nb\n')).toBe(true);
  expect(e('a\r\n⋯\nb\r\n', 'a\r\n⋯\nb\r\nc\n')).toBe(true);
});
