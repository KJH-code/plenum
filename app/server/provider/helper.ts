// 채팅 밖에서 ACP 어댑터에 물어보는 도우미 프로세스: 로그인(auth/status)·한도(quota/status)·지난 세션 목록(session/list).
// AI 마다 하나만 띄우고 idleMs(기본 60초) 동안 안 쓰면 끈다. 목록은 기다리지 않는다 — 가진 값으로 답하고 refresh() 가 뒤에서 새로 받는다.
// 지난 기록(session/load 재생)은 그때마다 따로 띄워 읽고 바로 끈다: codex 는 한 세션을 한 프로세스만 열 수 있고(다른 프로세스는 thread_active_writer 로 거절),
// session/close 를 해도 프로세스가 끝나야 놓아 준다(codex 0.180.0 + codex-acp 2.18.0 으로 확인). 이어하기는 released() 로 그것을 기다린다.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type { TranscriptItem } from '../chatTypes.ts';
import { chatEnv } from '../chat.ts';
import { UserError } from '../errors.ts';
import { pathKey } from '../pathkey.ts';
import { addPid, killTree, killTreeNow, removePid } from '../proc.ts';
import { createPast, inUse, windowsFromQuota } from './acp.ts';
import { APP_VERSION, loadProviders, loginGuide, loginHow, type ProviderConfig } from './config.ts';
import type { LimitWindow } from './events.ts';
import { launchFor, pidMatch } from './launch.ts';

const IDLE_MS = 60000;
const CALL_MS = 15000;       // 요청 하나
const LOAD_MS = 30000;       // 긴 기록 재생
// 화면은 10초마다 목록을 부른다. 도우미 하나가 메모리 약 190MB 를 쓰고 codex 는 뜰 때마다 GitHub 에 플러그인 목록을 묻는다(codex 0.180.0 으로 잼)
// → 5분에 한 번만 받고 그사이에는 끈다. 채팅이 목록을 바꿨거나 로그인을 확인했으면 stale() 로 바로 받는다
const REFRESH_MS = 5 * 60000;
const RETRY_MS = 5 * 60000;  // 실패·로그인 안 됨이면 이만큼 쉰다
const CLOSE_MS = 3000;       // stdin 을 닫고 스스로 끝나기를 기다리는 시간(codex-acp 2.18.0 은 약 2초)
const MAX_PAGES = 20;

export interface PastSession { provider: string; id: string; cwd: string; title: string | null; updatedAt: string | null }
export interface HelperOptions {
  cfgDir: string; env: NodeJS.ProcessEnv; platform?: NodeJS.Platform;
  idleMs?: number; callMs?: number; refreshMs?: number; retryMs?: number; closeMs?: number;
  onQuota?(provider: string, windows: LimitWindow[]): void;
}
export interface Helpers {
  refresh(): void;                                               // 뒤에서 새로 받는다(기다리지 않는다)
  loading(): string[];                                           // 처음이거나 옛것이 된 목록을 지금 받고 있는 AI
  stale(provider: string): void;                                 // 채팅이 목록을 바꿨다 → 다음 refresh 는 바로 받는다
  ready(provider: string): void;                                 // 쓸 수 있는 것을 확인했다 → 앞서 못 받았으면 다음 refresh 는 바로 받는다
  sessionsOf(projectPath: string): PastSession[];                // 지금 가진 값
  find(projectPath: string, sid: string, provider?: string): Promise<PastSession | null>; // 가진 값에 없으면 새로 받아 본다
  missing(provider?: string): string | null;                     // 목록을 못 받아서 세션이 있는지 모르는 AI 와 할 일. 다 받았으면 null. provider 를 안 주면 안 깔린 AI 는 뺀다
  transcript(s: PastSession): Promise<TranscriptItem[]>;
  released(sid: string): Promise<void>;                          // 이 세션의 기록을 읽는 프로세스가 있으면 끝날 때까지
  shutdown(): Promise<void>;
  killNow(): void;
}

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
class RpcError extends Error {
  constructor(readonly code: unknown, message: string, readonly data: unknown) { super(message); }
}

interface Conn {
  caps: Obj;
  call(method: string, params: unknown, ms?: number): Promise<any>;
  onUpdate(sid: string, f: (u: Obj) => void): () => void;
  close(): Promise<void>;
  killNow(): void;
}
interface Helper {
  cfg: ProviderConfig; conn: Promise<Conn> | null; using: number; idle?: NodeJS.Timeout;
  running: Promise<void> | null; triedAt: number; failed: boolean; stale: boolean; first: boolean; urgent: boolean;
  sessions: PastSession[];
  why: string | null; absent: boolean; // 마지막 목록을 못 받은 까닭(받았으면 null)·안 깔림
}

export function createHelpers(o: HelperOptions): Helpers {
  const { cfgDir, platform = process.platform, idleMs = IDLE_MS, callMs = CALL_MS, refreshMs = REFRESH_MS, retryMs = RETRY_MS, closeMs = CLOSE_MS } = o;
  const envNow = () => chatEnv(o.env);       // 사본이라 띄울 때마다 새로 만든다
  const helpers = new Map<string, Helper>();
  const conns = new Set<{ close(): Promise<void>; killNow(): void }>();
  const loads = new Map<string, { items: Promise<TranscriptItem[]>; ended: Promise<unknown> }>(); // 세션 id → 읽는 중이거나 끄는 중인 프로세스
  let stopped = false;

  // 설정에 있는 ACP 프로바이더. 부를 때마다 읽어 새 설정이 다음 실행부터 쓰인다
  function list(): Helper[] {
    const cfgs = loadProviders(cfgDir).providers.filter((c) => c.driver === 'acp' && c.id !== 'claude');
    for (const id of helpers.keys()) if (!cfgs.some((c) => c.id === id)) helpers.get(id)!.sessions = [];
    return cfgs.map((cfg) => {
      let h = helpers.get(cfg.id);
      if (!h) helpers.set(cfg.id, h = { cfg, conn: null, using: 0, running: null, triedAt: 0, failed: false, stale: false, first: true, urgent: false, sessions: [], why: '아직 받지 않았다', absent: false });
      h.cfg = cfg;
      return h;
    });
  }

  // ── 프로세스 ──
  // onGone: 끄기 시작했거나 끝났다(더 쓰면 안 된다)
  async function connect(cfg: ProviderConfig, kind: 'helper' | 'read', onGone: () => void): Promise<Conn> {
    if (stopped) throw new Error('끄는 중이다');
    const mark = `${kind}-${randomUUID()}`;
    const l = launchFor(cfg, { env: envNow(), platform, chatId: mark });
    if ('problem' in l) throw new Error(l.hint);
    const child = spawn(l.cmd, l.args, {
      cwd: os.tmpdir(), env: l.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: !!l.verbatim, detached: platform !== 'win32',
    });
    const pid = child.pid;
    if (pid) { try { addPid(cfgDir, pid, { platform, kind: 'acp', match: pidMatch(cfg, l, mark) }).catch(() => {}); } catch { /* 기록을 못 써도 묻는 것은 된다 */ } }
    const waiting = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
    const listeners = new Map<string, (u: Obj) => void>();
    let gone: Error | null = null;
    let markExited!: () => void;
    const exited = new Promise<void>((r) => { markExited = r; });
    const end = (why: string) => {
      if (gone) return;
      gone = new Error(why);
      if (pid) { try { removePid(cfgDir, pid); } catch { /* 무시 */ } }
      for (const w of waiting.values()) w.reject(gone);
      waiting.clear();
      conns.delete(conn);
      onGone();
      child.stdout.destroy();
      markExited();
    };
    child.once('error', (e) => end(`실행이 안 된다: ${e.message}`));
    child.once('exit', (code, signal) => end(`${cfg.name} 어댑터가 끝났다(${signal ?? code})`));
    child.stdin.on('error', () => {}); // 먼저 죽은 프로세스에 쓰기 — exit 가 알린다
    const write = (m: Obj) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); };
    let buf = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      const lines = (buf + d).split('\n');
      buf = lines.pop()!;
      for (const line of lines) {
        let m: unknown;
        try { m = JSON.parse(line); } catch { continue; }
        if (!isObj(m)) continue;
        if (typeof m.method === 'string') {
          // 도우미는 턴을 돌리지 않으므로 물어볼 일이 없다. 와도 답은 해야 어댑터가 멈추지 않는다
          if (m.id !== undefined && m.id !== null) write({ id: m.id, error: { code: -32601, message: 'Plenum 도우미는 이 요청을 다루지 않는다' } });
          else if (m.method === 'session/update' && isObj(m.params) && isObj(m.params.update)) listeners.get(String(m.params.sessionId))?.(m.params.update);
          continue;
        }
        const w = waiting.get(m.id);
        if (!w) continue;
        waiting.delete(m.id);
        if (m.error) w.reject(new RpcError(m.error.code, String(m.error.message ?? '오류'), m.error.data)); else w.resolve(m.result);
      }
    });
    let n = 0;
    let closing: Promise<void> | null = null;
    const conn: Conn = {
      caps: {},
      call: (method, params, ms = callMs) => new Promise((resolve, reject) => {
        if (gone) { reject(gone); return; }
        const id = ++n;
        const t = setTimeout(() => { waiting.delete(id); reject(new Error(`${method} 의 답이 없다`)); void conn.close(); }, ms);
        waiting.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
        write({ id, method, params });
      }),
      onUpdate(sid, f) { listeners.set(sid, f); return () => { listeners.delete(sid); }; },
      close: () => closing ??= (async () => {
        onGone();
        child.stdin.end();
        let t: NodeJS.Timeout | undefined;
        const late = await Promise.race([exited.then(() => false), new Promise<boolean>((r) => { t = setTimeout(() => r(true), closeMs); })]);
        clearTimeout(t);
        if (late && pid) { await killTree(pid, platform); await exited; }
      })(),
      killNow: () => { if (pid && !gone) killTreeNow(pid, platform); },
    };
    conns.add(conn);
    const res = await conn.call('initialize', { protocolVersion: 1, clientInfo: { name: 'plenum', title: 'Plenum', version: APP_VERSION }, clientCapabilities: {} }).catch((e) => { void conn.close(); throw e; });
    conn.caps = isObj(res) && isObj(res.agentCapabilities) ? res.agentCapabilities : {};
    return conn;
  }

  async function use<T>(h: Helper, f: (c: Conn) => Promise<T>): Promise<T> {
    h.using++;
    clearTimeout(h.idle);
    try {
      if (!h.conn) {
        const forget = () => { if (h.conn === p) h.conn = null; };
        const p: Promise<Conn> = Promise.resolve().then(() => connect(h.cfg, 'helper', forget));
        h.conn = p;
        p.catch(forget);
      }
      return await f(await h.conn);
    } finally {
      if (--h.using === 0) {
        clearTimeout(h.idle);
        h.idle = setTimeout(() => { if (h.using === 0) void h.conn?.then((c) => c.close(), () => {}); }, idleMs);
        h.idle.unref();
      }
    }
  }

  // ── 목록·한도 ──
  async function readSessions(h: Helper, c: Conn): Promise<PastSession[]> {
    if (!isObj(c.caps.sessionCapabilities) || !isObj(c.caps.sessionCapabilities.list)) return [];
    const out: PastSession[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    // 폴더로 거르는 것은 우리가 한다(대소문자·한글 규칙이 지난 세션과 같아야 하고, 어댑터는 쪽마다 거른다)
    for (let i = 0; i < MAX_PAGES; i++) {
      const r: unknown = await c.call('session/list', cursor === null ? {} : { cursor });
      for (const s of isObj(r) && Array.isArray(r.sessions) ? r.sessions : []) {
        if (!isObj(s) || typeof s.sessionId !== 'string' || typeof s.cwd !== 'string') continue;
        out.push({ provider: h.cfg.id, id: s.sessionId, cwd: s.cwd, title: typeof s.title === 'string' && s.title.trim() ? s.title : null, updatedAt: typeof s.updatedAt === 'string' && Number.isFinite(Date.parse(s.updatedAt)) ? s.updatedAt : null });
      }
      cursor = isObj(r) && typeof r.nextCursor === 'string' ? r.nextCursor : null;
      if (cursor === null || seen.has(cursor)) break;
      seen.add(cursor);
    }
    return out;
  }

  function refreshOne(h: Helper, force = false): Promise<void> {
    if (h.running) return h.running;
    if (stopped || (!force && Date.now() - h.triedAt < (h.stale ? 0 : h.failed ? retryMs : refreshMs))) return Promise.resolve();
    h.triedAt = Date.now();
    h.urgent = h.first || h.stale;
    h.stale = false;
    const l = launchFor(h.cfg, { env: envNow(), platform });
    h.absent = 'problem' in l && l.problem === 'not-installed';
    if ('problem' in l) { h.sessions = []; h.failed = true; h.first = false; h.why = l.hint; return Promise.resolve(); } // 안 깔렸으면 띄울 것이 없다
    h.running = use(h, async (c) => {
      const state = await c.call('auth/status', {}).then((r) => (isObj(r) ? r.state : null), (e) => { if (e instanceof RpcError) return e.code === -32000 ? 'unauthenticated' : null; throw e; });
      if (state === 'unauthenticated') {
        // 도는 어댑터는 터미널에서 한 로그인을 모를 수 있다 → 끄고 다음에 새로 띄운다
        h.sessions = [];
        h.failed = true;
        h.why = loginGuide(h.cfg, platform);
        await c.close();
        return;
      }
      if (c.caps.quota) {
        await c.call('quota/status', {}).then((q) => { if (isObj(q) && Array.isArray(q.pools)) o.onQuota?.(h.cfg.id, windowsFromQuota(q)); }, (e) => { if (!(e instanceof RpcError)) throw e; });
      }
      h.sessions = await readSessions(h, c);
      h.failed = false;
      h.why = null;
    }).catch((e: any) => { h.failed = true; h.why = `${e?.message ?? e}. 잠시 뒤 다시 확인한다`; }).finally(() => { h.running = null; h.first = false; }); // 못 받으면 가진 값을 그대로 쓴다
    return h.running;
  }

  const keysOf = (p: string) => {
    const keys = [pathKey(p, platform)];
    try { keys.push(pathKey(fs.realpathSync(p), platform)); } catch { /* 없는 폴더 */ } // 어댑터는 심볼릭 링크를 푼 경로를 적을 수 있다
    return new Set(keys);
  };
  function sessionsOf(projectPath: string): PastSession[] {
    const keys = keysOf(projectPath);
    return [...helpers.values()].flatMap((h) => h.sessions).filter((s) => keys.has(pathKey(s.cwd, platform)));
  }

  function read(s: PastSession): { items: Promise<TranscriptItem[]>; ended: Promise<unknown> } {
    let conn: Promise<Conn> | null = null;
    const items = (async () => {
      const cfg = list().find((x) => x.cfg.id === s.provider)?.cfg;
      if (!cfg) throw new UserError(404, `모르는 AI: ${s.provider}`);
      const { name } = cfg, how = loginHow(cfg, platform);
      try {
        conn = connect(cfg, 'read', () => {});
        const c = await conn;
        if (c.caps.loadSession !== true) throw new UserError(400, `이 ${name} 어댑터는 지난 기록을 보여 주지 못한다`);
        const past = createPast();
        c.onUpdate(s.id, past.add);
        await c.call('session/load', { sessionId: s.id, cwd: s.cwd, mcpServers: [] }, Math.max(callMs, LOAD_MS));
        return past.items;
      } catch (e: any) {
        if (e instanceof UserError) throw e;
        if (e instanceof RpcError && inUse(e)) throw new UserError(409, `이 세션은 다른 곳(터미널의 ${name} 등)에서 열려 있다. 그쪽을 닫고 다시 연다`);
        if (e instanceof RpcError && e.code === -32002) throw new UserError(404, '이 프로젝트에 없는 세션');
        if (e instanceof RpcError && e.code === -32000) throw new UserError(400, `${name} 로그인이 필요하다${how ? ` — ${how}` : ''}`);
        throw new UserError(500, `${name} 의 지난 기록을 읽지 못했다: ${e?.message ?? e}`);
      }
    })();
    // 화면에는 읽자마자 답하고, 세션을 놓는 것(프로세스 끝)은 뒤에서
    const ended = items.catch(() => {}).then(() => conn?.then((c) => c.close(), () => {}));
    return { items, ended };
  }

  return {
    refresh() { if (!stopped) for (const h of list()) void refreshOne(h); },
    loading: () => [...helpers.values()].filter((h) => h.running && h.urgent).map((h) => h.cfg.id).sort(),
    stale(provider) { const h = helpers.get(provider); if (h) h.stale = true; },
    ready(provider) { const h = helpers.get(provider); if (h?.failed) h.stale = true; },
    sessionsOf,
    async find(projectPath, sid, provider) {
      const hit = () => sessionsOf(projectPath).find((s) => s.id === sid && (provider === undefined || s.provider === provider)) ?? null;
      const now = hit();
      if (now) return now;
      await Promise.all(list().filter((h) => provider === undefined || h.cfg.id === provider).map((h) => refreshOne(h, true)));
      return hit();
    },
    missing(provider) {
      const lost = list().filter((h) => h.why !== null && (provider === undefined ? !h.absent : h.cfg.id === provider));
      return lost.length ? lost.map((h) => `${h.cfg.name} 의 지난 세션 목록을 받지 못했다: ${h.why}`).join(' / ') : null;
    },
    transcript(s) {
      let l = loads.get(s.id);
      if (!l) {
        l = read(s);
        loads.set(s.id, l);
        void l.ended.then(() => { loads.delete(s.id); });
      }
      return l.items;
    },
    async released(sid) { await loads.get(sid)?.ended; },
    async shutdown() {
      stopped = true;
      for (const h of helpers.values()) clearTimeout(h.idle);
      await Promise.all([...conns].map((c) => c.close()));
    },
    killNow() { stopped = true; for (const c of conns) c.killNow(); },
  };
}
