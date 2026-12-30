// V6: API가 내는 워커 27개를 kit/workers/*.md 머리말과 직접 대조한다 (API와 다른 방법으로 읽는다: 줄 단위 + js-yaml)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { APP, inProcess, tmpDir } from './helpers.ts';
import { FIXTURE_KIT } from './kitrepo.ts';

const require = createRequire(import.meta.url);
const yaml = require(path.join(APP, '..', 'node_modules', 'js-yaml'));

// jh-kit 레포 위치: PLENUM_TEST_KIT_REPO, 없으면 plenum 옆 폴더 jh-kit
const KIT_REPO = process.env.PLENUM_TEST_KIT_REPO || path.join(APP, '..', '..', 'jh-kit');
const HAS_KIT = fs.existsSync(path.join(KIT_REPO, 'kit', 'kit.yaml'));

function frontmatter(file: string): any {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const end = lines.indexOf('---', 1);
  return yaml.load(lines.slice(1, end).join('\n'));
}

describe.skipIf(!HAS_KIT)(`워커 대조 (${KIT_REPO})`, () => {
  let srv: Awaited<ReturnType<typeof inProcess>>;
  let data: any;
  beforeAll(async () => {
    srv = await inProcess({ cfgDir: path.join(tmpDir(), 'cfg') });
    expect((await srv.call('PUT', '/api/settings', { kitRepoPath: KIT_REPO })).status).toBe(200);
    data = (await srv.call('GET', '/api/kit/workers')).body;
  });
  afterAll(() => srv.close());

  test('워커는 27개이고 kit/workers/*.md 파일 수와 같다', () => {
    expect(data.ok, data.message).toBe(true);
    const files = fs.readdirSync(path.join(KIT_REPO, 'kit', 'workers')).filter((f) => f.endsWith('.md'));
    expect(files.length).toBe(27);
    expect(data.workers.length).toBe(27);
  });

  test('단계 순서는 kit.yaml stages, 워커는 그 순서로 묶여 있다', () => {
    const meta = yaml.load(fs.readFileSync(path.join(KIT_REPO, 'kit', 'kit.yaml'), 'utf8'));
    expect(data.stages).toEqual(meta.stages);
    expect(data.stages).toEqual(['구현', '설계', '테스트', '리뷰', '반박 검증', '증명', '보조']);
    const idx = data.workers.map((w: any) => data.stages.indexOf(w.stage));
    expect(idx).toEqual([...idx].sort((a: number, b: number) => a - b));
    expect(idx.every((i: number) => i >= 0)).toBe(true);
  });

  test('워커마다 stage·summary·model·effort·tools·maxTurns·isolation·원본 파일이 머리말과 같다', () => {
    let checked = 0;
    for (const w of data.workers) {
      const fm = frontmatter(path.join(KIT_REPO, w.file));
      expect(w.file).toBe(`kit/workers/${fm.name}.md`);
      expect(w.name).toBe(fm.name);
      expect(w.stage).toBe(fm.stage);
      expect(w.summary).toBe(fm.summary);
      expect(w.model).toBe(fm.model);
      expect(w.effort).toBe(fm.effort);
      expect(w.tools).toBe(String(fm.tools));
      expect(w.maxTurns).toBe(fm.maxTurns);
      expect(w.isolation).toBe(fm.isolation ?? null);
      expect(w.description).not.toContain('{{');
      checked++;
    }
    expect(checked).toBe(27);
  });

  test('쓰는 모드: modes/*.yaml 슬롯과 fallback, tables/check.yaml에서 거꾸로 계산', () => {
    const by = Object.fromEntries(data.workers.map((w: any) => [w.name, w.modes.map((m: any) => (m.fallback ? `${m.mode}(대체)` : m.mode))]));
    // 손으로 센 기대값이 아니라 yaml에서 다시 센다 (kit 이 슬롯을 바꾸면 손으로 적은 값은 낡는다). 모든 워커를 빠짐없이 대조
    const files: [string, string][] = [['modes/lite', '절약'], ['modes/orchestrate', '기본'], ['modes/plus', '강화'], ['modes/super', '최대'], ['modes/fable', '극한'], ['tables/check', '/check']];
    const want: Record<string, string[]> = Object.fromEntries(data.workers.map((w: any) => [w.name, []]));
    const put = (w: string, label: string) => { if (!want[w].includes(label)) want[w].push(label); };
    for (const [file, label] of files) {
      const t = yaml.load(fs.readFileSync(path.join(KIT_REPO, 'kit', ...`${file}.yaml`.split('/')), 'utf8'));
      for (const s of t.slots) put(s.worker, label);
      for (const f of t.fallback || []) put(f, `${label}(대체)`);
    }
    expect(by).toEqual(want);
    expect(by['checker-test']).toContain('/check');
    expect(Object.values(by).flat()).toContain('극한(대체)');
  });

  test('isolation 칸이 있는 워커는 su-builder·su-builder-fable 둘뿐', () => {
    expect(data.workers.filter((w: any) => w.isolation).map((w: any) => w.name).sort()).toEqual(['su-builder', 'su-builder-fable']);
  });
});

test('kit 레포가 없으면 워커 대신 이유를 돌려준다', async () => {
  const srv = await inProcess({ cfgDir: path.join(tmpDir(), 'cfg') });
  const r = (await srv.call('GET', '/api/kit/workers')).body;
  expect(r).toMatchObject({ ok: false, message: 'kit 레포 경로가 지정되지 않았다' });
  const bad = await srv.call('PUT', '/api/settings', { kitRepoPath: tmpDir() });
  expect(bad.status).toBe(400);
  expect(bad.body.error).toMatch(/kit\/kit\.yaml이 없다/);
  expect((await srv.call('GET', '/api/settings')).body.kitRepoPath).toBeNull();
  await srv.close();
});

// jh-kit 2.8.x 의 providers.yaml 에는 headless 칸이 있다. 컴파일러 0.3.2 는 이 칸을 막지만 앱의 워커 화면은 열려야 한다
describe('옛 kit 의 providers.yaml', () => {
  async function workersOf(providers: string) {
    const repo = path.join(tmpDir(), '홍길동 kit');
    fs.cpSync(FIXTURE_KIT, path.join(repo, 'kit'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'kit', 'providers.yaml'), providers);
    fs.mkdirSync(path.join(repo, 'build', 'claude-code'), { recursive: true });
    const srv = await inProcess({ cfgDir: path.join(tmpDir(), 'cfg') });
    try {
      expect((await srv.call('PUT', '/api/settings', { kitRepoPath: repo })).status).toBe(200);
      return (await srv.call('GET', '/api/kit/workers')).body;
    } finally { await srv.close(); }
  }

  test('headless 칸이 있어도 워커 목록이 나온다', async () => {
    const r = await workersOf('providers:\n  - id: claude\n    headless: "claude -p"\n  - id: codex\n');
    expect(r).toMatchObject({ ok: true });
    expect(r.workers.length).toBeGreaterThan(0);
  });

  test('그 밖의 모르는 칸은 그대로 이유를 보여준다', async () => {
    const r = await workersOf('providers:\n  - id: claude\n    headless: "claude -p"\n    comand: x\n  - id: codex\n');
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toMatch(/모르는 칸 "comand"/);
  });
});
