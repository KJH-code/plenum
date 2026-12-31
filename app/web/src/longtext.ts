// 아주 긴 글(수 MB)을 조각으로 나눈다. 조각마다 따로 놓이고 화면에 보이는 것만 그려서(talk.css .c-chunk) 멈추지 않는다.
// 조각을 이으면 원문과 똑같다. 버리는 글은 없다 (순수 함수, test/longtext.test.ts)
import type { DiffRow } from './linediff';

export const LONG = 20000;        // 이보다 길면 나눈다
const SIZE = 8000;
// 이 글자 앞에서는 자르지 않는다: 줄바꿈(\r\n 의 가운데), 대리 쌍의 뒤쪽, 이모지를 잇는 문자
const GLUE = /[\n\uDC00-\uDFFF\u200D\uFE0E\uFE0F\u20E3]/;

// cut: 줄 가운데에서 나눴다(조각 끝이 줄바꿈이 아니다)
export function chunksOf(s: string): { text: string; cut: boolean }[] {
  const out: { text: string; cut: boolean }[] = [];
  for (let i = 0; i < s.length;) {
    let end = Math.min(i + SIZE, s.length), cut = false;
    if (end < s.length) {
      const nl = s.slice(i, end).lastIndexOf('\n');
      if (nl >= 0) end = i + nl + 1;
      else {
        cut = true;
        for (let k = 0; k < 50 && (GLUE.test(s[end]) || s[end - 1] === '\u200D'); k++) end--;
      }
    }
    out.push({ text: s.slice(i, end), cut });
    i = end;
  }
  return out;
}

const MANY_ROWS = 1000, MANY_CHARS = 200000, GROUP_ROWS = 200;
// 바뀌는 줄이 아주 많으면 이어진 같은 종류를 한 덩어리로 묶는다. 적으면 null(줄마다 그린다)
export function groupRows(rows: DiffRow[]): { sign: DiffRow['sign']; rows: DiffRow[] }[] | null {
  if (rows.length <= MANY_ROWS && rows.reduce((n, r) => n + r.text.length, 0) <= MANY_CHARS) return null;
  const out: { sign: DiffRow['sign']; rows: DiffRow[] }[] = [];
  let size = 0;
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && last.sign === r.sign && last.rows.length < GROUP_ROWS && size + r.text.length < SIZE) { last.rows.push(r); size += r.text.length; }
    else { out.push({ sign: r.sign, rows: [r] }); size = r.text.length; }
  }
  return out;
}
