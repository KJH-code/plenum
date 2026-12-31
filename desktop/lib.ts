// 메인이 쓰는 것 가운데 Electron 없이 도는 부분(app/test/desktop.test.ts 가 시험한다)
import fs from 'node:fs';
import path from 'node:path';
import type { Busy } from '../app/server/start.ts';
import type { Pair } from '../app/server/key.ts';

// ── 메인 ↔ 서버 프로세스 ──
export type ToServer = { type: 'busy' } | { type: 'stop'; capMs: number } | { type: 'kill' };
export type FromServer = { type: 'ready'; port: number; pair: Pair } | { type: 'failed'; message: string } | { type: 'busy'; busy: Busy };
export const busyCount = (b: Busy): number => b.chats + b.runs + (b.other ? 1 : 0);

// ── 주소 ──
export const originOf = (port: number) => `http://127.0.0.1:${port}`;
const parse = (url: string): URL | null => { try { return new URL(url); } catch { return null; } };
// 기본 브라우저로 열 주소인가. 우리 서버는 다른 이름(localhost)으로 적어도 안 연다
export function opensOutside(url: string, port: number | null): boolean {
  const u = parse(url);
  if (!u || !/^https?:$/.test(u.protocol)) return false;
  return !(port !== null && Number(u.port) === port && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname));
}
export const isOurs = (url: string, port: number | null): boolean => port !== null && parse(url)?.origin === originOf(port);

// 요청 헤더에 열쇠를 넣는다. 화면이 보낸 같은 이름은 대소문자가 달라도 버린다
export function withKey(headers: Record<string, string>, cookie: string, page: string): Record<string, string> {
  const rest = Object.entries(headers).filter(([k]) => !/^(cookie|x-plenum-page)$/i.test(k));
  return { ...Object.fromEntries(rest), Cookie: cookie, 'X-Plenum-Page': page };
}

// ── 창 자리 ──
export interface Box { x: number; y: number; width: number; height: number }
export interface WindowState extends Partial<Box> { width: number; height: number; maximized: boolean }
export const MIN = { width: 480, height: 400 };
const DEFAULT: WindowState = { width: 1280, height: 860, maximized: false };
const EDGE = 100; // 제목 줄이 이만큼은 화면 안에 있어야 잡아 끌 수 있다
// 적어 둔 자리를 지금 화면들(작업 영역)에 맞춘다. 못 알아보거나 화면 밖이면 기본값
export function placeWindow(saved: unknown, screens: Box[]): WindowState {
  const s = saved as WindowState | null;
  if (!s || ![s.x, s.y, s.width, s.height].every((n) => Number.isFinite(n))) return DEFAULT;
  const { x, y, width, height } = s as Box;
  const on = screens.find((d) => Math.min(x + width, d.x + d.width) - Math.max(x, d.x) >= EDGE && y >= d.y && y <= d.y + d.height - EDGE);
  if (!on || width < MIN.width || height < MIN.height) return DEFAULT;
  return { x, y, width: Math.min(width, on.width), height: Math.min(height, on.height), maximized: s.maximized === true };
}
export function readJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// ── 기록 ── <설정 폴더>/plenum.log. 켤 때와 너무 커졌을 때 plenum.old.log 로 넘긴다. 못 써도 프로그램은 돈다
export const LOG_MAX = 2 * 1024 * 1024;
export function openLog(cfgDir: string, max = LOG_MAX) {
  const file = path.join(cfgDir, 'plenum.log');
  let size = 0;
  const turn = () => { size = 0; try { fs.renameSync(file, path.join(cfgDir, 'plenum.old.log')); } catch { /* 앞 기록이 없다 */ } };
  try { fs.mkdirSync(cfgDir, { recursive: true }); } catch { /* 아래 쓰기도 실패한다 */ }
  turn();
  return {
    file,
    write(data: string | Buffer) {
      const b = Buffer.from(data as string).subarray(0, max);
      if (size + b.length > max) turn();
      size += b.length;
      try { fs.appendFileSync(file, b); } catch { /* 디스크가 찼거나 못 쓰는 폴더 */ }
    },
  };
}
