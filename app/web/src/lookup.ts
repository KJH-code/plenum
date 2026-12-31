// 지난 세션이 어느 AI 의 것인지 알아내기 (순수 함수, test/lookup.test.ts).
// 모르는 채로 보내면 다른 AI 로 시작된다 → 찾았을 때만 AI 를 정하고, 없는 것과 모르는 것을 나눈다
import { ApiError, ServerDownError, type TranscriptItem } from './api';
import { CLAUDE } from './ais';

export type Found = { kind: 'found'; ai: string; items: TranscriptItem[] };
// unsure: 답을 못 받은 AI(ais)가 있어서 모른다. none: 모두 "없다"고 했다
export type Lost = { kind: 'none' } | { kind: 'unsure'; ais: string[]; message: string };

export async function findSession(ids: string[], ask: (id: string) => Promise<TranscriptItem[]>): Promise<Found | Lost> {
  const unsure: string[] = [];
  const said: string[] = [];
  for (const ai of ids) {
    try { return { kind: 'found', ai, items: await ask(ai) }; } catch (e: any) {
      if (e instanceof ServerDownError) return { kind: 'unsure', ais: [], message: e.message };
      if (e instanceof ApiError && (e.status === 404 || (ai === CLAUDE && e.status === 400))) continue;   // 이 AI 의 세션이 아니다(400: Claude 세션 ID 모양이 아님)
      unsure.push(ai);
      said.push(e?.message || String(e));
    }
  }
  return unsure.length ? { kind: 'unsure', ais: unsure, message: [...new Set(said)].join(' / ') } : { kind: 'none' };
}
