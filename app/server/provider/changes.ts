// ACP 승인 요청의 diff·locations → 카드에 보일 파일 변경(Change[]). 어댑터가 말하지 않는 것(옮기기, 덮어쓰기)은 디스크를 보고 가른다.
// 근거: vendor/codex-acp/index.js 의 fileChangeLocations·createPatchContent (2.18.0)
//   - locations 는 파일마다 [경로] 또는 옮기면 [옛 경로, 새 경로]. 옮긴 파일의 diff 는 새 경로에만 있다
//   - 고친 파일은 조각(hunk)마다 diff 가 하나씩, 같은 경로로 온다. 1MB 가 넘으면 diff 없이 경로만 온다
import fs from 'node:fs';
import path from 'node:path';
import type { Change } from '../chatTypes.ts';
import type { PermissionRequestEvent } from './events.ts';

export type FileDiff = NonNullable<PermissionRequestEvent['diff']>[number];
export interface Disk {
  exists(file: string): boolean | null;       // 폴더·심볼릭 링크도 있는 것이다. null = 모른다
  read(file: string): string | null;          // null = 못 읽거나, 파일이 아니거나, 너무 크다
  renamedCase(from: string, to: string): boolean; // 대소문자만 바꾼 같은 파일(Windows·macOS 는 대소문자를 가리지 않는다)
}

const READ_MAX = 2 * 1024 * 1024;
export const realDisk: Disk = {
  exists(file) {
    try { fs.lstatSync(file); return true; } catch (e: any) { return e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? false : null; }
  },
  read(file) {
    try {
      const s = fs.statSync(file);
      return s.isFile() && s.size <= READ_MAX ? fs.readFileSync(file, 'utf8') : null;
    } catch { return null; }
  },
  renamedCase(from, to) {
    try { return from.toLowerCase() === to.toLowerCase() && fs.realpathSync.native(from) === fs.realpathSync.native(to); } catch { return false; }
  },
};

const lf = (s: string) => s.replace(/\r\n/g, '\n');

// 조각들의 옛 내용이 모두 이 파일에 있나. null = 모른다
function holds(disk: Disk, file: string, hunks: FileDiff[]): boolean | null {
  const olds = hunks.map((h) => lf(h.old)).filter((s) => s !== '');
  const raw = olds.length ? disk.read(file) : null;
  if (raw === null) return null;
  const text = `${lf(raw)}\n`;                  // 끝에 줄바꿈이 없는 파일도 맞게
  return olds.every((s) => text.includes(s));
}

// 한 파일의 조각들을 하나로. 사이에 안 바뀐 줄이 빠졌다는 표시를 양쪽에 똑같이 넣는다(없으면 떨어진 조각끼리 이어진 것처럼 보인다)
function join(hunks: FileDiff[]): { old: string; new: string } {
  const out = { old: hunks[0].old, new: hunks[0].new };
  const crlf = (s: string) => s.endsWith('\r\n');
  const line = (s: string, eol: string) => (s === '' || s.endsWith('\n') ? s : s + eol);
  for (const h of hunks.slice(1)) {
    const eol = crlf(out.old) && crlf(out.new) ? '\r\n' : '\n';
    out.old = `${line(out.old, eol)}⋯${eol}${h.old}`;
    out.new = `${line(out.new, eol)}⋯${eol}${h.new}`;
  }
  return out;
}

// 파일마다 하나, locations 순서. cwd: 상대 경로의 기준
export function changesOf(diffs: FileDiff[], locations: string[], cwd: string, disk: Disk = realDisk): Change[] {
  const abs = (p: string) => path.resolve(cwd, p);
  const byFile = new Map<string, FileDiff[]>();
  for (const d of diffs) byFile.set(abs(d.path), [...(byFile.get(abs(d.path)) ?? []), d]);
  const names = new Map<string, string>();
  for (const p of [...locations, ...diffs.map((d) => d.path)]) if (!names.has(abs(p))) names.set(abs(p), p);
  const listed = new Set(locations.map(abs));

  const added = (file: string, p: string, d: { old: string; new: string }): Change => {
    const there = disk.exists(file);
    return { path: p, old: d.old, new: d.new, op: 'add', ...(there === false ? {} : { replaces: there ? 'yes' : 'maybe' }) };
  };
  // from: 바로 앞 경로(diff 가 없고 다른 짝에 안 쓴 것). 옮긴 것인지, 앞의 것은 너무 커서 내용이 안 온 다른 파일인지 가른다
  const updated = (file: string, p: string, hunks: FileDiff[], from: string | null): Change => {
    const text = join(hunks);
    const empty = hunks.every((h) => h.old === '' && h.new === '');
    const there = disk.exists(file);
    if (from !== null && disk.exists(from) !== false) {
      const move: Change = { path: p, ...text, op: 'move', from: names.get(from)! };
      if (there === false || disk.renamedCase(from, file)) return move;
      if (empty) return { ...move, replaces: there ? 'yes' : 'maybe' }; // 이름만 바꾸기는 늘 이 모양이다
      const a = holds(disk, from, hunks), b = there ? holds(disk, file, hunks) : null;
      if (a === true && b === false) return { ...move, replaces: 'yes' };
      if (!(a === false && b === true)) return { ...move, replaces: 'maybe' };
    }
    // 바뀌는 것이 없거나 없는 파일을 고친다: 어디선가 옮겨 오는데 어디인지 모른다
    return { path: p, ...text, op: empty || there === false ? 'unknown' : 'update' };
  };

  const out: Change[] = [];
  let before: string | null = null, beforeAt = 0;
  for (const [file, p] of names) {
    const all = byFile.get(file);
    if (!all) { out.push({ path: p, old: '', new: '', op: 'unknown' }); before = file; beforeAt = out.length - 1; continue; }
    const from = listed.has(file) ? before : null;
    before = null;
    for (const d of all) {
      if (d.kind === 'add') out.push(added(file, p, d));
      else if (d.kind === 'delete') out.push({ path: p, old: d.old, new: d.new, op: 'delete' });
    }
    const hunks = all.filter((d) => d.kind === 'update');
    if (hunks.length) {
      const c = updated(file, p, hunks, from);
      if (c.op === 'move') out.splice(beforeAt, 1); // 앞에 '모름'으로 넣어 둔 것
      out.push(c);
    }
    const plain = all.filter((d) => d.kind === undefined); // 종류를 안 알려 주는 어댑터
    if (plain.length) out.push(disk.exists(file) === false ? added(file, p, join(plain)) : { path: p, ...join(plain), op: 'update' });
  }
  return out;
}
