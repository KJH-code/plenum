// 설치·로그인 단추. 모두 X-Plenum 헤더가 있어야 한다(app.ts)
//   GET  /api/setup                      SetupInfo. 프로그램을 실행하지 않는다
//   POST /api/setup/install { tool }     202 SetupInfo. 이미 돌면 409. git 은 보이는 창을 열기만 해서 job 이 안 생긴다
//   POST /api/setup/cancel               { ok: true }
//   POST /api/setup/login { ai }         { ok: true }. 보이는 창에 공식 로그인 명령을 연다
import type { RouteCtx } from './app.ts';
import { UserError } from './errors.ts';
import { TOOLS, type Setup } from './setup.ts';

export async function handleSetup(ctx: RouteCtx, setup: Setup): Promise<boolean> {
  const { method, parts: [a, b, c] } = ctx;
  if (a !== 'setup' || c) return false;
  if (!b && method === 'GET') { ctx.send(200, setup.info()); return true; }
  if (method !== 'POST') return false;
  if (b === 'install') {
    const { tool } = await ctx.body();
    if (!TOOLS.includes(tool)) throw new UserError(400, 'tool 은 claude·codex·git 중 하나');
    ctx.send(202, await setup.install(tool));
    return true;
  }
  if (b === 'cancel') { await setup.cancel(); ctx.send(200, { ok: true }); return true; }
  if (b === 'login') {
    const { ai } = await ctx.body();
    if (ai !== 'claude' && ai !== 'codex') throw new UserError(400, 'ai 는 claude·codex 중 하나');
    await setup.login(ai);
    ctx.send(200, { ok: true });
    return true;
  }
  return false;
}
