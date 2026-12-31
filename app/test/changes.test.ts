// 승인 카드의 파일 변경(server/provider/changes.ts). 위쪽은 가짜 디스크, 아래는 진짜 디스크
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { Change } from '../server/chatTypes.ts';
import { changesOf, realDisk, type Disk, type FileDiff } from '../server/provider/changes.ts';
import { tmpDir } from './helpers.ts';

const CWD = path.resolve('/홍길동/프로젝트');
const at = (name: string) => path.join(CWD, name);
// 글자 = 파일 내용, null = 있지만 못 읽는다(폴더·큰 파일), 'denied' 목록 = 있는지도 모른다
function disk(files: Record<string, string | null>, denied: string[] = []): Disk {
  const has = (f: string) => Object.keys(files).find((n) => at(n) === f);
  return {
    exists: (f) => (denied.some((n) => at(n) === f) ? null : has(f) !== undefined),
    read: (f) => { const n = has(f); return n === undefined ? null : files[n]; },
    renamedCase: () => false,
  };
}
const up = (name: string, old: string, now: string): FileDiff => ({ path: at(name), old, new: now, kind: 'update' });
const add = (name: string, now: string): FileDiff => ({ path: at(name), old: '', new: now, kind: 'add' });
const del = (name: string, old: string): FileDiff => ({ path: at(name), old, new: '', kind: 'delete' });
// 결과를 짧게: [하는 일, 파일, 옮기기 전, 덮어쓰기]
const short = (cs: Change[]) => cs.map((c) => [c.op, path.basename(c.path), ...(c.from ? [`<${path.basename(c.from)}`] : []), ...(c.replaces ? [c.replaces] : [])].join(' '));
const run = (diffs: FileDiff[], locations: string[], d: Disk) => short(changesOf(diffs, locations.map(at), CWD, d));

describe('codex 가 보내는 모양', () => {
  it('지우기: 내용이 있어도 비어도 delete', () => {
    expect(changesOf([del('a', '하나\n둘\n')], [at('a')], CWD, disk({ a: '하나\n둘\n' }))).toEqual([{ path: at('a'), old: '하나\n둘\n', new: '', op: 'delete' }]);
    expect(run([del('a', '')], ['a'], disk({ a: '' }))).toEqual(['delete a']);
  });
  it('새 파일: 이미 무엇이 있으면 yes(폴더도), 모르면 maybe', () => {
    expect(changesOf([add('a', '글\n')], [at('a')], CWD, disk({}))).toEqual([{ path: at('a'), old: '', new: '글\n', op: 'add' }]);
    expect(run([add('a', '글\n')], ['a'], disk({ a: '옛것' }))).toEqual(['add a yes']);
    expect(run([add('a', '글\n')], ['a'], disk({ a: null }))).toEqual(['add a yes']);
    expect(run([add('a', '글\n')], ['a'], disk({}, ['a']))).toEqual(['add a maybe']);
  });
  it('옮기기: 새 경로가 없으면 move', () => {
    expect(changesOf([up('b', '하나\n', '두울\n')], [at('a'), at('b')], CWD, disk({ a: '하나\n' }))).toEqual([{ path: at('b'), from: at('a'), old: '하나\n', new: '두울\n', op: 'move' }]);
    expect(run([up('b', '', '')], ['a', 'b'], disk({ a: '하나\n' }))).toEqual(['move b <a']);
    expect(run([up('a2', '', ''), up('b2', 'x\n', 'y\n')], ['a1', 'a2', 'b1', 'b2'], disk({ a1: '', b1: 'x\n' }))).toEqual(['move a2 <a1', 'move b2 <b1']);
  });
  it('있는 파일 위로 옮기기: 옛 조각이 앞 파일에만 있으면 yes, 못 가르면 maybe', () => {
    const go = (a: string | null, b: string | null, denied: string[] = []) => run([up('b', '하나\n', '두울\n')], ['a', 'b'], disk({ a, b }, denied));
    expect(go('하나\n둘\n', '딴것\n')).toEqual(['move b <a yes']);
    expect(go('하나\n', '하나\n')).toEqual(['move b <a maybe']);      // 둘 다 있다
    expect(go('딴것\n', '딴것\n')).toEqual(['move b <a maybe']);      // 둘 다 없다
    expect(go(null, '딴것\n')).toEqual(['move b <a maybe']);         // 앞을 못 읽는다(큰 파일)
    expect(go('하나\n', null)).toEqual(['move b <a maybe']);
    expect(go('하나\n', '딴것\n', ['b'])).toEqual(['move b <a maybe']); // 뒤가 있는지 모른다
    expect(run([up('b', '', '')], ['a', 'b'], disk({ a: '하나\n', b: '' }))).toEqual(['move b <a yes']);
    expect(run([up('b', '', '')], ['a', 'b'], disk({ a: '하나\n' }, ['b']))).toEqual(['move b <a maybe']);
  });
  it('1MB 넘게 고친 파일 뒤의 고치기는 옮기기가 아니다', () => {
    expect(changesOf([up('b', '하나\n', '두울\n')], [at('a'), at('b')], CWD, disk({ a: '큰 것\n', b: '하나\n' }))).toEqual([
      { path: at('a'), old: '', new: '', op: 'unknown' }, { path: at('b'), old: '하나\n', new: '두울\n', op: 'update' }]);
    // 앞 파일이 아직 없으면(1MB 넘는 새 파일) 거기서 옮겨 올 수 없다
    expect(run([up('b', '하나\n', '두울\n')], ['a', 'b'], disk({ b: '하나\n' }))).toEqual(['unknown a', 'update b']);
    expect(run([], ['huge'], disk({ huge: null }))).toEqual(['unknown huge']);
  });
  it('앞 경로에 diff 가 있거나 이미 짝에 쓰였으면 짝이 아니다', () => {
    expect(run([up('a', 'x\n', 'y\n'), up('b', '하나\n', '두울\n')], ['a', 'b'], disk({ a: 'x\n', b: '하나\n' }))).toEqual(['update a', 'update b']);
    expect(run([up('b', '', ''), up('c', '하나\n', '두울\n')], ['a', 'b', 'c'], disk({ a: '1', c: '하나\n' }))).toEqual(['move b <a', 'update c']);
    expect(run([add('b', 'x')], ['a', 'b'], disk({ a: '1' }))).toEqual(['unknown a', 'add b']);
    // 옮긴 자리에서 또 옮기기(a→b, b→c): c 가 어디서 왔는지 locations 로는 모른다
    expect(run([up('b', '', ''), up('c', '', '')], ['a', 'b', 'c'], disk({ a: '1', b: '2' }))).toEqual(['move b <a yes', 'unknown c']);
  });
  it('조각이 여럿이면 한 파일로 잇고 사이를 표시한다. 모든 조각으로 가른다', () => {
    const hunks = [up('b', '1\n2\n', '1\n둘\n'), up('b', '8\n9', '8\n구')];
    expect(changesOf(hunks, [at('b')], CWD, disk({ b: '1\n2\n8\n9' }))).toEqual([{ path: at('b'), old: '1\n2\n⋯\n8\n9', new: '1\n둘\n⋯\n8\n구', op: 'update' }]);
    expect(run(hunks, ['a', 'b'], disk({ a: '1\n2\n3\n8\n9', b: '1\n2\n' }))).toEqual(['move b <a yes']);
    const crlf = changesOf([up('b', '1\r\n', '2\r\n'), up('b', '3\r\n', '4\r\n')], [at('b')], CWD, disk({ b: '' }));
    expect(crlf[0].old).toBe('1\r\n⋯\r\n3\r\n');
    // 앞에서 지운 줄을 뒤에 넣어도 "안 바뀜"으로 보이지 않는다
    const moved = changesOf([up('b', 'x\n\n', 'x\n'), up('b', 'y\n', '\ny\n')], [at('b')], CWD, disk({ b: 'x\n\ny\n' }))[0];
    expect(moved.old).not.toBe(moved.new);
  });
  it('CRLF 파일·끝 줄바꿈이 없는 파일도 맞춰 본다', () => {
    expect(run([up('b', '하나\n둘\n', 'x\n')], ['a', 'b'], disk({ a: '하나\r\n둘', b: '딴것' }))).toEqual(['move b <a yes']);
  });
});

describe('그 밖', () => {
  it('종류를 모르면 파일이 있는지로 정한다', () => {
    const d: FileDiff = { path: at('a'), old: 'x', new: 'y' };
    expect(run([d], ['a'], disk({}))).toEqual(['add a']);
    expect(run([d], ['a'], disk({ a: 'x' }))).toEqual(['update a']);
    expect(run([d], ['a'], disk({}, ['a']))).toEqual(['update a']);
  });
  it('순서는 locations, 상대 경로는 cwd 기준, locations 에 없는 diff 는 뒤에', () => {
    expect(run([], [], disk({}))).toEqual([]);
    const cs = changesOf([up('b', 'x', 'y'), { path: 'a', old: '1', new: '2', kind: 'update' }, add('c', '')], [at('a'), at('b')], CWD, disk({ a: '1', b: 'x' }));
    expect(short(cs)).toEqual(['update a', 'update b', 'add c']);
    expect(changesOf([], ['x', './x', at('x')], CWD, disk({}))).toEqual([{ path: 'x', old: '', new: '', op: 'unknown' }]);
    // 짝은 locations 에서만 찾는다
    expect(run([up('z', 'x', 'y')], ['a'], disk({ a: 'x', z: 'x' }))).toEqual(['unknown a', 'update z']);
  });
  it('진짜 디스크: 폴더·끊긴 링크도 있는 것, 큰 파일은 안 읽는다', () => {
    const dir = tmpDir('홍길동 변경-');
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    const f = (n: string) => path.join(dir, n);
    fs.mkdirSync(f('폴더'));
    fs.writeFileSync(f('글.txt'), '가');
    fs.writeFileSync(f('큰.txt'), 'x'.repeat(2 * 1024 * 1024 + 1));
    expect(['없음', '글.txt/아래', '폴더', '글.txt', '큰.txt'].map((n) => realDisk.exists(f(n)))).toEqual([false, false, true, true, true]);
    expect(['없음', '폴더', '글.txt', '큰.txt'].map((n) => realDisk.read(f(n)))).toEqual([null, null, '가', null]);
    if (process.platform !== 'win32') { fs.symlinkSync(f('어디에도'), f('링크')); expect(realDisk.exists(f('링크'))).toBe(true); }
    expect(short(changesOf([{ path: '글.txt', old: '', new: '나', kind: 'add' }], ['글.txt'], dir))).toEqual(['add 글.txt yes']);
  });
  it('대소문자만 바꾼 이름: 대소문자를 가리지 않는 디스크에서도 내용이 없어진다고 하지 않는다', () => {
    const dir = tmpDir('홍길동 변경-');
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    const from = path.join(dir, 'Memo.txt'), to = path.join(dir, 'memo.txt');
    fs.writeFileSync(from, '가');
    const rename: FileDiff[] = [{ path: to, old: '', new: '', kind: 'update' }];
    expect(realDisk.renamedCase(from, to)).toBe(fs.existsSync(to)); // Windows·macOS 는 참, Linux 는 거짓
    expect(short(changesOf(rename, [from, to], dir))).toEqual(['move memo.txt <Memo.txt']);
    // 대소문자를 가리는 디스크에 정말 두 파일이 있으면 없어진다
    if (!fs.existsSync(to)) { fs.writeFileSync(to, '나'); expect(short(changesOf(rename, [from, to], dir))).toEqual(['move memo.txt <Memo.txt yes']); }
  });
});
