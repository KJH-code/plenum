// 바뀌는 내용을 줄로: 지운 줄(-), 더한 줄(+), 그대로인 줄( ). 순서대로 ' '와 '-'를 이으면 앞 글, ' '와 '+'를 이으면 뒤 글이다.
// 줄바꿈 문자까지 같아야 같은 줄이다(\r\n 과 \n 은 다른 줄).
export interface DiffRow { sign: '-' | '+' | ' '; text: string }

const MAX_CELLS = 250000;  // 가운데가 이보다 크면(약 500×500줄) 줄을 맞추지 않고 지운 줄 전부, 더한 줄 전부로 보인다
const bare = (l: string) => (l.endsWith('\r') ? l.slice(0, -1) : l);
// 끝 줄바꿈 뒤의 빈 줄은 줄이 아니다. 끝 줄바꿈이 한쪽에만 있으면 마지막 줄이 다른 줄이 된다
function linesOf(s: string): string[] {
  if (s === '') return [];
  const l = s.split('\n');
  const last = l.pop()!;
  return [...l.map((x) => `${x}\n`), ...(last === '' ? [] : [last])];
}

export function diffRows(before: string, after: string): DiffRow[] {
  const a = linesOf(before), b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const out: DiffRow[] = [];
  const put = (sign: DiffRow['sign'], l: string) => out.push({ sign, text: bare(l.endsWith('\n') ? l.slice(0, -1) : l) });
  for (const l of a.slice(0, head)) put(' ', l);
  if (x.length * y.length > MAX_CELLS) {
    for (const l of x) put('-', l);
    for (const l of y) put('+', l);
  } else {
    // 가장 긴 공통 줄. len[i][j] = x[i..]·y[j..]의 공통 줄 수
    const len = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) len[i][j] = x[i] === y[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { put(' ', x[i]); i++; j++; }
      else if (i < x.length && (j >= y.length || len[i + 1][j] >= len[i][j + 1])) put('-', x[i++]);
      else put('+', y[j++]);
    }
  }
  for (const l of a.slice(a.length - tail)) put(' ', l);
  return out;
}
