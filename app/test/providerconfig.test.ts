// AI 설정 두 단(app/providers + <설정 폴더>/providers): 키 단위 덮어쓰기, 틀린 키만 버리기, 파일 거부
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { MIN_CLAUDE_VERSION } from '../server/chatTypes.ts';
import { loadProviders, loginGuide, loginHow, loginThen } from '../server/provider/config.ts';
import { notInstalled } from '../server/provider/launch.ts';
import { APP, tmpDir } from './helpers.ts';

const acme = { schema: 1, id: 'acme', name: 'Acme', driver: 'acp', command: { bin: 'acme', args: ['acp'] } };
// 사용자 폴더에 파일을 쓰고 읽는다. 글자열이면 그대로 쓴다
function load(files: Record<string, unknown>) {
  const cfgDir = path.join(tmpDir('홍길동 설정-'), 'cfg');
  fs.mkdirSync(path.join(cfgDir, 'providers'), { recursive: true });
  for (const [name, v] of Object.entries(files)) fs.writeFileSync(path.join(cfgDir, 'providers', name), typeof v === 'string' ? v : JSON.stringify(v));
  const r = loadProviders(cfgDir);
  return { ...r, ids: r.providers.map((p) => p.id), get: (id: string) => r.providers.find((p) => p.id === id)! };
}
const base = loadProviders(path.join(tmpDir(), '없는 폴더'));

test('앱 기본만: claude, codex 순서이고 경고가 없다', () => {
  expect(base.warnings).toEqual([]);
  expect(base.providers.map((p) => [p.id, p.driver, p.warnings])).toEqual([['claude', 'claude-stream', []], ['codex', 'acp', []]]);
  expect(base.providers.map((p) => p.models)).toEqual([[], []]);
});

test('minVersion 은 원본과 같다(어댑터 package.json, chatTypes.ts)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'vendor', 'codex-acp', 'package.json'), 'utf8'));
  expect(base.providers.map((p) => p.minVersion)).toEqual([MIN_CLAUDE_VERSION, pkg.minimumCodexVersion]);
});

test('2단은 1단을 키 단위로 덮는다(안쪽 키도)', () => {
  const codex = base.providers[1];
  const r = load({ 'codex.json': { id: 'codex', auth: { allowMethods: ['ChatGPT'] }, oneshot: { timeoutSec: 60 }, command: { env: { CODEX_HOME: 'x' } } } }).get('codex');
  expect(r).toEqual({ ...codex, auth: { ...codex.auth, allowMethods: ['ChatGPT'] }, oneshot: { ...codex.oneshot, timeoutSec: 60 }, command: { ...codex.command, env: { CODEX_HOME: 'x' } }, warnings: ['내 설정 providers/codex.json: 아직 쓰지 않는 칸: auth.allowMethods'] });
});

test('쓰는 코드가 없는 칸을 사용자가 적으면 알린다. 쓰는 칸·플러그인이 읽는 칸·틀린 값은 이 경고에 없다', () => {
  const r = load({ 'codex.json': { id: 'codex', docs: [], modelArg: ['-m'], effortArg: 3, install: [], capabilities: { effortSelect: false, resume: true }, permissionMode: 'x', minVersion: '1.0.0', auth: { loginHint: '로그인' }, limits: { stopBelowPct: 5 }, oneshot: { timeoutSec: 1 }, worker: { worktree: false } } });
  expect(r.get('codex').warnings).toEqual(['effortArg 값이 틀려서 무시했다', '아직 쓰지 않는 칸: install, modelArg, capabilities.resume, docs'].map((w) => `내 설정 providers/codex.json: ${w}`));
  expect(r.get('claude').warnings).toEqual([]);
});

test('키 하나만 틀리면 그 키만 버리고 경고한다. 모르는 키는 조용히 무시', () => {
  const r = load({ 'codex.json': { id: 'codex', name: '내 Codex', minVersion: '최신', limits: { policy: 'often', stopBelowPct: 5 }, 몰라: 1 } }).get('codex');
  expect(r.name).toBe('내 Codex');
  expect(r.minVersion).toBe('0.166.0');
  expect(r.limits).toEqual({ policy: 'hard-only', windows: [], stopBelowPct: 5 });
  expect(r.warnings).toEqual(['minVersion', 'limits.policy'].map((k) => `내 설정 providers/codex.json: ${k} 값이 틀려서 무시했다`));
  expect(r).not.toHaveProperty('몰라');
});

test('2단만으로 새 프로바이더를 더한다. 빠진 칸은 기본값, 덜 적힌 블록은 버리고 경고', () => {
  const r = load({ 'acme.json': { ...acme, name: undefined, worker: { worktree: true } } });
  expect(r.ids).toEqual(['claude', 'codex', 'acme']);
  expect(r.get('acme')).toMatchObject({ name: 'acme', models: [], auth: {}, limits: { policy: 'hard-only' }, command: { bin: 'acme', args: ['acp'], env: {} } });
  expect(r.get('acme').worker).toBeUndefined();
  expect(r.get('acme').warnings).toEqual(['worker 에 permission, timeoutSec 가 없어서 무시했다']);
});

test.each<[string, object]>([
  ['id 가 없음', { id: undefined }],
  ['id 글자가 틀림', { id: 'Acme!' }],
  ['id 가 파일 이름과 다름', { id: 'other' }],
  ['driver 가 틀림', { driver: 'codex' }],
  ['driver 가 없음', { driver: undefined }],
  ['command 가 없음', { command: undefined }],
  ['command 가 글자', { command: 'acme acp' }],
  ['command.bin 이 빔', { command: { bin: ' ' } }],
  ['command.bin 이 상대 경로', { command: { bin: './acme' } }],
  ['command.args 가 글자', { command: { bin: 'acme', args: 'acp' } }],
])('새 파일을 버린다: %s', (_name, change) => {
  const r = load({ 'acme.json': { ...acme, ...change } });
  expect(r.ids).toEqual(['claude', 'codex']);
  expect(r.warnings).toHaveLength(1);
  expect(r.warnings[0]).toContain('providers/acme.json');
});

test.each<[string, unknown]>([
  ['JSON 이 깨짐', '{ "id": "codex", '],
  ['빈 파일', ''],
  ['배열', []],
  ['null', 'null'],
  ['id 가 다름', { id: 'claude', name: '바뀜' }],
  ['driver 가 틀림', { id: 'codex', driver: 'x', name: '바뀜' }],
  ['command 가 틀림', { id: 'codex', command: { bin: 3 }, name: '바뀜' }],
])('2단 파일을 버려도 1단은 산다: %s', (_name, body) => {
  const r = load({ 'codex.json': body });
  expect(r.warnings).toEqual([]);
  expect({ ...r.get('codex'), warnings: [] }).toEqual(base.providers[1]);
  expect(r.get('codex').warnings).toHaveLength(1);
  expect(r.get('claude').warnings).toEqual([]);
});

test('메모장이 붙인 BOM 이 있어도 읽는다', () => {
  expect(load({ 'codex.json': '\uFEFF{"id":"codex","name":"내 Codex"}' }).get('codex')).toMatchObject({ name: '내 Codex', warnings: [] });
});

test('로그인·설치 안내: Windows 의 claude·codex 는 단추가 있는 곳, 그 밖은 loginHint 그대로', () => {
  const cfg = (id: string, loginHint?: string) => ({ id, name: id, auth: { loginHint } }) as any;
  expect(loginHow(cfg('codex', '터미널에서 codex login'), 'win32')).toBe('설정 › AI 연결에서 로그인');
  expect(loginThen(cfg('claude', 'x'), 'win32', '다시 시작한다')).toBe('설정 › AI 연결에서 로그인을 하고 다시 시작한다');
  expect(notInstalled(cfg('codex'), 'win32').hint).toBe('설정 › AI 연결에서 codex 를 설치하고 다시 확인한다');
  for (const [id, os] of [['codex', 'darwin'], ['claude', 'linux'], ['my-ai', 'win32']] as const) {
    expect(loginGuide(cfg(id, '터미널에서 x login'), os)).toBe('터미널에서 x login 을 하고 다시 확인한다');
    expect(loginGuide(cfg(id), os)).toBe(`${id} 에 로그인하고 다시 확인한다`);
    expect([loginHow(cfg(id), os), loginThen(cfg(id), os, 'x')]).toEqual([null, null]);
    expect(notInstalled(cfg(id), os).hint).toBe(`${id} 를 설치하고 다시 확인한다`);
  }
});
