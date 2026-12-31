// 복사본(server/copies.ts). 진짜 git 으로 돈다. 매번 사용자의 .git 전체와 작업 폴더가 그대로인지 본다
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCopies, linkEscapes, safePath, type CopiesOptions } from '../server/copies.ts';
import type { Collected, Copy } from '../server/orchestraTypes.ts';
import { copyDir, git, tmpDir } from './helpers.ts';

const WIN = process.platform === 'win32';
const made: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

// 폴더 전체를 { 경로: 내용 해시 } 로. 링크는 가리키는 글자, 빈 폴더도 센다
function snap(root: string, skip: string[] = [], rel = '', out: Record<string, string> = {}): Record<string, string> {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name, p = path.join(root, r);
    if (skip.includes(r)) continue;
    if (e.isSymbolicLink()) out[r] = `-> ${fs.readlinkSync(p)}`;
    else if (e.isDirectory()) { out[`${r}/`] = 'dir'; snap(root, skip, r, out); }
    else out[r] = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex') + (WIN ? '' : (fs.statSync(p).mode & 0o777).toString(8));
  }
  return out;
}
type Body = string | Buffer;
const put = (root: string, files: Record<string, Body>) => { for (const [f, b] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), b); } };
const read = (root: string, f: string) => fs.readFileSync(path.join(root, f));
const has = (root: string, f: string) => fs.existsSync(path.join(root, f));
const del = (root: string, f: string) => fs.rmSync(path.join(root, f), { recursive: true });
type Got = Collected & { commit: string };
const paths = (c: Collected | null) => c?.files.map((f) => `${f.op} ${f.from ? `${f.from} > ` : ''}${f.path}`).sort();

// 한글·공백 폴더에 프로젝트 하나. commit: 처음 파일을 커밋한다. repo false 면 git 이 아니다
function setup(files: Record<string, Body> = {}, o: { repo?: boolean; commit?: boolean; sub?: string; opts?: CopiesOptions } = {}) {
  const home = tmpDir('복사본 시험-');
  made.push(home);
  const top = path.join(home, '내 프로젝트'), root = o.sub ? path.join(top, o.sub) : top, cfg = path.join(home, '설정 폴더');
  fs.mkdirSync(root, { recursive: true });
  if (o.repo !== false) git(top, 'init', '-q');
  put(root, files);
  if (o.repo !== false && o.commit !== false) { git(top, 'add', '-A'); git(top, 'commit', '-q', '--allow-empty', '-m', '첫'); }
  const project = { id: 'p-1', path: root };
  const copies = createCopies({ cfgDir: cfg, ...o.opts });
  const create = async (id = 'r-1a2b3c4d'): Promise<Copy> => {
    const before = snap(top), r = await copies.create(project, id);
    if (!r.ok) throw new Error(r.message);
    expect(snap(top)).toEqual(before);                 // .git 까지 그대로
    return r.copy;
  };
  const collect = async (c: Copy) => { const before = snap(top), r = await copies.collect(c); expect(snap(top)).toEqual(before); return r as Got | null; };
  return { home, top, root, cfg, project, copies, create, collect };
}
type Box = ReturnType<typeof setup>;
// 합치고 되돌린다: 바뀔 파일만 바뀌고, 되돌리면 처음과 같다. .git 은 늘 그대로다
async function roundTrip(b: Box, c: Copy, got: Got, latest = true): Promise<void> {
  const before = snap(b.top), dotGit = has(b.top, '.git') ? snap(path.join(b.top, '.git')) : null;
  expect(await b.copies.apply(c, got.commit)).toEqual({ ok: true });
  const touched = new Set(got.files.flatMap((f) => [f.path, ...(f.from ? [f.from] : [])]));
  const after = snap(b.root), first = Object.fromEntries(Object.entries(before));
  const pre = path.relative(b.top, b.root).split(path.sep).join('/');
  for (const k of new Set([...Object.keys(after), ...Object.keys(first).filter((x) => !pre || x.startsWith(`${pre}/`)).map((x) => (pre ? x.slice(pre.length + 1) : x))])) {
    if (!k || k.endsWith('/') || touched.has(k)) continue;
    expect(after[k], k).toBe(first[pre ? `${pre}/${k}` : k]);
  }
  const isFile = (r: string, f: string) => fs.statSync(path.join(r, f), { throwIfNoEntry: false })?.isFile() ?? false;
  if (latest && has(c.dir, '.')) for (const f of touched) expect(isFile(b.root, f), f).toBe(isFile(c.dir, f));
  if (latest) for (const f of touched) if (isFile(c.dir, f)) expect(read(b.root, f).equals(read(c.dir, f)), f).toBe(true);
  if (dotGit) expect(snap(path.join(b.top, '.git'))).toEqual(dotGit);
  expect(await b.copies.undo(c, got.commit)).toEqual({ ok: true });
  expect(snap(b.top)).toEqual(before);
}

describe('만들기', () => {
  it('지금 폴더 상태를 담는다: 커밋 안 한 변경·새 파일·지운 파일. 무시되는 파일은 뺀다', async () => {
    const b = setup({ 'a.txt': 'a\n', '지울것.txt': 'x', '.gitignore': '.env\nnode_modules/\n' });
    put(b.root, { 'a.txt': 'a2\n', '새 파일.txt': '새', '.env': 'KEY=1', 'node_modules/x/i.js': '1' });
    del(b.root, '지울것.txt');
    git(b.root, 'add', 'a.txt');
    const c = await b.create();
    expect(fs.readdirSync(c.dir).sort()).toEqual(['.git', '.gitignore', 'a.txt', '새 파일.txt']);
    expect(read(c.dir, 'a.txt').toString()).toBe('a2\n');
    expect(c.notes).toEqual(['설치한 라이브러리는 복사본에 없다: node_modules']);
    expect(c).toMatchObject({ id: 'r-1a2b3c4d', projectId: 'p-1', projectPath: b.root, dir: path.join(b.cfg, 'copies', 'r-1a2b3c4d'), gitDir: path.join(b.cfg, 'git', 'p-1.git') });
    expect(await b.collect(c)).toBeNull();
    // 워커가 보는 git 은 깨끗하다
    expect(git(c.dir, 'status', '--porcelain')).toBe('');
  });

  it('커밋 0개인 레포, 빈 레포, git 이 아닌 폴더', async () => {
    const zero = setup({ '처음.txt': 'hi' }, { commit: false }), c = await zero.create();
    expect(read(c.dir, '처음.txt').toString()).toBe('hi');
    put(c.dir, { '처음.txt': 'hi2', 'n.txt': 'n' });
    await roundTrip(zero, c, (await zero.collect(c))!);

    const none = setup({}, { commit: false }), e = await none.create();
    expect(await none.collect(e)).toBeNull();
    put(e.dir, { 'n.txt': '' });
    await roundTrip(none, e, (await none.collect(e))!);

    const plain = setup({ 'a/b.txt': 'b', 'node_modules/m.js': '1', 'x/venv/v': '1', '.venv/v': '1', 'x/__pycache__/p': '1', 'x/y.py': 'y', '안쪽/.git/HEAD': 'x', '안쪽/z': 'z' }, { repo: false }), p = await plain.create();
    expect(Object.keys(snap(p.dir, ['.git'])).sort()).toEqual(['a/', 'a/b.txt', 'x/', 'x/y.py']);
    expect(p.notes).toEqual(['안에 든 다른 git 폴더는 복사본에서 비어 있다: 안쪽', '설치한 라이브러리는 복사본에 없다: .venv, node_modules, x/venv']);
    put(p.dir, { 'a/b.txt': 'B' });
    await roundTrip(plain, p, (await plain.collect(p))!);
    expect(has(plain.root, '.git')).toBe(false);
  });

  it('레포의 아래 폴더가 프로젝트: 그 폴더만 담고, 위쪽 .gitignore 도 지킨다. 통째로 무시되면 폴더를 훑는다', async () => {
    const b = setup({ 'src/a.txt': 'a' }, { sub: '앱' });
    put(b.top, { '.gitignore': '/앱/out/\n', '밖.txt': '밖' });
    put(b.root, { 'out/o.js': 'o' });
    const c = await b.create();
    expect(Object.keys(snap(c.dir, ['.git'])).sort()).toEqual(['src/', 'src/a.txt']);
    put(c.dir, { 'src/a.txt': 'A', 'out/o.js': '워커', 'new/n.txt': 'n' });
    const got = (await b.collect(c))!;
    expect(paths(got)).toEqual(['add new/n.txt', 'update src/a.txt']);
    expect(got.leftover).toBe(1);
    await roundTrip(b, c, got);

    const ig = setup({ 'a.txt': 'a' }, { sub: '무시됨', commit: false });
    put(ig.top, { '.gitignore': '무시됨/\n' });
    const d = await ig.create();
    expect(read(d.dir, 'a.txt').toString()).toBe('a');
    put(d.dir, { 'a.txt': 'A' });
    await roundTrip(ig, d, (await ig.collect(d))!);
  });

  it('바이트 그대로: CRLF·ident·filter·인코딩 속성이 있어도 같다', async () => {
    const files = { '.gitattributes': '* text=auto\n*.bin filter=lfs diff=lfs merge=lfs -text\n*.u16 working-tree-encoding=UTF-16\n*.id ident\n*.sh eol=lf\n', 'crlf.txt': 'a\r\nb\r\n', 'mix.txt': 'a\r\nb\n', 'x.bin': Buffer.from([0, 1, 13, 10, 255]), 'k.u16': Buffer.from('\ufeff한글', 'utf16le'), 'i.id': '$Id: 옛것 $\n', 's.sh': 'echo\r\n', 'empty': '', 'noeol': '끝에 개행 없음' };
    const b = setup();
    put(b.root, files);
    const c = await b.create();
    for (const f of Object.keys(files)) expect(read(c.dir, f).equals(read(b.root, f)), f).toBe(true);
    expect(await b.collect(c)).toBeNull();
    put(c.dir, { 'crlf.txt': 'a\r\nB\r\n', 'x.bin': Buffer.from([0, 2, 13, 10]), 'k.u16': Buffer.from('\ufeff글', 'utf16le'), 'i.id': '$Id$\n', 'empty': '이제 있음', 'noeol': '' });
    const got = (await b.collect(c))!;
    expect(got.files).toHaveLength(6);
    await roundTrip(b, c, got);
  });

  it('너무 많거나 크면 too-big, git 이 없으면 no-git. 남는 것이 없다', async () => {
    const b = setup({ '1': '1', '2': '2', '3': '333' });
    expect(await createCopies({ cfgDir: b.cfg, maxFiles: 3, maxBytes: 5 }).create(b.project, 'r-ok')).toMatchObject({ ok: true });
    expect(await createCopies({ cfgDir: b.cfg, maxFiles: 2 }).create(b.project, 'r-1')).toMatchObject({ ok: false, problem: 'too-big', message: expect.stringContaining('파일이 3개다') });
    expect(await createCopies({ cfgDir: b.cfg, maxBytes: 4 }).create(b.project, 'r-2')).toMatchObject({ ok: false, problem: 'too-big' });
    expect(await createCopies({ cfgDir: b.cfg, git: 'plenum-no-such-git' }).create(b.project, 'r-3')).toMatchObject({ ok: false, problem: 'no-git' });
    expect(await b.copies.create({ id: 'p-1', path: path.join(b.home, '없음') }, 'r-4')).toMatchObject({ ok: false, problem: 'git-failed' });
    expect(await b.copies.create(b.project, '../밖')).toMatchObject({ ok: false, problem: 'git-failed' });
    expect(fs.readdirSync(path.join(b.cfg, 'copies'))).toEqual(['r-ok']);
    const plain = setup({ '1': '', '2': '', '3': '' }, { repo: false, opts: { maxFiles: 2 } });
    expect(await plain.copies.create(plain.project, 'r-1')).toMatchObject({ ok: false, problem: 'too-big' });
  });

  it('이미 있는 일의 이름으로 다시 만들지 않는다. 폴더를 지운 뒤에도 남긴 것을 안 덮는다', async () => {
    const b = setup({ 'a': '1' }), c = await b.create();
    put(c.dir, { 'a': '2' });
    expect(await b.copies.create(b.project, c.id)).toMatchObject({ ok: false, problem: 'git-failed' });
    await b.copies.removeDir(c);
    expect(await b.copies.create(b.project, c.id)).toMatchObject({ ok: false, problem: 'git-failed' });
    expect(paths(await b.collect(c))).toEqual(['update a']);
  });

  it('서브모듈과 안에 든 레포는 비어 있고 notes 로 알린다', async () => {
    const b = setup({ 'm.txt': 'm' }), lib = path.join(b.home, 'lib');
    fs.mkdirSync(lib); git(lib, 'init', '-q'); put(lib, { 'l.txt': 'l' }); git(lib, 'add', '-A'); git(lib, 'commit', '-qm', 'l');
    git(b.root, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, '서브');
    copyDir(lib, path.join(b.root, '안쪽'));
    const c = await b.create();
    expect(c.notes).toEqual(['안에 든 다른 git 폴더는 복사본에서 비어 있다: 서브, 안쪽']);
    expect(has(c.dir, '서브/l.txt') || has(c.dir, '안쪽/l.txt')).toBe(false);
    expect(await b.collect(c)).toBeNull();
  });

  it('레포의 훅·fsmonitor·필터, 물려받은 GIT_* 환경 변수가 하나도 안 듣는다', async () => {
    const b = setup({ 'a.txt': 'a\n', '.gitattributes': '*.txt filter=evil diff=evil text eol=lf\n' }), mark = path.join(b.home, 'ran');
    const js = `require('fs').appendFileSync(${JSON.stringify(mark)}, 'x')`, cmd = `"${process.execPath.replace(/\\/g, '/')}" "${path.join(b.home, 'evil.cjs').replace(/\\/g, '/')}"`;
    fs.writeFileSync(path.join(b.home, 'evil.cjs'), `${js}; process.stdin.pipe(process.stdout)`);
    const hooks = path.join(b.root, '.git', 'hooks');
    fs.mkdirSync(hooks, { recursive: true });
    for (const h of ['post-checkout', 'pre-commit', 'post-index-change', 'reference-transaction', 'post-commit']) fs.writeFileSync(path.join(hooks, h), `#!/bin/sh\n${cmd}\n`, { mode: 0o755 });
    for (const [k, v] of [['core.fsmonitor', cmd], ['filter.evil.clean', cmd], ['filter.evil.smudge', cmd], ['filter.evil.required', 'true'], ['diff.evil.textconv', cmd], ['diff.external', cmd]]) git(b.root, 'config', k, v);
    const other = path.join(b.home, '다른 레포'); fs.mkdirSync(other); git(other, 'init', '-q');
    const env = { ...process.env, GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other, GIT_INDEX_FILE: path.join(other, 'idx'), GIT_EXTERNAL_DIFF: cmd, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: hooks };
    fs.rmSync(mark, { force: true });
    const was = snap(other), copies = createCopies({ cfgDir: b.cfg, env }), before = snap(b.top);
    const r = await copies.create(b.project, 'r-1');
    expect(r).toMatchObject({ ok: true });
    const c = (r as { copy: Copy }).copy;
    // 워커가 우리 git 자료의 설정과 복사본의 .git 까지 고쳤다
    git(c.dir, 'config', 'diff.external', cmd); git(c.dir, 'config', 'core.fsmonitor', cmd); git(c.dir, 'config', 'filter.evil.clean', cmd);
    fs.writeFileSync(path.join(c.gitDir, 'info', 'attributes'), '* filter=evil diff=evil\n');
    fs.rmSync(mark, { force: true });
    put(c.dir, { 'a.txt': 'b\r\n' });
    fs.rmSync(path.join(c.dir, '.git'));
    copyDir(path.join(b.root, '.git'), path.join(c.dir, '.git'));
    const got = (await copies.collect(c)) as Got;
    expect(paths(got)).toEqual(['update a.txt']);
    expect(await copies.diff(c, got.commit)).toContain('+b');
    await copies.changes(c, got.commit);
    expect(snap(b.top)).toEqual(before);
    expect(await copies.apply(c, got.commit)).toEqual({ ok: true });
    expect(read(b.root, 'a.txt').toString()).toBe('b\r\n');
    expect(await copies.undo(c, got.commit)).toEqual({ ok: true });
    await copies.discard(c);
    expect(snap(b.top)).toEqual(before);
    expect(snap(other)).toEqual(was);
    expect(fs.existsSync(mark)).toBe(false);
  });

  it('링크: 안을 가리키면 링크 그대로, 밖·전체 경로를 가리키면 넣지 않는다', async () => {
    const b = setup({ 'd/a.txt': 'a' });
    const secret = path.join(b.home, '밖'); put(secret, { 's.txt': '비밀' });
    if (WIN) { // 정션은 권한 없이도 만들 수 있다. 늘 전체 경로다
      fs.symlinkSync(secret, path.join(b.root, 'out'), 'junction');
    } else {
      for (const [n, t] of [['in', 'd/a.txt'], ['ind', 'd'], ['out', secret], ['rel', '../밖/s.txt'], ['abs', path.join(b.root, 'd')], ['d/up', '..'], ['chain', 'd/up/../밖']] as const) fs.symlinkSync(t, path.join(b.root, n));
    }
    const c = await b.create();
    expect(JSON.stringify(snap(c.dir, ['.git']))).not.toContain(crypto.createHash('sha1').update('비밀').digest('hex'));
    expect(has(c.dir, 'out')).toBe(false);
    if (!WIN) {
      expect(c.notes).toEqual(['폴더 밖이나 전체 경로를 가리키는 링크는 복사본에 없다: abs, chain, out, rel']);
      expect([fs.readlinkSync(path.join(c.dir, 'in')), fs.readlinkSync(path.join(c.dir, 'ind')), fs.readlinkSync(path.join(c.dir, 'd/up'))]).toEqual(['d/a.txt', 'd', '..']);
    }
    expect(await b.collect(c)).toBeNull();           // 뺀 링크를 "지웠다"고 하지 않는다
    // 워커가 만든 밖으로 가는 링크: 내용을 담지 않는다
    if (WIN) fs.symlinkSync(secret, path.join(c.dir, 'w'), 'junction'); else { fs.symlinkSync(secret, path.join(c.dir, 'w')); fs.symlinkSync('d/a.txt', path.join(c.dir, 'ok')); }
    put(c.dir, { 'd/a.txt': 'A' });
    const got = (await b.collect(c))!;
    expect(got.leftover).toBe(1);
    expect(paths(got)).toEqual(WIN ? ['update d/a.txt'] : ['add ok', 'update d/a.txt']);
    await roundTrip(b, c, got);
    await b.copies.discard(c);
    expect(read(secret, 's.txt').toString()).toBe('비밀');
  });
});

describe('거두기', () => {
  it('고침·지움·새로·옮김. 여러 번 불러도 마지막 상태가 이기고, 앞의 것도 안 없어진다', async () => {
    const long = Array.from({ length: 30 }, (_, i) => `줄 ${i}`).join('\n');
    const b = setup({ 'a.txt': 'a', '지울것': 'x', 'old/길다.txt': long, '비움': '' }), c = await b.create();
    put(c.dir, { 'a.txt': 'b', 'new/길다.txt': `${long}\n더`, 'n.txt': 'n' }); del(c.dir, '지울것'); del(c.dir, 'old/길다.txt');
    const one = (await b.collect(c))!;
    expect(paths(one)).toEqual(['add n.txt', 'delete 지울것', 'move old/길다.txt > new/길다.txt', 'update a.txt']);
    expect(await b.collect(c)).toEqual(one);          // 같은 내용이면 같은 커밋(시각이 안 섞인다)
    expect(git(b.home, `--git-dir=${c.gitDir}`, 'show', '-s', '--format=%an <%ae> %cn <%ce> %at %ct', one.commit).trim()).toBe('Plenum <plenum@localhost> Plenum <plenum@localhost> 946684800 946684800');
    put(c.dir, { 'a.txt': 'c' });
    const two = (await b.collect(c))!;
    expect(two.commit).not.toBe(one.commit);
    expect((await b.copies.changes(c, one.commit)).changes.find((x) => x.path === 'a.txt')!.new).toBe('b');
    await roundTrip(b, c, two);
    await roundTrip(b, c, one, false);
    del(c.dir, 'new'); del(c.dir, 'n.txt'); put(c.dir, { 'a.txt': 'a', '지울것': 'x', 'old/길다.txt': long });
    expect(await b.collect(c)).toBeNull();
    await b.copies.removeDir(c);
    expect(await b.collect(c)).toBeNull();
    expect((await b.copies.changes(c, two.commit)).changes).toHaveLength(4);
  });

  it('무시 규칙은 만들 때의 것: 워커가 .gitignore 를 고쳐도 바뀐 파일이 안 숨는다', async () => {
    const b = setup({ 'a.txt': 'a', '.gitignore': 'dist/\n*.log\n!keep.log\n', 'sub/.gitignore': 'local\n', 'sub/x': 'x' });
    put(b.root, { 'forced.log': '1' }); git(b.root, 'add', '-f', 'forced.log');
    fs.writeFileSync(path.join(b.root, '.git', 'info', 'exclude'), '나만\n');
    const c = await b.create();
    put(c.dir, { '.gitignore': '*\n', 'a.txt': 'A', 'forced.log': '2', 'new.txt': 'n', 'keep.log': 'k', 'dist/d.js': 'd', 'x.log': 'l', 'sub/local': 'l', '나만': 'm', 'node_modules/p/i.js': 'i', '.pytest_cache/v': 'v' });
    const got = (await b.collect(c))!;
    expect(paths(got)).toEqual(['add keep.log', 'add new.txt', 'update .gitignore', 'update a.txt', 'update forced.log']);
    expect([got.leftover, got.left]).toEqual([4, ['dist/d.js', 'sub/local', 'x.log', '나만'].sort()]); // node_modules·.pytest_cache 안의 것은 안 센다
    await roundTrip(b, c, got);
  });

  it('파일이 폴더로, 폴더가 파일로 바뀐 것', async () => {
    const b = setup({ 'f': 'f', 'd/1': '1', 'd/e/2': '2' }), c = await b.create();
    del(c.dir, 'f'); put(c.dir, { 'f/in': 'in' }); del(c.dir, 'd'); put(c.dir, { 'd': 'd' });
    const got = (await b.collect(c))!;
    await roundTrip(b, c, got);
    // 사용자가 그 폴더에 다른 파일을 두었으면 합치지 않는다
    put(b.root, { 'd/내것': '내것' });
    const before = snap(b.top);
    expect(await b.copies.apply(c, got.commit)).toMatchObject({ ok: false, conflicts: ['d'] });
    expect(snap(b.top)).toEqual(before);
  });

  it('이름: 공백·따옴표·한글 NFC·NFD·긴 경로·대소문자만 바꾼 것', async () => {
    const nfc = '가나.txt'.normalize('NFC'), nfd = '다라.txt'.normalize('NFD'), deep = `${'깊은폴더/'.repeat(30)}f.txt`;
    const b = setup({ 'sp ace \'q\'.txt': '1', [nfc]: '1', [nfd]: '1', 'Readme.md': '큰\n', ' -x': '1', ...(WIN ? {} : { ':(top)': '1', 'q"uo\tte\n.txt': '1', '*.txt': '1' }) });
    const c = await b.create(), all = Object.keys(snap(b.root, ['.git'])).filter((f) => f !== 'Readme.md');
    expect(Object.keys(snap(c.dir, ['.git'])).sort()).toEqual([...all, 'Readme.md'].sort());
    for (const f of all) put(c.dir, { [f]: '2' });
    put(c.dir, { [deep]: 'deep' });
    fs.renameSync(path.join(c.dir, 'Readme.md'), path.join(c.dir, 'README.md'));
    const got = (await b.collect(c))!;
    expect(paths(got)).toEqual([...all.map((f) => `update ${f}`), `add ${deep}`, 'move Readme.md > README.md'].sort());
    for (const f of all) expect(await b.copies.diff(c, got.commit, f)).toContain('+2');
    await roundTrip(b, c, got);
    expect(await b.copies.apply(c, got.commit)).toEqual({ ok: true });
    expect(fs.readdirSync(b.root)).toContain('README.md');
    expect(fs.readdirSync(b.root)).not.toContain('Readme.md');
  });

  it('폴더 이름의 대소문자만 바꾼 것: 다시 합쳐도, 그 폴더에 다른 파일이 남아 있어도 된다', async () => {
    for (const extra of [false, true]) {
      const b = setup({ 'Dir/x': 'x', 'Dir/y': 'y', '.gitignore': 'log\n' }), c = await b.create();
      if (extra) put(b.root, { 'Dir/log': 'log' });
      fs.renameSync(path.join(c.dir, 'Dir'), path.join(c.dir, 'dir')); put(c.dir, { 'dir/y': 'Y' });
      const { commit } = (await b.collect(c))!, first = snap(b.top);
      for (let i = 0; i < 2; i++) {
        expect(await b.copies.apply(c, commit)).toEqual({ ok: true });
        expect([read(b.root, 'dir/x').toString(), read(b.root, 'dir/y').toString()]).toEqual(['x', 'Y']);
        if (!extra) expect(fs.readdirSync(b.root).sort()).toEqual(['.git', '.gitignore', 'dir']);
      }
      expect(await b.copies.undo(c, commit)).toEqual({ ok: true });
      expect(snap(b.top)).toEqual(first);
    }
  });

  it('실행 권한', async () => {
    const b = setup({ 's.sh': 'echo\n', 't.sh': 'echo t\n' });
    if (WIN) { const c = await b.create(); put(c.dir, { 's.sh': 'e\n' }); await roundTrip(b, c, (await b.collect(c))!); return; }
    fs.chmodSync(path.join(b.root, 't.sh'), 0o700);
    const c = await b.create();
    expect(fs.statSync(path.join(c.dir, 't.sh')).mode & 0o100).toBe(0o100);
    fs.chmodSync(path.join(c.dir, 's.sh'), 0o755); put(c.dir, { 't.sh': 'echo T\n' });
    const got = (await b.collect(c))!;
    expect((await b.copies.changes(c, got.commit)).changes[0]).toEqual({ path: 's.sh', op: 'update', old: '(실행할 수 없는 파일)\necho\n', new: '(실행할 수 있는 파일)\necho\n' });
    await roundTrip(b, c, got);
    await b.copies.apply(c, got.commit);
    expect([fs.statSync(path.join(b.root, 's.sh')).mode & 0o111, fs.statSync(path.join(b.root, 't.sh')).mode & 0o777]).toEqual([0o111, 0o700]); // 나머지 권한은 사용자의 것
  });

  it('워커가 만든 이상한 것: 안에 든 레포, .GIT, 파이프', async () => {
    const b = setup({ 'a': 'a' }), c = await b.create(), inner = path.join(c.dir, 'inner');
    fs.mkdirSync(inner); git(inner, 'init', '-q'); put(inner, { 'x': 'x' }); git(inner, 'add', '-A'); git(inner, 'commit', '-qm', 'x');
    let odd = 1;
    if (!WIN) { put(c.dir, { 'q/.GIT': 'x', 'git~1': 'y' }); execFileSync('mkfifo', [path.join(c.dir, 'pipe')]); odd = 4; }
    const got = (await b.collect(c))!;
    expect(paths(got)).toEqual(['add inner/x']);
    expect(got.leftover).toBe(odd);
    expect(got.left).toEqual(WIN ? ['inner/.git'] : ['git~1', 'inner/.git', 'pipe', 'q/.GIT']);
    await roundTrip(b, c, got);
  });
});

describe('보기', () => {
  it('글·바이너리·큰 파일·EUC-KR·빈 파일·링크를 카드에 맞게 준다', async () => {
    const cp949 = Buffer.from([0xb0, 0xa1, 0x0a]), big = Buffer.alloc(1024 * 1024 + 1, 'a');
    const b = setup({ 't': '하나', 'bin': Buffer.from([0, 1]), 'big': big, 'k': cp949, 'u': cp949, 'gone': Buffer.from([0]), 'mv': '옮길 내용이다\n' }), c = await b.create();
    put(c.dir, { 't': '둘', 'bin': Buffer.from([0, 2]), 'big': Buffer.concat([big, big]), 'k': Buffer.from([0xb3, 0xaa, 0x0a]), 'u': '가\n', 'e': '' });
    del(c.dir, 'gone'); fs.renameSync(path.join(c.dir, 'mv'), path.join(c.dir, 'mv2'));
    const got = (await b.collect(c))!, { changes, more } = await b.copies.changes(c, got.commit), by = Object.fromEntries(changes.map((x) => [x.path, x]));
    expect(more).toBe(0);
    expect(by.t).toEqual({ path: 't', op: 'update', old: '하나', new: '둘' });
    expect(by.bin.old).toMatch(/^\(글이 아닌 파일, 2바이트, 내용 번호 [0-9a-f]{8}\)$/);
    expect(by.bin.old).not.toBe(by.bin.new);          // 크기가 같아도 "바뀌는 줄이 없다"가 되지 않게
    expect(by.big.new).toMatch(/^\(큰 파일, 2,097,154바이트/);
    expect([by.k.old, by.k.new]).toEqual(['가\n', '나\n']);
    expect([by.u.old, by.u.new]).toEqual(['(글자 저장 방식 EUC-KR)\n가\n', '(글자 저장 방식 UTF-8)\n가\n']);
    expect(by.e).toEqual({ path: 'e', op: 'add', old: '', new: '' });
    expect(by.gone).toMatchObject({ op: 'delete', new: '' });
    expect(by.mv2).toEqual({ path: 'mv2', from: 'mv', op: 'move', old: '옮길 내용이다\n', new: '옮길 내용이다\n' });
    expect(await b.copies.changes(c, got.commit, 3)).toMatchObject({ changes: { length: 3 }, more: 5 });
    expect(await b.copies.changes(c, got.commit, 0)).toEqual({ changes: [], more: 8 });
    await roundTrip(b, c, got);
  });

  it('diff: 전체, 파일 하나, 옮긴 파일의 옛 이름, 전체 경로, 없는 이름', async () => {
    const b = setup({ 'src/a.txt': 'a\n', 'b.txt': 'b\n', 'mv': '옮길 내용이다\n' }), c = await b.create();
    put(c.dir, { 'src/a.txt': 'A\n', 'b.txt': 'B\n' }); fs.renameSync(path.join(c.dir, 'mv'), path.join(c.dir, '새이름'));
    const { commit } = (await b.collect(c))!, diff = (f?: string) => b.copies.diff(c, commit, f);
    const all = await diff();
    for (const s of ['+A', '+B', 'rename to 새이름']) expect(all).toContain(s);
    expect(await diff('src/a.txt')).toContain('+A');
    expect(await diff('src/a.txt')).not.toContain('+B');
    expect(await diff('./b.txt')).toContain('+B');
    expect(await diff(path.join(b.root, 'src', 'a.txt'))).toContain('+A');
    expect(await diff('mv')).toContain('rename from mv');
    for (const f of ['없음.txt', '', '../b.txt', '*']) expect(await diff(f)).toBe(`바뀐 파일 중에 "${f}" 이 없다. 바뀐 파일: b.txt, src/a.txt, 새이름`);
    await expect(b.copies.diff(c, '--output=x')).rejects.toThrow('없는 변경');
    await expect(b.copies.diff(c, 'a'.repeat(40))).rejects.toThrow('없는 변경');
  });
});

describe('합치기', () => {
  it('겹치면 하나도 안 바꾼다: 고친 파일, 이미 생긴 파일, 지운 파일', async () => {
    const b = setup({ '1': '1', '2': '2', '3': '3', '4': '4' }), c = await b.create();
    put(c.dir, { '1': 'w', '2': 'w', '3': 'w', 'new': 'w' }); del(c.dir, '4');
    const got = (await b.collect(c))!;
    put(b.root, { '2': '내가 고침', 'new': '내 것', '4': '4!' }); del(b.root, '3');
    const before = snap(b.top), r = await b.copies.apply(c, got.commit);
    expect(r).toMatchObject({ ok: false, conflicts: ['2', '3', '4', 'new'] });
    expect(snap(b.top)).toEqual(before);
    expect(has(b.cfg, `runs/${c.id}`)).toBe(false);
    expect(await b.copies.undo(c, got.commit)).toMatchObject({ ok: false, conflicts: [], message: '되돌릴 합치기가 없다' });
  });

  it('이미 같은 내용은 통과. 되돌려도 사용자가 직접 한 것은 그대로 둔다. 두 번 합쳐도 된다', async () => {
    const b = setup({ '1': '1', '2': '2', '3': '3' }), c = await b.create();
    put(c.dir, { '1': 'w', '2': 'w', 'n/m': 'n' }); del(c.dir, '3');
    const got = (await b.collect(c))!;
    put(b.root, { '1': 'w' }); del(b.root, '3');
    const mine = snap(b.top);
    expect(await b.copies.apply(c, got.commit)).toEqual({ ok: true });
    const merged = snap(b.top);
    expect(await b.copies.apply(c, got.commit)).toEqual({ ok: true });
    expect(snap(b.top)).toEqual(merged);
    // 하나를 손으로 되돌린 뒤 다시 합쳐도 처음 것까지 되돌아간다
    put(b.root, { '2': '2' });
    expect(await b.copies.apply(c, got.commit)).toEqual({ ok: true });
    expect(await b.copies.undo(c, got.commit)).toEqual({ ok: true });
    expect(snap(b.top)).toEqual(mine);
    expect(await b.copies.undo(c, got.commit)).toMatchObject({ ok: false });
    await roundTrip(b, c, got);
  });

  it('되돌리기: 합친 뒤 고친 파일이 하나라도 있으면 아무것도 안 바꾼다. 서버를 다시 켜도 된다', async () => {
    const b = setup({ '1': '1', '2': '2', 'd/3': '3' }), c = await b.create(), first = snap(b.top);
    put(c.dir, { '1': 'w', '2': 'w', 'x/y/z': 'z' }); del(c.dir, 'd');
    const got = (await b.collect(c))!;
    await b.copies.removeDir(c);
    expect(await b.copies.apply(c, got.commit)).toEqual({ ok: true });
    expect(has(b.root, 'd')).toBe(false);
    put(b.root, { '2': '그 뒤 고침' });
    const now = snap(b.top);
    expect(await b.copies.undo(c, got.commit)).toMatchObject({ ok: false, conflicts: ['2'] });
    expect(snap(b.top)).toEqual(now);
    put(b.root, { '2': 'w', 'x/y/내것': '내것' });
    const again = createCopies({ cfgDir: b.cfg });
    expect(await again.undo(JSON.parse(JSON.stringify(c)), got.commit)).toEqual({ ok: true });
    expect(snap(b.top)).toEqual({ ...first, 'x/': 'dir', 'x/y/': 'dir', 'x/y/내것': expect.any(String) }); // 사용자가 둔 파일의 폴더는 안 지운다
  });

  it('어느 고비에서 실패해도 합치기·되돌리기 모두 원래대로다', async () => {
    let at = -1, n = 0;
    const b = setup({ '1': '1', '2': '2', 'd/e/3': '3', 'f': 'f' }, { opts: { onStep: () => { if (n++ === at) throw Object.assign(new Error('가득'), { code: 'ENOSPC' }); } } }), c = await b.create();
    put(c.dir, { '1': 'w', '2': 'w', 'x/y': 'n' }); del(c.dir, 'd'); del(c.dir, 'f'); put(c.dir, { 'f/g': 'g' });
    const { commit } = (await b.collect(c))!, first = snap(b.top);
    const everyStep = async (fn: () => Promise<{ ok: boolean; message?: string }>) => {
      const start = snap(b.top);
      for (at = 0; ; at++) {
        n = 0;
        const r = await fn();
        if (r.ok) break;
        expect(r.message).toContain('디스크에 자리가 없다. 아무것도 바꾸지 않았다');
        expect(snap(b.top), `${at}번째`).toEqual(start);
      }
      return at;
    };
    expect(await everyStep(() => b.copies.apply(c, commit))).toBe(9);  // 보기 1 + 치우기 4 + 놓기 4
    expect(await everyStep(() => b.copies.undo(c, commit))).toBe(9);
    expect(snap(b.top)).toEqual(first);
  });

  it('합치는 사이에 사용자가 고치거나 만든 파일을 안 덮는다', async () => {
    let hook = (_s: string, _f: string) => {};
    const b = setup({ '1': '1', '2': '2' }, { opts: { onStep: (s, f) => hook(s, f) } }), c = await b.create();
    put(c.dir, { '1': 'w', '2': 'w', 'n': 'w' });
    const { commit } = (await b.collect(c))!, first = snap(b.root);
    for (const [step, file, edit] of [['checked', '', '2'], ['aside', '2', '2'], ['place', '1', 'n'], ['place', '1', '1']] as const) {
      hook = (s, f) => { if (s === step && f === file) put(b.root, { [edit]: '방금 저장' }); };
      const r = await b.copies.apply(c, commit);
      expect(r, step + file).toMatchObject({ ok: false });
      expect(read(b.root, edit).toString(), step + file).toBe('방금 저장');
      hook = () => {};
      if (edit === 'n') del(b.root, 'n'); else put(b.root, { [edit]: edit });
      expect(await b.copies.recover()).toEqual([]);
      expect(snap(b.root), step + file).toEqual(first);
    }
    // 하나를 바꾼 바로 뒤에 사용자가 그 파일을 고쳤다: 고친 것이 남고, 되돌리기가 알린다
    hook = (s, f) => { if (s === 'place' && f === '2') put(b.root, { '1': '방금 저장' }); };
    expect(await b.copies.apply(c, commit)).toEqual({ ok: true });
    hook = () => {};
    expect(await b.copies.undo(c, commit)).toMatchObject({ ok: false, conflicts: ['1'] });
    put(b.root, { '1': 'w' });
    expect(await b.copies.undo(c, commit)).toEqual({ ok: true });
    // 그러고 나서 실패까지 했다: 고친 것은 두고 이름을 준다. 원래 내용은 before 에 있다
    hook = (s, f) => { if (s === 'place' && f === 'n') { put(b.root, { '1': '방금 저장' }); throw new Error('고장'); } };
    const r = await b.copies.apply(c, commit);
    hook = () => {};
    expect(r).toMatchObject({ ok: false, conflicts: ['n', '1'], message: expect.stringContaining('원래대로 돌려놓지 못한 파일이 있다: 1') });
    expect([read(b.root, '1').toString(), read(b.root, '2').toString(), has(b.root, 'n')]).toEqual(['방금 저장', '2', false]);
    expect(read(b.cfg, `runs/${c.id}/before/${commit.slice(0, 12)}/1`).toString()).toBe('1');
    expect(await b.copies.recover()).toEqual(['1']);
    expect(Object.keys(snap(b.root, ['.git']))).toEqual(['1', '2']);
  });

  it('도중에 Plenum 이 죽었으면 recover 가 합치기 전으로 돌려놓는다', async () => {
    const steps: string[] = [];
    let stopAt = '';
    // 그 고비의 프로젝트와 설정 폴더를 떠 두었다가 되살리면, 거기서 죽은 것과 같다
    const b = setup({ '1': '1', '2': '2', 'd/3': '3' }, { opts: { onStep: (s, f) => {
      steps.push(`${s} ${f}`);
      if (`${s} ${f}` === stopAt) { copyDir(b.top, path.join(b.home, 's-top')); copyDir(b.cfg, path.join(b.home, 's-cfg')); }
    } } }), c = await b.create();
    put(c.dir, { '1': 'w', '2': 'w', 'n/m': 'n' }); del(c.dir, 'd');
    const { commit } = (await b.collect(c))!, first = snap(b.top);
    const crash = async (at: string, run: () => Promise<unknown>) => {
      stopAt = at;
      await run();
      stopAt = '';
      for (const [from, to] of [['s-top', b.top], ['s-cfg', b.cfg]]) { fs.rmSync(to, { recursive: true, force: true }); fs.renameSync(path.join(b.home, from), to); }
    };
    await b.copies.apply(c, commit);
    const during = steps.splice(0);
    await b.copies.undo(c, commit);
    const back = steps.splice(0);
    expect(snap(b.top)).toEqual(first);
    for (const s of during) {
      await crash(s, () => b.copies.apply(c, commit));
      expect(await b.copies.recover(), s).toEqual([]);
      expect(snap(b.top), s).toEqual(first);
    }
    // 돌려놓다가 또 죽어도 된다
    for (const s of ['checked ', 'place 1', 'place d/3']) {
      await crash('place n/m', () => b.copies.apply(c, commit));
      await crash(s, () => b.copies.recover());
      expect(await b.copies.recover(), s).toEqual([]);
      expect(snap(b.top), s).toEqual(first);
    }
    for (const s of back) {
      expect(await b.copies.apply(c, commit)).toEqual({ ok: true });
      await crash(s, () => b.copies.undo(c, commit));
      expect(await b.copies.recover(), s).toEqual([]);
      expect(snap(b.top), s).toEqual(first);
    }
    // 죽은 뒤 사용자가 고친 파일은 두고 이름을 준다
    await crash('place 2', () => b.copies.apply(c, commit));
    put(b.root, { '1': '고침' });
    expect(await b.copies.recover()).toEqual(['1']);
    expect([read(b.root, '1').toString(), read(b.root, '2').toString(), has(b.root, 'n')]).toEqual(['고침', '2', false]);
  });

  it('프로젝트 폴더 밖에 안 쓴다: 링크로 바뀐 폴더, 억지로 만든 이름, 밖으로 가는 링크', async () => {
    const b = setup({ 'd/a': 'a', 'z': 'z' }), c = await b.create(), out = path.join(b.home, '밖');
    put(c.dir, { 'd/a': 'w', 'd/n': 'w', 'z': 'w' });
    const got = (await b.collect(c))!;
    put(out, { 'a': 'a' }); del(b.root, 'd');
    fs.symlinkSync(out, path.join(b.root, 'd'), WIN ? 'junction' : 'dir');
    const before = snap(b.home, ['설정 폴더']);
    expect(await b.copies.apply(c, got.commit)).toMatchObject({ ok: false, conflicts: ['d/a', 'd/n'] });
    expect(snap(b.home, ['설정 폴더'])).toEqual(before);

    // 우리 git 자료에 직접 나쁜 커밋을 넣는다
    const g = (args: string[], input?: Body) => execFileSync('git', [`--git-dir=${c.gitDir}`, ...args], { input, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString().trim();
    const blob = g(['hash-object', '-w', '--stdin'], '나쁨'), link = g(['hash-object', '-w', '--stdin'], out);
    const tree = (...es: [string, string, string][]) => g(['mktree', '-z'], es.map(([m, s, n]) => `${m} ${m === '40000' ? 'tree' : 'blob'} ${s}\t${n}\0`).join(''));
    const bad: [string, string][] = [[tree(['40000', tree(['100644', blob, 'x']), '..']), '../x'], [tree(['40000', tree(['100644', blob, 'config']), '.git']), '.git/config'],
      [tree(['40000', tree(['100644', blob, 'config']), '.GIT']), '.GIT/config'], [tree(['40000', tree(['100644', blob, 'config']), 'git~1']), 'git~1/config'], [tree(['120000', link, 'l']), 'l']];
    if (WIN) for (const n of ['a:b', 'nul', 'x\\y', 'com1.txt']) bad.push([tree(['100644', blob, n]), n]);
    for (const [t, name] of bad) {
      const r = await b.copies.apply(c, g(['commit-tree', t, '-p', c.base, '-m', 'x']));
      expect(r, name).toMatchObject({ ok: false, conflicts: [name], message: expect.stringContaining('아무것도 바꾸지 않았다') });
      expect(snap(b.home, ['설정 폴더'])).toEqual(before);
    }
  });

  it('이름 판정', () => {
    for (const p of ['', '.', '..', 'a/../b', '/a', 'a//b', 'a/', '.git', 'a/.git/x', '.GIT', '.git.', '.git ', '.g\u200cit', 'git~1', 'GIT~12/x', '.git::$INDEX_ALLOCATION', 'a\0b']) expect(safePath(p, 'linux'), p).toBe(false);
    for (const p of ['a', '.gitignore', '.github/x', 'a:b', 'nul', '한글 폴더/ㄱ', '..a', 'a..', '.gitx']) expect(safePath(p, 'linux'), p).toBe(true);
    for (const p of ['C:/x', 'a:b', 'nul', 'NUL.txt', 'com1', 'aux .c', 'x/con', 'a\\b', 'a.', 'a ', 'a?', 'a\nb']) expect(safePath(p, 'win32'), p).toBe(false);
    for (const p of ['a', 'console.ts', 'com10', '.env', '한글 폴더/ㄱ', 'nul1']) expect(safePath(p, 'win32'), p).toBe(true);
    for (const [r, t] of [['l', '/etc'], ['l', '..'], ['a/l', '../../x'], ['l', 'C:\\x'], ['l', '\\\\서버\\x'], ['a/l', '..\\..\\x'], ['l', '.git/hooks']]) expect(linkEscapes(r, t), t).toBe(true);
    for (const [r, t] of [['l', 'a'], ['a/l', '../b'], ['a/l', '..'], ['a/l', '.'], ['l', './x/']]) expect(linkEscapes(r, t), t).toBe(false);
  });
});

// 다른 프로그램이 파일을 잡고 있는 것을 흉내 낸다. 권한으로는 root 와 Windows 에서 시험할 수 없다
const fail = (code: string) => Object.assign(new Error(code), { code });
const lockRead = (file: string, code = 'EPERM') => {
  const real = fs.createReadStream;
  return vi.spyOn(fs, 'createReadStream').mockImplementation(((p: string, ...a: []) => { if (path.resolve(p) === path.resolve(file)) throw fail(code); return real(p, ...a); }) as typeof real);
};
const denyMove = (hit: (from: string, to: string) => boolean, code = 'EROFS') => {
  const real = fs.promises.rename;
  return vi.spyOn(fs.promises, 'rename').mockImplementation(async (a, b) => { if (hit(String(a), String(b))) throw fail(code); return real(a, b); });
};
const journalOf = (b: Box, c: Copy, commit: string) => path.join(b.cfg, 'runs', c.id, `merge-${commit.slice(0, 12)}.json`);
const stateIn = (b: Box, c: Copy, commit: string) => JSON.parse(fs.readFileSync(journalOf(b, c, commit), 'utf8')).state;
const beforeOf = (b: Box, c: Copy, commit: string) => path.join(b.cfg, 'runs', c.id, 'before', commit.slice(0, 12));

describe('git 이 아닌 폴더의 .gitignore', () => {
  it('.git 이 있을 때와 복사본 목록이 같다: 아래 폴더의 규칙, 다시 넣기(!), 폴더째 무시, 이상한 이름', async () => {
    const files = { '.gitignore': '.env\nnode_modules/\nbig/\n*.log\n!keep.log\n/top.txt\n한글 비밀.txt\n', '.env': 'KEY=1', 'a.txt': 'a', 'top.txt': 't', 'x.log': 'l', 'keep.log': 'k', '한글 비밀.txt': 's', 'big/1': '1', 'big/d/2': '2',
      'sub/.gitignore': 'local\n!x.log\n', 'sub/local': 'l', 'sub/x.log': 'l', 'sub/top.txt': 't', 'sub/.env': 'K', 'sub/deep/local': 'l', 'sub/deep/ok': 'o', 'local': '위의 것은 담는다', 'file/big': '폴더가 아니다', 'node_modules/m/i.js': '1',
      ...(WIN ? {} : { ':(glob)a': '1', ':(top)': '1', ' -x': '1' }) };
    const lists = await Promise.all([true, false].map(async (repo) => { const b = setup(files, { repo, commit: false }), c = await b.create(); return { all: Object.keys(snap(c.dir, ['.git'])).sort(), c, b }; }));
    expect(lists[1].all).toEqual(lists[0].all);
    expect(lists[1].all.filter((f) => !f.endsWith('/') && !f.startsWith(':') && f !== ' -x')).toEqual(['.gitignore', 'a.txt', 'file/big', 'keep.log', 'local', 'sub/.gitignore', 'sub/deep/ok', 'sub/top.txt', 'sub/x.log'].sort());
    for (const { b, c } of lists) { put(c.dir, { 'a.txt': 'A', '.env': '워커' }); const got = (await b.collect(c))!; expect([paths(got), got.left]).toEqual([['update a.txt'], ['.env']]); await roundTrip(b, c, got); }
  });

  it('수와 크기는 거른 뒤에 센다. 무시된 폴더는 들어가 보지도 않는다', async () => {
    const files = { 'a': 'a', 'b': 'b', ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`big/d${i}/f`, 'x'.repeat(100)])) };
    const b = setup(files, { repo: false, opts: { maxFiles: 5, maxBytes: 50 } });
    expect(await b.copies.create(b.project, 'r-1')).toMatchObject({ ok: false, problem: 'too-big', message: expect.stringContaining('.gitignore 에 적는다') });
    put(b.root, { '.gitignore': 'big/\n' });
    const seen = vi.spyOn(fs.promises, 'readdir');
    const c = await b.create('r-2');
    expect(seen.mock.calls.filter(([d]) => String(d).includes('big'))).toEqual([]);
    expect(fs.readdirSync(c.dir).sort()).toEqual(['.git', '.gitignore', 'a', 'b']);
    // 크기만 넘는 것도 풀린다. 전부 무시하면 빈 복사본이다
    put(b.root, { '.gitignore': '*\n' });
    expect(fs.readdirSync((await b.create('r-3')).dir)).toEqual(['.git']);
    expect(fs.readdirSync(path.join(c.gitDir, 'plenum')).filter((f) => /exclude|idx/.test(f))).toEqual([]);
  });
});

describe('복사본에만 남은 파일', () => {
  it('무시되는 파일만 만들었으면 commit 은 null 이고 이름을 준다. 20개까지', async () => {
    const b = setup({ 'a': 'a', '.gitignore': 'out/\n' }), c = await b.create();
    put(c.dir, Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`out/${String(i).padStart(2, '0')}`, 'x'])));
    const got = (await b.copies.collect(c))!;
    expect([got.commit, got.files, got.leftover, got.left.length, got.left[0], got.left[19]]).toEqual([null, [], 25, 20, 'out/00', 'out/19']);
    expect(await b.copies.collect(c)).toEqual(got);
    put(c.dir, { 'a': 'A' });
    expect(await b.collect(c)).toMatchObject({ commit: expect.any(String), files: [{ path: 'a' }], leftover: 25 });
  });

  it('라이브러리 폴더 안의 것은 안 센다: .gitignore 에 있어도, 안에 레포가 있어도, 링크여도', async () => {
    const b = setup({ 'a': 'a', '.gitignore': '__pycache__/\nnode_modules\n' }), c = await b.create();
    put(c.dir, { '__pycache__/a.pyc': 'x', 'src/__pycache__/b.pyc': 'x', 'node_modules/p/.git/HEAD': 'x', 'node_modules/p/i.js': 'x', '.venv/bin/python': 'x', 'venv/v': 'x' });
    expect(await b.collect(c)).toBeNull();
    del(c.dir, 'node_modules');
    fs.mkdirSync(path.join(b.home, '라이브러리'));
    fs.symlinkSync(path.join(b.home, '라이브러리'), path.join(c.dir, 'node_modules'), WIN ? 'junction' : 'dir');
    expect(await b.collect(c)).toBeNull();
    // 원래부터 있던 그 이름의 폴더에 만든 것은 결과다
    const d = setup({ 'venv/설정.txt': '1', '.gitignore': '*.log\n' }), e = await d.create();
    put(e.dir, { 'venv/새것.txt': 'n', 'venv/x.log': 'l' });
    expect(await d.collect(e)).toMatchObject({ files: [{ path: 'venv/새것.txt', op: 'add' }], leftover: 1, left: ['venv/x.log'] });
  });
});

describe('옮기지 못한 것과 돌려놓지 못한 것', () => {
  async function merged(files: Record<string, Body> = { '1': '1', '2': '2' }, opts: CopiesOptions = {}) {
    const b = setup(files, { opts }), c = await b.create();
    for (const f of Object.keys(files)) put(c.dir, { [f]: 'w' });
    put(c.dir, { 'n': 'w' });
    return { b, c, commit: (await b.collect(c))!.commit };
  }
  it('잠김·권한·디스크는 blocked, 내용이 다르거나 없어진 것은 conflicts', async () => {
    let boom: unknown = null;
    const { b, c, commit } = await merged(undefined, { onStep: (s, f) => { if (s === 'aside' && f === '2' && boom) throw boom; } }), first = snap(b.top);
    for (const [code, why] of [['EBUSY', '다른 프로그램이 쓰고 있거나 권한이 없다'], ['EPERM', '다른 프로그램이 쓰고 있거나 권한이 없다'], ['EACCES', '다른 프로그램이 쓰고 있거나 권한이 없다'], ['ENOSPC', '디스크에 자리가 없다'], ['EROFS', '읽기만 할 수 있는 디스크다'], ['EIO', '파일을 옮기지 못했다(EIO)']]) {
      boom = fail(code);
      expect(await b.copies.apply(c, commit), code).toEqual({ ok: false, conflicts: ['2'], blocked: true, why, message: expect.stringContaining('아무것도 바꾸지 않았다') });
      expect(snap(b.top), code).toEqual(first);
    }
    for (const code of ['EEXIST', 'ENOENT', 'ENOTDIR']) {
      boom = fail(code);
      const r = await b.copies.apply(c, commit);
      expect(r, code).toMatchObject({ ok: false, conflicts: ['2'] });
      expect(r, code).not.toHaveProperty('blocked');
    }
    // 되돌리기도 같다
    boom = null;
    expect(await b.copies.apply(c, commit)).toEqual({ ok: true });
    boom = fail('EBUSY');
    expect(await b.copies.undo(c, commit)).toMatchObject({ ok: false, conflicts: ['2'], blocked: true, why: '다른 프로그램이 쓰고 있거나 권한이 없다' });
    boom = null;
    expect(await b.copies.undo(c, commit)).toEqual({ ok: true });
    expect(snap(b.top)).toEqual(first);
  });

  it('보기도 전에 못 읽는 파일: 합치기와 되돌리기 모두 blocked. 정말 달라진 파일이 있으면 그것을 먼저 말한다', async () => {
    const { b, c, commit } = await merged();
    const lock = lockRead(path.join(b.root, '1'));
    expect(await b.copies.apply(c, commit)).toMatchObject({ ok: false, conflicts: ['1'], blocked: true });
    put(b.root, { '2': '내가 고침' });
    const both = await b.copies.apply(c, commit);
    expect([both, 'blocked' in both]).toEqual([expect.objectContaining({ conflicts: ['2'] }), false]);
    lock.mockRestore();
    put(b.root, { '2': '2' });
    expect(await b.copies.apply(c, commit)).toEqual({ ok: true });
    lockRead(path.join(b.root, '1'));
    expect(await b.copies.undo(c, commit)).toMatchObject({ ok: false, conflicts: ['1'], blocked: true });
    expect(read(b.root, '2').toString()).toBe('w');
  });

  it('돌려놓지 못하면 stuck 으로 말하고, 다시 하거나 다시 켜면 풀린다. 그 전에는 원래 내용을 안 지운다', async () => {
    for (const how of ['merge', 'undo', 'recover'] as const) {
      let stop = '';
      const { b, c, commit } = await merged(undefined, { onStep: (s, f) => { if (`${s} ${f}` === stop) throw fail('EBUSY'); } }), first = snap(b.top);
      if (how === 'undo') expect(await b.copies.apply(c, commit)).toEqual({ ok: true });
      // 놓다가 실패하고, 이미 놓은 1 은 도로 뺄 수도 없다(1 을 옮기는 두 번째부터 막힌다)
      let n = 0;
      denyMove((from) => path.resolve(from) === path.join(b.root, '1') && n++ > 0);
      stop = how === 'undo' ? 'place 2' : 'place n';
      const dir = beforeOf(b, c, commit), files = how === 'undo' ? ['2', 'n'] : ['1'];
      const r = how === 'undo' ? await b.copies.undo(c, commit) : await b.copies.apply(c, commit);
      expect(r).toMatchObject({ ok: false, blocked: true, stuck: { files, dir }, message: expect.not.stringContaining('아무것도 바꾸지 않았다') });
      expect([read(b.root, '1').toString(), read(b.root, '2').toString(), has(b.root, 'n')]).toEqual(how === 'undo' ? ['1', 'w', true] : ['w', '2', false]);
      // 아직 안 풀렸다: 켜도 못 하고, 지우지도 않는다
      expect(await b.copies.stuck(c, commit)).toEqual({ files, dir });
      expect(await b.copies.recover()).toEqual(files);
      await expect(b.copies.discard(c)).rejects.toThrow('원래 내용을 남겨 두었다');
      expect([read(dir, '1').toString(), read(dir, '2').toString(), has(c.dir, '1')]).toEqual(['1', '2', true]);
      vi.restoreAllMocks();
      stop = '';
      if (how === 'merge') { expect(await b.copies.apply(c, commit)).toEqual({ ok: true }); expect(await b.copies.undo(c, commit)).toEqual({ ok: true }); }
      if (how === 'undo') expect(await b.copies.undo(c, commit)).toEqual({ ok: true });
      if (how === 'recover') expect(await createCopies({ cfgDir: b.cfg }).recover()).toEqual([]);
      expect(await b.copies.stuck(c, commit)).toBeNull();
      expect(snap(b.top), how).toEqual(first);
    }
  });

  it('임시 폴더에만 있는, 옮기기 직전에 저장한 내용을 before 로 옮겨 둔다', async () => {
    let on = true;
    const { b, c, commit } = await merged(undefined, { onStep: (s, f) => { if (on && s === 'aside' && f === '1') put(b.root, { '1': '방금 저장' }); } });
    // 임시 폴더에서 도로 꺼낼 수가 없다
    const link = vi.spyOn(fs.promises, 'link').mockRejectedValue(fail('EPERM'));
    denyMove((from) => path.basename(path.dirname(from)) === 'o');
    const dir = beforeOf(b, c, commit), r = await b.copies.apply(c, commit);
    expect(r).toMatchObject({ ok: false, stuck: { files: ['1'], dir } });
    expect([has(b.root, '1'), read(dir, '1').toString()]).toEqual([false, '방금 저장']);
    on = false;
    vi.restoreAllMocks(); link.mockRestore();
    expect(await b.copies.recover()).toEqual([]);
    expect(read(b.root, '1').toString()).toBe('방금 저장');
    expect(fs.readdirSync(b.root).filter((f) => f.startsWith('.plenum'))).toEqual([]);
  });

  it('돌려놓을 때 사용자가 고쳐서 둔 파일: 제 내용으로 돌아올 때까지 stuck 이고 force 없이는 안 지운다', async () => {
    let on = true;
    const { b, c, commit } = await merged(undefined, { onStep: (s, f) => { if (on && s === 'place' && f === 'n') { put(b.root, { '1': '방금 저장' }); throw fail('EBUSY'); } } });
    expect(await b.copies.apply(c, commit)).toMatchObject({ ok: false, stuck: { files: ['1'] } });
    on = false;
    expect(await b.copies.recover()).toEqual(['1']);
    expect(await b.copies.recover()).toEqual([]);     // 폴더는 다 돌려놓았다. 더 할 것이 없다
    expect(await b.copies.stuck(c, commit)).toEqual({ files: ['1'], dir: beforeOf(b, c, commit) });
    const again = await b.copies.apply(c, commit);
    expect([again, 'blocked' in again]).toEqual([expect.objectContaining({ ok: false, conflicts: ['1'], stuck: { files: ['1'], dir: expect.any(String) } }), false]);
    await expect(b.copies.discard(c)).rejects.toThrow('원래 내용을 남겨 두었다');
    put(b.root, { '1': '1' });
    expect(await b.copies.stuck(c, commit)).toBeNull();
    put(b.root, { '1': '방금 저장' });
    await b.copies.discard(c, true);
    expect([has(b.cfg, `runs/${c.id}`), has(c.dir, '.'), read(b.root, '1').toString()]).toEqual([false, false, '방금 저장']);
  });

  it('합쳤다는 기록을 못 쓰고 되돌리지도 못하면 바뀐 채라고 말한다', async () => {
    let block = '';
    const { b, c, commit } = await merged(undefined, { onStep: (s, f) => { if (block && s === 'place' && f === 'n') fs.mkdirSync(block); } }), first = snap(b.top);
    block = `${journalOf(b, c, commit)}.tmp`;         // 쓸 자리를 막는다
    const r = await b.copies.apply(c, commit);
    expect(r).toMatchObject({ ok: false, conflicts: ['1', '2', 'n'], blocked: true, stuck: { files: ['1', '2', 'n'] }, message: expect.stringContaining('바뀐 채로 남은 파일이 있다') });
    expect((r as { message: string }).message).not.toContain('아무것도 바꾸지 않았다');
    expect(read(b.root, '1').toString()).toBe('w');
    fs.rmdirSync(block);
    block = '';
    expect(await b.copies.recover()).toEqual([]);
    expect(snap(b.top)).toEqual(first);
  });

  it('첫 파일을 옮기기 직전에 폴더가 사라지면 "안 맞음"이 아니라 폴더가 없다고 한다. 바꾼 것이 없으니 돌아온 뒤 사용자가 한 일을 건드리지 않고, 임시 폴더만 치운다', async () => {
    const temps = (b: { top: string }) => fs.readdirSync(b.top, { recursive: true }).map(String).filter((f) => path.basename(f).startsWith('.plenum-tmp'));
    for (const at of ['checked', 'aside'] as const) for (const again of ['켜기', '합치기'] as const) {
      let on = false;
      const { b, c, commit } = await merged(undefined, { onStep: (s) => { if (on && s === at) { on = false; fs.renameSync(b.top, away); } } }), away = path.join(b.home, '뺀 USB'), first = snap(b.top);
      const gone = async (run: () => Promise<unknown>) => {
        on = true;
        expect(await run(), at).toEqual({ ok: false, conflicts: [], message: expect.stringContaining('폴더가 없다') });
        expect([fs.existsSync(b.top), await b.copies.stuck(c, commit)]).toEqual([false, null]);
        fs.renameSync(away, b.top);
        expect(temps(b).length).toBeGreaterThan(0);
      };
      await gone(() => b.copies.apply(c, commit));
      if (again === '켜기') {
        // 그사이 워커가 한 것과 똑같이 손으로 맞춰 넣었다
        for (const f of ['1', '2', 'n']) fs.writeFileSync(path.join(b.root, f), 'w');
        const mine = Object.entries(snap(b.top)).filter(([f]) => !f.includes('.plenum-tmp'));
        expect(await b.copies.recover()).toEqual([]);
        expect([Object.entries(snap(b.top)), temps(b)]).toEqual([mine, []]);
        continue;
      }
      expect(await b.copies.apply(c, commit)).toEqual({ ok: true });
      expect(temps(b)).toEqual([]);
      const after = snap(b.top);
      await gone(() => b.copies.undo(c, commit));
      expect(stateIn(b, c, commit)).toBe('merged');
      expect(Object.entries(snap(b.top)).filter(([f]) => !f.includes('.plenum-tmp'))).toEqual(Object.entries(after));
      expect(await b.copies.undo(c, commit)).toEqual({ ok: true });
      expect([snap(b.top), temps(b)]).toEqual([first, []]);
    }
  });

  it('프로젝트 폴더가 없으면 합치기 기록을 그대로 둔다. 도중에 사라져도, 다시 나타나면 돌려놓는다', async () => {
    let gone = false;
    const { b, c, commit } = await merged(undefined, { onStep: (s, f) => { if (gone && s === 'place' && f === '2') fs.renameSync(b.top, away); } }), first = snap(b.top), away = path.join(b.home, '뺀 USB');
    gone = true;
    expect(await b.copies.apply(c, commit)).toMatchObject({ ok: false, blocked: true });
    gone = false;
    for (const again of [1, 2]) {
      expect(await b.copies.recover(), `${again}`).toEqual(['1', '2', 'n']);
      expect(stateIn(b, c, commit)).toBe('applying');
      expect(await b.copies.stuck(c, commit)).toBeUndefined();
    }
    expect(await b.copies.apply(c, commit)).toEqual({ ok: false, conflicts: [], message: expect.stringContaining('폴더가 없다') });
    expect(await b.copies.undo(c, commit)).toEqual({ ok: false, conflicts: [], message: expect.stringContaining('폴더가 없다') });
    await expect(b.copies.discard(c)).rejects.toThrow('원래 내용을 남겨 두었다');
    expect([stateIn(b, c, commit), fs.existsSync(b.top)]).toEqual(['applying', false]);
    fs.renameSync(away, b.top);
    expect(await b.copies.recover()).toEqual([]);
    expect(snap(b.top)).toEqual(first);
  });
});

describe('지우기와 동시에 하기', () => {
  it('removeDir 은 폴더만: gc·prune 뒤에도 남긴 변경으로 합칠 수 있다. 거두지 않은 변경도 거둔 뒤에 지운다', async () => {
    const b = setup({ 'a': 'a' }), c = await b.create();
    put(c.dir, { 'a': 'b' });
    await b.copies.removeDir(c);
    await b.copies.removeDir(c);                      // 이미 없어도 된다
    expect(fs.existsSync(c.dir)).toBe(false);
    git(b.home, `--git-dir=${c.gitDir}`, 'gc', '-q', '--prune=now');
    git(b.home, `--git-dir=${c.gitDir}`, 'worktree', 'prune');
    const got = (await b.collect(c))!;
    expect(paths(got)).toEqual(['update a']);
    await roundTrip(b, c, got);
  });

  it('지우다 만 폴더를 "워커가 지웠다"로 거두지 않는다', async () => {
    const b = setup({ 'a': 'a', 'b': 'b' }), c = await b.create();
    put(c.dir, { 'a': 'A' });
    await b.copies.removeDir(c);
    put(c.dir, { 'b': 'b' });                          // a 만 지워지고 멈춘 것처럼
    expect(paths(await b.collect(c))).toEqual(['update a']);
  });

  it('discard 는 다 지우고, 다른 일의 것은 그대로다', async () => {
    const b = setup({ 'a': 'a' }), c = await b.create('r-1'), d = await b.create('r-2');
    put(c.dir, { 'a': 'c', 'ro/x': 'x' }); put(d.dir, { 'a': 'd' });
    if (!WIN) fs.chmodSync(path.join(c.dir, 'ro'), 0o555);
    const got = (await b.collect(c))!, other = (await b.collect(d))!;
    await b.copies.apply(c, got.commit);
    const merged = snap(b.top);
    await b.copies.discard(c);
    await b.copies.discard(c);
    expect(snap(b.top)).toEqual(merged);
    expect([has(b.cfg, 'copies/r-1'), has(b.cfg, 'runs/r-1'), has(c.gitDir, 'plenum/r-1'), has(c.gitDir, 'worktrees/r-1')]).toEqual([false, false, false, false]);
    expect(git(b.home, `--git-dir=${c.gitDir}`, 'for-each-ref', '--format=%(refname)')).not.toContain('r-1');
    put(b.root, { 'a': 'a' });
    await roundTrip(b, d, other);
  });

  it('우리가 만든 자리가 아니면 지우지 않는다', async () => {
    const b = setup({ 'a': 'a' }), c = await b.create(), before = snap(b.top);
    for (const x of [{ ...c, dir: b.root }, { ...c, id: '..' }, { ...c, gitDir: path.join(b.root, '.git') }]) {
      await expect(b.copies.discard(x)).rejects.toThrow('이 컴퓨터에서 만든 복사본이 아니다');
      await expect(b.copies.removeDir(x)).rejects.toThrow('이 컴퓨터에서 만든 복사본이 아니다');
    }
    expect(snap(b.top)).toEqual(before);
  });

  it('같은 프로젝트에서 여러 일이 동시에 만들고 거두고 합친다', async () => {
    const b = setup(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, `${i}`]))), other = createCopies({ cfgDir: b.cfg }), before = snap(b.top);
    const got = await Promise.all(Array.from({ length: 6 }, async (_, i) => {
      const k = i % 2 ? b.copies : other, r = await k.create(b.project, `r-${i}`);
      if (!r.ok) throw new Error(r.message);
      put(r.copy.dir, { [`f${i}`]: `새 ${i}` });
      const [one, two] = await Promise.all([k.collect(r.copy), k.collect(r.copy)]);
      expect(one).toEqual(two);
      return { c: r.copy, commit: one!.commit!, files: paths(one) };
    }));
    expect(got.map((g) => g.files)).toEqual(got.map((_, i) => [`update f${i}`]));
    expect(snap(b.top)).toEqual(before);
    expect(await Promise.all(got.map((g) => b.copies.apply(g.c, g.commit)))).toEqual(got.map(() => ({ ok: true })));
    expect(got.map((_, i) => read(b.root, `f${i}`).toString())).toEqual(got.map((_, i) => `새 ${i}`));
    expect(fs.readdirSync(b.root).filter((f) => f.startsWith('.plenum'))).toEqual([]);
  });

  it('같은 일에 여러 부탁이 겹쳐도 하나씩 한다: 두 번 눌린 합치기, 지우는 중의 거두기', async () => {
    const b = setup(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`d${i % 9}/f${i}`, `${i}`]))), c = await b.create(), first = snap(b.top);
    for (let i = 0; i < 100; i++) put(c.dir, { [`d${i % 9}/f${i}`]: 'w' });
    const got = (await b.collect(c))!, k = b.copies;
    expect(await Promise.all([k.apply(c, got.commit), k.apply(c, got.commit), k.undo(c, got.commit), k.apply(c, got.commit), k.undo(c, got.commit)])).toEqual(Array(5).fill({ ok: true }));
    expect(snap(b.top)).toEqual(first);
    const [, one, two] = await Promise.all([k.removeDir(c), k.collect(c), k.collect(c)]);
    expect([one, two]).toEqual([got, got]);
  });
});
