// 복사본: 맡긴 일을 하는 AI 는 여기서만 쓰고, 합칠 때만 사용자의 폴더가 바뀐다. git 만 쓰는 모듈이다.
//   <설정 폴더>/git/<projectId>.git        복사본의 git 자료(bare). 사용자의 .git 은 파일 목록을 읽을 때만 본다
//     refs/plenum/<run>/base·last·c-<commit>  남긴 것. discard 전에는 git gc·prune 이 못 지운다
//     plenum/<run>/                        만들 때의 무시 규칙. 워커가 .gitignore 를 고쳐도 이것으로 가른다
//   <설정 폴더>/copies/<run>               복사본 폴더
//   <설정 폴더>/runs/<run>/                before/<commit>/ = 합치기 직전의 파일, merge-<commit>.json = 무엇을 바꿨는지
// 실행 권한은 Linux·macOS 에서만 담고 합친다(Windows 는 모른다). 심볼릭 링크는 가리키는 글자만 담고 따라가지 않는다.
// 폴더 밖이나 절대 경로를 가리키는 링크는 복사본에 넣지 않는다. 넣으면 워커가 그 링크를 타고 원래 파일을 고친다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { Change, RunFile } from './chatTypes.ts';
import { configDir } from './config.ts';
import type { Copies, Copy, CopyProblem, NotMoved } from './orchestraTypes.ts';
import { insidePath, pathKey, samePath } from './pathkey.ts';

const fsp = fs.promises;
const WIN = process.platform === 'win32';
export const MAX_FILES = 20000;
export const MAX_BYTES = 1024 ** 3;
const SHOW_MAX = 1024 * 1024;                  // 카드에 내용을 싣는 파일 하나의 크기(ACP 어댑터와 같다)
const SHOW_TOTAL = 4 * 1024 * 1024;            // 카드 하나에 싣는 내용 전부
const SHOW_FILES = 100;
const LEFT_NAMES = 20;                         // 복사본에만 남은 파일 가운데 이름을 주는 수
const SKIP = ['node_modules', '.venv', 'venv', '__pycache__'];
// 워커가 새로 만들었을 때 합치지 않는 폴더. 뒤의 셋은 스스로를 무시하는 .gitignore 를 안에 만들어서 레포의 규칙에는 없다
const SKIP_NEW = new Set([...SKIP, '.pytest_cache', '.mypy_cache', '.ruff_cache']);
const TMP = '.plenum-tmp-';                    // 합치는 동안만 프로젝트 폴더에 있는 임시 폴더
const ATTRIBUTES = '* -text -ident -filter -eol -working-tree-encoding\n';
const RAW = ['-r', '-z', '--raw', '--no-abbrev', '--no-commit-id', '--no-ext-diff', '--no-textconv'];

export interface CopiesOptions {
  cfgDir?: string;
  git?: string;
  env?: NodeJS.ProcessEnv;
  maxFiles?: number;
  maxBytes?: number;
  // 테스트용: 합치기·되돌리기의 고비마다 부른다. 던지면 그 자리에서 실패한 것이 된다
  onStep?: (step: 'checked' | 'aside' | 'place', file: string) => void | Promise<void>;
}
// recover: 합치거나 되돌리는 도중에 Plenum 이 죽었으면 합치기 전으로 돌려놓는다. 서버가 켜질 때 부른다. 준 값 = 돌려놓지 못한 파일
// stuck: 이 합치기에서 아직 원래대로 돌려놓지 못한 파일. undefined = 프로젝트 폴더가 없어서 모른다
export type Stuck = NonNullable<NotMoved['stuck']>;
export type CopiesWithRecover = Copies & { recover(): Promise<string[]>; stuck(copy: Copy, commit: string): Promise<Stuck | null | undefined>; clashes(copy: Copy, commit: string): Promise<string[]> };

// ── 작은 도구 ──
const lines = (b: Buffer) => b.toString('utf8').split('\0').filter((s) => s !== '');
const joinZ = (xs: string[]) => Buffer.from(xs.map((x) => `${x}\0`).join(''));
const names = (xs: string[]) => (xs.length > 5 ? `${xs.slice(0, 5).join(', ')} 외 ${xs.length - 5}개` : xs.join(', '));
const parentsOf = (rel: string): string[] => { const s = rel.split('/'); return s.slice(1).map((_, i) => s.slice(0, i + 1).join('/')); };
const missing = (e: any) => e?.code === 'ENOENT' || e?.code === 'ENOTDIR';
const orNull = (e: any) => { if (missing(e)) return null; throw e; };
const lstat = (p: string): Promise<fs.Stats | null> => fsp.lstat(p).catch(orNull);
const known = (e: any): string | null => (e?.code === 'ENOSPC' ? '디스크에 자리가 없다' : e?.code === 'EROFS' ? '읽기만 할 수 있는 디스크다' : ['EPERM', 'EACCES', 'EBUSY'].includes(e?.code) ? '다른 프로그램이 쓰고 있거나 권한이 없다' : null);
const say = (e: any): string => known(e) ?? String(e?.message ?? e);
const whyNot = (e: any): string => (e instanceof Undone ? e.why : known(e) ?? `파일을 옮기지 못했다(${e?.code ?? say(e)})`); // 사용자에게 보일 까닭
const isDir = (p: string): Promise<boolean> => fsp.stat(p).then((s) => s.isDirectory(), () => false);

async function each<T, R>(xs: T[], fn: (x: T) => Promise<R>, n = 32): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) { const k = i++; out[k] = await fn(xs[k]); } }));
  return out;
}

// 같은 프로젝트의 일은 한 줄로 세운다
const tails = new Map<string, Promise<unknown>>();
function locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (tails.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = next.catch(() => {});
  tails.set(key, tail);
  void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
  return next;
}

// Windows 는 바이러스 검사기나 편집기가 잠깐 잡고 있는 파일을 못 옮긴다
async function patient<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e: any) {
      if (!WIN || i >= 10 || !['EBUSY', 'EPERM', 'EACCES'].includes(e?.code)) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

// 링크는 링크만 지운다. 워커가 잠근 폴더(0555)는 열고 다시 지운다
async function removeTree(dir: string): Promise<void> {
  const rm = () => fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const open = async (d: string): Promise<void> => {
    await fsp.chmod(d, 0o700);
    for (const e of await fsp.readdir(d, { withFileTypes: true })) if (e.isDirectory()) await open(path.join(d, e.name));
  };
  try { await rm(); } catch (e: any) {
    if (e?.code !== 'EACCES' && e?.code !== 'EPERM') throw e;
    if ((await lstat(dir))?.isDirectory()) await open(dir);
    await rm();
  }
}

// ── 경로 ──
// 프로젝트 폴더 기준 상대 경로('/' 구분)가 폴더 안의 보통 이름인가. .git 으로 읽히는 이름은 어느 컴퓨터에서나 안 받는다
export function safePath(rel: string, platform: NodeJS.Platform = process.platform): boolean {
  if (rel === '' || rel.includes('\0') || rel.includes('\ufffd')) return false; // \ufffd: UTF-8 이 아닌 이름
  return rel.split('/').every((s) => {
    if (s === '' || s === '.' || s === '..') return false;
    // HFS+ 는 안 보이는 글자를, NTFS 는 끝의 점·공백과 ':' 뒤를 버리고 읽는다
    const plain = s.replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, '').replace(/[\\:].*$/s, '').replace(/[. ]+$/, '');
    if (/^(\.git|git~\d+)$/i.test(plain)) return false;
    return platform !== 'win32' || !(/[<>:"|?*\\\x00-\x1f]|[. ]$/.test(s) || /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³]) *(\.|$)/i.test(s));
  });
}

// 링크가 폴더 밖·절대 경로·.git 을 가리키나 (글자만 본다)
export function linkEscapes(rel: string, target: string): boolean {
  const t = target.replace(/\\/g, '/');
  if (t.startsWith('/') || /^[a-z]:/i.test(t)) return true;
  const to = path.posix.join(path.posix.dirname(rel), t).replace(/\/$/, '');
  return to !== '.' && !safePath(to, 'linux');
}

// ── 파일의 상태 ──
type State = { t: 'f'; sha: string; x: boolean; mode: number } | { t: 'l'; to: string } | null; // null = 없다
const linkText = (s: string) => (WIN ? s.replace(/\\/g, '/') : s);
const same = (a: State, b: State): boolean => (a === null || b === null ? a === b
  : a.t === 'f' ? b.t === 'f' && a.sha === b.sha && (WIN || a.x === b.x) : b.t === 'l' && a.to === b.to);

// git 의 blob 이름. 읽는 사이 크기가 바뀌면 어느 것과도 안 맞는 값이 나온다
async function blobSha(file: string, size: number): Promise<string> {
  const h = crypto.createHash('sha1').update(`blob ${size}\0`);
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}
async function stateOf(file: string, st?: fs.Stats | null): Promise<State | undefined> { // undefined = 파일도 링크도 아니다
  const s = st === undefined ? await lstat(file) : st;
  if (!s) return null;
  if (s.isSymbolicLink()) return { t: 'l', to: linkText(await fsp.readlink(file)) };
  return s.isFile() ? { t: 'f', sha: await blobSha(file, s.size), x: (s.mode & 0o100) !== 0, mode: s.mode & 0o777 } : undefined;
}

// 프로젝트 폴더에서 rel 자리에 지금 있는 것. 중간 폴더가 링크면 밖일 수 있어서 '막힘'이다.
// gone: 같이 지워질 파일들. 그 자리는 비어 있는 것으로 친다(파일 → 폴더, 대소문자만 바꾼 이름)
// after: 이미 합친 뒤라면 합친 결과. 대소문자를 안 가리면 Dir/x 와 dir/x 가 같은 파일이라, 어느 쪽 이름의 것인지 이것으로 안다
type Found = State | 'blocked';
const fold = (s: string) => s.normalize('NFC').toLowerCase();
class Folder {
  private lists = new Map<string, Promise<string[]>>();
  private twins = new Map<string, Item>();
  constructor(private root: string, private gone: Set<string>, after: Item[] = []) {
    const lost = new Set(after.filter((i) => i.after === null).map((i) => fold(i.path)));
    for (const i of after) if (i.after !== null && lost.has(fold(i.path))) this.twins.set(fold(i.path), i);
  }
  private list(rel: string): Promise<string[]> {
    if (!this.lists.has(rel)) this.lists.set(rel, fsp.readdir(path.join(this.root, rel)));
    return this.lists.get(rel)!;
  }
  // 대소문자·한글 조합을 가리지 않는 파일 시스템에서는 다른 이름으로도 열린다. 진짜 이름을 찾는다
  private async realName(dir: string, name: string): Promise<string> {
    const all = await this.list(dir);
    return all.includes(name) ? name : all.find((n) => fold(n) === fold(name)) ?? name;
  }
  // 바로 이 이름의 폴더가 있나
  async hasDir(rel: string): Promise<boolean> {
    if (!(await lstat(path.join(this.root, rel)))?.isDirectory()) return false;
    for (const d of [...parentsOf(rel), rel]) if (!(await this.list(path.posix.dirname(d))).includes(path.posix.basename(d))) return false;
    return true;
  }
  async find(rel: string): Promise<Found> {
    const segs = rel.split('/');
    let real = '';
    for (const [i, seg] of segs.entries()) {
      const at = real ? `${real}/${seg}` : seg, st = await lstat(path.join(this.root, at));
      if (!st) return null;
      const name = await this.realName(real, seg);
      real = real ? `${real}/${name}` : name;
      if (i < segs.length - 1) {
        if (!st.isDirectory()) return this.gone.has(real) ? null : 'blocked';
        continue;
      }
      const twin = this.twins.get(fold(rel));
      if (twin) {
        const other = await lstat(path.join(this.root, twin.path));
        if (other && other.ino === st.ino && other.dev === st.dev && same((await stateOf(path.join(this.root, real), st)) ?? null, twin.after)) return twin.path === rel ? twin.after : null;
      }
      if (real !== rel && this.gone.has(real)) return null;
      if (name !== seg) return 'blocked';
      if (st.isDirectory()) return await this.emptied(real) ? null : 'blocked';
      return (await stateOf(path.join(this.root, real), st)) ?? 'blocked';
    }
    return 'blocked';
  }
  // 이 폴더 안에 지워질 파일만 있나
  private async emptied(rel: string): Promise<boolean> {
    const all = await fsp.readdir(path.join(this.root, rel), { withFileTypes: true });
    if (!all.length) return false;
    for (const e of all) if (!(e.isDirectory() ? await this.emptied(`${rel}/${e.name}`) : this.gone.has(`${rel}/${e.name}`))) return false;
    return true;
  }
}

// ── 여러 파일을 한꺼번에 바꾸기 ──
interface Step { path: string; from: State; to: State; src?: string } // src: to 의 내용이 든 파일. 이 자리에서 옮겨 간다
// blocked: 내용이 달라서가 아니라 옮기지 못했다. why 는 그 까닭. stuck: 원래대로 돌려놓지 못한 파일
class Undone extends Error { constructor(public conflicts: string[], message: string, public why = message, public blocked = false, public stuck: string[] = []) { super(message); } }
const asideName = (rel: string) => crypto.createHash('sha1').update(rel).digest('hex').slice(0, 16);

// 다 바꾸거나 처음 그대로 둔다. 있던 파일은 먼저 임시 폴더로 옮긴 뒤 내용을 본다. 그래야 보고 나서 바꾸는 사이에 사용자가 저장한 것을 안 덮는다.
// prune: 비면 지울 폴더인지. 던지는 것은 Undone 하나뿐이고, 그때는 되돌려 놓은 뒤다(stuck 만 빼고)
async function transact(root: string, tmp: string, steps: Step[], prune: (dir: string) => boolean, onStep: CopiesOptions['onStep']): Promise<void> {
  const abs = (rel: string) => path.join(root, rel);
  const asides: Step[] = [], placed: Step[] = [], removed: { dir: string; mode: number }[] = [], made: string[] = [];
  const realParents = async (rel: string, make: boolean) => {
    for (const d of parentsOf(rel)) {
      const st = await lstat(abs(d));
      if (st ? !st.isDirectory() : !make) throw new Undone([rel], `중간 폴더가 바뀌었다: ${d}`);
      if (!st) { await fsp.mkdir(abs(d)); made.push(d); }
    }
  };
  // 빈자리에만 놓는다
  const put = async (s: State, src: string, rel: string) => {
    if (s!.t === 'l') {
      const isDir = await fsp.stat(path.resolve(path.dirname(abs(rel)), s!.to)).then((x) => x.isDirectory(), () => false);
      return fsp.symlink(s!.to, abs(rel), isDir ? 'dir' : 'file');
    }
    try { await fsp.link(src, abs(rel)); await fsp.rm(src, { force: true }).catch(() => {}); } catch (e: any) {
      if (e?.code === 'EEXIST' || await lstat(abs(rel))) throw Object.assign(new Error('이미 있다'), { code: 'EEXIST' });
      await patient(() => fsp.rename(src, abs(rel))); // 하드 링크가 없는 디스크(exFAT 등)
    }
  };
  let now = '';
  try {
    await fsp.mkdir(path.join(tmp, 'o'));        // recursive 면 사라진 프로젝트 폴더를 새로 만든다
    for (const s of steps) if (s.from !== null) {
      now = s.path;
      await onStep?.('aside', s.path);
      await realParents(s.path, false);
      const old = path.join(tmp, 'o', asideName(s.path));
      await patient(() => fsp.rename(abs(s.path), old));
      asides.push(s);
      const was = await stateOf(old);
      if (was === undefined || !same(was, s.from)) throw new Undone([s.path], '합치는 사이에 바뀌었다');
    }
    const kept = new Set(steps.filter((s) => s.to !== null).flatMap((s) => parentsOf(s.path)));
    for (const s of steps) if (s.to === null) for (const d of parentsOf(s.path).reverse()) {
      if (kept.has(d) || !prune(d)) break;
      const st = await lstat(abs(d));
      if (!st) continue;
      try { await fsp.rmdir(abs(d)); } catch { break; } // 다른 파일이 남아 있다
      removed.push({ dir: d, mode: st.mode & 0o777 });
    }
    for (const s of steps) if (s.to !== null) {
      now = s.path;
      await onStep?.('place', s.path);
      await realParents(s.path, true);
      if (s.to.t === 'f') await fsp.chmod(s.src!, s.to.mode);
      await put(s.to, s.src ?? '', s.path);
      placed.push(s);
    }
  } catch (e: any) {
    const lost = new Set<string>();
    for (const s of placed.reverse()) {
      let out = false;
      try {
        const back = path.join(tmp, `n-${asideName(s.path)}`);
        await patient(() => fsp.rename(abs(s.path), back));
        out = true;
        if (!same((await stateOf(back)) ?? null, s.to)) { await patient(() => fsp.rename(back, abs(s.path))); lost.add(s.path); } // 그 사이 사용자가 고쳤다
      } catch (x) { if (out || !missing(x)) lost.add(s.path); }
    }
    for (const d of made.reverse()) await fsp.rmdir(abs(d)).catch(() => {});
    for (const r of removed.reverse()) await fsp.mkdir(abs(r.dir)).then(() => fsp.chmod(abs(r.dir), r.mode)).catch(() => {});
    for (const s of asides.reverse()) try {
      const old = path.join(tmp, 'o', asideName(s.path)), was = await stateOf(old);
      if (was === undefined) await fsp.rename(old, abs(s.path));
      else if (was !== null) await put(was, old, s.path);
      else lost.add(s.path);
    } catch { lost.add(s.path); }
    if (!await isDir(root)) for (const s of [...asides, ...placed]) lost.add(s.path); // 도중에 폴더가 사라졌다(USB)
    const stuck = [...lost], differs = e instanceof Undone || e?.code === 'EEXIST' || missing(e);
    const why = e instanceof Undone ? e.message : differs ? '합치는 사이에 바뀌었다' : say(e);
    const conflicts = e instanceof Undone ? e.conflicts : now ? [now] : [];
    if (stuck.length) throw new Undone([...new Set([...conflicts, ...stuck])], `${names(conflicts)}: ${why}. 원래대로 돌려놓지 못한 파일이 있다: ${names(stuck)}`, differs ? why : whyNot(e), true, stuck);
    throw new Undone(conflicts, `${conflicts.length ? `${names(conflicts)}: ` : ''}${why}. 아무것도 바꾸지 않았다`, differs ? why : whyNot(e), !differs);
  }
}

// ── 합친 기록 ── 파일을 바꾸기 전에 쓴다. 도중에 죽어도 이것과 before/ 로 돌려놓는다
interface Item { path: string; before: State; after: State }
interface Journal { version: 1; copy: Copy; commit: string; state: 'applying' | 'merged' | 'undoing' | 'undone'; tmp: string[]; made: string[]; items: Item[]; stuck?: string[] } // tmp: 프로젝트 폴더에 남아 있을 수 있는 임시 폴더. stuck: 끝났지만(undone) 사용자가 고쳐서 합치기 전 내용으로 못 돌린 파일
const half = (j: Journal) => j.state === 'applying' || j.state === 'undoing';

// ── 내용을 카드의 글로 ──
interface Side { mode: string; sha: string; size: number; buf: Buffer | null } // buf null = 너무 크다
function sideText(s: Side): { text: string; kind: string } {
  const what = (k: string) => ({ text: `(${k}, ${s.size.toLocaleString('en-US')}바이트, 내용 번호 ${s.sha.slice(0, 8)})`, kind: k });
  if (s.mode === '120000') return { text: `(다른 파일을 가리키는 링크 → ${s.buf?.toString('utf8') ?? '?'})`, kind: '링크' };
  if (!s.buf) return what('큰 파일');
  if (s.buf.subarray(0, 8000).includes(0)) return what('글이 아닌 파일');
  for (const enc of ['utf-8', 'euc-kr']) try { return { text: new TextDecoder(enc, { fatal: true, ignoreBOM: true }).decode(s.buf), kind: enc.toUpperCase() }; } catch { /* 다음 */ }
  return what('글이 아닌 파일');
}
function sidesText(a: Side | null, b: Side | null): { old: string; new: string } {
  const x = a && sideText(a), y = b && sideText(b), out = { old: x?.text ?? '', new: y?.text ?? '' };
  if (!a || !b || !x || !y) return out;
  const top = (o: string, n: string) => { out.old = `(${o})\n${out.old}`; out.new = `(${n})\n${out.new}`; };
  if (a.sha !== b.sha && out.old === out.new) top(`글자 저장 방식 ${x.kind}`, `글자 저장 방식 ${y.kind}`); // 화면이 "바뀌는 줄이 없다"고 하지 않게
  const exec = (m: string) => (m === '100755' ? '실행할 수 있는 파일' : '실행할 수 없는 파일');
  if (a.mode !== b.mode && a.mode !== '120000' && b.mode !== '120000') top(exec(a.mode), exec(b.mode));
  return out;
}

interface Entry { op: RunFile['op']; path: string; from?: string; oldMode: string; newMode: string; oldSha: string; newSha: string }
class NoGit extends Error {}

export function createCopies(opts: CopiesOptions = {}): CopiesWithRecover {
  const cfg = opts.cfgDir ?? configDir(), gitBin = opts.git ?? 'git';
  const maxFiles = opts.maxFiles ?? MAX_FILES, maxBytes = opts.maxBytes ?? MAX_BYTES;
  const gitDirOf = (projectId: string) => path.join(cfg, 'git', `${projectId}.git`);
  const dirOf = (id: string) => path.join(cfg, 'copies', id);
  const runDir = (id: string) => path.join(cfg, 'runs', id);
  const own = (c: { gitDir: string }, ...rest: string[]) => path.join(c.gitDir, 'plenum', ...rest);
  const ref = (id: string, name = '') => `refs/plenum/${id}/${name}`;

  // GIT_DIR 같은 환경 변수가 남아 있으면 사용자의 레포에 쓴다. 모두 지운다
  const cleanEnv = (more: Record<string, string>): NodeJS.ProcessEnv => {
    const env = { ...(opts.env ?? process.env) };
    for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k];
    return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C', ...more };
  };
  // cwd 는 늘 우리 빈 폴더다. Windows 는 cwd 의 git.exe 를 먼저 찾는다
  function exec(args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; input?: Buffer; ok?: number[] }): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const child = execFile(gitBin, args, { cwd: o.cwd, env: o.env, windowsHide: true, encoding: 'buffer', maxBuffer: 1024 ** 3, timeout: 15 * 60 * 1000 }, (err: any, stdout, stderr) => {
        if (!err || (typeof err.code === 'number' && o.ok?.includes(err.code))) return resolve(stdout);
        if (err.code === 'ENOENT') return reject(new NoGit('git 이 깔려 있지 않다'));
        reject(new Error(stderr.toString('utf8').trim() || err.message));
      });
      child.stdin!.on('error', () => {}); // git 이 먼저 끝나면 EPIPE. 이유는 종료 코드로 온다
      child.stdin!.end(o.input);
    });
  }
  const fixed = (empty: string) => ['-c', `core.hooksPath=${empty}`, '-c', 'core.fsmonitor=false', '-c', 'core.longpaths=true', '-c', 'core.quotepath=false'];

  // 우리 git 자료에 대고 부른다. 전역·시스템 설정은 안 본다
  function git(gitDir: string, args: string[], o: { input?: Buffer; index?: string; workTree?: string; ok?: number[]; config?: string[]; worktree?: string } = {}): Promise<Buffer> {
    const empty = own({ gitDir }, '_empty');
    const env = cleanEnv({
      HOME: empty, XDG_CONFIG_HOME: empty, GIT_CONFIG_GLOBAL: path.join(empty, '..', '_none'),
      GIT_AUTHOR_NAME: 'Plenum', GIT_AUTHOR_EMAIL: 'plenum@localhost', GIT_COMMITTER_NAME: 'Plenum', GIT_COMMITTER_EMAIL: 'plenum@localhost',
      GIT_AUTHOR_DATE: '946684800 +0000', GIT_COMMITTER_DATE: '946684800 +0000', // 같은 내용이면 같은 커밋이 되게
      ...(o.index ? { GIT_INDEX_FILE: o.index } : {}),
    });
    const conf = ['core.autocrlf=false', 'core.precomposeunicode=false', `core.symlinks=${!WIN}`, `core.filemode=${!WIN}`, 'core.protectNTFS=true', 'core.protectHFS=true', 'core.looseCompression=0', 'gc.auto=0', 'maintenance.auto=false', ...(o.config ?? [])];
    return exec([...fixed(empty), ...conf.flatMap((c) => ['-c', c]), `--git-dir=${o.worktree ? path.join(gitDir, 'worktrees', o.worktree) : gitDir}`, ...(o.workTree ? [`--work-tree=${o.workTree}`] : []), ...args], { cwd: empty, env, input: o.input, ok: o.ok });
  }
  const text = async (gitDir: string, args: string[], o?: Parameters<typeof git>[2]) => (await git(gitDir, args, o)).toString('utf8').trim();

  // 사용자의 레포. 읽기만 한다. 주인이 다른 폴더(외장 디스크)여도 목록은 읽는다: 훅·fsmonitor 를 껐으니 도는 것이 없다
  const userGit = (empty: string, dir: string, args: string[], ok?: number[]) =>
    exec([...fixed(empty), '-c', 'safe.directory=*', '-C', dir, ...args], { cwd: empty, env: cleanEnv({}), ok });

  const writeIfNew = async (file: string, body: string) => {
    if (await fsp.readFile(file, 'utf8').catch(() => null) === body) return;
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(tmp, body);
    await fsp.rename(tmp, file);
  };
  // 없으면 만들고, 있으면 설정을 우리 것으로 되돌린다(워커가 복사본에서 git config 를 부르면 이 파일이 바뀐다)
  async function ensureRepo(gitDir: string): Promise<void> {
    const empty = own({ gitDir }, '_empty');
    await fsp.mkdir(path.dirname(gitDir), { recursive: true, mode: 0o700 });
    await fsp.mkdir(empty, { recursive: true });
    for (const f of await fsp.readdir(empty)) await removeTree(path.join(empty, f)); // 누가 훅을 넣어 두었어도
    if (!await lstat(path.join(gitDir, 'HEAD'))) await git(gitDir, ['init', '-q', '--bare', `--template=${empty}`]);
    const quoted = `"${empty.replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
    await writeIfNew(path.join(gitDir, 'config'), `[core]
\trepositoryformatversion = 0
\tbare = true
\tfilemode = ${!WIN}
\tsymlinks = ${!WIN}
\tautocrlf = false
\tlongpaths = true
\tquotepath = false
\tfsmonitor = false
\thooksPath = ${WIN ? quoted : `"${empty.replace(/[\\"]/g, '\\$&')}"`}
[gc]
\tauto = 0
[maintenance]
\tauto = false
`);
    await fsp.mkdir(path.join(gitDir, 'info'), { recursive: true });
    await writeIfNew(path.join(gitDir, 'info', 'attributes'), ATTRIBUTES);
    await writeIfNew(path.join(gitDir, 'info', 'exclude'), '');
  }

  // runs.json 에서 온 값이다. 폴더를 지우는 데 쓰므로 우리가 만든 자리인지 본다
  const idOk = (s: string) => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(s);
  const shaOk = (s: string) => /^[0-9a-f]{40}$/.test(s);
  function check(c: Copy, commit?: string): void {
    if (!idOk(c.id) || !idOk(c.projectId) || !samePath(c.dir, dirOf(c.id)) || !samePath(c.gitDir, gitDirOf(c.projectId)) || !shaOk(c.base)) throw new Error('이 컴퓨터에서 만든 복사본이 아니다');
    if (commit !== undefined && !shaOk(commit)) throw new Error('없는 변경이다');
  }
  const inLock = <T>(c: Copy, fn: () => Promise<T>, commit?: string): Promise<T> => locked(pathKey(gitDirOf(c.projectId)), async () => { check(c, commit); return fn(); });
  async function knownCommit(c: Copy, commit: string): Promise<void> {
    const parent = await text(c.gitDir, ['rev-parse', '--verify', '-q', `${commit}^`], { ok: [1, 128] });
    if (parent !== c.base) throw new Error('없는 변경이다');
  }

  // ── 만들기 ──
  interface Listing { files: string[]; nested: string[]; prefix: string; top: string; exclude: string }
  // paths 가운데 무시되는 것. root 안의 .gitignore 와 excludeFile 로 가른다. './': ':(top)' 같은 이름을 git 이 다르게 읽지 않게
  async function checkIgnore(gitDir: string, root: string, excludeFile: string, paths: string[]): Promise<Set<string>> {
    if (!paths.length) return new Set();
    const out = await git(gitDir, ['check-ignore', '--no-index', '-z', '--stdin'], { workTree: root, input: joinZ(paths.map((f) => `./${f}`)), ok: [1],
      config: [`core.excludesFile=${excludeFile}`, `core.ignorecase=${await lstat(path.join(gitDir, 'CONFIG')) !== null}`] });
    return new Set(lines(out).map((f) => f.slice(2)));
  }
  async function list(project: string, gitDir: string): Promise<Listing | 'too-many'> {
    const empty = own({ gitDir }, '_empty');
    const real = await fsp.realpath(project);
    // 사용자가 전역으로 무시하는 것(core.excludesFile)과 이 레포에서만 무시하는 것(info/exclude). 뒤의 것이 이긴다
    const readText = (f: string) => fsp.readFile(f, 'utf8').then((s) => `${s.replace(/^\ufeff/, '')}\n`, () => '');
    const env = opts.env ?? process.env;
    const named = (await userGit(empty, project, ['config', '--type=path', '--get', 'core.excludesFile'], [1, 128])).toString('utf8').replace(/\r?\n$/, '');
    let exclude = await readText(named ? path.resolve(real, named) : path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config'), 'git', 'ignore'));
    let raw: Buffer = Buffer.alloc(0);
    try { raw = await userGit(empty, project, ['ls-files', '-co', '--exclude-standard', '-z']); } catch (e: any) {
      if (e instanceof NoGit || !/not a git repository|must be run in a work tree/i.test(e.message)) throw e;
    }
    if (raw.length) {
      const prefix = (await userGit(empty, project, ['rev-parse', '--show-prefix'])).toString('utf8').replace(/\r?\n$/, '');
      const infoFile = (await userGit(empty, project, ['rev-parse', '--git-path', 'info/exclude'])).toString('utf8').replace(/\r?\n$/, '');
      exclude += await readText(path.resolve(project, infoFile));
      const all = [...new Set(lines(raw))];
      return { files: all.filter((f) => !f.endsWith('/')), nested: all.filter((f) => f.endsWith('/')).map((f) => f.slice(0, -1)), prefix, top: path.resolve(real, ...prefix.split('/').filter(Boolean).map(() => '..')), exclude };
    }
    // git 이 목록을 안 준다. 한 층씩 훑으면서 거른다: 무시된 폴더는 들어가지 않는다
    const files: string[] = [], nested: string[] = [], excludeFile = own({ gitDir }, `${crypto.randomUUID()}.exclude`);
    let ruled = exclude.trim() !== '';
    try {
      await fsp.writeFile(excludeFile, exclude);
      for (let level = ['']; level.length;) {
        const dirs: string[] = [], here: string[] = [];
        const read = await each(level, async (d) => ({ d, all: await fsp.readdir(path.join(project, d), { withFileTypes: true }) }));
        for (const { d, all } of read) for (const e of all) {
          const rel = d ? `${d}/${e.name}` : e.name;
          if (e.name === '.git' || (e.isDirectory() && SKIP.includes(e.name))) continue;
          if (e.name === '.gitignore') ruled = true;
          (e.isDirectory() ? dirs : here).push(rel);
        }
        const ignored = ruled ? await checkIgnore(gitDir, project, excludeFile, [...dirs, ...here]) : new Set<string>();
        for (const f of here) if (!ignored.has(f) && files.push(f) > maxFiles) return 'too-many';
        const inside = await each(dirs.filter((d) => !ignored.has(d)), async (d) => ({ d, repo: await lstat(path.join(project, d, '.git')) !== null }));
        nested.push(...inside.filter((x) => x.repo).map((x) => x.d));
        level = inside.filter((x) => !x.repo).map((x) => x.d);
      }
    } finally { await fsp.rm(excludeFile, { force: true }); }
    return { files, nested, prefix: '', top: real, exclude };
  }

  // 임시 인덱스 하나로 할 일을 하고 지운다
  async function withIndex<T>(gitDir: string, fn: (index: string) => Promise<T>): Promise<T> {
    const index = own({ gitDir }, `${crypto.randomUUID()}.idx`);
    try { return await fn(index); } finally { await fsp.rm(index, { force: true }); await fsp.rm(`${index}.lock`, { force: true }); }
  }
  // 파일들을 그대로 인덱스에. 못 읽는 파일(Windows 의 잠긴 파일 등)이 있으면 빼고 다시 한다. 준 값 = 못 읽은 것
  async function addFiles(gitDir: string, workTree: string, index: string, files: string[]): Promise<string[]> {
    const add = (fs_: string[]) => git(gitDir, ['update-index', '-z', '--add', '--replace', '--remove', '--stdin'], { workTree, index, input: joinZ(fs_) });
    try { await add(files); return []; } catch (e) {
      const bad = new Set<string>();
      await each(files, async (f) => {
        const st = await lstat(path.join(workTree, f));
        if (st?.isFile()) await fsp.open(path.join(workTree, f), 'r').then((h) => h.close(), (x) => { if (!missing(x)) bad.add(f); });
      });
      if (!bad.size) throw e;
      await add(files.filter((f) => !bad.has(f)));
      return [...bad];
    }
  }
  const commitTree = (gitDir: string, tree: string, parent: string | null, message: string, config?: string[]) =>
    text(gitDir, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message], { config });
  // 지우고 만드는 것을 한 번에
  const setRefs = (gitDir: string, cmds: string[], config?: string[]) => git(gitDir, ['update-ref', '--stdin'], { input: Buffer.from(cmds.map((c) => `${c}\n`).join('')), config });

  async function createInner(project: { id: string; path: string }, id: string): ReturnType<Copies['create']> {
    const fail = (problem: CopyProblem, message: string) => ({ ok: false as const, problem, message });
    const root = project.path, gitDir = gitDirOf(project.id), dir = dirOf(id);
    if (!idOk(id) || !idOk(project.id)) return fail('git-failed', '이름에 쓸 수 없는 글자가 있다');
    if (!(await fsp.stat(root).catch(() => null))?.isDirectory()) return fail('git-failed', `폴더가 없다: ${root}`);
    if (await lstat(dir) || await lstat(own({ gitDir }, id))) return fail('git-failed', `이미 있는 복사본이다: ${id}`);
    await ensureRepo(gitDir);
    const l = await list(root, gitDir);
    const tooMany = (n: string) => fail('too-big', `파일이 ${n}. ${maxFiles.toLocaleString('en-US')}개까지만 복사본을 만든다. 자동으로 생긴 폴더가 섞였으면 .gitignore 에 적는다`);
    if (l === 'too-many') return tooMany('너무 많다');
    if (l.files.length > maxFiles) return tooMany(`${l.files.length.toLocaleString('en-US')}개다`);

    // 담을 것을 고른다
    const cfgRel = insidePath(root, cfg) ? path.relative(root, cfg).split(path.sep).join('/') : null;
    const dirs = [...new Set(l.files.flatMap(parentsOf))];
    const linked = new Set((await each(dirs, async (d) => ((await lstat(path.join(root, d)))?.isSymbolicLink() ? d : null))).filter((d) => d !== null));
    const realRoot = await fsp.realpath(root);
    const nested = [...l.nested], outside: string[] = [], odd: string[] = [];
    let bytes = 0;
    const picked = (await each(l.files, async (f) => {
      if (f.startsWith(TMP) || (cfgRel !== null && (cfgRel === '' || f.startsWith(`${cfgRel}/`)))) return null;
      if (!safePath(f)) { odd.push(f); return null; }
      if (parentsOf(f).some((d) => linked.has(d))) { outside.push(f); return null; }
      const abs = path.join(root, f), st = await lstat(abs);
      if (!st) return null;                      // 지웠지만 git 목록에는 남은 파일
      if (st.isSymbolicLink()) {
        const to = await fsp.realpath(abs).catch(() => null); // 다른 링크를 거쳐 나가는 것까지
        if (linkEscapes(f, await fsp.readlink(abs)) || (to !== null && !insidePath(realRoot, to))) { outside.push(f); return null; }
        return f;
      }
      if (st.isDirectory()) { nested.push(f); return null; } // 서브모듈
      if (!st.isFile()) { odd.push(f); return null; }
      bytes += st.size;
      return f;
    })).filter((f) => f !== null);
    if (bytes > maxBytes) return fail('too-big', `파일을 모두 더하면 ${Math.ceil(bytes / 1024 ** 2).toLocaleString('en-US')}MB다. ${Math.floor(maxBytes / 1024 ** 2).toLocaleString('en-US')}MB까지만 복사본을 만든다. 큰 파일이 필요 없으면 .gitignore 에 적는다`);

    try {
      // 지금의 무시 규칙을 남긴다: 레포 맨 위부터 이 폴더까지, 그리고 담는 폴더마다
      const rules = own({ gitDir }, id, 'rules');
      await fsp.mkdir(path.join(rules, l.prefix), { recursive: true });
      await fsp.writeFile(own({ gitDir }, id, 'exclude'), l.exclude);
      await fsp.writeFile(own({ gitDir }, id, 'prefix'), l.prefix);
      const above = l.prefix ? ['', ...parentsOf(l.prefix.slice(0, -1))] : [];
      const ruleDirs = [...above.map((d) => ({ from: path.join(l.top, d), to: d })), ...['', ...dirs.filter((d) => !linked.has(d) && safePath(d))].map((d) => ({ from: path.join(root, d), to: l.prefix + d }))];
      await each(ruleDirs, async ({ from, to }) => {
        const f = path.join(from, '.gitignore');
        if (!(await lstat(f))?.isFile()) return;
        await fsp.mkdir(path.join(rules, to), { recursive: true });
        await fsp.writeFile(path.join(rules, to, '.gitignore'), await fsp.readFile(f));
      });

      const { base, locked: unread } = await withIndex(gitDir, async (index) => {
        const bad = await addFiles(gitDir, root, index, picked);
        return { base: await commitTree(gitDir, await text(gitDir, ['write-tree'], { index }), null, '맡기기 전의 폴더'), locked: bad };
      });
      await setRefs(gitDir, [`create ${ref(id, 'base')} ${base}`]);
      await fsp.mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
      await removeTree(path.join(gitDir, 'worktrees', id)); // 남아 있으면 git 이 다른 이름을 붙인다
      await git(gitDir, ['worktree', 'add', '-q', '--detach', '--no-checkout', dir, base]);
      // 훅(post-checkout)이 없는 낮은 명령으로 푼다. 워커가 git status·diff 를 볼 수 있게 복사본의 인덱스도 채운다
      await git(gitDir, ['read-tree', base], { worktree: id, workTree: dir });
      await git(gitDir, ['checkout-index', '-a', '-u', '-q'], { worktree: id, workTree: dir });

      const notes: string[] = [];
      if (nested.length) notes.push(`안에 든 다른 git 폴더는 복사본에서 비어 있다: ${names(nested.sort())}`);
      const listed = new Set(dirs), deps = (await each(['', ...dirs].flatMap((d) => SKIP.slice(0, 3).map((s) => (d ? `${d}/${s}` : s))), async (d) => (!listed.has(d) && !parentsOf(d).some((p) => linked.has(p)) && await lstat(path.join(root, d)) ? d : null))).filter((d) => d !== null);
      if (deps.length) notes.push(`설치한 라이브러리는 복사본에 없다: ${names(deps.sort())}`);
      if (outside.length) notes.push(`폴더 밖이나 전체 경로를 가리키는 링크는 복사본에 없다: ${names(outside.sort())}`);
      if (unread.length || odd.length) notes.push(`담지 못한 파일이 있다: ${names([...unread, ...odd].sort())}`);
      return { ok: true, copy: { id, projectId: project.id, projectPath: root, gitDir, dir, base, notes } };
    } catch (e) {
      await wipe({ id, gitDir, dir }).catch(() => {});
      throw e;
    }
  }

  // git 의 worktrees/ 자리와 폴더
  async function wipeDir(c: Pick<Copy, 'id' | 'gitDir' | 'dir'>): Promise<void> {
    try { await removeTree(c.dir); } catch (e) { throw new Error(`복사본 폴더를 지우지 못했다: ${say(e)}`); }
    await removeTree(path.join(c.gitDir, 'worktrees', c.id));
  }
  async function wipe(c: Pick<Copy, 'id' | 'gitDir' | 'dir'>): Promise<void> {
    await wipeDir(c);
    if (await lstat(path.join(c.gitDir, 'HEAD'))) {
      await ensureRepo(c.gitDir);
      const refs = (await text(c.gitDir, ['for-each-ref', '--format=%(refname)', ref(c.id)])).split('\n').filter(Boolean);
      if (refs.length) await setRefs(c.gitDir, refs.map((r) => `delete ${r}`));
      // 버린 내용이 디스크에 쌓이지 않게. 하루가 안 된 것은 둔다(다른 Plenum 이 지금 만드는 복사본일 수 있다)
      await git(c.gitDir, ['prune', '--expire=1.day.ago']).catch(() => {});
    }
    await removeTree(own(c, c.id));
  }

  // ── 거두기 ──
  async function entries(c: Copy, commit: string, renames: boolean): Promise<Entry[]> {
    const out: Entry[] = [], f = lines(await git(c.gitDir, ['diff-tree', ...RAW, ...(renames ? ['-M', '-l2000'] : ['--no-renames']), c.base, commit]));
    for (let i = 0; i < f.length;) {
      const [oldMode, newMode, oldSha, newSha, s] = f[i++].slice(1).split(' '), e = { oldMode, newMode, oldSha, newSha };
      if (s[0] === 'R') { const from = f[i++]; out.push({ ...e, op: 'move', from, path: f[i++] }); } else out.push({ ...e, op: s === 'A' ? 'add' : s === 'D' ? 'delete' : 'update', path: f[i++] });
    }
    return out;
  }
  const runFiles = (es: Entry[]): RunFile[] => es.map((e) => ({ path: e.path, op: e.op, ...(e.from ? { from: e.from } : {}) }));

  // 복사본의 파일과 링크. 링크는 따라가지 않는다. hidden: 안에 든 레포의 .git, 이름을 못 쓰는 파일. 워커가 새로 깐 라이브러리(SKIP_NEW)는 안 본다
  async function walkCopy(dir: string, base: Set<string>, baseDirs: Set<string>): Promise<{ files: string[]; hidden: string[] }> {
    const files: string[] = [], hidden: string[] = [], dirs = [''];
    while (dirs.length) {
      const d = dirs.pop()!, abs = path.join(dir, d);
      let all: fs.Dirent[];
      try { all = await fsp.readdir(abs, { withFileTypes: true }).catch(async (e) => { if (e?.code !== 'EACCES') throw e; await fsp.chmod(abs, 0o700); return fsp.readdir(abs, { withFileTypes: true }); }); } catch (e) {
        // 못 여는 폴더를 "다 지웠다"로 읽지 않는다
        if (d && missing(e)) continue;
        if (d && ![...base].some((f) => f.startsWith(`${d}/`))) { hidden.push(d); continue; }
        throw new Error(`복사본을 읽지 못했다: ${d || dir}: ${say(e)}`);
      }
      for (const e of all) {
        const rel = d ? `${d}/${e.name}` : e.name;
        if (rel === '.git') continue;
        if (e.isDirectory() && SKIP_NEW.has(e.name) && !baseDirs.has(rel)) continue;
        if (!safePath(rel)) hidden.push(rel);
        else if (e.isDirectory()) dirs.push(rel);
        else if (e.isFile() || e.isSymbolicLink()) files.push(rel);
        else hidden.push(rel);
      }
    }
    return { files, hidden };
  }

  async function ignoredNow(c: Copy, files: string[]): Promise<Set<string>> {
    const prefix = await fsp.readFile(own(c, c.id, 'prefix'), 'utf8');
    return new Set([...await checkIgnore(c.gitDir, own(c, c.id, 'rules'), own(c, c.id, 'exclude'), files.map((f) => prefix + f))].map((f) => f.slice(prefix.length)));
  }

  async function collectInner(c: Copy): ReturnType<Copies['collect']> {
    await ensureRepo(c.gitDir);
    const st = await lstat(c.dir);
    if (!st || await lstat(own(c, c.id, 'removed'))) { // 폴더를 지운 뒤다. 마지막에 남긴 것을 준다
      const last = await text(c.gitDir, ['rev-parse', '--verify', '-q', ref(c.id, 'last')], { ok: [1] });
      return last && last !== c.base ? { commit: last, files: runFiles(await entries(c, last, true)), leftover: 0, left: [] } : null;
    }
    if (!st.isDirectory()) throw new Error('복사본 폴더가 다른 것으로 바뀌었다');
    const baseFiles = lines(await git(c.gitDir, ['ls-tree', '-r', '-z', '--name-only', c.base])), base = new Set(baseFiles), baseDirs = new Set(baseFiles.flatMap(parentsOf));
    const { files, hidden } = await walkCopy(c.dir, base, baseDirs);
    // 원래 있던 파일은 무시 규칙과 상관없이 담는다. 새 파일은 만들 때의 규칙으로 가른다
    const fresh = files.filter((f) => !base.has(f));
    const ignored = await ignoredNow(c, fresh);
    const libs = new Set<string>();              // 원래 폴더의 라이브러리를 가리키게 만든 링크. 남은 파일로 세지 않는다
    await each(fresh, async (f) => {
      const lib = SKIP_NEW.has(path.posix.basename(f));
      if (ignored.has(f) && !lib) return;
      const to = await fsp.readlink(path.join(c.dir, f)).catch(() => null);
      if (to === null) return;
      if (linkEscapes(f, to)) ignored.add(f);
      if (lib && ignored.has(f)) libs.add(f);
    });
    const here = new Set(files), kept = [...hidden, ...[...ignored].filter((f) => !libs.has(f))];
    const durable = ['core.fsync=committed,loose-object,reference'];
    const tree = await withIndex(c.gitDir, async (index) => {
      const o = { index, workTree: c.dir };
      await git(c.gitDir, ['read-tree', c.base], o);
      const gone = baseFiles.filter((f) => !here.has(f));
      if (gone.length) await git(c.gitDir, ['update-index', '-z', '--force-remove', '--stdin'], { ...o, input: joinZ(gone) });
      const bad = await addFiles(c.gitDir, c.dir, index, files.filter((f) => !ignored.has(f)));
      const lost = bad.filter((f) => base.has(f));
      if (lost.length) throw new Error(`복사본의 파일을 읽지 못했다: ${names(lost)}`);
      kept.push(...bad);
      return text(c.gitDir, ['write-tree'], { ...o, config: durable });
    });
    const leftover = kept.length, left = kept.sort().slice(0, LEFT_NAMES);
    if (tree === await text(c.gitDir, ['rev-parse', `${c.base}^{tree}`])) {
      await setRefs(c.gitDir, [`update ${ref(c.id, 'last')} ${c.base}`], durable);
      return leftover ? { commit: null, files: [], leftover, left } : null;
    }
    const commit = await commitTree(c.gitDir, tree, c.base, '맡긴 일의 결과', durable);
    await setRefs(c.gitDir, [`update ${ref(c.id, `c-${commit}`)} ${commit}`, `update ${ref(c.id, 'last')} ${commit}`], durable);
    return { commit, files: runFiles(await entries(c, commit, true)), leftover, left };
  }

  // ── 보기 ──
  async function changesInner(c: Copy, commit: string, limit: number): ReturnType<Copies['changes']> {
    await ensureRepo(c.gitDir);
    await knownCommit(c, commit);
    const all = await entries(c, commit, true), show = all.slice(0, Math.max(0, limit));
    const shas = [...new Set(show.flatMap((e) => [e.oldSha, e.newSha]))].filter((s) => !/^0+$/.test(s));
    const sizes = new Map<string, number>(), bufs = new Map<string, Buffer>();
    if (shas.length) for (const l of (await text(c.gitDir, ['cat-file', '--batch-check'], { input: Buffer.from(`${shas.join('\n')}\n`) })).split('\n')) { const [sha, , size] = l.split(' '); sizes.set(sha, Number(size)); }
    let total = 0;
    const want = shas.filter((s) => { const n = sizes.get(s)!; if (n > SHOW_MAX || total + n > SHOW_TOTAL) return false; total += n; return true; });
    if (want.length) {
      const out = await git(c.gitDir, ['cat-file', '--batch'], { input: Buffer.from(`${want.join('\n')}\n`) });
      for (let at = 0, i = 0; i < want.length; i++) { const nl = out.indexOf(10, at), n = sizes.get(want[i])!; bufs.set(want[i], out.subarray(nl + 1, nl + 1 + n)); at = nl + n + 2; }
    }
    const side = (mode: string, sha: string): Side | null => (/^0+$/.test(sha) ? null : { mode, sha, size: sizes.get(sha)!, buf: bufs.get(sha) ?? null });
    return { changes: show.map((e): Change => ({ path: e.path, ...sidesText(side(e.oldMode, e.oldSha), side(e.newMode, e.newSha)), op: e.op, ...(e.from ? { from: e.from } : {}) })), more: all.length - show.length };
  }

  async function diffInner(c: Copy, commit: string, file?: string): Promise<string> {
    await ensureRepo(c.gitDir);
    await knownCommit(c, commit);
    let only: string[] = [];
    if (file !== undefined) {
      const all = await entries(c, commit, true), key = (s: string) => s.normalize('NFC');
      let rel = file;
      for (const r of [c.dir, c.projectPath]) if (path.isAbsolute(rel) && insidePath(r, rel)) rel = path.relative(r, rel);
      if (WIN) rel = rel.replace(/\\/g, '/');
      rel = rel.replace(/^(\.\/)+/, '');
      const names_ = (e: Entry) => [e.path, ...(e.from ? [e.from] : [])];
      const e = all.find((x) => names_(x).includes(rel)) ?? all.find((x) => names_(x).some((n) => key(n) === key(rel)));
      if (!e) return `바뀐 파일 중에 "${file}" 이 없다. 바뀐 파일: ${all.slice(0, 50).map((x) => x.path).join(', ') || '없음'}${all.length > 50 ? ` 외 ${all.length - 50}개` : ''}`;
      only = names_(e);
    }
    return (await git(c.gitDir, ['--literal-pathspecs', 'diff-tree', '-r', '-p', '-M', '-l2000', '--no-commit-id', '--no-ext-diff', '--no-textconv', '--no-color', c.base, commit, ...(only.length ? ['--', ...only] : [])])).toString('utf8');
  }

  // ── 합치기·되돌리기 ──
  const journalFile = (id: string, commit: string) => path.join(runDir(id), `merge-${commit.slice(0, 12)}.json`);
  const beforeDir = (id: string, commit: string) => path.join(runDir(id), 'before', commit.slice(0, 12));
  async function readJournal(id: string, commit: string): Promise<Journal | null> {
    const raw = await fsp.readFile(journalFile(id, commit), 'utf8').catch(orNull);
    if (raw === null) return null;
    const j = JSON.parse(raw) as Journal;
    if (![...j.items.map((i) => i.path), ...j.made].every((p) => safePath(p)) || !j.tmp.every((t) => t.startsWith(TMP) && safePath(t) && !t.includes('/'))) throw new Error('합친 기록이 망가졌다');
    return j;
  }
  async function writeJournal(j: Journal): Promise<void> {
    const file = journalFile(j.copy.id, j.commit), tmp = `${file}.tmp`;
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const h = await fsp.open(tmp, 'w');
    try { await h.writeFile(`${JSON.stringify(j)}\n`); await h.sync(); } finally { await h.close(); }
    await patient(() => fsp.rename(tmp, file));
  }
  const newTmp = () => `${TMP}${crypto.randomUUID().slice(0, 8)}`;
  // 옮길 파일을 프로젝트 폴더 안의 임시 폴더에 놓는다(같은 디스크여야 한 번에 옮겨진다)
  const copyIn = async (from: string, to: string) => { await fsp.mkdir(path.dirname(to), { recursive: true }); await fsp.copyFile(from, to); await fsp.chmod(to, 0o600); };

  // 옮겨 둔 것에 폴더가 있으면 그것 하나뿐인 원본이다. 두고 간다(파일은 keepOriginals 가 남겼다)
  const sweep = async (j: Journal) => {
    for (const t of j.tmp) {
      const dir = path.join(j.copy.projectPath, t), old = await fsp.readdir(path.join(dir, 'o'), { withFileTypes: true }).catch(() => []);
      if (!old.some((e) => e.isDirectory())) await removeTree(dir).catch(() => {});
    }
  };
  // 옮기기 직전이나 직후에 사용자가 고친 것은 임시 폴더에만 있다. before/ 로 옮겨 적고 그것을 "합치기 전"으로 친다. 여러 번 불러도 된다
  async function keepOriginals(j: Journal): Promise<Journal> {
    const root = j.copy.projectPath, before = beforeDir(j.copy.id, j.commit);
    let moved = false;
    const items = await each(j.items, async (i): Promise<Item> => {
      for (const t of j.tmp) for (const name of [`n-${asideName(i.path)}`, path.join('o', asideName(i.path))]) {
        const old = path.join(root, t, name), was = await stateOf(old);
        if (!was || same(was, i.after) || same(was, i.before)) continue;
        if (was.t === 'f') await copyIn(old, path.join(before, i.path));
        moved = true;
        return { ...i, before: was };
      }
      return i;
    });
    if (!moved) return j;
    await writeJournal({ ...j, items });
    return { ...j, items };
  }
  const folderOf = (j: Journal) => new Folder(j.copy.projectPath, new Set(j.items.filter((i) => i.before === null).map((i) => i.path)), j.items);
  // 합치기 전 내용이 아닌 파일. 못 읽는 것도 센다
  async function notBack(j: Journal, only?: string[]): Promise<string[]> {
    const folder = folderOf(j), out: string[] = [];
    for (const i of j.items) if (!only || only.includes(i.path)) {
      const cur = await folder.find(i.path).catch((): Found => 'blocked');
      if (cur === 'blocked' || !same(cur, i.before)) out.push(i.path);
    }
    return out;
  }

  // 합치기 전으로. strict 면 합친 뒤 달라진 파일이 하나라도 있을 때 아무것도 안 바꾼다. 아니면 그 파일만 둔다. 준 값 = 달라진 파일
  async function restore(first: Journal, strict: boolean): Promise<string[]> {
    const j = strict ? first : await keepOriginals(first);
    const root = j.copy.projectPath, before = beforeDir(j.copy.id, j.commit), mine = newTmp(), tmp = path.join(root, mine);
    const folder = folderOf(j), steps: Step[] = [], edited: string[] = [], unread: string[] = [];
    let why = '';
    for (const i of j.items) {
      let cur: Found;
      try { cur = await folder.find(i.path); } catch (e) { if (missing(e)) edited.push(i.path); else { unread.push(i.path); why ||= whyNot(e); } continue; }
      if (cur !== 'blocked' && same(cur, i.before)) continue;
      if (cur === 'blocked' || !(same(cur, i.after) || (!strict && cur === null))) { edited.push(i.path); continue; }
      steps.push({ path: i.path, from: cur, to: i.before, ...(i.before?.t === 'f' ? { src: path.join(before, i.path) } : {}) });
    }
    if (strict && edited.length) return edited;
    if (unread.length) throw new Undone(unread, `${names(unread)}: ${why}. 아무것도 바꾸지 않았다`, why, true);
    const work: Journal = { ...j, state: j.state === 'merged' ? 'undoing' : j.state, tmp: [...j.tmp, mine] };
    if (steps.length) {
      try {
        await writeJournal(work);
        await fsp.mkdir(tmp);
        for (const [n, s] of steps.entries()) {
          if (s.to?.t !== 'f') continue;
          const src = path.join(tmp, `s-${n}`);
          await copyIn(s.src!, src);
          if (await blobSha(src, (await fsp.stat(src)).size) !== s.to.sha) throw new Error('남겨 둔 파일이 망가졌다');
          s.src = src;
        }
        await opts.onStep?.('checked', '');
        await transact(root, tmp, steps, (d) => j.made.includes(d), opts.onStep);
      } catch (e: any) {
        if (e?.stuck?.length) await keepOriginals(work).catch(() => {}); // 못 남기면 임시 폴더에 그대로 있다. 다음에 다시 한다
        else if (!await isDir(root)) {               // 옮기기 전에 폴더가 사라졌다. 거기 남은 임시 폴더를 적어 둔다
          await writeJournal({ ...j, tmp: work.tmp }).catch(() => {});
          throw new Undone([], `폴더가 없다: ${root}`);
        } else {
          await removeTree(tmp).catch(() => {});
          await writeJournal(j).catch(() => {}); // 못 쓰면 다음에 recover 가 한다
        }
        throw e instanceof Undone ? e : new Undone([], `${say(e)}. 아무것도 바꾸지 않았다`, whyNot(e));
      }
    }
    try { await writeJournal({ ...work, state: 'undone', stuck: edited.length ? edited : undefined }); } catch (e) {
      throw new Undone([], `파일은 합치기 전으로 돌려놓았는데 그것을 적어 두지 못했다: ${say(e)}`, whyNot(e));
    }
    await sweep(work);
    return edited;
  }
  // 반쯤 바뀐 폴더를 합치기 전으로. 못 하면 폴더가 바뀐 채라는 것과 그 파일들을 던진다. 준 값 = 사용자가 고쳐서 둔 파일
  async function putBack(j: Journal): Promise<string[]> {
    try { return await restore(j, false); } catch (e) {
      const stuck = await notBack(j), why = whyNot(e);
      throw stuck.length ? new Undone(stuck, `합치기 전으로 돌려놓지 못해서 바뀐 채로 남은 파일이 있다: ${names(stuck)}. ${why}`, why, true, stuck) : e;
    }
  }
  // 앞의 합치기가 도중에 죽었으면 먼저 돌려놓는다
  async function settled(c: Copy, commit: string): Promise<Journal | null> {
    const j = await readJournal(c.id, commit);
    if (!j) return null;
    check(j.copy, j.commit);
    if (half(j)) { await putBack(j); return readJournal(c.id, commit); }
    return j;
  }
  const no = (conflicts: string[], message: string): NotMoved => ({ ok: false, conflicts, message });
  const failed = (e: unknown): NotMoved => (e instanceof Undone ? { ...no(e.conflicts, e.message), ...(e.blocked ? { blocked: true, why: e.why } : {}) } : no([], say(e)));
  // 도중에 멈춘 합치기나, 돌려놓을 때 사용자가 고쳐서 둔 파일이 남았나
  async function stuckNow(c: Copy, commit: string): Promise<Stuck | null | undefined> {
    const j = await readJournal(c.id, commit);
    if (!j || !(half(j) || j.stuck)) return null;
    if (!await isDir(c.projectPath)) return half(j) ? undefined : { files: j.stuck!, dir: beforeDir(c.id, commit) };
    const files = await notBack(j, half(j) ? undefined : j.stuck);
    return files.length ? { files, dir: beforeDir(c.id, commit) } : null;
  }
  const withStuck = async <T extends { ok: true } | NotMoved>(c: Copy, commit: string, res: T): Promise<T> => {
    const stuck = res.ok ? null : await stuckNow(c, commit).catch(() => null);
    return stuck ? { ...res, stuck } : res;
  };

  // 합칠 파일을 지금 폴더와 견준다. 아무것도 안 쓴다
  async function look(c: Copy, commit: string, done: Journal | null) {
    const root = c.projectPath;
    const es = await entries(c, commit, false), gone = new Set(es.filter((e) => e.op === 'delete').map((e) => e.path));
    const target = async (sha: string) => linkText((await git(c.gitDir, ['cat-file', 'blob', sha])).toString('utf8'));

    const outside: string[] = [], conflicts: string[] = [], unread: string[] = [], todo: { e: Entry; from: State; to: State }[] = [];
    let why = '';
    const folder = new Folder(root, gone, done?.items);
    for (const e of es) {
      const isLink = e.newMode === '120000', to = isLink ? await target(e.newSha) : '';
      if (!safePath(e.path) || !['000000', '100644', '100755', '120000'].includes(e.newMode) || (isLink && linkEscapes(e.path, to))) { outside.push(e.path); continue; }
      let cur: Found;
      try { cur = await folder.find(e.path); } catch (x) { if (missing(x)) conflicts.push(e.path); else { unread.push(e.path); why ||= whyNot(x); } continue; } // 못 읽는 파일은 덮어쓰지도 않는다
      if (cur === 'blocked') { conflicts.push(e.path); continue; }
      // 실행 권한은 워커가 바꿨을 때만 바꾼다. 나머지 권한은 지금 것을 둔다
      const wasX = e.oldMode === '100755', newX = e.newMode === '100755', keep = cur?.t === 'f' ? cur.mode : null;
      const x = keep !== null && e.oldMode.startsWith('100') && wasX === newX ? (keep & 0o100) !== 0 : newX;
      const mode = keep === null ? (x ? 0o777 : 0o666) & ~process.umask() : x ? keep | ((keep & 0o444) >> 2) : keep & ~0o111;
      const want: State = e.op === 'delete' ? null : isLink ? { t: 'l', to } : { t: 'f', sha: e.newSha, x, mode };
      if (same(cur, want)) continue;
      const asBase = e.op === 'add' ? cur === null : e.oldMode === '120000' ? cur?.t === 'l' && cur.to === await target(e.oldSha) : cur?.t === 'f' && cur.sha === e.oldSha;
      if (asBase) todo.push({ e, from: cur, to: want }); else conflicts.push(e.path);
    }
    return { outside, conflicts, unread, why, todo, folder };
  }
  // 지금 합치면 안 맞을 파일. 합치다 만 것이 있거나 폴더가 없으면 모르니 빈 목록
  async function clashesInner(c: Copy, commit: string): Promise<string[]> {
    if (!await isDir(c.projectPath)) return [];
    await knownCommit(c, commit);
    const j = await readJournal(c.id, commit);
    return j && half(j) ? [] : (await look(c, commit, j?.state === 'merged' ? j : null)).conflicts;
  }

  async function applyInner(c: Copy, commit: string): ReturnType<Copies['apply']> {
    const root = c.projectPath;
    if (!await isDir(root)) return no([], `폴더가 없다: ${root}`);
    await ensureRepo(c.gitDir);
    await knownCommit(c, commit);
    const prev = await settled(c, commit), done = prev?.state === 'merged' ? prev : null;
    if (prev) await sweep(prev);               // 폴더가 사라져서 못 치운 임시 폴더

    // 1. 모두 본다. 아직 아무것도 안 쓴다
    const { outside, conflicts, unread, why, todo, folder } = await look(c, commit, done);
    if (outside.length) return no(outside, `이 폴더에 둘 수 없는 이름이거나 폴더 밖을 가리키는 링크다: ${names(outside)}. 아무것도 바꾸지 않았다`);
    if (conflicts.length) return no(conflicts, `맡긴 뒤에 이 폴더에서 달라진 파일이다: ${names(conflicts)}. 아무것도 바꾸지 않았다`);
    if (unread.length) return failed(new Undone(unread, `${names(unread)}: ${why}. 아무것도 바꾸지 않았다`, why, true));
    if (!todo.length) { if (!done) await writeJournal({ version: 1, copy: c, commit, state: 'merged', tmp: [], made: [], items: [] }); return { ok: true }; }

    // 2. 바꿀 파일을 남기고, 새 내용을 임시 폴더에 다 만들어 놓는다. 디스크가 모자라면 여기서 멈춘다
    const mine = newTmp(), tmp = path.join(root, mine), j: Journal = { version: 1, copy: c, commit, state: 'applying', tmp: [mine], made: [], items: [] }, before = beforeDir(c.id, commit);
    let written = false;
    try {
      if (!done) await removeTree(before);
      for (const t of todo) if (t.from?.t === 'f') {
        const to = path.join(before, t.e.path);
        try { await copyIn(path.join(root, t.e.path), to); } catch (e) { throw missing(e) ? new Undone([t.e.path], `합치는 사이에 바뀌었다: ${t.e.path}. 아무것도 바꾸지 않았다`) : new Undone([t.e.path], `${t.e.path}: ${say(e)}. 아무것도 바꾸지 않았다`, whyNot(e), true); }
        if (await blobSha(to, (await fsp.stat(to)).size) !== t.from.sha) throw new Undone([t.e.path], `합치는 사이에 바뀌었다: ${t.e.path}. 아무것도 바꾸지 않았다`);
      }
      const paths = new Set(todo.map((t) => t.e.path));
      j.items = [...(done?.items.filter((i) => !paths.has(i.path)) ?? []), ...todo.map((t) => ({ path: t.e.path, before: t.from, after: t.to }))];
      const newDirs = [...new Set(todo.filter((t) => t.to !== null).flatMap((t) => parentsOf(t.e.path)))];
      j.made = [...new Set([...(done?.made ?? []), ...(await each(newDirs, async (d) => (await folder.hasDir(d) ? null : d))).filter((d) => d !== null)])];
      await writeJournal(j);
      written = true;
      await fsp.mkdir(tmp);
      await fsp.mkdir(path.join(tmp, 's'));
      const files = todo.filter((t) => t.to?.t === 'f');
      if (files.length) await withIndex(c.gitDir, async (index) => {
        const o = { index, workTree: path.join(tmp, 's') };
        await git(c.gitDir, ['update-index', '-z', '--add', '--index-info'], { ...o, input: joinZ(files.map((t) => `100644 ${t.e.newSha}\t${t.e.path}`)) });
        await git(c.gitDir, ['checkout-index', '-a', '-q'], o);
      });
      const steps = await each(todo, async (t): Promise<Step> => {
        if (t.to?.t !== 'f') return { path: t.e.path, from: t.from, to: t.to };
        const src = path.join(tmp, 's', t.e.path);
        if (await blobSha(src, (await fsp.stat(src)).size) !== t.to.sha) throw new Error('새 내용을 제대로 쓰지 못했다');
        return { path: t.e.path, from: t.from, to: t.to, src };
      });
      await opts.onStep?.('checked', '');

      // 3. 바꾼다
      await transact(root, tmp, steps, () => true, opts.onStep);
    } catch (e: any) {
      if (e?.stuck?.length) { await keepOriginals(j).catch(() => {}); return failed(e); } // 기록과 임시 폴더를 두면 다음에 다시 돌려놓는다
      if (written && !await isDir(root)) {
        // 파일을 옮기기 전에 사라졌다: 바꾼 것이 없다. 거기 남은 임시 폴더만 적어 둔다(sweep 이 치운다).
        // 하다 만 합치기로 두면 다음에 돌려놓는다면서 그사이 사용자가 한 일을 되돌린다
        await writeJournal(prev ? { ...prev, stuck: undefined, tmp: [...prev.tmp, mine] } : { ...j, state: 'undone', made: [], items: [] }).catch(() => {});
        return no([], `폴더가 없다: ${root}`);
      }
      await removeTree(tmp).catch(() => {});
      if (written) { if (prev) await writeJournal({ ...prev, stuck: undefined }); else await fsp.rm(journalFile(c.id, commit), { force: true }); }
      return e instanceof Undone ? failed(e) : no([], `${say(e)}. 아무것도 바꾸지 않았다`);
    }
    try { await writeJournal({ ...j, state: 'merged' }); } catch (e) { // 기록을 못 남기면 되돌리기도 못 한다
      try {
        const kept = await putBack(j);
        if (kept.length) throw new Undone(kept, '', '', true, kept); // 그 사이 사용자가 고친 파일은 두었다
      } catch (x) {
        if (x instanceof Undone && x.stuck.length) return failed(new Undone(x.stuck, `합쳤다는 기록을 쓰지 못했고(${say(e)}) 되돌리지도 못했다. 바뀐 채로 남은 파일이 있다: ${names(x.stuck)}`, `합쳤다는 기록을 쓰지 못했다. ${whyNot(e)}`, true, x.stuck));
      }
      return no([], `${say(e)}. 아무것도 바꾸지 않았다`);
    }
    await removeTree(tmp).catch(() => {});
    return { ok: true };
  }

  async function undoInner(c: Copy, commit: string): ReturnType<Copies['undo']> {
    try {
      if (!await isDir(c.projectPath)) return no([], `폴더가 없다: ${c.projectPath}`);
      const was = (await readJournal(c.id, commit))?.state, j = await settled(c, commit);
      if (was === 'undoing' && j?.state === 'undone') return { ok: true }; // 하다 만 되돌리기를 방금 마쳤다
      if (!j || j.state !== 'merged') return no([], '되돌릴 합치기가 없다');
      const edited = await restore(j, true);
      return edited.length ? no(edited, `합친 뒤에 달라진 파일이다: ${names(edited)}. 아무것도 바꾸지 않았다`) : { ok: true };
    } catch (e) {
      return failed(e);
    }
  }

  // 도중에 죽은 합치기를 돌려놓는다. only: 이 일의 것만
  async function recoverRuns(only?: string): Promise<string[]> {
    const left: string[] = [];
    for (const id of only ? [only] : await fsp.readdir(path.join(cfg, 'runs')).catch(() => [] as string[])) for (const f of await fsp.readdir(runDir(id)).catch(() => [] as string[])) {
      const commit = /^merge-([0-9a-f]{12})\.json$/.exec(f)?.[1];
      if (!commit) continue;
      const go = async (): Promise<void> => {
        const j = await readJournal(id, commit);
        if (!j) return;
        check(j.copy, j.commit);
        if (!half(j)) { if (only && j.stuck) { const s = await stuckNow(j.copy, j.commit); left.push(...(s === undefined ? j.stuck : s?.files ?? [])); } return sweep(j); } // 못 지우고 남은 임시 폴더
        if (!await isDir(j.copy.projectPath)) { left.push(...j.items.map((i) => i.path)); return; } // USB 를 뺐다. 다시 꽂으면 한다
        try { left.push(...await putBack(j)); } catch (e) { if (!(e instanceof Undone)) throw e; left.push(...e.stuck); }
      };
      if (only) { await go(); continue; }
      try { const j = await readJournal(id, commit); if (j) await locked(pathKey(gitDirOf(j.copy.projectId)), go); } catch { left.push(path.join(runDir(id), f)); }
    }
    return left;
  }

  return {
    create: (project, runId) => locked(pathKey(gitDirOf(project.id)), () => createInner(project, runId)).catch((e): { ok: false; problem: CopyProblem; message: string } => (e instanceof NoGit
      ? { ok: false, problem: 'no-git', message: e.message } : { ok: false, problem: 'git-failed', message: `복사본을 만들지 못했다: ${say(e)}` })),
    collect: (c) => inLock(c, () => collectInner(c)),
    changes: (c, commit, limit = SHOW_FILES) => inLock(c, () => changesInner(c, commit, limit), commit),
    diff: (c, commit, file) => inLock(c, () => diffInner(c, commit, file), commit),
    apply: (c, commit) => inLock(c, async () => withStuck(c, commit, await applyInner(c, commit).catch(failed)), commit),
    undo: (c, commit) => inLock(c, async () => withStuck(c, commit, await undoInner(c, commit)), commit),
    stuck: (c, commit) => inLock(c, () => stuckNow(c, commit), commit),
    clashes: (c, commit) => inLock(c, () => clashesInner(c, commit), commit),
    // 지우기 전에 한 번 더 거둔다. 부르는 쪽이 잊었거나 그 사이 바뀐 것도 남는다. 거두지 못하면 지우지 않는다
    removeDir: (c) => inLock(c, async () => {
      if (await lstat(c.dir) && !await lstat(own(c, c.id, 'removed'))) {
        await collectInner(c);
        await fsp.writeFile(own(c, c.id, 'removed'), ''); // 지우다 만 폴더를 "워커가 지웠다"로 거두지 않게
      }
      await wipeDir(c);
    }),
    // force: 돌려놓지 못한 파일의 원래 내용까지 버린다(사용자가 그러겠다고 했다)
    discard: (c, force = false) => inLock(c, async () => {
      const left = await recoverRuns(c.id).catch((e) => { if (force) return []; throw e; }); // 합치다 죽은 것이 있으면 원래 파일이 runs/ 에만 있을 수 있다
      if (left.length && !force) throw new Error(`합치기 전으로 돌려놓지 못한 파일이 있어 원래 내용을 남겨 두었다: ${names(left)} (${runDir(c.id)})`);
      await wipe(c);
      await removeTree(runDir(c.id));
    }),
    recover: () => recoverRuns(),
  };
}
