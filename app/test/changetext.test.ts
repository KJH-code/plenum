// 파일 변경을 우리말로(web/src/changes.ts)
import { expect, it } from 'vitest';
import type { Change } from '../server/chatTypes.ts';
import { changeLine, changeNotes, changesDone, changesTitle, quietChange, ro, shortPair } from '../web/src/changes.ts';

const ch = (op: Change['op'], path: string, o: Partial<Change> = {}): Change => ({ op, path, old: '', new: '', ...o });

it('제목: 하는 일마다 다르다', () => {
  const t = (...c: Change[]) => changesTitle(c);
  expect(t(ch('delete', '/p/메모.txt'))).toBe('메모.txt를 지울까?');
  expect(t(ch('add', '/p/a.json'))).toBe('a.json을 새로 만들까?');
  expect(t(ch('add', '/p/a.txt', { replaces: 'yes' }))).toBe('a.txt를 덮어쓸까?');
  expect(t(ch('add', '/p/a.txt', { replaces: 'maybe' }))).toBe('a.txt를 새로 만들까?');
  expect(t(ch('add', '/a', { replaces: 'yes' }), ch('add', '/b', { replaces: 'yes' }))).toBe('파일 2개를 덮어쓸까?');
  expect(t(ch('add', '/a', { replaces: 'yes' }), ch('add', '/b'))).toBe('파일 2개를 바꿀까?');
  expect(t(ch('update', 'C:\\p\\글'))).toBe('글을 고칠까?');
  expect(t(ch('unknown', '/p/a.txt'))).toBe('a.txt를 바꿀까?');
  expect(t(ch('move', '/p/b.html', { from: '/p/a.txt' }))).toBe('a.txt를 b.html로 옮길까?');
  expect(t(ch('move', '/p/옛/a.txt', { from: '/p/a.txt' }))).toBe('a.txt를 옛/a.txt로 옮길까?');
  expect(t(ch('move', '/p/lib/a.txt', { from: '/p/src/a.txt' }))).toBe('src/a.txt를 lib/a.txt로 옮길까?');
  expect(t(ch('move', '/p/b.txt'))).toBe('파일을 b.txt로 옮길까?');
  expect(t(ch('delete', '/a'), ch('delete', '/b'), ch('delete', '/c'))).toBe('파일 3개를 지울까?');
  expect(t(ch('move', '/a', { from: '/x' }), ch('move', '/b', { from: '/y' }))).toBe('파일 2개를 옮길까?');
  expect(t(ch('delete', '/a'), ch('update', '/b'), ch('add', '/c'))).toBe('파일 3개를 바꿀까?');
  expect(t(ch('update', '/a.txt'), ch('update', '/a.txt'))).toBe('a.txt를 고칠까?');   // 한 파일의 두 조각
});
it('조사 "로": ㄹ 받침은 로, 다른 받침은 으로', () => {
  expect(['글', '책', '메모', 'a.html', 'a.json', 'a.txt', 'a7', 'a3'].map(ro)).toEqual(['글로', '책으로', '메모로', 'a.html로', 'a.json으로', 'a.txt로', 'a7로', 'a3으로']);
});
it('두 경로: 같은 폴더를 빼고 달라지는 곳부터. 드라이브가 다르면 그대로', () => {
  expect(shortPair('C:\\p\\src\\a.ts', 'C:\\p\\lib\\b.ts')).toEqual(['src\\a.ts', 'lib\\b.ts']);
  expect(shortPair('C:\\a.ts', 'D:\\a.ts')).toEqual(['C:\\a.ts', 'D:\\a.ts']);
  expect(shortPair('/p/a', '/p/a')).toEqual(['a', 'a']);
  expect(shortPair('a', 'b')).toEqual(['a', 'b']);
});
it('머리 줄·경고: 이름이 같은 파일이 있으면 전체 경로로', () => {
  expect([ch('delete', '/a'), ch('add', '/a'), ch('update', '/a'), ch('unknown', '/a'), ch('move', '/b', { from: '/a' })].map(changeLine)).toEqual(['지움  /a', '새로 만듦  /a', '고침  /a', '모름  /a', '옮김  /a → /b']);
  expect(['yes', 'maybe'].map((replaces) => changeLine(ch('add', '/a', { replaces: replaces as 'yes' })))).toEqual(['덮어씀  /a', '새로 만듦  /a']);
  expect(changeNotes([ch('add', '/p/a.txt', { replaces: 'yes' })])).toEqual(['a.txt에 지금 있는 내용이 없어진다']);
  expect(changeNotes([ch('move', '/p/b.txt', { from: '/p/a.txt', replaces: 'maybe' })])).toEqual(['b.txt에 이미 파일이 있다면 그 내용이 없어진다']);
  expect(changeNotes([ch('move', '/q/a.txt', { from: '/p/a.txt', replaces: 'yes' })])).toEqual(['/q/a.txt에 지금 있는 내용이 없어진다']);
  expect(changeNotes([ch('unknown', '/p/a.txt'), ch('unknown', '/p/a.txt')])).toEqual(['a.txt에서 무엇이 바뀌는지 받지 못했다. 지우는 것일 수도 있다']);
  expect(changeNotes([ch('update', '/a'), ch('delete', '/b')])).toEqual([]);
});
it('바뀌는 줄이 없을 때의 말. 빈 새 파일만 "비어 있다"', () => {
  expect([ch('add', '/a'), ch('delete', '/a'), ch('move', '/a'), ch('update', '/a'), ch('unknown', '/a')].map(quietChange)).toEqual(['내용이 비어 있다', '빈 파일이다', '내용은 그대로다', '바뀌는 줄이 없다', null]);
  expect(quietChange(ch('move', '/a', { old: 'x', new: 'y' }))).toBeNull();
});
it('답한 줄', () => {
  expect(changesDone([ch('delete', '/p/a.txt'), ch('delete', '/p/b.txt'), ch('move', '/p/d', { from: '/p/c' }), ch('unknown', '/p/e'), ch('add', '/p/f', { replaces: 'yes' })])).toBe('지움 a.txt, b.txt · 옮김 c → d · 바꿈 e · 덮어씀 f');
});
