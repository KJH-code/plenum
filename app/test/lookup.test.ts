// 지난 세션의 AI 찾기(web/src/lookup.ts): 없는 것과 모르는 것을 나눈다
import { expect, it } from 'vitest';
import { ApiError, ServerDownError } from '../web/src/api.ts';
import { findSession } from '../web/src/lookup.ts';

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
  expect(await run({ claude: err(404), codex: err(503, 'Codex 로그인이 필요하다') })).toEqual({ kind: 'unsure', ais: ['codex'], message: 'Codex 로그인이 필요하다' });
  expect(await run({ claude: err(500, '깨짐'), codex: err(503, '못 받음') })).toEqual({ kind: 'unsure', ais: ['claude', 'codex'], message: '깨짐 / 못 받음' });
  expect(await run({ claude: err(404), codex: err(400) })).toMatchObject({ kind: 'unsure', ais: ['codex'] });
  expect(await run({ claude: new ServerDownError(), codex: [] })).toMatchObject({ kind: 'unsure', ais: [] });
});
