// 지난 세션이 어느 AI 의 것인지 알아내기 (순수 함수, test/lookup.test.ts).
// 모르는 채로 보내면 다른 AI 로 시작된다 → 찾았을 때만 AI 를 정하고, 없는 것과 모르는 것을 나눈다
import { ApiError, ServerDownError, type TranscriptItem } from './api';
import { CLAUDE, type Ais } from './ais';

export type Found = { kind: 'found'; ai: string; items: TranscriptItem[] };
// unsure: 답을 못 받은 AI 가 있어서 모른다(why: AI 마다의 까닭. ai null = 서버가 답하지 않음). none: 모두 "없다"고 했다
export type Lost = { kind: 'none' } | { kind: 'unsure'; why: { ai: string | null; message: string }[] };

export async function findSession(ids: string[], ask: (id: string) => Promise<TranscriptItem[]>): Promise<Found | Lost> {
  const why: { ai: string; message: string }[] = [];
  for (const ai of ids) {
    try { return { kind: 'found', ai, items: await ask(ai) }; } catch (e: any) {
      if (e instanceof ServerDownError) return { kind: 'unsure', why: [{ ai: null, message: e.message }] };
      if (e instanceof ApiError && (e.status === 404 || (ai === CLAUDE && e.status === 400))) continue;   // 이 AI 의 세션이 아니다(400: Claude 세션 ID 모양이 아님)
      why.push({ ai, message: e?.message || String(e) });
    }
  }
  return why.length ? { kind: 'unsure', why } : { kind: 'none' };
}

// 화면에 보일 것. AI 목록이 확실하지 않으면(확인하는 중·못 받음) 없다고 하지 않는다. null = 아직 모른다(찾는 중)
export function settleLost(lost: Lost, ais: Pick<Ais, 'of' | 'checking' | 'error'>): Lost | null {
  const why = lost.kind === 'unsure' ? lost.why : [];
  if (ais.checking && why.some((w) => w.ai !== null && !ais.of(w.ai).info)) return null;
  // 안 깔린 AI 의 세션은 이 컴퓨터에서 열 수 없다. 그것뿐이면 없는 세션이다(Claude 만 쓰는 사람에게 설치하라고 하지 않는다)
  const real = why.filter((w) => w.ai === null || ais.of(w.ai).info?.problem !== 'not-installed');
  if (real.length) return { kind: 'unsure', why: real };
  return ais.error ? { kind: 'unsure', why: [{ ai: null, message: ais.error }] } : ais.checking ? null : { kind: 'none' };
}
