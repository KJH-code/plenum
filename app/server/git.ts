import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './errors.ts';
import { commandFor, runCommand } from './open.ts';
import { insidePath, realOf } from './pathkey.ts';
import { run } from './run.ts';

export type GitState = 'none' | 'empty' | 'ok';

export interface GitHubRef { owner: string; repo: string; url: string }

export interface Detection {
  exists: boolean;
  git: GitState;            // none = .git 없음, empty = 커밋 0개, ok = 커밋 있음
  branch: string | null;
  github: GitHubRef | null;
  hasClaudeMd: boolean;
  hasClaudeDir: boolean;
  parentRepo: string | null; // 이 폴더엔 .git이 없는데 상위 폴더가 레포면 그 맨 위 폴더 (git 작업이 거기에 걸린다)
}

// https://github.com/<o>/<r>(.git)(/) 또는 git@github.com:<o>/<r>(.git) 만 받는다
export function parseGitHubUrl(input: string): GitHubRef | null {
  const s = input.trim();
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(s)
    || /^git@github\.com:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/.exec(s);
  if (!m) return null;
  const [, owner, repo] = m;
  if (repo === '.' || repo === '..') return null;
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}

export async function detect(dir: string): Promise<Detection> {
  const exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
  const base: Detection = { exists, git: 'none', branch: null, github: null, hasClaudeMd: false, hasClaudeDir: false, parentRepo: null };
  if (!exists) return base;
  base.hasClaudeMd = fs.existsSync(path.join(dir, 'CLAUDE.md'));
  base.hasClaudeDir = fs.existsSync(path.join(dir, '.claude'));
  // .git 은 폴더(일반 클론)거나 파일(worktree·submodule)이다
  if (!fs.existsSync(path.join(dir, '.git'))) {
    // .git 이 없어도 git 은 위로 올라가며 레포를 찾는다. 상위가 레포면 알려 준다 (git 판별은 '아님' 그대로)
    const top = await run('git', ['rev-parse', '--show-toplevel'], { cwd: dir });
    if (top.code === 0 && top.stdout.trim()) base.parentRepo = path.resolve(top.stdout.trim());
    return base;
  }
  const head = await run('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: dir });
  base.git = head.code === 0 ? 'ok' : 'empty';
  const br = await run('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: dir });
  base.branch = br.code === 0 ? br.stdout.trim() || null : null;
  const origin = await run('git', ['remote', 'get-url', 'origin'], { cwd: dir });
  if (origin.code === 0) base.github = parseGitHubUrl(origin.stdout.trim());
  return base;
}

// 레포 받기. 여러 개를 같이 받을 수 있다. 실패·시간 초과·끄기에는 git 을 트리째 끝내고 이번에 만든 폴더를 지운다
export const CLONE_MS = 10 * 60 * 1000;
export function createClones(env: NodeJS.ProcessEnv, timeoutMs = CLONE_MS) {
  const now = new Map<AbortController, { dest: string; done: Promise<unknown> }>();
  let stopped = false;
  // 받는 중인 폴더이거나 그 안인가. 그런 폴더는 받기가 실패하면 지워진다 → 프로젝트로 넣지 못하게 막는다
  const receiving = (dir: string): boolean => [...now.values()].some((c) => insidePath(realOf(c.dest), realOf(dir)));
  const killNow = () => { stopped = true; for (const c of now.keys()) c.abort(); };

  async function clone(git: string, url: string, dest: string, signal: AbortSignal): Promise<void> {
    const c = commandFor(git, ['clone', '--', url, dest], undefined, ['git', '', '', '주소', '폴더 경로']);
    // 빈 폴더를 먼저 만들어 자리를 잡는다. 못 만들면 남의 폴더다(같은 레포를 두 번 눌렀을 때도) → 지울 때 우리 것만 지운다
    try { fs.mkdirSync(dest); } catch (e: any) {
      if (e.code === 'EEXIST') throw new UserError(409, `clone할 폴더가 이미 있다: ${dest} — 로컬 폴더로 추가하거나 설정에서 clone 폴더를 바꾼다`);
      throw e;
    }
    const r = await runCommand(c, { timeoutMs, signal, env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
    if (r.code === 0) return;
    let left = '';
    // Windows 는 막 끝난 프로그램의 파일을 잠깐 잡고 있다 → 여러 번 해 본다
    try { await fs.promises.rm(dest, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e: any) {
      left = `\n받다 만 폴더를 지우지 못했다: ${dest}`;
      console.error(`Plenum: 받다 만 폴더를 지우지 못했다: ${e.message}`);
    }
    if (signal.aborted) throw new UserError(409, `Plenum 을 꺼서 받기를 멈췄다${left}`);
    if (r.timedOut) throw new UserError(502, `clone 실패: ${Math.max(1, Math.round(timeoutMs / 60000))}분이 지나도 안 끝나서 멈췄다${left}`);
    throw new UserError(502, `clone 실패: ${r.output.trim() || r.error || `git clone 실패 (종료 ${r.code ?? '모름'})`}${left}`);
  }

  return {
    clone(git: string, url: string, dest: string): Promise<void> {
      if (stopped) throw new UserError(409, 'Plenum 을 끄는 중이다');
      if (receiving(dest)) throw new UserError(409, `지금 받는 중이다: ${dest} — 다 받으면 목록에 들어간다`);
      const stop = new AbortController();
      const done = clone(git, url, dest, stop.signal).finally(() => { now.delete(stop); });
      now.set(stop, { dest, done });
      return done;
    },
    busy: (): boolean => now.size > 0,
    receiving,
    // 폴더까지 지운 뒤에 끝난다. ms 가 지나면 기다리지 않는다
    async shutdown(ms = 5000): Promise<void> {
      const all = Promise.allSettled([...now.values()].map((c) => c.done));
      killNow();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([all, new Promise<void>((ok) => { timer = setTimeout(ok, ms); })]);
      clearTimeout(timer);
    },
    killNow,
  };
}
export type Clones = ReturnType<typeof createClones>;
