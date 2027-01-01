// ACP 프로바이더를 띄울 명령 만들기. 실행은 하지 않는다(감지는 detect.ts, 채팅은 chat 매니저가 띄운다).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProviderProblem } from '../chatTypes.ts';
import { commandFor, resolveCommand, type Command } from '../open.ts';
import { APP_DIR, hasSetup, SETUP_PLACE, type ProviderConfig } from './config.ts';

export interface Launch extends Command { env: NodeJS.ProcessEnv; cli: string } // cli = 찾은 CLI(버전을 볼 실행 파일)
export interface LaunchProblem { problem: ProviderProblem; hint: string }
type IsFile = (f: string) => boolean;
const isFileOnDisk: IsFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

export interface LaunchOptions {
  env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; arch?: string;
  chatId?: string;           // 없으면(감지) 채팅 표시를 붙이지 않는다
  electron?: boolean; isFile?: IsFile; // 테스트가 바꾼다
}

const isNodeScript = (f: string) => /\.[cm]?js$/i.test(f);
const isCodexAdapter = (cfg: ProviderConfig) => cfg.command.bin === 'codex-acp';

// codex-acp: 환경 변수 PLENUM_CODEX_ACP(테스트용)가 있으면 그것만, 아니면 앱에 넣어 둔 것
export function findCodexAcp(env: NodeJS.ProcessEnv, isFile: IsFile = isFileOnDisk): string | null {
  const f = env.PLENUM_CODEX_ACP || path.join(APP_DIR, 'vendor', 'codex-acp', 'index.js');
  return isFile(f) ? f : null;
}

// Windows 에서 찾은 codex 가 npm 이 만든 codex.cmd 면 그 안의 진짜 codex.exe 를 찾는다(@openai/codex 의 bin/codex.js 와 같은 자리).
// 전역 설치는 <폴더>\node_modules\@openai\codex, 프로젝트 설치는 node_modules\.bin 옆 @openai\codex
export function codexExe(resolved: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch, isFile: IsFile = isFileOnDisk): string | null {
  if (platform !== 'win32' || /\.exe$/i.test(resolved)) return resolved;
  const p = path.win32;
  const dir = p.dirname(resolved);
  const roots = isNodeScript(resolved) ? [p.dirname(dir)] : [p.join(dir, 'node_modules', '@openai', 'codex'), p.join(dir, '..', '@openai', 'codex')];
  const [pkg, triple] = arch === 'arm64' ? ['codex-win32-arm64', 'aarch64-pc-windows-msvc'] : ['codex-win32-x64', 'x86_64-pc-windows-msvc'];
  for (const root of roots) {
    for (const base of [p.join(root, 'node_modules', '@openai', pkg), p.join(root, '..', pkg), root]) {
      // bin 은 지금 배치, codex 는 옛 배치(버전이 낮다고 알려 주려면 옛것도 찾아야 한다)
      for (const sub of ['bin', 'codex']) {
        const f = p.join(base, 'vendor', triple, sub, 'codex.exe');
        if (isFile(f)) return f;
      }
    }
  }
  return null;
}

export const notInstalled = (cfg: ProviderConfig, platform: NodeJS.Platform): LaunchProblem => ({ problem: 'not-installed', hint: `${hasSetup(cfg.id, platform) ? `${SETUP_PLACE} ` : ''}${cfg.name} 를 설치하고 다시 확인한다` });

// 버전을 볼 CLI. 설정의 minVersion 은 oneshot.bin 기준이다(어댑터가 아니다)
function findCli(cfg: ProviderConfig, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, arch: string | undefined, isFile: IsFile): string | null {
  const find = (name: string) => resolveCommand(name, env, platform, isFile);
  if (!isCodexAdapter(cfg)) return find(cfg.oneshot?.bin ?? cfg.command.bin);
  // 사용자가 정한 CODEX_PATH 가 먼저
  const hit = (env.CODEX_PATH && find(env.CODEX_PATH)) || find(cfg.oneshot?.bin ?? 'codex');
  return hit ? codexExe(hit, platform, arch, isFile) : null;
}

// node 스크립트를 PATH 의 node 에 기대지 않고 지금 이 프로그램으로 돌린다.
// 설치된 프로그램(Electron) 안에서는 이 프로그램이 Plenum.exe 다: asnode.js 를 앞에 세우고, 환경 변수 ELECTRON_RUN_AS_NODE 가 있어야 창 대신 node 로 돈다.
// --disable-sigusr1: 포장할 때 끈 디버거가 이렇게 뜬 프로세스에는 안 먹는다. 없으면 AI 가 돌리는 명령이 디버거를 열어 들어온다(Windows 의 process._debugProcess 도 이것으로 막힌다).
// 그 변수는 돌려주는 env 에만 넣는다(asnode.js 가 바로 지운다). Electron 밖에서는 env 를 정하지 않는다
const inElectron = () => !!process.versions.electron;
export const ASNODE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'asnode.js');
export function asNode(file: string, args: string[], env: NodeJS.ProcessEnv = process.env, electron = inElectron()): Command {
  return electron ? { cmd: process.execPath, args: ['--disable-sigusr1', ASNODE, file, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } } : { cmd: process.execPath, args: [file, ...args] };
}

export function programFor(file: string, args: string[], platform: NodeJS.Platform = process.platform, env?: NodeJS.ProcessEnv, electron?: boolean): Command {
  return isNodeScript(file) ? asNode(file, args, env, electron) : commandFor(file, args, platform);
}

export const chatMark = (chatId: string) => `--plenum-chat=${chatId}`;
// PID 기록의 match(proc.ts): 표시를 붙였으면 그 글자, 못 붙였으면 실행 파일 이름
export const pidMatch = (cfg: ProviderConfig, l: Launch, chatId: string): string => (l.args.includes(chatMark(chatId)) ? chatMark(chatId) : path.basename(cfg.command.bin));

export function launchFor(cfg: ProviderConfig, o: LaunchOptions = {}): Launch | LaunchProblem {
  const { env = process.env, platform = process.platform, isFile = isFileOnDisk, electron = inElectron() } = o;
  if (cfg.driver !== 'acp') return { problem: 'failed', hint: `${cfg.name} 는 ACP 로 띄우지 않는다` };
  // 설정의 환경 변수(PATH·CODEX_HOME 등)까지 합친 환경에서 찾는다
  const childEnv: NodeJS.ProcessEnv = { ...env, ...cfg.command.env, PLENUM_APP_DIR: APP_DIR };
  const cli = findCli(cfg, childEnv, platform, o.arch, isFile);
  if (!cli) return notInstalled(cfg, platform);
  const codex = isCodexAdapter(cfg);
  const program = codex ? findCodexAcp(childEnv, isFile) : resolveCommand(cfg.command.bin, childEnv, platform, isFile);
  if (!program) return codex ? { problem: 'failed', hint: 'Codex 연결 파일(codex-acp)이 없다. Plenum 을 다시 설치한다' } : notInstalled(cfg, platform);
  if (codex) childEnv.CODEX_PATH = cli;
  // 고아 프로세스를 알아볼 표시. 모르는 인자를 무시하는 codex-acp 에만 붙인다 — opencode 는 모르는 인자가 있으면 도움말만 내고 끝난다
  const args = [...cfg.command.args, ...(codex && o.chatId ? [chatMark(o.chatId)] : [])];
  try {
    return { env: childEnv, ...programFor(program, args, platform, childEnv, electron), cli };
  } catch (e: any) {
    return { problem: 'failed', hint: e.message };
  }
}
