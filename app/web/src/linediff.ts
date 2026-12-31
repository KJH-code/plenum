// 바뀌는 내용을 줄로: 지운 줄(-), 더한 줄(+), 그대로인 줄( ). 순서대로 ' '와 '-'를 이으면 앞 글, ' '와 '+'를 이으면 뒤 글이다.
// 줄바꿈 문자까지 같아야 같은 줄이다(\r\n 과 \n 은 다른 줄).
// eol: 이 줄의 줄바꿈 문자. 마지막 줄에 줄바꿈이 없으면 ''
export interface DiffRow { sign: '-' | '+' | ' '; text: string; eol: '\r\n' | '\n' | '' }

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
  const put = (sign: DiffRow['sign'], l: string) => out.push({ sign, text: bare(l.endsWith('\n') ? l.slice(0, -1) : l), eol: l.endsWith('\r\n') ? '\r\n' : l.endsWith('\n') ? '\n' : '' });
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

const CUT = '⋯';   // 서버가 떨어진 조각 사이에 넣는 줄(server/provider/changes.ts). 파일의 줄이 아니라서 견주지 않는다
// 줄바꿈 문자(CRLF·LF)가 바뀌는지. rows 는 diffRows(앞, 뒤). 화면에는 안 보여서 말로 알린다
export function eolChanged(all: DiffRow[]): boolean {
  const rows = all.filter((r) => !(r.sign === ' ' && r.text === CUT));
  const kinds = (not: DiffRow['sign']) => [...new Set(rows.flatMap((r) => (r.sign !== not && r.eol !== '' ? [r.eol] : [])))].sort().join();
  const before = kinds('+'), after = kinds('-');
  if (!before || !after) return false;
  if (before !== after) return true;
  if (!before.includes(',')) return false;
  // 둘이 섞인 파일: 이어진 지움·더함마다 같은 글의 줄, 줄 수가 같으면 같은 차례의 줄끼리 견준다
  for (let i = 0; i < rows.length;) {
    if (rows[i].sign === ' ') { i++; continue; }
    const del: DiffRow[] = [], add: DiffRow[] = [];
    for (; i < rows.length && rows[i].sign !== ' '; i++) (rows[i].sign === '-' ? del : add).push(rows[i]);
    const differ = (a: DiffRow, b: DiffRow) => a.eol !== '' && b.eol !== '' && a.eol !== b.eol;
    if (del.length === add.length && del.some((d, k) => differ(d, add[k]))) return true;
    const was = new Map(del.map((d) => [d.text, d]));
    if (add.some((a) => { const d = was.get(a.text); return d !== undefined && differ(d, a); })) return true;
  }
  return false;
}
