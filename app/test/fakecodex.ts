// 가짜 codex + 가짜 codex-acp. 감지(provider/detect.ts) 테스트가 임시 폴더에 만들어 쓴다.
// codex: posix 는 sh 스크립트. Windows 는 npm 전역 설치 모양(codex.cmd + 그 안의 codex.exe = node 복사본 → --version 이 node 버전을 낸다).
// 어댑터: FAKE_ACP 로 움직임을 고른다 — auth/status 의 state 값, 또는 hang(답 없음)·die(바로 죽음)·garbage(깨진 JSON)·old-method(auth/status 모름)·required(-32000)
// 손자 프로세스를 하나 띄우고 둘의 pid 를 pids 파일에, 받은 메서드를 calls 파일에 적는다.
import fs from 'node:fs';
import path from 'node:path';

const ADAPTER = String.raw`
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const mode = process.env.FAKE_ACP;
// Windows 는 부모가 먼저 죽으면 taskkill /T 가 손자를 못 찾는다(진짜 codex 는 stdin 이 닫히면 스스로 끝난다) → die 에서는 안 띄운다
const kid = mode === 'die' && process.platform === 'win32' ? null : spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.appendFileSync(process.env.FAKE_ACP_PIDS, process.pid + '\n' + (kid ? kid.pid + '\n' : ''));
setInterval(() => {}, 1000); // stdin 이 닫혀도 안 끝난다
if (mode === 'die') process.exit(3);
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  const lines = buf.split('\n');
  buf = lines.pop();
  for (const line of lines) {
    const m = JSON.parse(line);
    fs.appendFileSync(process.env.FAKE_ACP_CALLS, m.method + '\n');
    if (mode === 'hang') continue;
    if (mode === 'garbage') { process.stdout.write('{"jsonrpc":"2.0","id":' + m.id + ',"result":\n'); continue; }
    const out = { jsonrpc: '2.0', id: m.id };
    if (m.method === 'initialize') out.result = { protocolVersion: 1 };
    else if (mode === 'old-method') out.error = { code: -32601, message: 'Method not found' };
    else if (mode === 'required') out.error = { code: -32000, message: 'Authentication required' };
    else out.result = { state: mode };
    process.stdout.write('log line\n' + JSON.stringify({ jsonrpc: '2.0', method: 'auth/status_update', params: {} }) + '\n' + JSON.stringify(out) + '\n');
  }
});
`;

export function makeFakeCodex(dir: string, version = '0.180.0') {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  if (process.platform === 'win32') {
    const exe = path.join(bin, 'node_modules', '@openai', 'codex', 'vendor', process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.copyFileSync(process.execPath, exe);
    fs.writeFileSync(path.join(bin, 'codex.cmd'), '@echo off\r\nexit /b 1\r\n');
    version = process.versions.node;
  } else {
    fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\necho "codex-cli ${version}"\n`, { mode: 0o755 });
  }
  const adapter = path.join(dir, '어댑터.mjs');
  const pidFile = path.join(dir, 'pids');
  const callFile = path.join(dir, 'calls');
  fs.writeFileSync(adapter, ADAPTER);
  const lines = (f: string) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  return {
    bin, version,
    // PATH 는 가짜 폴더만 — 이 PC 에 깔린 진짜 codex·claude 를 쓰지 않는다
    env: (mode: string): NodeJS.ProcessEnv => ({ ...process.env, PATH: bin, Path: bin, CODEX_PATH: '', PLENUM_CODEX_ACP: adapter, FAKE_ACP: mode, FAKE_ACP_PIDS: pidFile, FAKE_ACP_CALLS: callFile }),
    pids: () => lines(pidFile).map(Number),
    calls: () => lines(callFile),
  };
}
