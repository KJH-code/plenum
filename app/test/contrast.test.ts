// V7: theme.css 토큰의 모든 쌍 — 글자(--fg-*) 4.5:1, 테두리(--line-*) 3:1, AI 색(--ai-*) 3:1, 배경(--bg-*) 위에서.
// 장식용 구분선(--sep-*)은 재지 않는다. 대신 버튼·입력칸 규칙이 --sep-* 를 쓰면 실패한다.
// 글자 크기·모서리·굵기는 정해 둔 값만 쓰는지도 본다.
// 계산식은 DevVault Knowledge/Frontend/명도 대비와 색조 의 lum·cr 그대로.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { APP } from './helpers.ts';

const SRC = path.join(APP, 'web', 'src');
const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.css')).sort();
const read = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8');
const css = read('theme.css');
const root = /:root\s*\{([\s\S]*?)\}/.exec(css)![1];
const tokens: Record<string, string> = {};
for (const m of root.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})\s*;/g)) tokens[m[1]] = m[2];

const hex = (h: string) => [0, 2, 4].map((i) => parseInt(h.replace('#', '').slice(i, i + 2), 16) / 255);
const lum = (c: string) => { const [r, g, b] = hex(c).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const cr = (a: string, b: string) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
const pick = (p: string) => Object.keys(tokens).filter((k) => k.startsWith(p));

test('토큰을 읽었다 (0개면 아래 검사가 공짜로 통과한다)', () => {
  expect(pick('bg-').length).toBeGreaterThanOrEqual(4);
  expect(pick('fg-').length).toBeGreaterThanOrEqual(8);
  expect(pick('line-').length).toBeGreaterThanOrEqual(2);
  expect(pick('ai-').sort()).toEqual(['ai-agy', 'ai-claude', 'ai-codex', 'ai-qwen']);
  expect(pick('sep-').length).toBeGreaterThanOrEqual(1);
});

test('모든 글자 토큰 × 모든 배경 토큰 ≥ 4.5:1', () => {
  const bad: string[] = [];
  for (const f of pick('fg-')) for (const b of pick('bg-')) {
    const r = cr(tokens[f], tokens[b]);
    if (r < 4.5) bad.push(`${f} on ${b} = ${r.toFixed(2)}`);
  }
  expect(bad).toEqual([]);
});

test('모든 테두리 토큰 × 모든 배경 토큰 ≥ 3:1', () => {
  const bad: string[] = [];
  for (const l of pick('line-')) for (const b of pick('bg-')) {
    const r = cr(tokens[l], tokens[b]);
    if (r < 3) bad.push(`${l} on ${b} = ${r.toFixed(2)}`);
  }
  expect(bad).toEqual([]);
});

test('모든 AI 색 × 모든 배경 토큰 ≥ 3:1', () => {
  const bad: string[] = [];
  for (const a of pick('ai-')) for (const b of pick('bg-')) {
    const r = cr(tokens[a], tokens[b]);
    if (r < 3) bad.push(`${a} on ${b} = ${r.toFixed(2)}`);
  }
  expect(bad).toEqual([]);
});

test('주 버튼: 글자 4.5:1, 면은 배경 대비 3:1', () => {
  expect(cr(tokens['on-accent'], tokens['accent'])).toBeGreaterThanOrEqual(4.5);
  for (const b of pick('bg-')) expect(cr(tokens['accent'], tokens[b]), b).toBeGreaterThanOrEqual(3);
});

// theme.css 의 :root 와 주석을 뺀 모든 css 규칙
const plainOf = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/:root\s*\{[\s\S]*?\}/, '');

test(':root 토큰 밖에서 색을 직접 쓰지 않는다 — web/src 의 모든 css (가림막·그림자의 검정 투명 rgba 만 제외)', () => {
  expect(files).toEqual(expect.arrayContaining(['shell.css', 'theme.css']));
  for (const f of files) {
    const body = plainOf(f);
    expect(body.match(/#[0-9A-Fa-f]{3,8}\b/g) ?? [], f).toEqual([]);
    expect((body.match(/\b(?:rgb|hsl)a?\([^)]*\)/g) ?? []).filter((c) => !/^rgba\(0,\s*0,\s*0,/.test(c)), f).toEqual([]);
    if (f !== 'theme.css') expect(read(f), `${f}: 토큰은 theme.css 에만`).not.toMatch(/:root/);
  }
});

// 주석을 뺀 규칙 목록 (@media 안의 규칙도 안쪽 선택자로 잡힌다)
const plain = files.map(plainOf).join('\n');
const rules = [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const values = (prop: RegExp) => rules.flatMap((r) => r.body.split(';').map((d) => d.trim()).filter((d) => prop.test(d)).map((d) => ({ sel: r.sel, value: d.slice(d.indexOf(':') + 1).trim() })));

test('버튼·입력칸 규칙은 --sep-* 를 쓰지 않는다', () => {
  const control = rules.filter((r) => /(\.input|\.btn|\bselect|\btextarea)(?![\w-])/.test(r.sel));
  expect(control.length).toBeGreaterThanOrEqual(10);
  expect(control.find((r) => r.sel === '.input')!.body).toContain('var(--line-default)');
  expect(control.filter((r) => r.body.includes('--sep-')).map((r) => r.sel)).toEqual([]);
});

test('글자 크기는 --fs-* 5개, 모서리는 --r-* 3개만 (0·50%·999px·inherit 제외)', () => {
  const scale = (p: string) => Object.fromEntries([...root.matchAll(new RegExp(`--(${p}-[a-z]+):\\s*([^;]+);`, 'g'))].map((m) => [m[1], m[2]]));
  expect(scale('fs')).toEqual({ 'fs-xs': '13px', 'fs-s': '14px', 'fs-m': '15px', 'fs-l': '17px', 'fs-xl': '26px' });
  expect(scale('r')).toEqual({ 'r-s': '8px', 'r-m': '12px', 'r-l': '16px' });
  const sizes = values(/^font-size\s*:/), radii = values(/^border-([a-z-]+-)?radius\s*:/);
  expect(sizes.length).toBeGreaterThan(20);
  expect(radii.length).toBeGreaterThan(20);
  expect(sizes.filter((v) => !/^(var\(--fs-(xs|s|m|l|xl)\)|inherit)$/.test(v.value))).toEqual([]);
  expect(radii.filter((v) => !v.value.split(/\s+/).every((x) => /^(var\(--r-[sml]\)|0|50%|999px|inherit)$/.test(x)))).toEqual([]);
  // font 줄임 속성으로 크기를 몰래 넣지 못하게
  expect(values(/^font\s*:/).filter((v) => v.value !== 'inherit')).toEqual([]);
});

test('글자 굵기는 400·500·600 만', () => {
  expect(values(/^font-weight\s*:/).filter((v) => !/^(400|500|600|inherit)$/.test(v.value))).toEqual([]);
});

test('설정·워커 편집·프로젝트 추가 화면에 인라인 style 이 없다', () => {
  for (const f of ['Settings.tsx', 'WorkerEdit.tsx', 'InstallPanel.tsx', 'AddProject.tsx', 'Setup.tsx']) {
    expect(fs.readFileSync(path.join(APP, 'web', 'src', f), 'utf8'), f).not.toMatch(/style=\{/);
  }
});
