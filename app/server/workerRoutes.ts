// 맡길 AI(등록)와 맡긴 일의 라우트. GET 도 X-Plenum 헤더가 있어야 한다. 모양의 기준은 chatTypes.ts 의 "라우트"와 화면 검사 e2e/runsfix.ts.
import fs from 'node:fs';
import path from 'node:path';
import type { RouteCtx } from './app.ts';
import { UserError } from './errors.ts';
import { folderCommand, type Launcher } from './open.ts';
import type { OrchestraServer } from './orchestra.ts';
import { findProject } from './projects.ts';
import { addWorker, checkChoice, readWorkers, removeWorker, saveWorker } from './workers.ts';

export async function handleWorkers(ctx: RouteCtx, orchestra: OrchestraServer, launcher: Launcher): Promise<boolean> {
  const { method, parts, cfgDir } = ctx;
  const [a, b, c, d] = parts;
  const mine = a === 'workers' || a === 'runs' || (a === 'projects' && c === 'runs');
  if (!mine || d) return false;
  if (ctx.req.headers['x-plenum'] !== '1') throw new UserError(403, 'X-Plenum 헤더가 없는 요청');

  if (a === 'workers') {
    if (c) return false;
    if (!b && method === 'GET') { ctx.send(200, { workers: readWorkers(cfgDir) }); return true; }
    if (!b && method === 'POST') { ctx.send(200, { workers: addWorker(cfgDir, await ctx.body()) }); return true; }
    if (b === 'test' && method === 'POST') {
      const w = checkChoice(await ctx.body(), cfgDir);
      const gone = new AbortController();                    // 화면에서 취소하면 연결이 끊긴다 → 시험도 끝낸다
      ctx.res.once('close', () => gone.abort());
      const r = await orchestra.test(w, gone.signal);
      if (!gone.signal.aborted) ctx.send(200, r);
      return true;
    }
    if (b && method === 'PUT') { ctx.send(200, { workers: saveWorker(cfgDir, b, await ctx.body()) }); return true; }
    if (b && method === 'DELETE') { ctx.send(200, { workers: removeWorker(cfgDir, b) }); return true; }
    return false;
  }

  if (a === 'projects') {
    if (method !== 'GET') return false;
    findProject(ctx.cfg, b);
    const sid = new URL(ctx.req.url || '/', 'http://127.0.0.1').searchParams.get('session');
    ctx.send(200, { runs: sid ? orchestra.runsOf(sid) : [] });
    return true;
  }

  if (!b || !c) return false;
  if (c === 'changes' && method === 'GET') { ctx.send(200, await orchestra.changes(b)); return true; }
  if (method !== 'POST') return false;
  switch (c) {
    case 'stop': ctx.send(200, { run: await orchestra.stop(b, 'user') }); return true;
    case 'merge': ctx.send(200, { run: await orchestra.askMerge(b) }); return true;
    case 'undo': ctx.send(200, { run: await orchestra.undo(b) }); return true;
    case 'open': {                                           // 복사본에만 남은 파일이 있는 폴더. 경로는 일의 번호로 만든다
      const run = orchestra.get(b);
      if (!run) throw new UserError(404, '없는 일이다');
      const dir = path.join(cfgDir, 'copies', run.id);
      if (!run.changes?.left || !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(409, '남은 복사본 폴더가 없다');
      const r = await launcher(folderCommand(dir), 'folder');
      if (!r.ok) throw new UserError(500, r.message);
      ctx.send(200, { run });
      return true;
    }
    case 'by-hand': ctx.send(200, { run: await orchestra.byHand(b, 'user') }); return true;
    case 'reply': {
      const body = await ctx.body();
      if (typeof body?.requestId !== 'string' || (body.action !== 'allow' && body.action !== 'deny')) throw new UserError(400, 'requestId 와 action(allow·deny)이 있어야 한다');
      ctx.send(200, { run: await orchestra.reply(b, body.requestId, body.action) });
      return true;
    }
    case 'discard': { const body = await ctx.body(); await orchestra.discard(b, body?.force === true); ctx.send(200, { ok: true }); return true; }
  }
  return false;
}
