// README 그림 (docs/images). 전부 지어낸 데이터다: 가짜 claude 대본, 가짜 Codex 에이전트, 임시 폴더의 가짜 프로젝트.
// 쓰는 법: npx vite build && npx tsx e2e/readme.ts [출력 폴더]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createHandler, listen } from '../server/app.ts';
import { makeFakeAcp } from '../test/fakeacp.ts';
import { makeFakeCodex } from '../test/fakecodex.ts';
import { APP } from '../test/helpers.ts';
import { makeFakeStreamClaude } from '../test/fakeclaudeStream.ts';
import { ask, say, stepsScript, turnEnd, use, used } from './chatfix.ts';

const out = path.resolve(process.argv[2] || path.join(APP, '..', 'docs', 'images'));
fs.mkdirSync(out, { recursive: true });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-readme-'));
const claudeHome = path.join(root, 'claude');
fs.mkdirSync(claudeHome);
const fake = makeFakeStreamClaude(path.join(root, 'fake'));
const acp = makeFakeAcp(path.join(root, 'acp')), codex = makeFakeCodex(path.join(root, 'codex'));
const quota = [{ poolId: 'codex', meters: [{ meterId: 'primary', window: 'PT5H', usedPercent: 17, status: 'ok' }] }];
const claudeEnv = fake.env({ helpHooks: true, extra: { CLAUDE_CONFIG_DIR: claudeHome } });
const PATH = [codex.bin, claudeEnv.PATH ?? claudeEnv.Path!].join(path.delimiter);
const env: NodeJS.ProcessEnv = { ...acp.env(), ...claudeEnv, CODEX_PATH: '', PLENUM_CODEX_ACP: acp.script, FAKE_ACP_QUOTA: JSON.stringify(quota), PATH, Path: PATH };
const handler = createHandler({ cfgDir: path.join(root, 'cfg'), env, claudeHome, launcher: async () => ({ ok: true }) as const });
const { server, port } = await listen(handler, 0);
const base = `http://127.0.0.1:${port}`;
const post = async (url: string, body: unknown) => (await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plenum': '1' }, body: JSON.stringify(body) })).json();
const project = async (name: string) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', '처음'], { cwd: dir });
  return (await post('/api/projects', { kind: 'local', path: dir })).id as string;
};
let n = 0;
const chat = async (pid: string, text: string, steps: Parameters<typeof stepsScript>[2], state: string) => {
  const file = path.join(root, `${++n}.jsonl`);
  stepsScript(file, `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444`, steps);
  env.FAKE_STREAM_SCRIPT = file;
  return start(pid, { text }, state);
};
const codexChat = async (pid: string, text: string, steps: unknown[], state: string) => {
  env.FAKE_ACP_STEPS = JSON.stringify(steps);
  return start(pid, { text, provider: 'codex' }, state);
};
const start = async (pid: string, body: { text: string; provider?: string }, state: string) => {
  const { text } = body;
  const { chat: c } = await post(`/api/projects/${pid}/chats`, body);
  for (let i = 0; i < 200; i++) {
    const cs = await (await fetch(`${base}/api/projects/${pid}/chats`)).json();
    if (cs.some((x: any) => x.chatId === c.chatId && x.state === state)) return `project/${pid}/chat/${c.chatId}`;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`"${text}" 채팅이 ${state} 가 안 됐다`);
};

const reset = Math.floor(Date.now() / 1000) + 7200;
const limits = { dir: 'out', msg: { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: reset, rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: reset, status: 'allowed' }, seven_day: { utilization: 0.28, resetsAt: reset + 86400 * 3, status: 'allowed' } } } } } as const;
const video = await project('영상 편집');
const physics = await project('물리 시뮬레이션');
await chat(video, '컷 목록 정리', [say('a', '정리했다.'), turnEnd()], 'idle');
await chat(video, '인트로 음악 줄이기', [say('a', '줄였다.'), turnEnd()], 'idle');
await chat(physics, 'README 다듬기', [say('a', '다듬었다.'), turnEnd()], 'idle');
const answer = await chat(physics, '진자 주기가 이론값이랑 얼마나 다른지 봐줘', [
  use('p1', 'Read', { file_path: 'pendulum.py' }), used('p1', ''), use('p2', 'Bash', { command: 'python pendulum.py' }), used('p2', '', 2100),
  say('p3', '진폭이 커질수록 주기가 길어진다. 작은 각도 식 `T = 2π√(L/g)`는 **20도까지만** 쓸 만하다.\n\n| 진폭 | 계산 | 작은 각도 식 | 차이 |\n| --- | --- | --- | --- |\n| 10도 | 2.010초 | 2.006초 | 0.2% |\n| 20도 | 2.021초 | 2.006초 | 0.8% |\n| 60도 | 2.153초 | 2.006초 | 7.3% |\n\n큰 각도에서는 이 보정을 쓰면 된다.\n\n```python\ndef period(length, angle, g=9.81):\n    small = 2 * math.pi * math.sqrt(length / g)\n    return small * (1 + angle**2 / 16 + 11 * angle**4 / 3072)\n```'),
  limits, turnEnd()], 'idle');
const cmd = { command: 'python tools/sync.py --shift 0.42 subs/ep03.srt', description: '자막 파일 1개를 덮어쓴다. 원본은 ep03.srt.bak에 남는다.' };
// 폴더 훅이 알려 주는 실제 작업 폴더(카드에 보인다)
const hookOut = `PLENUM_CWD __PLENUM_NONCE__ ${JSON.stringify({ c: path.join(root, '영상 편집'), i: 't5', t: 'Bash' })}\n`;
const folder = { dir: 'out' as const, msg: { type: 'system', subtype: 'hook_response', hook_id: 'h', hook_name: 'PreToolUse:Bash', hook_event: 'PreToolUse', output: hookOut, stdout: hookOut, stderr: '', exit_code: 0, outcome: 'success', uuid: 'u' } };
const card = await chat(video, '3화 자막이 말보다 늦게 나와. 맞춰줘', [
  use('t1', 'Read', { file_path: 'subs/ep03.srt' }), used('t1', ''), use('t2', 'Read', { file_path: 'tools/sync.py' }), used('t2', ''),
  use('t3', 'Bash', { command: 'python tools/sync.py --check subs/ep03.srt' }), used('t3', '', 3100),
  say('t4', '자막 전체가 음성보다 **0.42초 늦다**. 중간에 벌어지는 구간은 없어서 전체를 한 번에 당기면 된다.'),
  use('t5', 'Bash', cmd), folder, ...ask('t5', 'Bash', cmd, cmd.command), turnEnd()], 'waiting');

const pdir = path.join(fs.realpathSync(root), '물리 시뮬레이션');
// 서버는 디스크를 보고 고침·새로 만듦을 가른다
fs.writeFileSync(path.join(pdir, 'pendulum.py'), 'def step(theta, omega, dt):\n    a = -G / L * math.sin(theta)\n    return theta + omega * dt, omega + a * dt\n');
const codexCard = await codexChat(physics, '감쇠를 넣어줘', [
  { say: '감쇠 계수 `c`를 받아 각속도에 곱한다. 기본값이 0이라 지금 결과는 그대로다.' },
  { edit: [
    { path: path.join(pdir, 'pendulum.py'), old: 'def step(theta, omega, dt):\n    a = -G / L * math.sin(theta)', new: 'def step(theta, omega, dt, c=0.0):\n    a = -G / L * math.sin(theta) - c * omega' }] },
], 'waiting');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
for (const [name, hash, ready] of [['chat', card, '[data-testid=permission-card]'], ['answer', answer, '.md-table'], ['codex', codexCard, '[data-testid=permission-card]'], ['new', `project/${video}/new`, '.ai-cards[data-checking=false]']]) {
  await page.goto(`${base}/#/${hash}`);
  await page.locator(ready).waitFor();
  if (name === 'new') await page.locator('.c-opts[data-caps=effort]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  console.log(path.join(out, `${name}.png`));
}
await (handler as any).chats.shutdownAll().catch(() => {});
await browser.close();
await (handler as any).helpers.shutdown();
server.close();
