// 앱 열쇠: 이 서버의 /api 를 주소(?k=…)로 한 번 들어온 브라우저만 부를 수 있게 한다.
// AI 워커의 샌드박스는 127.0.0.1 에 닿고 디스크를 읽을 수 있다. 열쇠가 없으면 워커가 자기 승인 카드를 스스로 허용할 수 있다.
// 주소의 열쇠에서 서로 거꾸로 구할 수 없는 두 값을 만들고, 요청에는 둘 다 있어야 한다:
//   쿠키 값 — 같은 127.0.0.1 의 다른 포트 서버에도 간다(쿠키는 포트를 안 가린다). 디스크에는 Chrome 은 암호화해, Firefox 는 평문으로 둔다
//   화면 값 — localStorage 에 있어 다른 포트로 안 간다. 대신 브라우저가 디스크에 평문으로 둔다
// 주소의 열쇠는 이번 실행에서만, 처음 쓴 뒤 10분까지만 통한다(브라우저 방문 기록에 남은 주소를 쓸모없게).
// 열쇠와 두 값의 원문은 서버 메모리와 처음 찍는 주소 줄에만 있다. 디스크(<설정 폴더>/keys.json)에는 두 값을 함께 섞은 해시만 둔다.
// 환경 변수·명령줄·로그·자식 프로세스에 넘기지 않는다.
// 데스크톱 프로그램은 켤 때마다 새 열쇠를 창에 직접 붙여서 기억할 것이 없다 → 디스크를 아예 안 쓴다(createAppKey(null)).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';

export const MAX_KEYS = 10;
const TOUCH_MS = 10 * 60 * 1000;            // 쓰인 열쇠를 목록 앞으로 옮기는 간격(요청마다 쓰지 않게)
export const OPEN_MS = 10 * 60 * 1000;      // 주소가 처음 쓴 뒤 통하는 시간
const COOKIE_SECONDS = 400 * 24 * 60 * 60;  // 브라우저가 받아 주는 가장 긴 기간
const KEY = /^[A-Za-z0-9_-]{43}$/;          // 32바이트 base64url
const HASH = /^[0-9a-f]{64}$/;

export interface Pair { cookie: string; page: string }
export interface AppKey {
  value: string;                                // 이번에 만든 열쇠(원문). 처음 주소 줄 말고는 찍지 않는다
  open(k: string): Pair | null;                 // 주소의 열쇠 → 브라우저에 줄 짝. 틀렸거나 10분이 지났으면 null
  check(cookie: string, page: string): boolean; // 이번 짝이거나, 켤 때 목록에 있던 짝
}

export const keysPath = (cfgDir: string) => path.join(cfgDir, 'keys.json');
const sha = (s: string) => createHash('sha256').update(s);
export const pairOf = (k: string): Pair => ({ cookie: sha(`cookie:${k}`).digest('base64url'), page: sha(`page:${k}`).digest('base64url') });
export const hashPair = (p: Pair) => sha(`${p.cookie}.${p.page}`).digest('hex');
// 쿠키는 포트를 가리지 않는다. 서버 둘이 서로의 쿠키를 덮지 않게 이름에 넣는다
export const cookieName = (port: number) => `plenum_key_${port}`;

// 없거나 깨졌으면 빈 목록. 알아볼 수 있는 해시만 남긴다
export function readHashes(cfgDir: string): string[] {
  try {
    const v = JSON.parse(fs.readFileSync(keysPath(cfgDir), 'utf8'));
    return Array.isArray(v?.keys) ? [...new Set<string>(v.keys.filter((h: unknown) => typeof h === 'string' && HASH.test(h)))].slice(0, MAX_KEYS) : [];
  } catch { return []; }
}

const sleep = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// 같은 설정 폴더의 두 서버가 동시에 읽고 쓰면 한쪽 해시가 사라진다. 잠금 파일을 잡은 동안만 고친다.
// 잠금을 두고 죽은 서버가 있으면 5초 뒤 치운다
function locked(cfgDir: string, waitMs: number, run: () => void): boolean {
  const lock = `${keysPath(cfgDir)}.lock`;
  const end = Date.now() + waitMs;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e: any) {
      // Windows 는 지워지는 중인 파일에 EPERM·EBUSY 를 준다
      if (!['EEXIST', 'EPERM', 'EBUSY'].includes(e?.code)) throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { force: true }); } catch { /* 그사이 없어졌다 */ }
      if (Date.now() >= end) return false;
      sleep(20);
    }
  }
  try { run(); } finally { try { fs.rmSync(lock, { force: true }); } catch { /* 5초 뒤 다른 쪽이 치운다 */ } }
  return true;
}

// 디스크의 목록을 다시 읽어 맨 앞에 넣는다(다른 서버가 넣은 것은 그대로)
function putFirst(cfgDir: string, hash: string, waitMs: number): boolean {
  fs.mkdirSync(cfgDir, { recursive: true });
  return locked(cfgDir, waitMs, () => {
    const cur = readHashes(cfgDir);
    if (cur[0] === hash) return;
    const tmp = `${keysPath(cfgDir)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, keys: [hash, ...cur.filter((h) => h !== hash)].slice(0, MAX_KEYS) }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, keysPath(cfgDir));
  });
}

// cfgDir null: keys.json 을 읽지도 쓰지도 않는다. 이번 열쇠 하나만 통한다
export function createAppKey(cfgDir: string | null, now: () => number = Date.now): AppKey {
  const value = randomBytes(32).toString('base64url');
  const pair = pairOf(value);
  const mine = hashPair(pair);
  // 저장을 못 해도 이번 열쇠는 된다. 다시 켜면 브라우저가 주소를 한 번 더 열어야 한다
  if (cfgDir !== null) try {
    if (!putFirst(cfgDir, mine, 6000)) throw new Error('다른 서버가 keys.json 을 잡고 있다');
  } catch (e: any) { console.error(`Plenum: 열쇠 목록을 저장하지 못했다: ${e?.message ?? e}`); }
  // 목록은 켤 때 한 번만 읽는다. 도는 동안 파일에 끼워 넣은 해시는 통하지 않는다
  const known = [...new Set([mine, ...(cfgDir === null ? [] : readHashes(cfgDir))])];
  let openedAt: number | null = null;
  const touched = new Map<string, number>();
  return {
    value,
    open(k) {
      if (!KEY.test(k) || !timingSafeEqual(Buffer.from(k), Buffer.from(value))) return null;
      openedAt ??= now();
      return now() - openedAt < OPEN_MS ? pair : null;
    },
    check(cookie, page) {
      if (!KEY.test(cookie) || !KEY.test(page)) return false;
      const got = Buffer.from(hashPair({ cookie, page }), 'hex');
      let found: string | null = null;
      for (const h of known) if (timingSafeEqual(got, Buffer.from(h, 'hex'))) found = h;
      if (!found) return false;
      if (cfgDir === null) return true;
      const at = touched.get(found);
      if (at === undefined || now() - at >= TOUCH_MS) {
        touched.set(found, now());
        try { if (!putFirst(cfgDir, found, 100)) touched.delete(found); } catch { /* 다음 간격에 다시 */ }
      }
      return true;
    },
  };
}

// 요청에 맞는 짝이 있나. 화면 값은 헤더로 온다. EventSource 는 헤더를 못 보내서 이벤트 스트림(stream)만 ?p= 도 받는다.
// 쿠키 이름의 포트는 이 연결을 받은 포트
export function hasKey(req: http.IncomingMessage, key: AppKey, stream: boolean): boolean {
  const name = cookieName(req.socket.localPort ?? 0);
  const page = req.headers['x-plenum-page'] ?? (stream ? new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('p') : null);
  return typeof page === 'string' && (req.headers.cookie ?? '').split(';').some((part) => {
    const i = part.indexOf('=');
    return i > 0 && part.slice(0, i).trim() === name && key.check(part.slice(i + 1).trim(), page);
  });
}

// GET /?k=<열쇠>. 통하면 쿠키와 함께, 화면 값을 localStorage 에 넣고 / 로 가는 작은 화면을 준다(이름에 포트가 없어도 된다. origin 이 가린다).
// 안 통하면 아무것도 안 바꾸고 / 로 보낸다 — 이미 맞는 짝이 있는 브라우저는 그대로 들어가진다. # 뒤는 어느 쪽이든 남는다
export function enter(req: http.IncomingMessage, res: http.ServerResponse, key: AppKey, k: string): void {
  const headers = { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
  const pair = key.open(k);
  if (!pair) { res.writeHead(303, { ...headers, Location: '/' }); res.end(); return; }
  if (!KEY.test(pair.page) || !KEY.test(pair.cookie)) throw new Error('열쇠 모양이 이상하다'); // 아래에서 스크립트·헤더에 그대로 넣는다
  res.writeHead(200, {
    ...headers, 'Content-Type': 'text/html; charset=utf-8',
    'Set-Cookie': `${cookieName(req.socket.localPort ?? 0)}=${pair.cookie}; Max-Age=${COOKIE_SECONDS}; Path=/; HttpOnly; SameSite=Strict`,
  });
  res.end(`<!doctype html><meta charset="utf-8"><title>Plenum</title><script>try { localStorage.setItem('plenum.page', '${pair.page}'); } catch {} location.replace('/' + location.hash);</script>\n`);
}
