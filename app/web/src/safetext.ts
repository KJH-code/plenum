// 승인 카드 글: 눈에 안 보이거나 글 방향을 바꾸는 문자를 [U+202E] 같은 표시로 바꾼다 (순수 함수).
// 화면 글만 바꾼다. 허용할 때 보내는 값은 서버가 들고 있는 원문이다.
export interface SafePart { v: string; mark: boolean }

const HIDDEN = new RegExp('[' + [
  '\\u202A-\\u202E\\u2066-\\u2069\\u200E\\u200F\\u061C',         // 글 방향
  '\\u200B-\\u200D\\u2060-\\u2064\\uFEFF\\u00AD\\u180E',         // 폭 없음
  '\\u{E0000}-\\u{E007F}',                                       // 태그
  '\\u2028\\u2029\\u0085',                                       // 줄바꿈으로 보임
  '\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F',               // 제어 문자(\n·\t 빼고)
].join('') + ']', 'gu');
// 이모지를 잇는 ZWJ: 앞이 이모지(피부색·모양 고르기 문자가 붙을 수 있다)이고 뒤도 이모지
const EMOJI_BEFORE = /\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}\uFE0F]?$/u;
const EMOJI_AFTER = /^\p{Extended_Pictographic}/u;

const nameOf = (ch: string) => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;

export function safeParts(src: string): SafePart[] {
  const s = src.replace(/\r\n/g, '\n');
  const out: SafePart[] = [];
  let at = 0;
  for (const m of s.matchAll(HIDDEN)) {
    const ch = m[0], i = m.index;
    if (ch === '\u200D' && EMOJI_BEFORE.test(s.slice(Math.max(0, i - 4), i)) && EMOJI_AFTER.test(s.slice(i + 1, i + 3))) continue;
    if (i > at) out.push({ v: s.slice(at, i), mark: false });
    out.push({ v: nameOf(ch), mark: true });
    at = i + ch.length;
  }
  if (at < s.length) out.push({ v: s.slice(at), mark: false });
  return out;
}
export const safeText = (s: string): string => safeParts(s).map((p) => p.v).join('');
export const hasHidden = (s: string): boolean => safeParts(s).some((p) => p.mark);
