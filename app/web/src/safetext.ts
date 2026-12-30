// 승인 카드 글: 눈에 안 보이거나 글 방향을 바꾸는 문자를 [U+202E] 같은 표시로 바꾼다 (순수 함수).
// 화면 글만 바꾼다. 허용할 때 보내는 값은 서버가 들고 있는 원문이다.
export interface SafePart { v: string; mark: boolean }

// 글자를 하나씩 적지 않고 유니코드 속성으로 잡는다: 그려지지 않는 문자(폭 없음·채움·모양 고르기·태그), 글 방향, 제어 문자(\n·\t 빼고),
// 줄바꿈으로 보이는 2028·2029, 빈칸으로 보이는 점자 2800
const HIDDEN = /(?![\n\t])[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Cc}\u2028\u2029\u2800]/gu;
// 예외 1 — 이모지를 잇는 ZWJ: 앞이 이모지(피부색·모양 고르기 문자가 붙을 수 있다)이고 뒤도 이모지
const EMOJI_BEFORE = /\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}\uFE0F]?$/u;
const EMOJI_AFTER = /^\p{Extended_Pictographic}/u;
// 예외 2 — 이모지 바로 뒤의 모양 고르기 문자(FE0F·FE0E) 하나. 숫자·#·* 는 뒤에 20E3(키캡)이 올 때만
const PICTO_END = /\p{Extended_Pictographic}$/u;
const KEYCAP_END = /[0-9#*]$/;
function allowed(ch: string, before: string, after: string): boolean {
  if (ch === '\u200D') return EMOJI_BEFORE.test(before) && EMOJI_AFTER.test(after);
  if (ch === '\uFE0F' || ch === '\uFE0E') return PICTO_END.test(before) || (KEYCAP_END.test(before) && after.startsWith('\u20E3'));
  return false;
}

const nameOf = (ch: string) => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;

export function safeParts(src: string): SafePart[] {
  const s = src.replace(/\r\n/g, '\n');
  const out: SafePart[] = [];
  let at = 0;
  for (const m of s.matchAll(HIDDEN)) {
    const ch = m[0], i = m.index;
    if (allowed(ch, s.slice(Math.max(0, i - 4), i), s.slice(i + ch.length, i + ch.length + 2))) continue;
    if (i > at) out.push({ v: s.slice(at, i), mark: false });
    out.push({ v: nameOf(ch), mark: true });
    at = i + ch.length;
  }
  if (at < s.length) out.push({ v: s.slice(at), mark: false });
  return out;
}
export const safeText = (s: string): string => safeParts(s).map((p) => p.v).join('');
export const hasHidden = (s: string): boolean => safeParts(s).some((p) => p.mark);
