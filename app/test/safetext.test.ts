// 숨은 문자 표시 (web/src/safetext.ts)
import { expect, it } from 'vitest';
import { hasHidden, safeParts, safeText } from '../web/src/safetext.ts';

const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');
const RANGES: [number, number][] = [[0x202a, 0x202e], [0x2066, 0x2069], [0x200b, 0x200f], [0x061c, 0x061c], [0x2060, 0x2064], [0xfeff, 0xfeff], [0x00ad, 0x00ad], [0x180e, 0x180e],
  [0xe0000, 0xe007f], [0x2028, 0x2029], [0x0085, 0x0085], [0x00, 0x08], [0x0b, 0x1f], [0x7f, 0x9f]];

it.each(RANGES.map(([a, b]) => [hex(a), hex(b), a, b] as const))('U+%s–%s 는 모두 표시로', (_a, _b, from, to) => {
  for (let c = from; c <= to; c++) expect(safeParts(`가${String.fromCodePoint(c)}나`)).toEqual([{ v: '가', mark: false }, { v: `[U+${hex(c)}]`, mark: true }, { v: '나', mark: false }]);
});
it('범위 바로 밖의 글자·줄바꿈·탭은 그대로', () => {
  for (const c of [0x09, 0x0a, 0x20, 0x7e, 0xa0, 0xac, 0xae, 0x200a, 0x2010, 0x2027, 0x202f, 0x2065, 0x206a, 0x061b, 0x061d, 0x180d, 0x180f, 0xfefe, 0xe0080]) expect(hasHidden(String.fromCodePoint(c)), hex(c)).toBe(false);
  expect(safeText('')).toBe('');
  expect(safeParts('')).toEqual([]);
});
it('\\r\\n 은 줄바꿈, 혼자 있는 \\r 은 표시', () => {
  expect(safeText('a\r\nb')).toBe('a\nb');
  expect(hasHidden('a\r\nb')).toBe(false);
  expect(safeText('a\rb\r\r\n')).toBe('a[U+000D]b[U+000D]\n');
});
it('이모지를 잇는 ZWJ 만 그대로 둔다', () => {
  for (const e of ['👩‍💻', '👨‍👩‍👧‍👦', '👩🏽‍💻', '❤️‍🔥', '🏳️‍🌈']) expect(safeText(`앞${e}뒤`)).toBe(`앞${e}뒤`);
  for (const [s, want] of [['r\u200Dm', 'r[U+200D]m'], ['👩\u200Dm', '👩[U+200D]m'], ['r\u200D💻', 'r[U+200D]💻'], ['👩\u200D', '👩[U+200D]'], ['\u200D💻', '[U+200D]💻'], ['👩\u200D\u200D💻', '👩[U+200D][U+200D]💻']]) expect(safeText(s)).toBe(want);
});
it('원문은 안 바꾸고, 글자로 적힌 [U+202E] 는 표시가 아니다', () => {
  const src = { command: 'a\u202Eb' };
  safeText(src.command);
  expect(src.command).toBe('a\u202Eb');
  expect(safeParts('[U+202E]')).toEqual([{ v: '[U+202E]', mark: false }]);
});
