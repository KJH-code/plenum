import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHandler, listen } from '../server/app.ts';
import { addressIn, enter } from '../e2e/enter.mjs';

export const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// fs.cpSync 대신 쓰는 재귀 복사 (Windows Node 22.23 에서 cpSync가 한글 경로 아래에 파일을 안 만들었다)
export function copyDir(src: string, dest: string) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

export function tmpDir(prefix = 'plenum-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
}

// 같은 프로세스 안 서버 (빠른 테스트용). launcher를 갈아 끼우면 실제로 프로그램을 띄우지 않는다
export async function inProcess(opts: Parameters<typeof createHandler>[0] = {}) {
  const handler = createHandler(opts);
  const { server, port } = await listen(handler, 0);
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Plenum': '1' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as any };
  };
  return { base, call, handler, close: async () => { await handler.helpers.shutdown(); await new Promise<void>((r) => server.close(() => r())); } };
}

// 실제 서버 프로세스 (tsx server/main.ts). 표준출력의 "Plenum: http://127.0.0.1:<port>/?k=<열쇠>" 줄에서 주소를 읽고, 그 주소로 들어가 요청에 붙일 짝(auth)을 받아 둔다
export async function spawnServer(env: Record<string, string>): Promise<{ base: string; url: string; key: string; auth: Awaited<ReturnType<typeof enter>>; output: () => string; child: ChildProcess; stop: () => Promise<void> }> {
  // tsx.cmd 를 셸로 부르지 않고 node 로 tsx cli 를 직접 부른다 (Windows 한글·공백 경로에서도 인자 그대로)
  const tsxCli = path.join(APP, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const child = spawn(process.execPath, [tsxCli, 'server/main.ts'], { cwd: APP, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const at = await new Promise<NonNullable<ReturnType<typeof addressIn>>>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`서버가 30초 안에 뜨지 않았다: ${out}`)), 30000);
    child.stdout!.on('data', (d) => {
      out += d;
      const m = addressIn(out);
      if (m) { clearTimeout(t); resolve(m); }
    });
    child.stderr!.on('data', (d) => { out += d; });
    child.once('exit', (c) => { clearTimeout(t); reject(new Error(`서버가 종료됨(${c}): ${out}`)); });
  });
  const stop = () => new Promise<void>((r) => { child.once('exit', () => r()); child.kill(); });
  return { ...at, auth: await enter(at.url), output: () => out, child, stop };
}
