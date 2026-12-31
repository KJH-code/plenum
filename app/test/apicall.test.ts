// 웹 api.ts call(): fetch 자체가 던지면(서버 꺼짐) ServerDownError, 서버가 답한 오류는 서버 문구 그대로.
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError, call, eventsUrl, noKey, SERVER_DOWN, ServerDownError } from '../web/src/api.ts';

afterEach(() => { vi.unstubAllGlobals(); });

it('fetch 가 던지면(브라우저마다 다른 문구) ServerDownError', async () => {
  for (const msg of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed']) {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError(msg); }));
    const err = await call<any>('POST', '/api/projects', { kind: 'local', path: '/a' }).catch((e: any) => e);
    expect(err).toBeInstanceOf(ServerDownError);
    expect(err.message).toBe('Plenum 서버가 꺼져 있음 — 터미널에서 다시 켜기');
    expect(err.message).toBe(SERVER_DOWN);
    expect(err.message).not.toContain(msg);
  }
});

it('500 JSON 응답은 서버 문구 그대로 (ServerDownError 아님)', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: '서버 오류: 뭔가 깨졌다' }), { status: 500, headers: { 'Content-Type': 'application/json' } })));
  const err = await call<any>('GET', '/api/projects').catch((e: any) => e);
  expect(err).not.toBeInstanceOf(ServerDownError);
  expect(err).toBeInstanceOf(ApiError);
  expect(err.message).toBe('서버 오류: 뭔가 깨졌다');
  expect(err.status).toBe(500);
});

it('JSON 이 아닌 오류 응답은 상태 코드 문구, 성공은 본문', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 502 })));
  expect((await call<any>('GET', '/x').catch((e) => e)).message).toBe('응답을 읽지 못했다 (502)');
  const f = vi.fn(async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
  vi.stubGlobal('fetch', f);
  expect(await call<any>('POST', '/y', { a: 1 })).toEqual({ ok: 1 });
  expect((f.mock.calls[0] as any)[1].headers).toEqual({ 'Content-Type': 'application/json', 'X-Plenum': '1', 'X-Plenum-Page': '' });
});

it('GET 에도 X-Plenum 헤더 (GET /api/claude/capabilities 는 서버가 요구한다)', async () => {
  const f = vi.fn(async () => new Response(JSON.stringify({ found: true, version: '2.1.323', effort: true }), { status: 200 }));
  vi.stubGlobal('fetch', f);
  await api.caps();
  expect((f.mock.calls[0] as any)[0]).toBe('/api/claude/capabilities');
  expect((f.mock.calls[0] as any)[1]).toMatchObject({ method: 'GET', headers: { 'X-Plenum': '1' } });
});

it('401 no-key 만 화면을 "열쇠 없음"으로 바꾼다. 한 번만 알린다', async () => {
  const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
  let told = 0;
  const off = noKey.watch(() => { told++; });
  for (const [status, body] of [[401, { error: 'x' }], [403, { error: 'x', reason: 'no-key' }], [500, { error: 'x' }]] as const) { answer(status, body); await call('GET', '/x').catch(() => {}); }
  expect([noKey.get(), told]).toEqual([false, 0]);
  answer(401, { error: '아직 연결되지 않았다', reason: 'no-key' });
  for (let i = 0; i < 2; i++) expect(await call<any>('GET', '/x').catch((e) => e)).toMatchObject({ name: 'ApiError', status: 401, reason: 'no-key' });
  expect([noKey.get(), told]).toEqual([true, 1]);
  off();
});

it('화면 값: call 은 헤더로, 이벤트 주소는 ?p= 로. 부를 때마다 새로 읽고, 저장소를 못 써도 멈추지 않는다', async () => {
  const f = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', f);
  const sent = async (method: string) => { await call(method, '/x'); return (f.mock.calls.at(-1) as any)[1].headers['X-Plenum-Page']; };
  let v: string | null = 'a_-1';
  vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'plenum.page' ? v : null) });
  expect([await sent('GET'), await sent('POST'), eventsUrl('채팅', 7)]).toEqual(['a_-1', 'a_-1', `/api/chats/${encodeURIComponent('채팅')}/events?after=7&p=a_-1`]);
  v = 'b';
  expect([await sent('GET'), eventsUrl('c', 0)]).toEqual(['b', '/api/chats/c/events?after=0&p=b']);
  v = null;
  expect(await sent('GET')).toBe('');
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('SecurityError'); } });
  expect([await sent('GET'), eventsUrl('c', 0)]).toEqual(['', '/api/chats/c/events?after=0&p=']);
});
