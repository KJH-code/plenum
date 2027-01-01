// 맡긴 일(server/orchestra.ts)과 등록 목록(server/workers.ts). 진짜 서버의 라우트, 가짜 ACP, 진짜 git 으로 돈다.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RunInfo } from '../server/chatTypes.ts';
import { activityOf, KEEP_DAYS, taskText } from '../server/orchestra.ts';
import { createCopies, type CopiesOptions } from '../server/copies.ts';
import { withLocalDirect } from '../server/chat.ts';
import { finishedRun } from '../server/mcp.ts';
import { isAlive, ownerStartTime } from '../server/proc.ts';
import { trackBusy } from '../server/start.ts';
import { readWorkers } from '../server/workers.ts';
import { spawn } from 'node:child_process';
import { git, spawnServer } from './helpers.ts';
import { copyDirOf, makeBox, never, onCleanup, runsFile, serve, until, write, type Box } from './orchbox.ts';
import { steps } from './fakeacp.ts';

const read = (b: Box, f: string) => fs.readFileSync(path.join(b.dir, f), 'utf8');
const has = (b: Box, f: string) => fs.existsSync(path.join(b.dir, f));
const kids = (b: Box) => b.acp.argsCalls().map((c) => c.pid).filter(isAlive);
const W = { name: 'Codex', provider: 'codex', model: null, effort: null, job: '코드 구현', permission: 'copy', enabled: true };

describe('등록 목록', () => {
  it('더하고 고치고 지운다. id 는 그대로이고 헤더 없는 GET 은 거절한다', async () => {
    const b = makeBox(), s = await serve(b);
    expect((await s.call('GET', '/api/workers')).status).toBe(403);
    expect(await s.get('/api/workers')).toEqual({ status: 200, body: { workers: [] } });
    const w = await s.hire();
    expect(w).toEqual({ id: expect.stringMatching(/^[0-9a-f]{8}$/), ...W });
    const put = await s.call('PUT', `/api/workers/${w.id}`, { ...W, name: ' 검토 ', enabled: false });
    expect(put.body.workers).toEqual([{ ...W, id: w.id, name: '검토', enabled: false }]);
    expect(JSON.parse(fs.readFileSync(path.join(b.cfgDir, 'workers.json'), 'utf8'))).toEqual({ version: 1, workers: put.body.workers });
    expect(fs.readdirSync(b.cfgDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect((await s.call('PUT', '/api/workers/없음', W)).status).toBe(404);
    expect((await s.call('DELETE', `/api/workers/${w.id}`)).body).toEqual({ workers: [] });
    expect((await s.call('DELETE', `/api/workers/${w.id}`)).status).toBe(404);
  });

  it.each<[string, object, number, RegExp]>([
    ['빈 이름', { name: '  ' }, 400, /1~40자/],
    ['41자', { name: '가'.repeat(41) }, 400, /1~40자/],
    ['줄바꿈', { name: '가\n나' }, 400, /줄바꿈/],
    ['제어 문자', { name: '가\u0007' }, 400, /줄바꿈/],
    ['대소문자만 다른 이름', { name: 'CODEX' }, 409, /같은 이름/],
    ['조합만 다른 이름', { name: '검토'.normalize('NFD') }, 409, /같은 이름/],
    ['모르는 AI', { name: 'x', provider: 'nope' }, 400, /모르는 AI/],
    ['모르는 권한', { name: 'x', permission: 'all' }, 400, /모르는 권한/],
    ['하는 일 없음', { name: 'x', job: '' }, 400, /하는 일/],
    ['권한을 약속할 수 없는 AI', { name: 'x', provider: 'other' }, 400, /다른 AI 에게는 아직 일을 맡길 수 없다/],
  ])('거절: %s', async (_, over, status, message) => {
    const b = makeBox(), s = await serve(b);
    fs.mkdirSync(path.join(b.cfgDir, 'providers'));
    fs.writeFileSync(path.join(b.cfgDir, 'providers', 'other.json'), JSON.stringify({ id: 'other', name: '다른 AI', driver: 'acp', command: { bin: 'x' } }));
    await s.hire();
    await s.hire({ name: '검토' });
    const r = await s.post('/api/workers', { ...W, ...over });
    expect([r.status, r.body.error]).toEqual([status, expect.stringMatching(message)]);
    expect(readWorkers(b.cfgDir)).toHaveLength(2);
  });
  it('40자 이름과 이모지는 된다', async () => {
    const s = await serve(makeBox());
    expect((await s.hire({ name: '😀'.repeat(40) })).name).toBe('😀'.repeat(40));
  });

  it('깨진 파일은 옆에 남기고 빈 목록으로 본다. 못 쓰는 항목만 빼고 나머지는 산다', async () => {
    const b = makeBox(), s = await serve(b), file = path.join(b.cfgDir, 'workers.json');
    fs.writeFileSync(file, '{깨짐');
    expect((await s.get('/api/workers')).body).toEqual({ workers: [] });
    await s.hire();
    expect(fs.readFileSync(`${file}.broken`, 'utf8')).toBe('{깨짐');
    fs.writeFileSync(file, JSON.stringify({ version: 1, workers: [{ id: 'aaaaaaaa', ...W }, { id: 3 }] }));
    expect(readWorkers(b.cfgDir).map((w) => w.id)).toEqual(['aaaaaaaa']);
    expect(readWorkers(b.cfgDir)).toHaveLength(1);
    expect(fs.readdirSync(b.cfgDir).filter((f) => f.includes('broken')).sort()).toEqual(['workers.json.broken', 'workers.json.broken-2']);
  });
});

describe('지휘자에게 도구를 붙인다', () => {
  it('켜진 AI 가 없으면 안 붙이고 환경도 그대로다. 있으면 붙이고 프록시를 안 거친다', async () => {
    const b = makeBox({ NO_PROXY: 'corp.example', no_proxy: '' }), s = await serve(b);
    expect((await s.lead()).url).toBeUndefined();
    await s.hire({ enabled: false });
    expect((await s.lead()).url).toBeUndefined();
    await s.hire({ name: '둘' });
    const l = await s.lead();
    expect(l.url).toBe(`${s.base}/mcp`);
    expect(l.key).toMatch(/^[0-9a-f]{64}$/);
    expect(s.orchestra.chatOf(l.key)).toBe(l.id);
    await s.chats.close(l.id);
    expect(s.orchestra.chatOf(l.key)).toBeNull();
  });
  it('NO_PROXY 는 있던 값 뒤에 붙인다', () => {
    expect(withLocalDirect({ NO_PROXY: 'a.b', X: '1' }, 'linux')).toEqual({ NO_PROXY: 'a.b,127.0.0.1,localhost', no_proxy: 'a.b,127.0.0.1,localhost', X: '1' });
    expect(withLocalDirect({}, 'linux')).toEqual({ NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' });
    expect(withLocalDirect({ no_proxy: 'localhost, 127.0.0.1' }, 'linux').no_proxy).toBe('localhost, 127.0.0.1');
    expect(withLocalDirect({ No_Proxy: 'a' }, 'win32')).toEqual({ NO_PROXY: 'a,127.0.0.1,localhost' });
  });
  it('사용자의 설정에 같은 이름의 도구 서버가 있으면 대화에 알린다', async () => {
    const b = makeBox({ FAKE_ACP_MCP_TAKEN: '1' }), s = await serve(b);
    await s.hire();
    const l = await s.lead(), seen: any[] = [];
    s.chats.subscribe(l.id, 0, (e) => seen.push(e))();
    expect(seen.filter((e) => e.type === 'notice').map((e) => e.message)).toEqual([expect.stringMatching(/일을 맡기지 못한다.*plenum 이라는 도구 서버가 이미 있어서/)]);
    expect(seen.filter((e) => e.type === 'tool')).toEqual([]);
  });
});

describe('맡기기', () => {
  it('복사본에서 고치고 끝나면 변경만 남는다. 원래 폴더는 그대로이고 프로세스도 폴더도 안 남는다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire({ model: 'fake-2', effort: 'medium' });
    const l = await s.lead();
    const r = await s.give(l.id, [write('src/새.txt', '새로\n'), write('a.txt', '워커\n'), { say: '다 했다' }], { worker: ' codex ' });
    expect(r).toMatchObject({ id: expect.stringMatching(/^r-[0-9a-f]{8}$/), worker: 'Codex', state: 'starting', permission: 'copy', chatId: null });
    const done = await s.over(r.id);
    expect(done).toMatchObject({ state: 'done', reason: null, message: '다 했다', chatId: null, activity: null, card: null, ask: null, model: 'fake-2', changes: { merge: 'pending', conflicts: [], undoable: false, leftover: 0 } });
    expect(done.changes!.files).toEqual([{ path: 'a.txt', op: 'update' }, { path: 'src/새.txt', op: 'add' }]);
    expect(done.endedAt! >= done.startedAt).toBe(true);
    expect([read(b, 'a.txt'), has(b, 'src/새.txt')]).toEqual(['하나 고침\n', false]);
    expect(fs.existsSync(copyDirOf(b, r.id))).toBe(false);
    // 워커는 복사본에서, 규칙과 맡긴 글을 받고, 도구는 못 받는다
    const call = b.acp.argsCalls()[1];
    expect(path.basename(call.cwd)).toBe(r.id);
    expect(isAlive(call.pid)).toBe(false);
    const said: string = b.acp.stdin().filter((m) => m.method === 'session/prompt').at(-1).params.prompt[0].text;
    expect(said.endsWith(`[Task]\n${r.task}`)).toBe(true);
    expect(said).toContain(b.dir);
    expect(b.acp.stdin().filter((m) => m.method === 'session/new').at(-1).params.mcpServers).toEqual([]);
    // 화면: 버퍼에는 마지막 것 하나, 목록에는 세션으로
    expect(s.sent(l.id)).toEqual([done]);
    expect((await s.get(`/api/projects/p1/runs?session=${l.sid}`)).body).toEqual({ runs: [done] });
    expect((await s.get('/api/projects/p1/runs')).body).toEqual({ runs: [] });
    expect((await s.get('/api/projects/p1/chats')).body.map((c: any) => [c.chatId, c.runs])).toEqual([[l.id, { active: 0, asking: 0 }]]);
  });

  it('프로세스가 끝난 뒤에 거둔다: 끝나는 순간에 쓴 것도 담긴다', async () => {
    const b = makeBox({ FAKE_ACP_LINGER: '300' }), s = await serve(b);
    await s.hire();
    const l = await s.lead(), r = await s.over((await s.give(l.id, [{ atExit: { path: '끝.txt', text: '끝' } }])).id);
    expect(r.changes!.files).toEqual([{ path: '끝.txt', op: 'add' }]);
  });

  it('바뀐 것이 없으면 복사본 자료까지 지운다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead(), r = await s.over((await s.give(l.id, [{ say: '볼 것이 없다' }])).id);
    expect([r.state, r.changes]).toEqual(['done', null]);
    expect(fs.existsSync(copyDirOf(b, r.id))).toBe(false);
    expect(runsFile(b)[0].copy).toBeNull();
    expect((await s.post(`/api/runs/${r.id}/merge`)).status).toBe(409);
    expect(await s.orchestra.merge(l.id, r.id, never())).toEqual({ state: 'nothing' });
    expect(await s.orchestra.review(l.id, r.id)).toMatch(/changed no files/);
    expect((await s.post(`/api/runs/${r.id}/discard`)).body).toEqual({ ok: true });
    expect(s.sent(l.id)).toEqual([]);
  });

  it('두 워커가 겹쳐 돈다(서로를 기다린다). 네 번째는 거절한다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead(), A = path.join(b.root, 'A'), B = path.join(b.root, 'B');
    const one = await s.give(l.id, [{ touch: A }, { until: B }, write('1.txt', '1'), { say: '하나' }]);
    const two = await s.give(l.id, [{ touch: B }, { until: A }, write('2.txt', '2'), { say: '둘' }]);
    const three = await s.give(l.id, [{ hang: true }]);
    await expect(s.give(l.id, [])).rejects.toThrow(/already running/);
    // 다른 대화에서도 같은 한도다
    await expect(s.give((await s.lead()).id, [])).rejects.toThrow(/wait_workers/);
    expect([(await s.over(one.id)).message, (await s.over(two.id)).message]).toEqual(['하나', '둘']);
    expect(s.orchestra.get(three.id)!.state).not.toBe('done');
    await until(() => s.orchestra.get(three.id)!.state === 'running');
    expect((await s.give(l.id, [])).state).toBe('starting');
  });

  it('없는 이름·꺼 둔 AI·빈 글은 이유를 말하며 거절하고 일을 남기지 않는다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    await s.hire({ name: '꺼짐', enabled: false });
    const l = await s.lead();
    await expect(s.give(l.id, [], { worker: '꺼짐' })).rejects.toThrow(/no worker named "꺼짐".*"Codex"/);
    await expect(s.give(l.id, [], { title: ' \n ' })).rejects.toThrow(/title and task/);
    await expect(s.orchestra.start(l.id, { worker: 'Codex', title: 't', task: ' ' })).rejects.toThrow(/title and task/);
    await expect(s.give('없는 채팅', [])).rejects.toThrow(/ended/);
    expect(runsFile(b)).toEqual([]);
  });

  it('한도에 걸린 AI 에게는 맡기지 않는다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead();
    s.chats.setProviderLimits('codex', [{ id: 'codex/5h', label: '5시간', usedPct: 100, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'rejected' } as any]);
    await expect(s.give(l.id, [])).rejects.toThrow(/usage limit/);
    expect((await s.orchestra.list())[0].problem).toMatch(/usage limit/);
  });

  it('실패마다 이유가 남는다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead();
    const why = async (list: Record<string, unknown>[], env: Record<string, string> = {}) => {
      Object.assign(b.env, env);
      const r = await s.over((await s.give(l.id, list)).id);
      for (const k of Object.keys(env)) delete b.env[k];
      return [r.state, r.reason, r.notes.join('|')];
    };
    expect(await why([{ error: { code: -32603, message: '모델이 답하지 않는다' } }])).toEqual(['failed', 'ai-error', expect.stringContaining('모델이 답하지 않는다')]);
    expect(await why([{ error: { code: -32603, message: 'You have hit your usage limit' } }])).toEqual(['failed', 'limit', expect.stringContaining('usage limit')]);
    expect(await why([{ exit: 3 }])).toEqual(['failed', 'exited', expect.stringContaining('종료 코드 3')]);
    expect(await why([], { FAKE_ACP_LOGIN: 'needed' })).toEqual(['failed', 'login', expect.stringContaining('로그인')]);
    expect(await why([], { FAKE_ACP_REJECT_MODE: '1' })).toEqual(['failed', 'start', expect.stringContaining('승인 방식')]);
    expect(await why([], { PLENUM_CODEX_ACP: path.join(b.root, '없는 파일.js') })).toEqual(['failed', 'start', expect.any(String)]);
    b.env.PLENUM_CODEX_ACP = b.acp.script;
    expect(fs.readdirSync(path.join(b.cfgDir, 'copies'))).toEqual([]);
  });

  it('시간 제한이 지나면 멈추고 그때까지의 변경은 남긴다', async () => {
    const b = makeBox(), s = await serve(b, { timeoutMs: 1500 });
    await s.hire();
    const l = await s.lead(), r = await s.over((await s.give(l.id, [write('반.txt', '반\n'), { say: '하는 중' }, { hang: true }])).id);
    expect(r).toMatchObject({ state: 'failed', reason: 'timeout', message: '하는 중', changes: { files: [{ path: '반.txt', op: 'add' }], merge: 'pending' } });
  });

  it('카드가 오면 waiting 이고, 답하면 이어진다. 사용자가 거부하면 denied', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead(), r = await s.give(l.id, [{ cmd: 'npm install x' }, { say: '깔았다' }]);
    const w = await until(() => { const x = s.orchestra.get(r.id)!; return x.card ? x : null; });
    expect([w.state, w.activity, w.card!.kind]).toEqual(['waiting', 'npm install x', 'permission']);
    expect(s.chats.get(l.id)!.runs).toEqual({ active: 1, asking: 1 });
    expect((await s.post(`/api/chats/${w.chatId}/respond`, { requestId: w.card!.requestId, action: 'allow' })).status).toBe(200);
    expect(await s.over(r.id)).toMatchObject({ state: 'done', message: '깔았다', card: null });
    const r2 = await s.give(l.id, [{ cmd: 'rm -rf x' }, { say: '안 온다' }]);
    const w2 = await until(() => { const x = s.orchestra.get(r2.id)!; return x.card ? x : null; });
    await s.post(`/api/chats/${w2.chatId}/respond`, { requestId: w2.card!.requestId, action: 'deny' });
    expect(await s.over(r2.id)).toMatchObject({ state: 'failed', reason: 'denied' });
  });

  it('읽기만인 일은 프로젝트 폴더에서 돌고, 쓰려고 하면 묻지 않고 denied 로 끝난다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire({ permission: 'read' });
    const l = await s.lead(), r = await s.over((await s.give(l.id, [{ say: '보니' }, { edit: [{ path: path.join(b.dir, 'b.txt'), new: 'x' }], apply: true }])).id);
    expect(r).toMatchObject({ state: 'failed', reason: 'denied', message: '보니', changes: null });
    expect(has(b, 'b.txt')).toBe(false);
    expect(path.basename(b.acp.argsCalls()[1].cwd)).toBe('내 프로젝트');
    expect(fs.existsSync(path.join(b.cfgDir, 'copies'))).toBe(false);
  });

  it('이 폴더에 바로 쓰기는 한 프로젝트에 하나만', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire({ permission: 'here' });
    const l = await s.lead(), go = path.join(b.root, 'go');
    const r = await s.give(l.id, [{ until: go }, { edit: [{ path: path.join(b.dir, 'b.txt'), new: 'x\n' }], apply: true }], { title: '바로' });
    await expect(s.give(l.id, [])).rejects.toThrow(/"바로" is already writing directly/);
    fs.writeFileSync(go, '');
    expect((await s.over(r.id)).changes).toEqual({ files: [], merge: null, conflicts: [], undoable: false, leftover: 0 });
    expect(read(b, 'b.txt')).toBe('x\n');
    expect((await s.post(`/api/runs/${r.id}/merge`)).status).toBe(409);
    expect((await s.give(l.id, [])).state).toBe('starting');
  });

  it('멈추기: 화면은 user-stopped, 지휘자는 leader-stopped. 두 번 눌러도 같다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead(), r = await s.give(l.id, [write('반.txt', '반'), { hang: true }]);
    await until(() => s.orchestra.get(r.id)!.state === 'running');
    await until(() => fs.existsSync(path.join(copyDirOf(b, r.id), '반.txt')));
    const [x, y] = await Promise.all([s.post(`/api/runs/${r.id}/stop`), s.post(`/api/runs/${r.id}/stop`)]);
    expect(x.body.run).toMatchObject({ state: 'stopped', reason: 'user-stopped', changes: { merge: 'pending' } });
    expect(y.body).toEqual(x.body);
    expect((await s.post(`/api/runs/${r.id}/stop`)).body).toEqual(x.body);
    const r2 = await s.give(l.id, [{ hang: true }]);
    expect(await s.orchestra.stop(r2.id, 'leader')).toMatchObject({ state: 'stopped', reason: 'leader-stopped', changes: null });
    expect((await s.post('/api/runs/r-00000000/stop')).status).toBe(404);
    expect(kids(b)).toHaveLength(1);                         // 지휘자만
  });

  it('지휘자 채팅이 끝나면 맡긴 일도 멈추고 변경은 남는다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead(), other = await s.lead();
    const r = await s.give(l.id, [write('반.txt', '반'), { hang: true }]), keep = await s.give(other.id, [{ hang: true }]);
    await until(() => fs.existsSync(path.join(copyDirOf(b, r.id), '반.txt')));
    await s.chats.close(l.id);
    expect(await s.over(r.id)).toMatchObject({ state: 'stopped', reason: 'leader-closed', changes: { merge: 'pending' } });
    expect(s.orchestra.get(keep.id)!.reason).toBeNull();
    expect(s.sent(l.id)[0]).toMatchObject({ reason: 'leader-closed' });
  });
});

describe('git 이 없는 컴퓨터', () => {
  const noGit = (b: Box) => { b.env.PATH = b.env.Path = b.codex.bin; };
  const asked = (s: Awaited<ReturnType<typeof serve>>, id: string) => until(() => s.orchestra.get(id)!.ask, '카드');
  it('카드를 띄우고, 허용하면 이 폴더에 바로 쓴다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead();
    noGit(b);
    const r = await s.give(l.id, [{ edit: [{ path: path.join(b.dir, 'b.txt'), new: 'x\n' }], apply: true }, { say: '썼다' }]);
    const ask = await asked(s, r.id);
    expect(ask).toEqual({ requestId: expect.any(String), kind: 'here', changes: [], more: 0 });
    expect(s.orchestra.get(r.id)!.state).toBe('waiting');
    expect(has(b, 'b.txt')).toBe(false);
    expect((await s.post(`/api/runs/${r.id}/reply`, { requestId: '틀림', action: 'allow' })).status).toBe(409);
    expect((await s.post(`/api/runs/${r.id}/reply`, { requestId: ask!.requestId, action: 'allow' })).body.run).toMatchObject({ permission: 'here', ask: null });
    expect(await s.over(r.id)).toMatchObject({ state: 'done', permission: 'here', changes: { merge: null } });
    expect(read(b, 'b.txt')).toBe('x\n');
  });
  it('거부하면 아무것도 안 바뀐다. 답 없이 지휘자가 끝나면 멈춘다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead();
    noGit(b);
    const list = [{ edit: [{ path: path.join(b.dir, 'b.txt'), new: 'x' }], apply: true }];
    const r = await s.give(l.id, list), ask = await asked(s, r.id);
    expect((await s.post(`/api/runs/${r.id}/reply`, { requestId: ask!.requestId, action: 'deny' })).body.run).toMatchObject({ state: 'stopped', reason: 'denied', ask: null, permission: 'copy' });
    const r2 = await s.give(l.id, list);
    await asked(s, r2.id);
    await s.chats.close(l.id);
    expect(await s.over(r2.id)).toMatchObject({ state: 'stopped', reason: 'leader-closed', ask: null });
    expect(has(b, 'b.txt')).toBe(false);
    expect(b.acp.argsCalls()).toHaveLength(1);
  });
});

describe('이 폴더에 바로 쓴 일의 결과', () => {
  it.each<[string, Record<string, unknown>[], object | null]>([
    ['파일을 고쳤다', [{ edit: [{ path: 'b.txt', new: 'x' }], apply: true }, { update: { sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'execute', title: 'ls', status: 'completed', rawInput: { command: 'ls' } } }], { files: [], merge: null, conflicts: [], undoable: false, leftover: 0 }],
    ['명령만 돌렸다', [{ update: { sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'execute', title: 'npm test', status: 'completed', rawInput: { command: 'npm test' } } }], { files: [], merge: null, conflicts: [], undoable: false, leftover: 0, onlyRan: true }],
    ['읽기만 했다', [{ update: { sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'read', title: 'Read', status: 'completed', locations: [{ path: 'a.txt' }] } }], null],
    ['도구를 안 썼다', [{ say: '말만' }], null],
  ])('%s', async (_, list, changes) => {
    const s = await serve(makeBox());
    await s.hire({ permission: 'here' });
    const l = await s.lead(), r = await s.over((await s.give(l.id, list)).id);
    expect(r).toMatchObject({ state: 'done' });
    expect(r.changes).toEqual(changes);
  });
});

describe('복사본을 못 만들 때', () => {
  it.each(['too-big', 'git-failed'] as const)('%s 는 AI 를 못 켠 것이 아니라 copy 다', async (problem) => {
    const b = makeBox(), real = createCopies({ cfgDir: b.cfgDir, env: b.env });
    const s = await serve(b, { copies: { ...real, create: async () => ({ ok: false, problem, message: '너무 크다' }) } });
    await s.hire();
    const l = await s.lead(), r = await s.over((await s.give(l.id, [])).id);
    expect(r).toMatchObject({ state: 'failed', reason: 'copy', notes: ['너무 크다'], changes: null });
    expect(finishedRun(r).next).toMatch(/notes/);
    expect(b.acp.argsCalls()).toHaveLength(1);
  });
});

describe('기다리기', () => {
  it('도는 것이 없으면 바로, 하나라도 끝나면 바로 돌아온다. 준 것은 다시 주지 않는다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead(), go = path.join(b.root, 'go');
    expect(await s.orchestra.wait(l.id, never())).toMatchObject({ finished: [], running: [] });
    const slow = await s.give(l.id, [{ until: go }]), fast = await s.give(l.id, [{ say: '빠르다' }]);
    const w = await s.orchestra.wait(l.id, never());
    expect([w.finished.map((r) => r.id), w.running.map((r) => r.id)]).toEqual([[fast.id], [slow.id]]);
    // 아직 전하지 못했으면 또 준다
    const again = await s.orchestra.wait(l.id, never());
    expect(again.finished.map((r) => r.id)).toEqual([fast.id]);
    again.delivered();
    const third = s.orchestra.wait(l.id, never());
    fs.writeFileSync(go, '');
    expect((await third).finished.map((r) => r.id)).toEqual([slow.id]);
  });
  it('시간이 되면 도는 것만 주고, 취소하면 아무것도 안 준다', async () => {
    const b = makeBox(), s = await serve(b, { waitMs: 200 });
    await s.hire();
    const l = await s.lead(), r = await s.give(l.id, [{ hang: true }]);
    expect(await s.orchestra.wait(l.id, never())).toMatchObject({ finished: [], running: [{ id: r.id }] });
    const stop = new AbortController(), w = s.orchestra.wait(l.id, stop.signal);
    stop.abort();
    expect(await w).toMatchObject({ finished: [], running: [] });
  });
  it('사용자의 답이 필요하면 돌아온다. 같은 카드로는 한 번만', async () => {
    const b = makeBox(), s = await serve(b, { waitMs: 300 });
    await s.hire();
    const l = await s.lead(), r = await s.give(l.id, [{ cmd: 'x' }]);
    const w = await s.orchestra.wait(l.id, never());
    // 준비하는 동안 시간이 됐을 수 있다
    const got = w.running[0].card ? w : await until(async () => { const x = await s.orchestra.wait(l.id, never()); return x.running[0].card ? x : null; });
    expect(got.running[0]).toMatchObject({ id: r.id, state: 'waiting' });
    got.delivered();
    const t = Date.now();
    await s.orchestra.wait(l.id, never());
    expect(Date.now() - t).toBeGreaterThanOrEqual(250);
  });
});

describe('합치기', () => {
  async function ready(o: Parameters<typeof serve>[1] = {}, list = [write('a.txt', '워커\n'), write('새.txt', '새로\n')]) {
    const b = makeBox(), s = await serve(b, o);
    await s.hire();
    const l = await s.lead(), r = await s.over((await s.give(l.id, list)).id);
    const ask = () => until(() => s.orchestra.get(r.id)!.ask, '합치기 카드');
    const reply = async (action: string, requestId?: string) => s.post(`/api/runs/${r.id}/reply`, { requestId: requestId ?? (await ask())!.requestId, action });
    return { b, s, l, id: r.id, ask, reply, get: () => s.orchestra.get(r.id)! };
  }
  it('지휘자가 부탁하면 카드가 하나 뜨고, 허용하면 합친다. 되돌리고 다시 합칠 수 있다', async () => {
    const { b, s, l, id, ask, reply, get } = await ready();
    const status = git(b.dir, 'status', '--porcelain');
    const one = s.orchestra.merge(l.id, id, never()), two = s.orchestra.merge(l.id, id, never());
    const card = (await ask())!;
    expect(card).toEqual({ requestId: card.requestId, kind: 'merge', more: 0, changes: [{ path: 'a.txt', op: 'update', old: '하나 고침\n', new: '워커\n' }, { path: '새.txt', op: 'add', old: '', new: '새로\n' }] });
    expect(s.chats.get(l.id)!.runs).toEqual({ active: 0, asking: 1 });
    expect(git(b.dir, 'status', '--porcelain')).toBe(status);
    const [ok, late] = await Promise.all([reply('allow', card.requestId), reply('allow', card.requestId)]);
    expect([ok.status, late.status]).toEqual([200, 409]);
    expect(ok.body.run).toMatchObject({ ask: null, changes: { merge: 'merged', undoable: true, conflicts: [] } });
    expect(await Promise.all([one, two])).toEqual([{ state: 'merged' }, { state: 'merged' }]);
    expect([read(b, 'a.txt'), read(b, '새.txt')]).toEqual(['워커\n', '새로\n']);
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'merged' });
    const undo = await s.post(`/api/runs/${id}/undo`);
    expect(undo.body.run.changes).toMatchObject({ merge: 'undone', undoable: false });
    expect([read(b, 'a.txt'), has(b, '새.txt')]).toEqual(['하나 고침\n', false]);
    expect((await s.post(`/api/runs/${id}/undo`)).status).toBe(409);
    expect((await s.post(`/api/runs/${id}/merge`)).body.run.ask.kind).toBe('merge');
    expect((await reply('allow')).body.run.changes.merge).toBe('merged');
    expect(read(b, 'a.txt')).toBe('워커\n');
    expect(get().ask).toBeNull();
  });
  it('거부하면 그대로다', async () => {
    const { b, s, l, id, reply } = await ready();
    const m = s.orchestra.merge(l.id, id, never());
    expect((await reply('deny')).body.run).toMatchObject({ ask: null, changes: { merge: 'pending' } });
    expect(await m).toEqual({ state: 'denied' });
    expect(read(b, 'a.txt')).toBe('하나 고침\n');
  });
  it('안 맞으면 하나도 안 바꾸고 파일을 알린다', async () => {
    const { b, s, l, id, reply } = await ready();
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '사용자가 또 고침\n');
    const m = s.orchestra.merge(l.id, id, never());
    expect((await reply('allow')).body.run).toMatchObject({ ask: null, changes: { merge: 'pending', conflicts: ['a.txt'] } });
    expect(await m).toEqual({ state: 'conflict', files: ['a.txt'] });
    expect([read(b, 'a.txt'), has(b, '새.txt')]).toEqual(['사용자가 또 고침\n', false]);
  });
  it('답이 없으면 waiting_for_user 이고 카드는 남는다. 나중에 누른 답은 다음에 받는다', async () => {
    const { b, s, l, id, ask, reply } = await ready({ waitMs: 150 });
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'waiting_for_user' });
    const first = (await ask())!.requestId, stop = new AbortController(), cancelled = s.orchestra.merge(l.id, id, stop.signal);
    stop.abort();
    expect(await cancelled).toEqual({ state: 'waiting_for_user' });
    expect((await ask())!.requestId).toBe(first);
    await reply('deny');
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'denied' });
    expect((await s.orchestra.get(id))!.ask).toBeNull();
    // 한 번 전한 답은 다시 주지 않는다: 새로 묻는다
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'waiting_for_user' });
    expect((await ask())!.requestId).not.toBe(first);
    expect(read(b, 'a.txt')).toBe('하나 고침\n');
  });
  it('되돌린 뒤에는 묵은 "합침"을 전하지 않고 새로 묻는다', async () => {
    const { b, s, l, id, ask, reply } = await ready({ waitMs: 150 });
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'waiting_for_user' });
    const first = (await ask())!.requestId;
    await reply('allow');                                     // 지휘자가 돌아간 뒤에 눌렀다
    await s.post(`/api/runs/${id}/undo`);
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'waiting_for_user' });
    expect((await ask())!.requestId).not.toBe(first);
    expect(read(b, 'a.txt')).toBe('하나 고침\n');
  });
  it('사용자가 새 글을 보낸 뒤에는 묵은 "거부"를 전하지 않고 새로 묻는다. 그 뒤에 누른 거부는 전한다', async () => {
    const { s, l, id, ask, reply } = await ready({ waitMs: 150 });
    await s.orchestra.merge(l.id, id, never());
    const first = (await ask())!.requestId;
    await reply('deny');
    s.chats.send(l.id, '마음이 바뀌었다. 합쳐 줘');
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'waiting_for_user' });
    expect((await ask())!.requestId).not.toBe(first);
    await reply('deny');
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'denied' });
  });
  it('안 맞은 파일은 새 글을 보낸 뒤에도 전한다', async () => {
    const { b, s, l, id, reply } = await ready({ waitMs: 150 });
    await s.orchestra.merge(l.id, id, never());
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '또 고침\n');
    await reply('allow');
    s.chats.send(l.id, '안 맞는 파일을 맞춰서 합쳐 줘');
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'conflict', files: ['a.txt'] });
  });
  it('새 글을 보내기 전에 사용자가 제 고침을 되돌렸으면 묵은 "안 맞음"을 주지 않고 다시 묻는다', async () => {
    const { b, s, l, id, reply, get } = await ready({ waitMs: 150 }), was = read(b, 'a.txt');
    await s.orchestra.merge(l.id, id, never());
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '또 고침\n');
    await reply('allow');
    fs.writeFileSync(path.join(b.dir, 'a.txt'), was);
    s.chats.send(l.id, '내가 되돌렸어. 다시 합쳐 줘');
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'waiting_for_user' });
    expect(get().ask).not.toBeNull();
    await reply('allow');
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'merged' });
  });
  it('직접 맞춰 넣었다고 적으면 합칠 것이 없다. 안 맞은 파일이 없는 일이면 거절한다', async () => {
    const { b, s, l, id, reply, get } = await ready(), by = { leaderChatId: l.id };
    await expect(s.orchestra.byHand(id, by)).rejects.toThrow(/no unresolved conflict/);
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '또 고침\n');
    const m = s.orchestra.merge(l.id, id, never());
    await reply('allow');
    await m;
    await s.orchestra.byHand(id, by);
    expect(get().changes).toMatchObject({ merge: 'by-hand', conflicts: [] });
    expect(await s.orchestra.merge(l.id, id, never())).toEqual({ state: 'nothing' });
    expect(get().ask).toBeNull();
    expect(await s.orchestra.review(l.id, id)).toContain('+워커');
  });
  it('합친 뒤 사용자가 고쳤으면 되돌리지 않는다: merged 인 채로 conflicts', async () => {
    const { b, s, id, reply } = await ready();
    await s.post(`/api/runs/${id}/merge`);
    await reply('allow');
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '그 뒤에 고침\n');
    const r = await s.post(`/api/runs/${id}/undo`);
    expect([r.status, r.body.run.changes]).toEqual([200, expect.objectContaining({ merge: 'merged', conflicts: ['a.txt'], undoable: true })]);
    expect([read(b, 'a.txt'), read(b, '새.txt')]).toEqual(['그 뒤에 고침\n', '새로\n']);
  });
  it('보기는 diff 를 주고, 남의 대화가 맡긴 일은 못 본다', async () => {
    const { s, l, id } = await ready(), other = await s.lead();
    expect(await s.orchestra.review(l.id, id)).toMatch(/-하나 고침[\s\S]*\+워커/);
    expect(await s.orchestra.review(l.id, id, '새.txt')).not.toContain('워커');
    await expect(s.orchestra.review(other.id, id)).rejects.toThrow(/has no run/);
    await expect(s.orchestra.merge(other.id, id, never())).rejects.toThrow(/has no run/);
    expect(() => s.orchestra.own(other.id, id)).toThrow(/has no run/);
    expect((await s.orchestra.wait(other.id, never())).finished).toEqual([]);
  });
  it('지우기: 안 합친 것과 되돌린 것은 force 가 있어야 하고, 지우면 어디에도 안 남는다', async () => {
    const { b, s, l, id, reply } = await ready();
    const refused = { status: 409, body: { error: '안 합친 변경이 있다', reason: 'unmerged' } };
    expect(await s.post(`/api/runs/${id}/discard`)).toEqual(refused);
    await s.post(`/api/runs/${id}/merge`);
    await reply('allow');
    await s.post(`/api/runs/${id}/undo`);
    expect(await s.post(`/api/runs/${id}/discard`)).toEqual(refused);
    expect((await s.get(`/api/runs/${id}/changes`)).body).toMatchObject({ more: 0, changes: [{ path: 'a.txt' }, { path: '새.txt' }] });
    expect(await s.post(`/api/runs/${id}/discard`, { force: true })).toEqual({ status: 200, body: { ok: true } });
    expect([s.sent(l.id), runsFile(b), fs.existsSync(path.join(b.cfgDir, 'runs', id))]).toEqual([[], [], false]);
    expect((await s.post(`/api/runs/${id}/merge`)).status).toBe(404);
  });
  it('도는 일은 합치지도 지우지도 못한다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire();
    const l = await s.lead(), r = await s.give(l.id, [{ hang: true }]);
    expect((await s.post(`/api/runs/${r.id}/merge`)).status).toBe(409);
    expect((await s.post(`/api/runs/${r.id}/discard`, { force: true })).status).toBe(409);
    await expect(s.orchestra.review(l.id, r.id)).rejects.toThrow(/wait_workers/);
    await expect(s.orchestra.merge(l.id, r.id, never())).rejects.toThrow(/wait_workers/);
  });
});

// 합칠 변경 하나(a.txt 고침, 새.txt)와, 고비마다 끼어드는 copies
async function mergeable(onStep: NonNullable<CopiesOptions['onStep']> = () => {}, list = [write('a.txt', '워커\n'), write('새.txt', '새로\n')]) {
  const b = makeBox(), s = await serve(b, { copies: createCopies({ cfgDir: b.cfgDir, env: b.env, onStep }) });
  await s.hire();
  const l = await s.lead(), { id } = await s.over((await s.give(l.id, list)).id), get = () => s.orchestra.get(id)!;
  const merge = async () => { const { ask } = await s.orchestra.askMerge(id); return s.post(`/api/runs/${id}/reply`, { requestId: ask!.requestId, action: 'allow' }); };
  // 끄고 runs.json 을 고친 뒤 다시 켠다
  const reboot = async (edit: (rec: any) => void = () => {}) => {
    await s.close();
    const file = path.join(b.cfgDir, 'runs.json'), data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.runs.forEach(edit);
    fs.writeFileSync(file, JSON.stringify(data));
    const next = await serve(b);
    await next.orchestra.recover();
    return next;
  };
  return { b, s, l, id, get, merge, reboot };
}
const busy = () => Object.assign(new Error('잡고 있다'), { code: 'EBUSY' });

it('합치거나 되돌리는 동안은 하는 중이라고 센다(창을 닫을 때 묻는다)', async () => {
  let now: () => unknown = () => null;
  const seen: unknown[] = [], x = await mergeable(() => { seen.push(now()); });
  now = trackBusy(x.s.handler, () => false);
  const idle = { chats: 0, runs: 0, other: false };
  for (const go of [x.merge, () => x.s.post(`/api/runs/${x.id}/undo`)]) {
    expect(now()).toEqual(idle);
    seen.length = 0;
    expect((await go()).status).toBe(200);
    expect(seen.length).toBeGreaterThan(0);
    for (const v of seen) expect(v).toEqual({ ...idle, other: true });
  }
  expect(now()).toEqual(idle);
});

describe('복사본에만 남은 파일', () => {
  const ignoring = async (list: ReturnType<typeof write>[]) => {
    const b = makeBox();
    fs.writeFileSync(path.join(b.dir, '.gitignore'), 'dist/\n__pycache__/\n');
    const s = await serve(b);
    await s.hire();
    const l = await s.lead(), r = await s.over((await s.give(l.id, list)).id);
    return { b, s, l, r, dir: copyDirOf(b, r.id) };
  };
  it('무시되는 파일만 만든 일: 폴더가 남고, 보기는 이름과 폴더를 말하고, 합칠 것은 없다. 다시 켜도 같다', async () => {
    const { b, s, l, r, dir } = await ignoring([write('dist/앱.js', '빌드')]);
    const changes = { files: [], merge: 'none', conflicts: [], undoable: false, leftover: 1, left: { dir, files: ['dist/앱.js'] } };
    expect(r).toMatchObject({ state: 'done', changes });
    expect(fs.readFileSync(path.join(dir, 'dist', '앱.js'), 'utf8')).toBe('빌드');
    expect(await s.orchestra.review(l.id, r.id)).toMatch(/dist\/앱\.js/);
    expect(await s.orchestra.review(l.id, r.id)).toContain(dir);
    expect(await s.orchestra.merge(l.id, r.id, never())).toEqual({ state: 'nothing' });
    expect((await s.post(`/api/runs/${r.id}/merge`)).status).toBe(409);
    expect((await s.get(`/api/runs/${r.id}/changes`)).body).toEqual({ changes: [], more: 0 });
    await s.close();
    const again = await serve(b);
    await again.orchestra.recover();
    expect(again.orchestra.get(r.id)!.changes).toEqual(changes);
    expect(fs.existsSync(dir)).toBe(true);
    expect((await again.post(`/api/runs/${r.id}/discard`)).body).toEqual({ ok: true });
    expect([fs.existsSync(dir), runsFile(b)]).toEqual([false, []]);
  });
  it('일부만 무시되면 변경과 같이 남은 파일도 알린다. 라이브러리뿐이면 폴더를 지운다', async () => {
    const some = await ignoring([write('a.txt', '워커\n'), write('dist/x', 'x')]);
    expect(some.r.changes).toMatchObject({ merge: 'pending', files: [{ path: 'a.txt' }], leftover: 1, left: { dir: some.dir, files: ['dist/x'] } });
    const libs = await ignoring([write('__pycache__/a.pyc', 'x'), write('node_modules/m/i.js', 'x')]);
    expect([libs.r.changes, fs.existsSync(libs.dir)]).toEqual([null, false]);
    const both = await ignoring([write('a.txt', '워커\n'), write('__pycache__/a.pyc', 'x'), write('node_modules/m/i.js', 'x')]);
    expect([both.r.changes!.leftover, both.r.changes!.left, fs.existsSync(both.dir)]).toEqual([0, undefined, false]);
  });
  it('옛 기록(leftover 만 있고 left 없음)은 켤 때 다시 센다. 폴더가 없어도 안 깨진다', async () => {
    for (const [file, gone] of [['dist/x', false], ['node_modules/x', false], ['dist/x', true]] as const) {
      const { b, s, r, dir } = await ignoring([write('a.txt', '워커\n'), write('dist/x', 'x')]);
      await s.close();
      const f = path.join(b.cfgDir, 'runs.json'), data = JSON.parse(fs.readFileSync(f, 'utf8'));
      delete data.runs[0].run.changes.left;
      fs.writeFileSync(f, JSON.stringify(data));
      if (file !== 'dist/x') { fs.rmSync(path.join(dir, 'dist'), { recursive: true }); fs.mkdirSync(path.join(dir, 'node_modules')); fs.writeFileSync(path.join(dir, file), 'x'); }
      if (gone) fs.rmSync(dir, { recursive: true });
      const again = await serve(b);
      await again.orchestra.recover();
      const { changes } = again.orchestra.get(r.id)!;
      expect([changes!.merge, changes!.leftover, changes!.left?.files, fs.existsSync(dir)], `${file} ${gone}`).toEqual(gone ? ['pending', 1, undefined, false] : file === 'dist/x' ? ['pending', 1, ['dist/x'], true] : ['pending', 0, undefined, false]);
    }
  });
  it('폴더 열기: 남은 파일이 있을 때만 그 복사본 폴더를 연다', async () => {
    const opened: string[][] = [];
    const b = makeBox();
    fs.writeFileSync(path.join(b.dir, '.gitignore'), 'dist/\n');
    const s = await serve(b, {}, { launcher: async (c, kind) => { opened.push([kind, ...c.args]); return { ok: true }; } });
    await s.hire();
    const l = await s.lead(), r = await s.over((await s.give(l.id, [write('dist/x', 'x')])).id), none = await s.over((await s.give(l.id, [write('a.txt', '1')])).id);
    expect(await s.post(`/api/runs/${r.id}/open`)).toEqual({ status: 200, body: { run: s.orchestra.get(r.id) } });
    expect(opened).toEqual([['folder', copyDirOf(b, r.id)]]);
    expect((await s.post(`/api/runs/${none.id}/open`)).status).toBe(409);
    expect((await s.post('/api/runs/r-00000000/open')).status).toBe(404);
    fs.rmSync(copyDirOf(b, r.id), { recursive: true });
    expect((await s.post(`/api/runs/${r.id}/open`)).status).toBe(409);
    expect(opened).toHaveLength(1);
  });
});

describe('옮기지 못했을 때', () => {
  it('잠긴 파일은 blocked 이고 충돌이 아니다. 지휘자도 그렇게 듣고, 풀린 뒤 다시 누르면 지워진다', async () => {
    let locked = true;
    const { b, s, l, id, get, merge } = await mergeable((step, f) => { if (locked && step === 'aside' && f === 'a.txt') throw busy(); });
    const why = '다른 프로그램이 쓰고 있거나 권한이 없다', m = s.orchestra.merge(l.id, id, never());
    const ask = await until(() => get().ask);
    const r = await s.post(`/api/runs/${id}/reply`, { requestId: ask.requestId, action: 'allow' });
    expect([r.status, r.body.run.changes]).toEqual([200, expect.objectContaining({ merge: 'pending', conflicts: [], blocked: { files: ['a.txt'], why }, stuck: null })]);
    expect(await m).toEqual({ state: 'blocked', files: ['a.txt'], why });
    expect(read(b, 'a.txt')).toBe('하나 고침\n');
    // 이번에는 내용이 다르다: blocked 는 지워진다
    locked = false;
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '사용자\n');
    expect((await merge()).body.run.changes).toMatchObject({ blocked: null, conflicts: ['a.txt'] });
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '하나 고침\n');
    expect((await merge()).body.run.changes).toMatchObject({ merge: 'merged', blocked: null, conflicts: [] });
    locked = true;
    const undo = await s.post(`/api/runs/${id}/undo`);
    expect([undo.status, undo.body.run.changes]).toEqual([200, expect.objectContaining({ merge: 'merged', undoable: true, conflicts: [], blocked: { files: ['a.txt'], why } })]);
    locked = false;
    expect((await s.post(`/api/runs/${id}/undo`)).body.run.changes).toMatchObject({ merge: 'undone', blocked: null, conflicts: [] });
  });

  it('돌려놓지 못한 파일은 stuck 으로 남고, force 없이는 못 지우고, 다시 켜서 풀리면 지워진다', async () => {
    let b!: Box, on = true;
    const x = await mergeable((step, f) => { if (on && step === 'place' && f === '새.txt') { fs.writeFileSync(path.join(b.dir, 'a.txt'), '방금 저장\n'); throw busy(); } });
    b = x.b;
    const { changes } = (await x.merge()).body.run as RunInfo;
    expect(changes).toMatchObject({ merge: 'pending', conflicts: [], stuck: { files: ['a.txt'], dir: expect.stringContaining(path.join('runs', x.id, 'before')) } });
    expect(fs.readFileSync(path.join(changes!.stuck!.dir, 'a.txt'), 'utf8')).toBe('하나 고침\n');
    on = false;
    // 켤 때 사용자가 고친 파일은 두고, 그 일에 적는다(두 번 켜도 남는다)
    let s = await x.reboot();
    for (let i = 0; i < 2; i++) {
      expect(s.orchestra.get(x.id)!.changes).toMatchObject({ merge: 'pending', stuck: { files: ['a.txt'] } });
      expect(read(b, 'a.txt')).toBe('방금 저장\n');
      await s.close();
      s = await serve(b);
      await s.orchestra.recover();
    }
    expect(await s.post(`/api/runs/${x.id}/discard`)).toMatchObject({ status: 409, body: { reason: 'unmerged' } });
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '하나 고침\n');
    await s.close();
    s = await serve(b);
    await s.orchestra.recover();
    expect(s.orchestra.get(x.id)!.changes).toMatchObject({ merge: 'pending', stuck: null, blocked: null });
  });

  it('합치는 도중에 폴더가 사라지면(USB) 그대로라고 하지 않고 원래 내용이 있는 곳을 말한다. 다시 꽂고 누르면 돌려놓고 합친다', async () => {
    let b!: Box, on = true, pulled: unknown = '안 뺐다';
    const x = await mergeable(async (step, f) => {
      if (!on || step !== 'place' || f !== '새.txt') return;
      pulled = await fs.promises.rename(b.dir, path.join(b.root, '뺀 USB')).then(() => null, (e) => e);
    });
    b = x.b;
    await x.s.chats.close(x.l.id);   // Windows 는 그 폴더에서 도는 프로세스가 있으면 이름을 못 바꾼다(진짜로 뽑히면 상관없다)
    const got = (await x.merge()).body.run as RunInfo;
    expect(pulled).toBeNull();
    expect(got.changes).toMatchObject({ merge: 'pending', unsure: { why: expect.stringContaining('폴더가 안 보여서') } });
    expect(fs.readFileSync(path.join(got.changes!.unsure!.dir, 'a.txt'), 'utf8')).toBe('하나 고침\n');
    expect(finishedRun(got)).toMatchObject({ project_state: { known: false, originals: got.changes!.unsure!.dir }, next: expect.stringContaining('Do not say that the project is unchanged') });
    // 아직 없을 때 또 눌러도 같은 말을 한다. 그냥은 못 지운다
    expect((await x.merge()).body.run.changes).toMatchObject({ merge: 'pending', unsure: { dir: got.changes!.unsure!.dir } });
    expect(await x.s.post(`/api/runs/${x.id}/discard`)).toMatchObject({ status: 409, body: { reason: 'unmerged' } });
    on = false;
    fs.renameSync(path.join(b.root, '뺀 USB'), b.dir);
    expect((await x.merge()).body.run.changes).toMatchObject({ merge: 'merged', unsure: null, stuck: null });
    expect((await x.s.post(`/api/runs/${x.id}/undo`)).body.run.changes).toMatchObject({ merge: 'undone' });
    expect([read(b, 'a.txt'), has(b, '새.txt'), fs.readdirSync(b.dir).filter((f) => f.startsWith('.plenum'))]).toEqual(['하나 고침\n', false, []]);
  });

  it('맡긴 일의 이벤트는 맡긴 세션을 알려 준다', async () => {
    const x = await mergeable(), got: unknown[] = [];
    x.s.chats.subscribe(x.l.id, 0, (e) => { if (e.type === 'run') got.push([e.run.id, e.session]); })();
    expect(got).toEqual([[x.id, x.l.sid]]);
  });

  it('되돌리는 도중에 폴더가 사라졌다가 다시 켤 때 돌아오면, 되돌리기를 마치고 못 했다는 말도 지운다', async () => {
    let b!: Box, on = false, pulled: unknown = '안 뺐다';
    const x = await mergeable(async (step, f) => {
      if (on && step === 'place' && f === 'a.txt') pulled = await fs.promises.rename(b.dir, path.join(b.root, '뺀 USB')).then(() => null, (e) => e);
    });
    b = x.b;
    await x.s.chats.close(x.l.id);
    await x.merge();
    on = true;
    expect((await x.s.post(`/api/runs/${x.id}/undo`)).body.run.changes).toMatchObject({ merge: 'merged', blocked: expect.anything(), unsure: expect.anything() });
    expect(pulled).toBeNull();
    let s = await x.reboot();
    expect(s.orchestra.get(x.id)!.changes).toMatchObject({ merge: 'merged', unsure: expect.anything() });
    await s.close();
    fs.renameSync(path.join(b.root, '뺀 USB'), b.dir);
    s = await serve(b);
    await s.orchestra.recover();
    expect(s.orchestra.get(x.id)!.changes).toMatchObject({ merge: 'undone', undoable: false, blocked: null, unsure: null, stuck: null, conflicts: [] });
    expect([read(b, 'a.txt'), has(b, '새.txt')]).toEqual(['하나 고침\n', false]);
  });

  it('합치다가 폴더가 사라졌으면 기다리던 지휘자도 못 합쳤고 어디까지 됐는지 모른다고 듣는다', async () => {
    const b = makeBox(), real = createCopies({ cfgDir: b.cfgDir, env: b.env });
    const s = await serve(b, { copies: { ...real, apply: async () => ({ ok: false, conflicts: [], message: '폴더가 없다' }), stuck: async () => undefined } });
    await s.hire();
    const l = await s.lead(), { id } = await s.over((await s.give(l.id, [write('a.txt', '워커\n')])).id);
    const m = s.orchestra.merge(l.id, id, never()), ask = await until(() => s.orchestra.get(id)!.ask);
    await s.post(`/api/runs/${id}/reply`, { requestId: ask.requestId, action: 'allow' });
    expect(await m).toEqual({ state: 'blocked', files: [], why: '폴더가 없다' });
    expect(s.orchestra.get(id)!.changes).toMatchObject({ merge: 'pending', unsure: { why: expect.stringContaining('폴더가 안 보여서') } });
  });

  it('돌려놓지 못한 파일을 사용자가 직접 되살렸으면 그냥 지워진다', async () => {
    let b!: Box, on = true;
    const x = await mergeable((step, f) => { if (on && step === 'place' && f === '새.txt') { fs.writeFileSync(path.join(b.dir, 'a.txt'), '방금 저장\n'); throw busy(); } });
    b = x.b;
    await x.merge();
    on = false;
    expect((await x.merge()).body.run.changes).toMatchObject({ conflicts: ['a.txt'], stuck: { files: ['a.txt'] } });
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '하나 고침\n');
    fs.writeFileSync(path.join(b.dir, '새.txt'), '내 것\n');
    expect((await x.merge()).body.run.changes).toMatchObject({ conflicts: ['새.txt'], stuck: null });
    await x.s.post(`/api/runs/${x.id}/by-hand`);
    expect(await x.s.post(`/api/runs/${x.id}/discard`)).toEqual({ status: 200, body: { ok: true } });
  });

  it('합치다 만 채로는 "다 맞췄다"로 끝내지 못한다. 다시 합쳐서 돌려놓은 뒤에는 된다', async () => {
    let b!: Box, on = true;
    const x = await mergeable((step, f) => { if (on && step === 'place' && f === '새.txt') { fs.writeFileSync(path.join(b.dir, 'a.txt'), '방금 저장\n'); fs.writeFileSync(path.join(b.dir, '새.txt'), '내 것\n'); } });
    b = x.b;
    const first = (await x.merge()).body.run as RunInfo;
    expect(first.changes).toMatchObject({ merge: 'pending', conflicts: [], stuck: { files: expect.arrayContaining(['a.txt']) } });
    expect(await x.s.post(`/api/runs/${x.id}/by-hand`)).toMatchObject({ status: 409 });
    on = false;
    const again = (await x.merge()).body.run as RunInfo;
    expect(again.changes!.conflicts.slice().sort()).toEqual(['a.txt', '새.txt'].sort());
    expect((await x.s.post(`/api/runs/${x.id}/by-hand`)).body.run.changes).toMatchObject({ merge: 'by-hand', conflicts: [] });
    expect([read(b, 'a.txt'), read(b, '새.txt')]).toEqual(['방금 저장\n', '내 것\n']);
    expect((await x.reboot()).orchestra.get(x.id)!.changes!.merge).toBe('by-hand');
  });

  it('합친 일이 stuck 이면 오래돼도 정리하지 않고, 지우기는 force 로만 된다', async () => {
    const x = await mergeable();
    await x.merge();
    const { commit } = runsFile(x.b)[0], file = path.join(x.b.cfgDir, 'runs', x.id, `merge-${commit.slice(0, 12)}.json`);
    // 되돌리다 멈췄고, 그 사이 사용자가 고쳤다
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), state: 'undoing' }));
    fs.writeFileSync(path.join(x.b.dir, 'a.txt'), '사용자\n');
    const s = await x.reboot((rec) => { rec.run.changes.merge = 'by-hand'; rec.run.endedAt -= (KEEP_DAYS + 1) * 86400000; });
    expect(s.orchestra.get(x.id)!.changes).toMatchObject({ merge: 'by-hand', stuck: { files: ['a.txt'] } });
    expect(await s.post(`/api/runs/${x.id}/discard`)).toEqual({ status: 409, body: { error: '원래대로 돌려놓지 못한 파일이 있다', reason: 'unmerged' } });
    expect((await s.post(`/api/runs/${x.id}/discard`, { force: true })).body).toEqual({ ok: true });
    expect([fs.existsSync(path.dirname(file)), read(x.b, 'a.txt')]).toEqual([false, '사용자\n']);
  });

  it('하다 만 되돌리기를 켤 때 마치면 undone 이다', async () => {
    const x = await mergeable();
    await x.merge();
    const { commit } = runsFile(x.b)[0], file = path.join(x.b.cfgDir, 'runs', x.id, `merge-${commit.slice(0, 12)}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), state: 'undoing' }));
    const s = await x.reboot();                              // op 가 지워진 채여도
    expect(s.orchestra.get(x.id)!.changes).toMatchObject({ merge: 'undone', undoable: false, stuck: null });
    expect([read(x.b, 'a.txt'), has(x.b, '새.txt')]).toEqual(['하나 고침\n', false]);
  });
});

describe('끄고 다시 켜기', () => {
  it('끄면 프로세스가 안 남고, 다시 켜면 server-closed 이며 변경이 그대로다. 두 번 켜도 같다', async () => {
    const b = makeBox();
    let s = await serve(b);
    await s.hire();
    const l = await s.lead(), r = await s.give(l.id, [{ say: '하는 중' }, write('반.txt', '반\n'), { hang: true }]);
    await until(() => fs.existsSync(path.join(copyDirOf(b, r.id), '반.txt')));
    const waiting = s.orchestra.wait(l.id, never());
    await s.close();
    expect((await waiting).finished).toEqual([]);
    await until(() => !kids(b).length, '프로세스 0');
    expect(runsFile(b)[0].run.state).toBe('running');
    let before: RunInfo[] = [];
    for (const n of [1, 2]) {
      s = await serve(b);
      await s.orchestra.recover();
      const runs = (await s.get(`/api/projects/p1/runs?session=${l.sid}`)).body.runs;
      expect(runs, `${n}번째`).toMatchObject([{ id: r.id, state: 'stopped', reason: 'server-closed', message: '하는 중', chatId: null, changes: { merge: 'pending', files: [{ path: '반.txt', op: 'add' }] } }]);
      if (n === 2) expect(runs).toEqual(before);
      before = runs;
      if (n === 1) await s.close();
    }
    expect(fs.existsSync(copyDirOf(b, r.id))).toBe(false);
    // 이어하기로 연 지휘자: 보이고, 못 받은 결과를 기다리기로 한 번 받고, 보기·합치기는 된다
    const again = await s.lead({ resume: l.sid });
    await until(() => s.sent(again.id).length === 1, '옛 일');
    const missed = await s.orchestra.wait(again.id, never());
    expect(missed.finished).toMatchObject([{ id: r.id, reason: 'server-closed', message: '하는 중', changes: { files: [{ path: '반.txt' }] } }]);
    missed.delivered();
    expect((await s.orchestra.wait(again.id, never())).finished).toEqual([]);
    expect(await s.orchestra.review(again.id, r.id)).toContain('+반');
    const m = s.orchestra.merge(again.id, r.id, never());
    const ask = await until(() => s.orchestra.get(r.id)!.ask);
    await s.orchestra.reply(r.id, ask.requestId, 'allow');
    expect(await m).toEqual({ state: 'merged' });
    expect(read(b, '반.txt')).toBe('반\n');
  });

  it('진짜 서버를 강제로 죽여도 같은 길이다. 켤 때 남은 프로세스를 정리한다', async () => {
    const b = makeBox();
    const env = { ...Object.fromEntries(Object.entries(b.env).filter((e): e is [string, string] => e[1] !== undefined)), PLENUM_CONFIG_DIR: b.cfgDir, PLENUM_PORT: '0' };
    const boot = async () => {
      const s = await spawnServer(env);
      onCleanup(async () => { if (s.child.exitCode === null && s.child.signalCode === null) await s.stop(); });
      const call = async (method: string, url: string, body?: unknown) => (await fetch(s.base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Plenum': '1', ...s.auth }, ...(body ? { body: JSON.stringify(body) } : {}) })).json() as any;
      return { ...s, call };
    };
    let s = await boot();
    expect((await s.call('POST', '/api/workers', W)).workers).toHaveLength(1);
    const chat = (await s.call('POST', '/api/projects/p1/chats', { provider: 'codex', text: '안녕' })).chat.chatId;
    const opened = await until(() => b.acp.stdin().find((m) => m.method === 'session/new'));
    await until(async () => (await s.call('GET', '/api/projects/p1/chats'))[0]?.state === 'idle');
    const { url, headers } = opened.params.mcpServers[0];
    const tool = async (name: string, args: unknown) => (await fetch(url, { method: 'POST', headers: { [headers[0].name]: headers[0].value }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json() as any;
    const run = JSON.parse((await tool('start_worker', { worker: 'codex', title: '시험', task: steps('해', [write('반.txt', '반\n'), { hang: true }]) })).result.content[0].text).run;
    await until(() => fs.existsSync(path.join(copyDirOf(b, run), '반.txt')));
    expect(chat).toBeTruthy();
    const sid = (await s.call('GET', '/api/projects/p1/chats'))[0].sessionId;
    const pid = runsFile(b)[0].owner.pid;                    // tsx 가 띄운 진짜 서버
    process.kill(pid, 'SIGKILL');
    await until(() => !isAlive(pid));
    expect(JSON.stringify([s.output(), runsFile(b)])).not.toContain(headers[0].value);
    s = await boot();
    expect((await s.call('GET', `/api/projects/p1/runs?session=${sid}`)).runs).toMatchObject([{ id: run, state: 'stopped', reason: 'server-closed', changes: { files: [{ path: '반.txt' }] } }]);
    await until(() => !kids(b).length, '프로세스 0');
    expect(has(b, '반.txt')).toBe(false);
  }, 60000);

  it('이미 전한 결과는 다시 켜도 다시 주지 않고, 끝났는데 못 전한 것만 준다. 읽기만인 일의 말도 다시 읽는다', async () => {
    const b = makeBox();
    let s = await serve(b);
    await s.hire({ permission: 'read' });
    const l = await s.lead(), a = await s.over((await s.give(l.id, [{ say: '들은 말' }])).id);
    (await s.orchestra.wait(l.id, never())).delivered();
    const c = await s.over((await s.give(l.id, [{ say: '못 들은 말' }])).id);
    await s.close();
    s = await serve(b);
    await s.orchestra.recover();
    const again = await s.lead({ resume: l.sid });
    await until(() => s.sent(again.id).length === 2, '옛 일');
    const w = await s.orchestra.wait(again.id, never());
    expect(w.finished.map((r) => [r.id, r.message])).toEqual([[c.id, '못 들은 말']]);
    w.delivered();
    expect(await s.orchestra.review(again.id, a.id)).toMatch(/changed no files[\s\S]*들은 말/);
    // 앱은 켜 둔 채 대화만 닫았다 이어도 같다
    await s.chats.close(again.id);
    const third = await s.lead({ resume: l.sid });
    await until(() => s.sent(third.id).length === 2, '옛 일');
    expect((await s.orchestra.wait(third.id, never())).finished).toEqual([]);
  });

  it('다른 살아 있는 서버의 일은 건드리지 않는다', async () => {
    const b = makeBox();
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    onCleanup(async () => { other.kill('SIGKILL'); });
    let s = await serve(b);
    await s.hire();
    const l = await s.lead(), r = await s.give(l.id, [write('반.txt', '반'), { hang: true }]);
    await until(() => fs.existsSync(path.join(copyDirOf(b, r.id), '반.txt')));
    await s.close();
    const file = path.join(b.cfgDir, 'runs.json'), data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.runs[0].owner = { pid: other.pid, start: null };
    fs.writeFileSync(file, JSON.stringify(data));
    s = await serve(b);
    await s.orchestra.recover();
    expect(s.orchestra.get(r.id)).toBeNull();
    // 내 일을 적어도 남의 것은 그대로
    const mine = await s.over((await s.give((await s.lead()).id, [])).id);
    expect(runsFile(b).map((x) => [x.run.id, x.run.state])).toEqual([[r.id, 'running'], [mine.id, 'done']]);
    expect(fs.existsSync(copyDirOf(b, r.id))).toBe(true);
  });

  it('합치는 도중에 죽었으면 합치기 전으로 돌리고 알린다', async () => {
    const b = makeBox();
    let s = await serve(b);
    await s.hire();
    const l = await s.lead(), r = await s.over((await s.give(l.id, [write('a.txt', '워커\n')])).id);
    await s.close();
    const file = path.join(b.cfgDir, 'runs.json'), data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.runs[0].op = 'merge';
    fs.writeFileSync(file, JSON.stringify(data));
    s = await serve(b);
    await s.orchestra.recover();
    expect(s.orchestra.get(r.id)).toMatchObject({ changes: { merge: 'pending' }, notes: [expect.stringContaining('합치기 전으로 돌려놓았다')] });
    expect(runsFile(b)[0].op).toBeNull();
  });

  // 반쯤 합치다 죽은 것: a.txt 만 워커의 것이다
  async function crashed() {
    const x = await mergeable();
    await x.merge();
    const { commit } = runsFile(x.b)[0], file = path.join(x.b.cfgDir, 'runs', x.id, `merge-${commit.slice(0, 12)}.json`);
    const crash = (rec: any) => {
      if (rec.run.id !== x.id) return;
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), state: 'applying' }));
      fs.rmSync(path.join(x.b.dir, '새.txt'), { force: true });
      rec.op = 'merge';
      Object.assign(rec.run.changes, { merge: 'pending', undoable: false });
    };
    return { ...x, crash, state: () => JSON.parse(fs.readFileSync(file, 'utf8')).state };
  }
  it('다른 서버가 합치는 중이면 op 를 남기고 돌려놓았다고 하지 않는다. 그동안 눌러도 먼저 돌려놓는다. 다음에 켤 때 한다', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    onCleanup(async () => { other.kill('SIGKILL'); });
    for (const press of [false, true]) {
      const x = await crashed();
      let s = await x.reboot((rec) => x.crash(rec));
      expect(s.orchestra.get(x.id)!.notes).toEqual(['합치는 도중에 Plenum 이 꺼져서 합치기 전으로 돌려놓았다']);
      await s.close();
      // 같은 일을 다시 망가뜨리고, 이번에는 살아 있는 다른 서버의 합치는 일을 더한다
      const file = path.join(x.b.cfgDir, 'runs.json'), data = JSON.parse(fs.readFileSync(file, 'utf8'));
      x.crash(data.runs[0]);
      fs.writeFileSync(path.join(x.b.dir, 'a.txt'), '워커\n');
      data.runs[0].run.notes = [];
      data.runs.push({ ...structuredClone(data.runs[0]), run: { ...data.runs[0].run, id: 'r-0000000f' }, owner: { pid: other.pid, start: null } });
      fs.writeFileSync(file, JSON.stringify(data));
      s = await serve(x.b);
      await s.orchestra.recover();
      expect([x.state(), read(x.b, 'a.txt'), s.orchestra.get(x.id)!.notes, runsFile(x.b).find((v) => v.run.id === x.id).op]).toEqual(['applying', '워커\n', [], 'merge']);
      expect(s.orchestra.get(x.id)!.changes!.unsure).toMatchObject({ why: expect.stringContaining('다른 Plenum') });
      if (press) {
        const { ask } = await s.orchestra.askMerge(x.id);
        expect((await s.post(`/api/runs/${x.id}/reply`, { requestId: ask!.requestId, action: 'allow' })).body.run.changes).toMatchObject({ merge: 'merged', stuck: null, unsure: null });
        expect((await s.post(`/api/runs/${x.id}/undo`)).body.run.changes).toMatchObject({ merge: 'undone' });
      } else {
        await s.close();
        fs.writeFileSync(file, JSON.stringify({ version: 1, runs: runsFile(x.b).filter((v) => v.run.id === x.id) }));
        s = await serve(x.b);
        await s.orchestra.recover();
        expect([x.state(), s.orchestra.get(x.id)!.notes, runsFile(x.b)[0].op]).toEqual(['undone', ['합치는 도중에 Plenum 이 꺼져서 합치기 전으로 돌려놓았다'], null]);
      }
      expect([read(x.b, 'a.txt'), has(x.b, '새.txt')]).toEqual(['하나 고침\n', false]);
    }
  });
  it('프로젝트 폴더가 없으면 그대로 두고 모른다고 한다. 다시 보이면 돌려놓고 그 말을 지운다', async () => {
    const x = await crashed(), away = path.join(x.b.root, '뺀 USB');
    let s = await x.reboot((rec) => { x.crash(rec); fs.renameSync(x.b.dir, away); });
    for (let i = 0; i < 2; i++) {
      expect(s.orchestra.get(x.id)).toMatchObject({ changes: { merge: 'pending', unsure: { why: expect.stringContaining('폴더가 안 보여서'), dir: expect.stringContaining(path.join('runs', x.id, 'before')) } }, notes: [] });
      expect([x.state(), runsFile(x.b)[0].op]).toEqual(['applying', 'merge']);
      expect(await s.post(`/api/runs/${x.id}/discard`)).toMatchObject({ status: 409, body: { reason: 'unmerged' } });
      await s.close();
      s = await serve(x.b);
      await s.orchestra.recover();
    }
    await s.close();
    fs.renameSync(away, x.b.dir);
    s = await serve(x.b);
    await s.orchestra.recover();
    expect(s.orchestra.get(x.id)).toMatchObject({ changes: { merge: 'pending', stuck: null, unsure: null }, notes: ['합치는 도중에 Plenum 이 꺼져서 합치기 전으로 돌려놓았다'] });
    expect([x.state(), runsFile(x.b)[0].op, read(x.b, 'a.txt')]).toEqual(['undone', null, '하나 고침\n']);
  });

  it('오래된 것은 합친 것만 정리한다', async () => {
    const b = makeBox();
    let s = await serve(b);
    await s.hire();
    const l = await s.lead(), a = await s.over((await s.give(l.id, [write('1.txt', '1')])).id), c = await s.over((await s.give(l.id, [write('2.txt', '2')])).id);
    await s.orchestra.askMerge(a.id);
    await s.orchestra.reply(a.id, s.orchestra.get(a.id)!.ask!.requestId, 'allow');
    await s.close();
    const file = path.join(b.cfgDir, 'runs.json'), data = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const x of data.runs) { x.run.endedAt -= (KEEP_DAYS + 1) * 86400000; }
    fs.writeFileSync(file, JSON.stringify(data));
    s = await serve(b);
    await s.orchestra.recover();
    expect(runsFile(b).map((x) => x.run.id)).toEqual([c.id]);
    expect(s.orchestra.get(a.id)).toBeNull();
    expect(read(b, '1.txt')).toBe('1');
  });

  it('깨진 runs.json 은 옆에 남기고 그냥 켜진다', async () => {
    const b = makeBox(), s = await serve(b);
    fs.writeFileSync(path.join(b.cfgDir, 'runs.json'), '[');
    await s.orchestra.recover();
    expect(fs.readFileSync(path.join(b.cfgDir, 'runs.json.broken'), 'utf8')).toBe('[');
    expect(await ownerStartTime()).not.toBe(0);
  });
});

describe('연결 시험', () => {
  it('Windows 는 로그인 단추가 있는 곳을 알려 준다', async () => {
    const b = makeBox(), s = await serve(b, { platform: 'win32' });
    b.env.FAKE_ACP_LOGIN = 'needed';
    expect((await s.post('/api/workers/test', { provider: 'codex', model: null, effort: null })).body.message).toBe('Codex 에 로그인이 안 되어 있다. 설정 › AI 연결에서 로그인을 하고 다시 시험한다');
  });
  const T = { provider: 'codex', model: null, effort: null };
  it('답이 오면 통과. 읽기만으로 빈 폴더에서 돌고 목록에 안 남는다', async () => {
    const b = makeBox(), s = await serve(b);
    expect((await s.post('/api/workers/test', T)).body).toEqual({ ok: true, message: '', seconds: expect.any(Number) });
    expect(b.acp.stdin().find((m) => m.method === 'session/set_mode').params.modeId).toBe('read-only');
    const { cwd } = b.acp.argsCalls()[0];
    await until(() => !fs.existsSync(cwd) && !kids(b).length, '정리');
    expect([runsFile(b), (await s.get('/api/projects/p1/chats')).body]).toEqual([[], []]);
  });
  it('안 되면 쉬운 말로 이유를 준다', async () => {
    const b = makeBox(), s = await serve(b, { testMs: 700 });
    const why = async (env: Record<string, string>, w: object = T) => { Object.assign(b.env, env); const r = await s.post('/api/workers/test', w); for (const k of Object.keys(env)) delete b.env[k]; return [r.status, r.body.ok, r.body.message ?? r.body.error]; };
    expect(await why({ FAKE_ACP_LOGIN: 'needed' })).toEqual([200, false, expect.stringMatching(process.platform === 'win32' ? /Codex 에 로그인이 안 되어 있다\. 설정 › AI 연결에서 로그인을 하고/ : /Codex 에 로그인이 안 되어 있다.*codex login/)]);
    expect(await why({ FAKE_ACP_STUCK: 'session/new' })).toEqual([200, false, expect.stringMatching(/초 안에 답하지 않았다/)]);
    expect(await why({ FAKE_ACP_EXIT: 'session/new' })).toEqual([200, false, expect.stringMatching(/Codex/)]);
    expect(await why({}, { ...T, model: '없는 모델' })).toEqual([200, false, expect.any(String)]);
    expect(await why({}, { ...T, model: 'fake-9' })).toEqual([200, false, expect.stringContaining('fake-9')]);
    expect(await why({}, { ...T, provider: 'nope' })).toEqual([400, undefined, expect.stringContaining('모르는 AI')]);
  });
  it('화면에서 취소하면 프로세스를 끝낸다', async () => {
    const b = makeBox({ FAKE_ACP_STUCK: 'session/prompt' }), s = await serve(b), stop = new AbortController();
    const r = fetch(`${s.base}/api/workers/test`, { method: 'POST', headers: { 'X-Plenum': '1' }, body: JSON.stringify(T), signal: stop.signal }).catch(() => null);
    await until(() => b.acp.stdin().some((m) => m.method === 'session/prompt'));
    stop.abort();
    await r;
    await until(() => !kids(b).length, '프로세스 0');
  });
});

describe('글', () => {
  it('지금 하는 일 한 줄', () => {
    expect(activityOf('execute', { command: 'npm  test\n' })).toBe('npm test');
    expect(activityOf('edit', { file_path: 'C:\\일\\자막.ts' })).toBe('자막.ts 고치는 중');
    expect(activityOf('Read', { file_path: '/a/b.ts' })).toBe('b.ts 보는 중');
    expect(activityOf('edit', { paths: ['/a/b.ts', '/c'] })).toBe('b.ts 외 1개 고치는 중');
    expect(activityOf('Grep', { pattern: 'x' })).toBe('"x" 찾는 중');
    expect(activityOf('other', null)).toBe('other');
  });
  it('규칙은 권한마다 다르고 맡긴 글은 그대로다', () => {
    const t = (p: 'read' | 'copy' | 'here') => taskText(p, '/원래/폴더', ['node_modules 없음'], ' 할 일\n@[x] ', 'codex', 'linux');
    for (const p of ['read', 'copy', 'here'] as const) expect(t(p).endsWith('[Task]\n 할 일\n@[x] ')).toBe(true);
    expect(t('copy')).toMatch(/\/원래\/폴더[\s\S]*git history[\s\S]*node_modules 없음/);
    expect(t('read')).toContain('Do not ask for permission to write');
    expect(t('here')).not.toContain('copy');
  });
  it('PowerShell 의 깨진 글자 안내는 Windows 의 ACP 워커 가운데 읽기만이거나 임시 폴더에 못 쓰는 것에만', () => {
    const has = (p: 'read' | 'copy' | 'here', provider: string, platform: NodeJS.Platform, tempOff = false) => taskText(p, 'C:\\일', [], '할 일', provider, platform, tempOff).includes('cmd /c type');
    expect(has('read', 'codex', 'win32')).toBe(true);
    expect([has('read', 'codex', 'linux'), has('copy', 'codex', 'win32'), has('here', 'codex', 'win32'), has('read', 'claude', 'win32')]).toEqual([false, false, false, false]);
    expect([has('copy', 'codex', 'win32', true), has('here', 'codex', 'win32', true), has('copy', 'codex', 'linux', true), has('copy', 'claude', 'win32', true)]).toEqual([true, true, false, false]);
  });
  it('프로젝트가 임시 폴더 아래면 복사본 워커도 그 안내를 받는다', async () => {
    const b = makeBox(), s = await serve(b, { platform: 'win32' });   // 테스트의 프로젝트는 임시 폴더 아래다
    await s.hire();
    const l = await s.lead(), r = await s.give(l.id, []);
    await s.over(r.id);
    const sent = b.acp.stdin().filter((m) => m.method === 'session/prompt').map((m) => m.params.prompt.map((x: { text?: string }) => x.text ?? '').join(''));
    expect(sent.filter((t) => t.includes('separate copy')).map((t) => t.includes('cmd /c type'))).toEqual([true]);
  });
});
