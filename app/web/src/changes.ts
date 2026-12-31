// 승인 카드의 파일 변경(card.changes)을 우리말로: 제목, 파일마다 하는 일, 알고 허용해야 하는 것 (순수 함수, test/changetext.test.ts)
import type { Change } from './api';

const SEP = /[\\/]/;
export const baseName = (p: string) => p.split(SEP).pop() || p;

// 읽는 소리의 받침: 한글은 글자에서, 영어·숫자는 이름으로 (l 엘, m 엠, n 엔, r 알, 0 영, 1 일, 3 삼, 6 육, 7 칠, 8 팔)
function batchim(word: string): 'none' | 'rieul' | 'other' {
  const c = word.slice(-1);
  const code = c.charCodeAt(0) - 0xac00;
  if (code >= 0 && code < 11172) return code % 28 === 0 ? 'none' : code % 28 === 8 ? 'rieul' : 'other';
  return /[lr178]/i.test(c) ? 'rieul' : /[mn036]/i.test(c) ? 'other' : 'none';
}
// 목적격 조사: 받침이 있으면 "을"
export const eul = (word: string): string => `${word}${batchim(word) === 'none' ? '를' : '을'}`;
// 받침이 있으면 "으로". ㄹ 받침은 "로"
export const ro = (word: string): string => `${word}${batchim(word) === 'other' ? '으로' : '로'}`;

// 두 경로에서 앞쪽의 같은 폴더를 뺀다. 같은 폴더 안이면 이름만, 아니면 달라지는 폴더부터 남는다
export function shortPair(a: string, b: string): [string, string] {
  const x = a.split(SEP), y = b.split(SEP);
  let n = 0;
  while (n < x.length - 1 && n < y.length - 1 && x[n] === y[n]) n++;
  const rest = (p: string, segs: string[]) => p.slice(segs.slice(0, n).reduce((sum, s) => sum + s.length + 1, 0)) || p;
  return [rest(a, x), rest(b, y)];
}

const ASK: Record<Change['op'], string> = { delete: '지울까?', add: '새로 만들까?', move: '옮길까?', update: '고칠까?', unknown: '바꿀까?' };
const DOES: Record<Change['op'], string> = { delete: '지움', add: '새로 만듦', move: '옮김', update: '고침', unknown: '모름' };

export function changesTitle(changes: Change[]): string {
  const files = new Set(changes.map((c) => c.path)).size, [c] = changes;
  const same = changes.every((x) => x.op === c.op);
  if (files > 1) return `파일 ${files}개를 ${ASK[same ? c.op : 'unknown']}`;
  if (same && c.op === 'move') {
    const [from, to] = c.from ? shortPair(c.from, c.path) : ['파일', baseName(c.path)];
    return `${eul(from)} ${ro(to)} ${ASK.move}`;
  }
  return `${eul(baseName(c.path))} ${ASK[same ? c.op : 'unknown']}`;
}
// 파일 하나의 머리 줄
export const changeLine = (c: Change): string => `${DOES[c.op]}  ${c.op === 'move' ? `${c.from ?? '모르는 곳'} → ` : ''}${c.path}`;

// 이름만으로 어느 파일인지 모르면(다른 폴더의 같은 이름) 전체 경로로 부른다
export function nameIn(changes: Change[], path: string): string {
  const name = baseName(path);
  const paths = new Set(changes.flatMap((c) => [c.path, ...(c.from ? [c.from] : [])]));
  return [...paths].filter((p) => baseName(p) === name).length > 1 ? path : name;
}
export function changeNotes(changes: Change[]): string[] {
  const out = changes.flatMap((c) => {
    const x = nameIn(changes, c.path);
    return [
      ...(c.replaces === 'yes' ? [`${x}에 지금 있는 내용이 없어진다`] : c.replaces === 'maybe' ? [`${x}에 이미 파일이 있다면 그 내용이 없어진다`] : []),
      ...(c.op === 'unknown' ? [`${x}에서 무엇이 바뀌는지 받지 못했다. 지우는 것일 수도 있다`] : []),
    ];
  });
  return [...new Set(out)];
}
// 지움·더함 줄이 없을 때 대신 하는 말. 말할 것이 없으면 null
export function quietChange(c: Change): string | null {
  if (c.old !== c.new) return null;
  if (c.op === 'move') return '내용은 그대로다';
  if (c.op === 'update') return '바뀌는 줄이 없다';
  if (c.old !== '') return null;
  return c.op === 'add' ? '내용이 비어 있다' : c.op === 'delete' ? '빈 파일이다' : null;
}
// 답한 카드의 한 줄: "지움 a.txt, b.txt · 옮김 c.txt → d.txt"
export function changesDone(changes: Change[]): string {
  const by = new Map<Change['op'], string[]>();
  for (const c of changes) by.set(c.op, [...(by.get(c.op) ?? []), c.op === 'move' && c.from ? shortPair(c.from, c.path).join(' → ') : nameIn(changes, c.path)]);
  return [...by].map(([op, names]) => `${op === 'unknown' ? '바꿈' : DOES[op]} ${names.join(', ')}`).join(' · ');
}
