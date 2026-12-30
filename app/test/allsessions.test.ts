// 왼쪽 통합 목록 API: GET /api/sessions(모든 프로젝트의 세션·채팅), GET /api/activity(모든 프로젝트의 작동 중), ChatInfo 의 title·startedAt·lastAt.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandler, listen } from '../server/app.ts';
import { createChatManager, type ChatManager } from '../server/chat.ts';
import { defaultConfig, saveConfig, type ProjectEntry } from '../server/config.ts';
import { listSessions, listSessionsOf, PARSE_LIMIT } from '../server/history.ts';
import { makeFakeStreamClaude } from './fakeclaudeStream.ts';
import { APP } from './helpers.ts';

const sidOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (n: number) => new Date(Date.UTC(2026, 10, 13) + n * 1000).toISOString();

let root: string;
let cfgDir: string;
let claudeHome: string;
let dirA: string;
let dirB: string;
const cleanups: (() => Promise<unknown>)[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), '홍길동 통합-'));
  cfgDir = path.join(root, '설정');
  claudeHome = path.join(root, '.claude 홈');
  dirA = path.join(root, '가 프로젝트');
  dirB = path.join(root, '나 프로젝트');
  fs.mkdirSync(dirA);
  fs.mkdirSync(dirB);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of cleanups.splice(0).reverse()) await f();
  fs.rmSync(root, { recursive: true, force: true });
});

const project = (id: string, dir: string): ProjectEntry => ({ id, name: id, path: dir, source: 'local' });
const save = (...projects: ProjectEntry[]) => saveConfig({ ...defaultConfig(), projects }, cfgDir);
function writeSession(folder: string, n: number, cwd: string, text = `질문 ${n}`) {
  const file = path.join(claudeHome, 'projects', folder, `${sidOf(n)}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd, timestamp: at(n), message: { role: 'user', content: text } })}\n`);
  return file;
}
async function serve(more: Parameters<typeof createHandler>[0] = {}) {
  const handler = createHandler({ cfgDir, claudeHome, ...more });
  const { server, port } = await listen(handler, 0);
  cleanups.push(async () => { await handler.chats.shutdownAll(); await new Promise<void>((r) => server.close(() => r())); });
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Plenum': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any };
  };
  return { call, handler };
}
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('GET /api/sessions', () => {
  it('프로젝트 2개의 세션이 각자 자리에, 설정의 프로젝트 순서로 나오고 프로젝트별 응답과 같다', async () => {
    save(project('pb', dirB), project('pa', dirA)); // 이름·id 순이 아닌 순서
    writeSession('x', 1, dirA);
    writeSession('x', 2, dirB); // 같은 폴더 이름에 다른 cwd
    writeSession('y', 3, dirA);
    writeSession('y', 4, path.join(root, '목록에 없는 폴더'));
    const { call } = await serve();
    const r = await call('GET', '/api/sessions');
    expect(r.status).toBe(200);
    expect(r.body.projects.map((p: any) => [p.projectId, ids(p.sessions), p.chats, 'error' in p])).toEqual([
      ['pb', [sidOf(2)], [], false],
      ['pa', [sidOf(3), sidOf(1)], [], false],
    ]);
    for (const p of r.body.projects) expect(p.sessions).toEqual((await call('GET', `/api/projects/${p.projectId}/sessions`)).body);
  });

  it('같은 파일을 두 번 파싱하지 않는다: 프로젝트가 3개여도, 다시 불러도. 바뀐 파일만 다시 읽는다', async () => {
    save(project('pa', dirA), project('pb', dirB), project('pc', path.join(root, '다')));
    const files = [writeSession('x', 1, dirA), writeSession('x', 2, dirB), writeSession('y', 3, dirA)];
    const { call } = await serve();
    const spy = vi.spyOn(fs, 'createReadStream');
    const read = () => spy.mock.calls.map((c) => String(c[0])).filter((f) => f.endsWith('.jsonl')).sort();
    await call('GET', '/api/sessions');
    expect(read()).toEqual([...files].sort());
    await call('GET', '/api/sessions');
    await call('GET', '/api/projects/pa/sessions');
    expect(read()).toHaveLength(3);
    writeSession('x', 1, dirA, '더 긴 질문으로 바뀌었다');
    const again = await call('GET', '/api/sessions');
    expect(read()).toHaveLength(4);
    expect(again.body.projects[0].sessions.find((s: any) => s.id === sidOf(1)).title).toBe('더 긴 질문으로 바뀌었다');
  });

  it('한 프로젝트 폴더가 없어도 나머지가 나온다', async () => {
    save(project('gone', path.join(root, '지워진 폴더')), project('pa', dirA));
    writeSession('x', 1, dirA);
    const { call } = await serve();
    const r = await call('GET', '/api/sessions');
    expect(r.status).toBe(200);
    expect(r.body.projects.map((p: any) => [p.projectId, ids(p.sessions)])).toEqual([['gone', []], ['pa', [sidOf(1)]]]);
  });

  it('한 프로젝트를 읽다 실패하면 그 자리에만 error 가 차고 나머지는 나온다', async () => {
    save(project('pa', dirA), project('pb', dirB));
    writeSession('x', 1, dirA);
    writeSession('x', 2, dirB);
    const { call } = await serve({ runningOf: (sid) => { if (sid === sidOf(1)) throw new Error('일부러 실패'); return null; } });
    const r = await call('GET', '/api/sessions');
    expect(r.status).toBe(200);
    expect(r.body.projects[0]).toEqual({ projectId: 'pa', sessions: [], chats: [], error: '세션을 읽지 못했다: 일부러 실패' });
    expect(ids(r.body.projects[1].sessions)).toEqual([sidOf(2)]);
    expect(r.body.projects[1]).not.toHaveProperty('error');
    expect((await call('GET', '/api/projects/pa/sessions')).status).toBe(500); // 프로젝트별 API 는 지금처럼 실패를 그대로
  });

  it('프로젝트 0개면 빈 배열, 세션 기록 폴더가 없으면 빈 목록, 다른 메서드·뒤에 더 붙은 주소는 404', async () => {
    save();
    const { call } = await serve();
    expect((await call('GET', '/api/sessions')).body).toEqual({ projects: [] });
    expect((await call('GET', '/api/activity')).body).toEqual({ projects: [] });
    save(project('pa', dirA));
    expect((await call('GET', '/api/sessions')).body).toEqual({ projects: [{ projectId: 'pa', sessions: [], chats: [] }] });
    for (const [m, u] of [['POST', '/api/sessions'], ['GET', '/api/sessions/x'], ['POST', '/api/activity'], ['GET', '/api/activity/x']]) expect((await call(m, u)).status, `${m} ${u}`).toBe(404);
  });
});

describe('파일 동시 읽기', () => {
  it('동시에 8개까지만 읽고, 끝나는 순서가 달라도 결과 순서는 같다', async () => {
    const N = 30;
    for (let n = 1; n <= N; n++) writeSession(`d${n % 3}`, n, n % 2 ? dirA : dirB);
    // 시각이 같은 세션들은 id 순이어야 한다
    for (let n = 101; n <= 104; n++) {
      const f = writeSession(`d${n % 3}`, n, dirA);
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(at(n), at(1000)));
    }
    let open = 0;
    let max = 0;
    const real = fs.createReadStream;
    vi.spyOn(fs, 'createReadStream').mockImplementation(((...a: Parameters<typeof real>) => {
      max = Math.max(max, ++open);
      const s = real(...a);
      s.once('end', () => { open--; }); // 다 읽은 때. 핸들이 닫히는 건 조금 뒤다
      return s;
    }) as typeof real);
    const opts = { claudeHome, cfgDir };
    const [a, b] = await listSessionsOf([dirA, dirB], opts);
    expect(max).toBeGreaterThan(1);
    expect(max).toBeLessThanOrEqual(PARSE_LIMIT);
    const nums = (from: number) => Array.from({ length: N / 2 }, (_x, i) => sidOf(from - i * 2));
    expect(ids(a.sessions)).toEqual([sidOf(101), sidOf(102), sidOf(103), sidOf(104), ...nums(29)]);
    expect(ids(b.sessions)).toEqual(nums(30));
    expect(await listSessions(dirA, opts)).toEqual(a.sessions);
    // 같은 경로가 두 번 들어와도 각자 자리에
    const twice = await listSessionsOf([dirB, dirB], opts);
    expect(twice[0]).toEqual(twice[1]);
  });
});

describe('ChatInfo title·startedAt·lastAt', () => {
  const managers: ChatManager[] = [];
  afterEach(async () => { await Promise.all(managers.splice(0).map((m) => m.shutdownAll())); });
  function manager() {
    const fake = makeFakeStreamClaude(path.join(root, '가짜'));
    const m = createChatManager({ cfgDir, env: fake.env({}), closeWaitMs: 3000 });
    managers.push(m);
    return m;
  }

  it('첫 글을 한 줄·80자로 자른다(한글·줄바꿈). 뒤에 보낸 글로 바뀌지 않는다', async () => {
    const m = manager();
    const p = { id: 'pa', path: dirA };
    const before = Date.now();
    const { chat } = await m.start(p, { text: `  첫 줄\r\n\n  둘째 줄\n${'가'.repeat(200)}` });
    expect(chat.title).toBe(`첫 줄 둘째 줄 ${'가'.repeat(71)}`);
    expect(Array.from(chat.title!)).toHaveLength(80);
    expect(chat.startedAt).toBeGreaterThanOrEqual(before);
    expect(chat.lastAt).toBeGreaterThanOrEqual(chat.startedAt);
    await new Promise((r) => setTimeout(r, 15));
    const sent = m.send(chat.chatId, '다른 글').chat;
    expect(sent.title).toBe(chat.title);
    expect(sent.startedAt).toBe(chat.startedAt);
    let last = 0;
    m.subscribe(chat.chatId, 0, (e) => { last = e.at; })();
    expect(m.get(chat.chatId)!.lastAt).toBe(last);
    expect(last).toBeGreaterThan(chat.startedAt);

    const title = async (text: string) => (await m.start(p, { text })).chat.title;
    expect(await title('가'.repeat(80))).toBe('가'.repeat(80));
    expect(await title(`${'가'.repeat(79)}😀나`)).toBe(`${'가'.repeat(79)}😀`); // 두 칸짜리 글자를 반으로 자르지 않는다
    expect(await title('짧게')).toBe('짧게');
  });

  it('이어하기로 시작한 채팅은 title 이 null, 글을 더 보내도 null', async () => {
    const m = manager();
    const { chat } = await m.start({ id: 'pa', path: dirA }, { text: '이어서 하자', resume: sidOf(1) });
    expect(chat.title).toBeNull();
    expect(m.send(chat.chatId, '더').chat.title).toBeNull();
  });
});

describe('채팅·작동 중 전체 응답', () => {
  it('살아 있는 채팅은 그 프로젝트의 chats 에만, activity 전체 응답은 프로젝트별 응답과 같고 세션 파일을 읽지 않는다', async () => {
    save(project('pb', dirB), project('pa', dirA));
    writeSession('x', 1, dirB);
    const fake = makeFakeStreamClaude(path.join(root, '가짜'));
    const { call, handler } = await serve({ env: fake.env({ script: path.join(APP, 'test', 'fixtures', 'providers', 'claude', '2.1.323', '04-agents.jsonl') }) });
    const started = await call('POST', '/api/projects/pa/chats', { text: '통합\n목록' });
    expect(started.status).toBe(201);
    const chatId = started.body.chat.chatId;
    await call('POST', '/api/hook', { event: 'SessionStart', session_id: sidOf(1), cwd: dirB, source: 'startup' });
    // 녹화가 끝까지 재생돼 조용해질 때까지(두 응답 사이에 바뀌지 않게)
    const end = Date.now() + 15000;
    while (handler.chats.get(chatId)!.state !== 'idle') { if (Date.now() > end) throw new Error('채팅이 idle 이 안 됐다'); await new Promise((r) => setTimeout(r, 50)); }
    let seq = -1;
    while (seq !== handler.chats.get(chatId)!.lastSeq) { seq = handler.chats.get(chatId)!.lastSeq; await new Promise((r) => setTimeout(r, 200)); }

    const spies = [vi.spyOn(fs, 'createReadStream'), vi.spyOn(fs, 'readdirSync')];
    const all = await call('GET', '/api/activity');
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(all.body.projects.map((p: any) => [p.projectId, p.sessions.map((s: any) => s.source)])).toEqual([['pb', ['terminal']], ['pa', ['chat']]]);
    for (const p of all.body.projects) expect(p).toEqual((await call('GET', `/api/projects/${p.projectId}/activity`)).body);

    const list = (await call('GET', '/api/sessions')).body.projects;
    expect(list.map((p: any) => p.chats.map((c: any) => c.title))).toEqual([[], ['통합 목록']]);
    expect(list[1].chats).toEqual((await call('GET', '/api/projects/pa/chats')).body);
    expect(list[0].sessions[0].running).toBe('terminal');

    await call('POST', `/api/chats/${chatId}/close`);
    expect((await call('GET', '/api/sessions')).body.projects[1].chats).toEqual([]); // 끝난 채팅은 빠진다
  });
});
