// 도구 서버 POST /mcp (server/mcp.ts). 진짜 서버에 HTTP 로 보낸다. 바탕은 orchbox.ts.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RunChanges, RunInfo } from '../server/chatTypes.ts';
import { finishedRun, mergeText, REVIEW_MAX, shorten, TOOLS } from '../server/mcp.ts';
import type { MergeResult } from '../server/orchestraTypes.ts';
import { MCP_TOOLS } from '../server/chat.ts';
import { createCopies } from '../server/copies.ts';
import { steps } from './fakeacp.ts';
import { makeBox, mcpCall, runsFile, serve, until, write, type Box, type Srv } from './orchbox.ts';

const rpc = (method: string, params?: unknown, id: unknown = 1) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
const cancel = (requestId: unknown) => ({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } });
type Lead = Awaited<ReturnType<Srv['lead']>>;
const call = (l: Lead, name: string, args: unknown = {}, id: unknown = 1) => mcpCall(l.url, l.key, rpc('tools/call', { name, arguments: args }, id));
const tool = async (l: Lead, name: string, args: unknown = {}, id: unknown = 1) => {
  const r = await call(l, name, args, id), text: string = r.body.result.content[0].text;
  let value: any = text;
  try { value = JSON.parse(text); } catch { /* 글 */ }
  return { value, isError: r.body.result.isError === true };
};
async function box(o: Parameters<typeof serve>[1] = {}, b: Box = makeBox()) {
  const s = await serve(b, o);
  await s.hire();
  return { b, s, l: await s.lead() };
}
const task = (list: Record<string, unknown>[], title = '시험') => ({ worker: 'codex', title, task: steps('해', list) });

it('merge_run 의 답은 일부만 바뀌었을 수 있으면 그대로라고도, 합쳤다고도 하지 않는다', () => {
  const changes = (o: Partial<RunChanges>) => ({ files: [], merge: 'pending', undoable: false, conflicts: [], leftover: 0, ...o }) as RunChanges;
  const answers: MergeResult[] = [{ state: 'merged' }, { state: 'denied' }, { state: 'nothing' }, { state: 'blocked', files: ['a'], why: '없다' }, { state: 'conflict', files: ['a'] }];
  const claims = /The project is unchanged|changes are in the project now|has no changes to merge|Nothing was merged/;
  for (const a of answers) {
    expect(JSON.stringify(mergeText(a, changes({}))), a.state).toMatch(claims);
    const lost = mergeText(a, changes({ unsure: { why: '폴더가 안 보인다', dir: '/설정/before' } }));
    expect([JSON.stringify(lost).match(claims), lost.project_state], a.state).toEqual([null, expect.objectContaining({ known: false, originals: '/설정/before' })]);
    const half = mergeText(a, changes({ stuck: { files: ['b'], dir: '/설정/before' } }));
    expect(half.not_restored, a.state).toMatchObject({ files: ['b'], originals: '/설정/before' });
    if (a.state !== 'conflict') expect(JSON.stringify(half)).not.toMatch(claims);
  }
  expect(mergeText({ state: 'denied' }, changes({ unsure: { why: '폴더가 안 보인다', dir: '/설정/before' } })).next).toMatch(/^The user refused/);
  expect(mergeText({ state: 'waiting_for_user' }, changes({ unsure: { why: '폴더가 안 보인다', dir: '/설정/before' } })).state).toBe('waiting_for_user');
});

describe('문지기', () => {
  it('비밀 값이 없거나 틀리면 403, Origin·Host 는 403, GET 은 405', async () => {
    const { l } = await box(), list = rpc('tools/list');
    expect((await mcpCall(l.url, l.key, list)).status).toBe(200);
    for (const key of [null, '', 'x', l.key.slice(1), `${l.key}0`, l.key.toUpperCase()]) expect((await mcpCall(l.url, key, list)).status, String(key)).toBe(key === l.key ? 200 : 403);
    for (const Origin of ['http://evil.example', new URL(l.url).origin, 'null']) expect((await mcpCall(l.url, l.key, list, { headers: { Origin } })).status).toBe(403);
    expect((await mcpCall(l.url, l.key, list, { headers: { Host: 'evil.example' } })).status).toBe(403);
    for (const method of ['GET', 'DELETE', 'PUT']) { const r = await mcpCall(l.url, l.key, undefined, { method }); expect([r.status, r.headers.allow]).toEqual([405, 'POST']); }
    const r = await mcpCall(l.url, 'x', list);
    expect(Object.keys(r.headers).filter((h) => h.startsWith('access-control'))).toEqual([]);
  });
  it('끝난 채팅의 값은 403 이고, 워커는 값을 받지도 못한다. 비밀 값은 응답·runs.json 에 없다', async () => {
    const { b, s, l } = await box();
    const r = await tool(l, 'start_worker', task([{ hang: true }]));
    await until(() => s.orchestra.get(r.value.run)!.state === 'running');
    expect(b.acp.stdin().filter((m) => m.method === 'session/new').map((m) => m.params.mcpServers.length)).toEqual([1, 0]);
    // 워커의 채팅에 값이 있었다고 쳐도 거절한다
    const worker = s.orchestra.get(r.value.run)!.chatId!, mcp = s.orchestra.leaderMcp(worker)!;
    expect((await mcpCall(l.url, mcp.key, rpc('ping'))).status).toBe(403);
    const seen = [await call(l, 'list_workers'), (await s.get('/api/projects/p1/chats')).body, (await s.get(`/api/projects/p1/runs?session=${l.sid}`)).body, s.sent(l.id), runsFile(b)];
    expect(JSON.stringify(seen)).not.toContain(l.key);
    expect(b.acp.argsCalls().every((c) => !JSON.stringify(c).includes(l.key))).toBe(true);
    await s.chats.close(l.id);
    expect((await mcpCall(l.url, l.key, rpc('ping'))).status).toBe(403);
  });
});

describe('규격', () => {
  it('initialize 는 받은 버전을 그대로 답하고 instructions 를 준다. 모르는 메서드는 -32601', async () => {
    const { l } = await box();
    const r = await mcpCall(l.url, l.key, rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {} }));
    expect(r.body).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'plenum' }, instructions: expect.stringMatching(/list_workers[\s\S]*different files/) } });
    expect((await mcpCall(l.url, l.key, rpc('server/discover', {}, 'a'))).body).toEqual({ jsonrpc: '2.0', id: 'a', error: { code: -32601, message: 'Method not found' } });
    expect((await mcpCall(l.url, l.key, rpc('ping', undefined, 0))).body).toEqual({ jsonrpc: '2.0', id: 0, result: {} });
    const note = await mcpCall(l.url, l.key, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect([note.status, note.text]).toEqual([202, '']);
  });
  it('도구 여섯: 이름이 허용 목록과 같고 annotations 세 칸이 다 있다', async () => {
    const { l } = await box(), { tools } = (await mcpCall(l.url, l.key, rpc('tools/list'))).body.result;
    expect(tools.map((t: any) => `mcp__plenum__${t.name}`).sort()).toEqual([...MCP_TOOLS].sort());
    for (const t of tools) expect(t.annotations, t.name).toEqual({ readOnlyHint: ['list_workers', 'wait_workers', 'review_run'].includes(t.name), destructiveHint: false, openWorldHint: false });
    expect(TOOLS.find((t) => t.name === 'start_worker')!.description).toMatch(/different files/);
  });
  it('깨진 본문·배치·이상한 요청은 분명한 오류로 답한다', async () => {
    const { l } = await box(), code = async (body: unknown) => { const r = await mcpCall(l.url, l.key, body); return [r.status, r.body?.error?.code]; };
    expect(await code('{')).toEqual([400, -32700]);
    expect(await code('')).toEqual([400, -32700]);
    expect(await code([rpc('ping')])).toEqual([400, -32600]);
    expect(await code('3')).toEqual([400, -32600]);
    expect(await code({ jsonrpc: '2.0', id: 1 })).toEqual([400, -32600]);
    expect(await code({ jsonrpc: '2.0', id: null, method: 'ping' })).toEqual([400, -32600]);
    expect(await code({ jsonrpc: '2.0', id: 1, result: {} })).toEqual([202, undefined]);
    expect(await code(rpc('tools/call', { name: 'rm' }))).toEqual([200, -32602]);
    expect(await code(rpc('tools/call'))).toEqual([200, -32602]);
    expect(await code({ ...rpc('ping'), x: 'a'.repeat(1024 * 1024) })).toEqual([413, -32600]);
    expect((await mcpCall(l.url, l.key, rpc('ping'))).status).toBe(200);
  });
});

describe('도구', () => {
  it('목록 → 맡기기 → 기다리기 → 보기 → 합치기', async () => {
    const { b, s, l } = await box();
    expect((await tool(l, 'list_workers')).value).toEqual({ workers: [{ name: 'Codex', ai: 'Codex', good_at: '코드 구현', may: expect.stringContaining('separate copy') }] });
    const { run } = (await tool(l, 'start_worker', task([write('새.txt', '새로\n'), { say: '했다' }], '새 파일'))).value;
    const w = (await tool(l, 'wait_workers')).value;
    expect(w).toEqual({ finished: [{ run, worker: 'Codex', title: '새 파일', state: 'done', seconds: expect.any(Number), message: '했다', files: ['add 새.txt'], next: expect.stringMatching(/review_run, then merge_run/) }], running: [], next: expect.any(String) });
    expect((await tool(l, 'wait_workers')).value.finished).toEqual([]);
    expect((await tool(l, 'review_run', { run })).value).toContain('+새로');
    const m = tool(l, 'merge_run', { run });
    const ask = await until(() => s.orchestra.get(run)!.ask);
    await s.orchestra.reply(run, ask.requestId, 'allow');
    expect((await m).value).toMatchObject({ state: 'merged' });
    expect(fs.readFileSync(path.join(b.dir, '새.txt'), 'utf8')).toBe('새로\n');
  });
  it('합치기에 안 들어가는 파일을 알린다: 끝난 결과, 합친 답, 합칠 것이 없는 답', async () => {
    const { b, s, l } = await box();
    fs.writeFileSync(path.join(b.dir, '.gitignore'), 'dist/\n');
    const give = async (list: Record<string, unknown>[]) => { const { run } = (await tool(l, 'start_worker', task(list))).value; return { run, done: (await tool(l, 'wait_workers')).value.finished[0], dir: path.join(b.cfgDir, 'copies', run) }; };
    const some = await give([write('새.txt', '새로'), ...Array.from({ length: 12 }, (_, i) => write(`dist/${i + 10}`, 'x'))]);
    const left = { count: 12, files: Array.from({ length: 10 }, (_, i) => `dist/${i + 10}`), folder: some.dir, why: expect.stringMatching(/Git ignores.*does not bring them/) };
    expect(some.done).toMatchObject({ files: ['add 새.txt'], left_out: left, next: expect.stringContaining('review_run') });
    const m = tool(l, 'merge_run', { run: ` ${some.run} ` }), ask = await until(() => s.orchestra.get(some.run)!.ask);
    await s.orchestra.reply(some.run, ask.requestId, 'allow');
    expect((await m).value).toMatchObject({ state: 'merged', left_out: left });
    const only = await give([write('dist/앱.js', 'x')]);
    expect(only.done).toMatchObject({ files: [], left_out: { count: 1, files: ['dist/앱.js'], folder: only.dir }, next: expect.stringMatching(/nothing that can be merged/) });
    expect((await tool(l, 'review_run', { run: only.run })).value).toContain(only.dir);
    expect((await tool(l, 'merge_run', { run: only.run })).value).toMatchObject({ state: 'nothing', left_out: { count: 1 } });
    expect((await give([write('b.txt', 'x')])).done).not.toHaveProperty('left_out');
  });
  it('옮기지 못하면 blocked, 돌려놓지도 못했으면 그 파일과 원래 내용이 있는 폴더를 말한다', async () => {
    let hit = (): void => {};
    const b = makeBox(), s = await serve(b, { copies: createCopies({ cfgDir: b.cfgDir, env: b.env, onStep: (step, f) => { if (step === 'place' && f === '새.txt') hit(); } }) });
    await s.hire();
    const l = await s.lead(), { run } = (await tool(l, 'start_worker', task([write('a.txt', '워커'), write('새.txt', '새로')]))).value;
    await tool(l, 'wait_workers');
    const merge = async () => { const m = tool(l, 'merge_run', { run }), ask = await until(() => s.orchestra.get(run)!.ask); await s.orchestra.reply(run, ask.requestId, 'allow'); return (await m).value; };
    const busy = () => { throw Object.assign(new Error('x'), { code: 'EBUSY' }); };
    hit = busy;
    const plain = await merge();
    expect(plain).toEqual({ state: 'blocked', files: ['새.txt'], reason: '다른 프로그램이 쓰고 있거나 권한이 없다', next: expect.stringMatching(/not a content conflict/) });
    hit = () => { fs.writeFileSync(path.join(b.dir, 'a.txt'), '방금 저장'); busy(); };
    expect(await merge()).toMatchObject({ state: 'blocked', files: ['새.txt', 'a.txt'], not_restored: { files: ['a.txt'], originals: s.orchestra.get(run)!.changes!.stuck!.dir }, next: expect.stringMatching(/could not be put back/) });
    expect(finishedRun(s.orchestra.get(run)!)).toMatchObject({ not_restored: { files: ['a.txt'] }, next: expect.not.stringContaining('unchanged') });
  });
  it('잘못된 부탁은 isError 와 다음에 할 일', async () => {
    const { s, l } = await box(), bad = async (name: string, args: unknown) => { const r = await tool(l, name, args); expect(r.isError, name).toBe(true); return r.value; };
    expect(await bad('start_worker', {})).toMatch(/`worker` must be/);
    expect(await bad('start_worker', { worker: '없음', title: 't', task: 't' })).toMatch(/"Codex"/);
    for (const name of ['review_run', 'merge_run', 'stop_worker']) expect(await bad(name, { run: 'r-ffffffff' })).toMatch(/run id that start_worker returned/);
    const other = await s.lead(), { run } = (await tool(other, 'start_worker', task([{ hang: true }]))).value;
    for (const name of ['review_run', 'merge_run', 'stop_worker']) expect(await bad(name, { run })).toMatch(/has no run/);
    expect(s.orchestra.get(run)!.reason).toBeNull();
    expect(await tool(other, 'review_run', { run })).toMatchObject({ isError: true, value: expect.stringMatching(/wait_workers/) });
    expect((await tool(other, 'stop_worker', { run })).value).toMatchObject({ state: 'stopped', reason: 'leader-stopped', files: [] });
    expect((await tool(other, 'wait_workers')).value.finished).toEqual([]);
  });
  it('충돌이면 지휘자가 할 일을 적어 준다. 거부와 기다림도', async () => {
    const { b, s, l } = await box({ waitMs: 1500 });
    const { run } = (await tool(l, 'start_worker', task([write('a.txt', '워커\n')]))).value;
    await s.over(run);
    expect((await tool(l, 'merge_run', { run })).value).toMatchObject({ state: 'waiting_for_user', next: expect.stringMatching(/call merge_run again/) });
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '또 고침\n');
    await s.orchestra.reply(run, s.orchestra.get(run)!.ask!.requestId, 'allow');
    expect((await tool(l, 'merge_run', { run })).value).toMatchObject({ state: 'conflict', files: ['a.txt'], next: expect.stringMatching(/review_run[\s\S]*yourself[\s\S]*tell the user/) });
    const m = tool(l, 'merge_run', { run }), ask = await until(() => s.orchestra.get(run)!.ask);
    await s.orchestra.reply(run, ask.requestId, 'deny');
    expect((await m).value).toMatchObject({ state: 'denied' });
  });
  it('안 맞은 파일을 직접 맞췄으면 resolved 로 끝낸다. 안 맞은 일이 아니면 오류', async () => {
    const { b, s, l } = await box();
    const { run } = (await tool(l, 'start_worker', task([write('a.txt', '워커\n')]))).value;
    expect((await tool(l, 'merge_run', { run, resolved: true })).isError, '도는 중').toBe(true);
    await s.over(run);
    expect(await tool(l, 'merge_run', { run, resolved: true })).toMatchObject({ isError: true, value: expect.stringMatching(/without `resolved`/) });
    expect(await tool(l, 'merge_run', { run, resolved: 'yes' })).toMatchObject({ isError: true, value: expect.stringMatching(/true or false/) });
    fs.writeFileSync(path.join(b.dir, 'a.txt'), '또 고침\n');
    const m = tool(l, 'merge_run', { run, resolved: false }), ask = await until(() => s.orchestra.get(run)!.ask);
    await s.orchestra.reply(run, ask.requestId, 'allow');
    expect((await m).value).toMatchObject({ state: 'conflict', next: expect.stringMatching(/`resolved`: true/) });
    const other = await s.lead();
    expect(await tool(other, 'merge_run', { run, resolved: true })).toMatchObject({ isError: true, value: expect.stringMatching(/has no run/) });
    for (const args of [{ run, resolved: true }, { run, resolved: true }, { run }]) expect(await tool(l, 'merge_run', args)).toMatchObject({ isError: false, value: { state: 'by_hand' } });
    expect(s.orchestra.get(run)).toMatchObject({ ask: null, changes: { merge: 'by-hand', conflicts: [] } });
    expect(fs.readFileSync(path.join(b.dir, 'a.txt'), 'utf8')).toBe('또 고침\n');
    expect((await tool(l, 'review_run', { run })).value).toContain('+워커');
    expect((await tool(l, 'wait_workers')).value.finished[0].next).toMatch(/by hand/);
    expect((await tool(l, 'wait_workers')).value).toMatchObject({ finished: [], next: expect.stringMatching(/review_run/) });
    const { tools } = (await mcpCall(l.url, l.key, rpc('tools/list'))).body.result, spec = tools.find((t: any) => t.name === 'merge_run').inputSchema;
    expect([spec.required, spec.properties.resolved.type]).toEqual([['run'], 'boolean']);
  });
  it('명령만 돌린 바로 쓰기 일은 고쳤다고 하지 않는다. 보기는 워커의 마지막 말도 준다', async () => {
    const b = makeBox(), s = await serve(b);
    await s.hire({ permission: 'here' });
    const l = await s.lead(), ran = { update: { sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'execute', title: 'npm test', status: 'completed', rawInput: { command: 'npm test' } } };
    const { run } = (await tool(l, 'start_worker', task([ran, { say: '시험이 통과했다' }]))).value;
    expect((await tool(l, 'wait_workers')).value.finished[0].next).toMatch(/does not know whether/);
    expect((await tool(l, 'review_run', { run })).value).toMatch(/does not know whether[\s\S]*시험이 통과했다/);
  });
  it('워커가 사용자의 답을 기다리면 waiting_for_user 로 알린다', async () => {
    const { l } = await box();
    await tool(l, 'start_worker', task([{ cmd: 'npm i' }]));
    expect((await tool(l, 'wait_workers')).value.running).toMatchObject([{ state: 'waiting_for_user', next: expect.stringMatching(/Tell the user/) }]);
  });
  it('긴 diff 는 나눠 준다: from 으로 이어 붙이면 전부다', async () => {
    const { s, l } = await box(), big = Array.from({ length: 9000 }, (_, i) => `줄 ${i} 😀`).join('\n');
    const { run } = (await tool(l, 'start_worker', task([write('큰.txt', big), write('작은.txt', '작다\n')]))).value;
    await s.over(run);
    const whole = await s.orchestra.review(l.id, run);
    expect(whole.length).toBeGreaterThan(REVIEW_MAX);
    let got = '', from = 0;
    for (let n = 0; ; n++) {
      const text: string = (await tool(l, 'review_run', { run, from })).value, m = /\n\[\.\.\. cut at character (\d+) of \d+\. Call review_run again with `from`: (\d+)[^\]]*\]$/.exec(text);
      got += m ? text.slice(0, m.index) : text;
      if (!m) { expect(n).toBeGreaterThan(0); break; }
      from = Number(m[2]);
    }
    expect(got).toBe(whole);
    expect((await tool(l, 'review_run', { run, file: '작은.txt' })).value).toMatch(/\+작다\n$/);
    expect((await tool(l, 'review_run', { run, from: 10 ** 9 })).isError).toBe(true);
    expect((await tool(l, 'review_run', { run, from: -1 })).isError).toBe(true);
    expect((await tool(l, 'review_run', { run, file: '없는.txt' })).value).toMatch(/작은\.txt/);
  });
  it('긴 말과 많은 파일은 줄인다', () => {
    const long = `${'가'.repeat(3999)}😀${'나'.repeat(5000)}😀${'다'.repeat(1999)}`, short = shorten(long);
    expect(short.length).toBeLessThan(6200);
    expect(short).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
    expect(shorten('가'.repeat(6000))).toBe('가'.repeat(6000));
    const r = { id: 'r-1', notes: [], message: null, startedAt: 0, endedAt: 1500, reason: null, changes: { merge: 'pending', files: Array.from({ length: 51 }, (_, i) => ({ path: `${i}`, op: 'add' })) } } as unknown as RunInfo;
    expect(finishedRun(r)).toMatchObject({ more_files: 1, seconds: 2 });
    expect((finishedRun(r).files as string[])).toHaveLength(50);
  });
});

describe('기다리는 연결', () => {
  it('머리가 바로 오고, 그동안 주석 줄이 온다', async () => {
    const { s, l } = await box({ pingMs: 30 }), { run } = (await tool(l, 'start_worker', task([{ hang: true }]))).value;
    let head: string | undefined;
    const w = mcpCall(l.url, l.key, rpc('tools/call', { name: 'wait_workers', arguments: {} }), { onHead: (h) => { head = h['content-type']; } });
    await until(() => head, '머리', 1000);
    expect(head).toMatch(/^text\/event-stream/);
    await new Promise((r) => setTimeout(r, 200));
    await s.orchestra.stop(run, 'user');
    const r = await w;
    expect(r.text.match(/^: waiting$/gm)!.length).toBeGreaterThan(3);
    expect(JSON.parse(r.body.result.content[0].text).finished).toMatchObject([{ run, reason: 'user-stopped' }]);
  });
  it('두 지휘자가 같은 번호로 기다릴 때 하나를 취소해도 다른 하나는 안 풀린다', async () => {
    const { b, s, l } = await box(), m = await s.lead(), go = path.join(b.root, 'go');
    const a = (await tool(l, 'start_worker', task([{ until: go }]))).value.run, c = (await tool(m, 'start_worker', task([{ until: go }]))).value.run;
    let done = false;
    const mine = call(l, 'wait_workers', {}, 2), theirs = call(m, 'wait_workers', {}, 2);
    void theirs.then(() => { done = true; });
    await until(() => s.orchestra.get(a)!.state === 'running' && s.orchestra.get(c)!.state === 'running');
    // 번호가 글자인 것은 다른 요청이다
    await mcpCall(l.url, l.key, cancel('2'));
    expect((await mcpCall(l.url, l.key, cancel(2))).status).toBe(202);
    const cut = await mine;
    expect([cut.status, cut.body]).toEqual([200, null]);      // 취소한 요청에는 답이 없다
    expect(done).toBe(false);
    fs.writeFileSync(go, '');
    expect(JSON.parse((await theirs).body.result.content[0].text).finished.map((r: any) => r.run)).toEqual([c]);
    // 취소된 쪽의 결과는 다음에 온다
    await s.over(a);
    expect((await tool(l, 'wait_workers')).value.finished.map((r: any) => r.run)).toEqual([a]);
  });
  it('연결이 끊긴 기다리기도 준 것으로 치지 않는다', async () => {
    const { b, s, l } = await box(), go = path.join(b.root, 'go');
    const { run } = (await tool(l, 'start_worker', task([{ until: go }]))).value;
    let head = false;
    const w = mcpCall(l.url, l.key, rpc('tools/call', { name: 'wait_workers' }), { onHead: () => { head = true; } });
    await until(() => head);
    w.abort();
    await new Promise((r) => setTimeout(r, 100));
    fs.writeFileSync(go, '');
    await s.over(run);
    expect(runsFile(b)[0].told).toBe(false);
    expect((await tool(l, 'wait_workers')).value.finished.map((r: any) => r.run)).toEqual([run]);
    await until(() => runsFile(b)[0].told === true);
  });
  it('지휘자 채팅이 닫히거나 서버가 꺼지면 풀린다', async () => {
    const { s, l } = await box(), other = await s.lead();
    await tool(l, 'start_worker', task([{ hang: true }]));
    await tool(other, 'start_worker', task([{ hang: true }]));
    const a = call(l, 'wait_workers'), b = call(other, 'wait_workers');
    await s.chats.close(l.id);
    expect((await a).status).toBe(200);
    await s.orchestra.shutdown(1000);
    expect((await b).status).toBe(200);
  });
});
