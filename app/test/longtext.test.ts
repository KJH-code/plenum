// 아주 긴 글 나누기(web/src/longtext.ts): 이으면 원문 그대로, 묶은 줄도 빠지지 않는다
import { expect, it } from 'vitest';
import { diffRows } from '../web/src/linediff.ts';
import { chunksOf, groupRows } from '../web/src/longtext.ts';

it('조각을 이으면 원문이다. 줄 끝에서 나누고, 긴 한 줄은 글자·이모지·\\r\\n 사이를 피해 나눈다', () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `줄 ${i} 내용`).join('\r\n');
  const parts = chunksOf(lines);
  expect(parts.map((p) => p.text).join('')).toBe(lines);
  expect(parts.length).toBeGreaterThan(3);
  expect(parts.slice(0, -1).every((p) => p.text.endsWith('\n') && !p.cut)).toBe(true);
  for (const unit of ['가', '👍', '👩‍💻', 'a']) for (const pad of ['', 'x', 'xy']) {
    const s = pad + unit.repeat(9000), cut = chunksOf(s);
    expect(cut.map((p) => p.text).join('')).toBe(s);
    expect(cut.slice(0, -1).every((p) => p.cut)).toBe(true);
    for (const p of cut) expect(/^[\uDC00-\uDFFF\u200D\uFE0F]|[\uD800-\uDBFF\u200D]$/.test(p.text), `${unit} ${pad}`).toBe(false);
  }
  const crlf = `${'a'.repeat(7999)}\r\n${'b'.repeat(9000)}`;
  expect(chunksOf(crlf)[0].text.endsWith('\r')).toBe(false);
  expect(chunksOf('\u200D'.repeat(30000)).map((p) => p.text.length).reduce((a, b) => a + b)).toBe(30000);   // 이어 붙이는 문자만 있어도 끝난다
  expect(chunksOf('')).toEqual([]);
});
it('줄이 많거나 글이 길 때만 묶고, 묶어도 줄과 순서가 같다', () => {
  expect(groupRows(diffRows('', 'a\nb\n'))).toBeNull();
  const rows = diffRows(Array.from({ length: 1500 }, (_, i) => `옛 ${i}\n`).join(''), Array.from({ length: 1500 }, (_, i) => (i % 700 ? `새 ${i}\n` : `옛 ${i}\n`)).join(''));
  const g = groupRows(rows)!;
  expect(g.flatMap((x) => x.rows)).toEqual(rows);
  expect(g.every((x) => x.rows.every((r) => r.sign === x.sign) && x.rows.length <= 200)).toBe(true);
  expect(groupRows(diffRows('', `${'x'.repeat(300000)}\n`))).toHaveLength(1);
});
