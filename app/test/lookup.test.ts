// 지난 세션의 AI 찾기(web/src/lookup.ts): 없는 것과 모르는 것을 나눈다
import { expect, it } from 'vitest';
import { ApiError, ServerDownError } from '../web/src/api.ts';
import { findSession, settleLost } from '../web/src/lookup.ts';

const err = (status: number, m = `오류 ${status}`) => new ApiError(m, status, {});
const run = (answers: Record<string, Error | []>) => findSession(Object.keys(answers), async (id) => { const a = answers[id]; if (a instanceof Error) throw a; return a; });

it('찾으면 그 AI. 앞의 AI 가 답을 못 해도 뒤에서 찾는다', async () => {
  expect(await run({ claude: err(404), codex: [] })).toEqual({ kind: 'found', ai: 'codex', items: [] });
  expect(await run({ claude: err(400), codex: [] })).toMatchObject({ ai: 'codex' });
  expect(await run({ claude: err(404), codex: err(503), qwen: [] })).toMatchObject({ kind: 'found', ai: 'qwen' });
});
it('모두 404 일 때만 없는 세션이다', async () => {
  expect(await run({ claude: err(404), codex: err(404) })).toEqual({ kind: 'none' });
  expect(await run({ claude: err(400), codex: err(404) })).toEqual({ kind: 'none' });
});
it('503·그 밖의 오류·서버 꺼짐은 모른다. Claude 로 넘기지 않고 이유를 준다', async () => {
  expect(await run({ claude: err(404), codex: err(503, 'Codex 로그인이 필요하다') })).toEqual({ kind: 'unsure', why: [{ ai: 'codex', message: 'Codex 로그인이 필요하다' }] });
  expect(await run({ claude: err(500, '깨짐'), codex: err(503, '못 받음') })).toEqual({ kind: 'unsure', why: [{ ai: 'claude', message: '깨짐' }, { ai: 'codex', message: '못 받음' }] });
  expect(await run({ claude: err(404), codex: err(400) })).toMatchObject({ kind: 'unsure', why: [{ ai: 'codex' }] });
  expect(await run({ claude: new ServerDownError(), codex: [] })).toMatchObject({ kind: 'unsure', why: [{ ai: null }] });
});
it('안 깔린 AI 만 답을 못 했으면 없는 세션이다. 확인이 안 끝났으면 기다리고, 다른 까닭은 남는다', () => {
  const ais = (problems: Record<string, string | null | undefined>, o = {}) => ({ checking: false, error: null, of: (id: string) => ({ info: problems[id] === undefined ? null : { problem: problems[id] } }), ...o }) as any;
  const un = (...ids: (string | null)[]) => ({ kind: 'unsure' as const, why: ids.map((ai) => ({ ai, message: `${ai}` })) });
  expect(settleLost(un('codex'), ais({ codex: 'not-installed' }))).toEqual({ kind: 'none' });
  expect(settleLost(un('codex', 'qwen'), ais({ codex: 'not-installed', qwen: 'login' }))).toEqual(un('qwen'));
  expect(settleLost(un('codex'), ais({}, { checking: true }))).toBeNull();
  for (const p of ['login', 'failed', null, undefined]) expect(settleLost(un('codex'), ais({ codex: p }))).toEqual(un('codex'));
  expect(settleLost(un(null), ais({}))).toEqual(un(null));
  expect(settleLost({ kind: 'none' }, ais({}))).toEqual({ kind: 'none' });
  expect(settleLost({ kind: 'none' }, ais({}, { checking: true }))).toBeNull();
  expect(settleLost({ kind: 'none' }, ais({}, { error: '못 받음' }))).toEqual({ kind: 'unsure', why: [{ ai: null, message: '못 받음' }] });
});
