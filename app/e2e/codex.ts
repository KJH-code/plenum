// Codex 채팅 흐름: AI 고르기, 못 쓸 때 안내, 승인 카드, 이어하기, 한도 (실패하면 종료 코드 1).
// 가짜 에이전트(test/fakeacp.ts)·가짜 codex·가짜 claude 로만 돈다. 진짜 Codex 는 e2e/codexreal.ts 가 서버 API 로 본다.
// 쓰는 법: npm run e2e · 따로: npx vite build && npx tsx e2e/codex.ts [그림 폴더]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium, type Locator } from 'playwright';
import { createHandler, listen } from '../server/app.ts';
import { isAlive } from '../server/proc.ts';
import { makeFakeAcp, steps } from '../test/fakeacp.ts';
import { makeFakeStreamClaude } from '../test/fakeclaudeStream.ts';
import { makeFakeCodex } from '../test/fakecodex.ts';
import { limitScript, placeholders, replyScript } from './chatfix.ts';

const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const root = fs.mkdtempSync(path.join(os.tmpdir(), '홍길동 코덱스-'));
const projDir = path.join(root, '내 프로젝트'), claudeHome = path.join(root, 'claude home'), cfgDir = path.join(root, '설정');
for (const d of [projDir, claudeHome]) fs.mkdirSync(d);
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: projDir });
const acp = makeFakeAcp(path.join(root, '가짜 acp'));
const codex = makeFakeCodex(path.join(root, '가짜 codex'));
const claude = makeFakeStreamClaude(path.join(root, '가짜 claude'));
const claudeEnv = claude.env({ helpHooks: true, extra: { CLAUDE_CONFIG_DIR: claudeHome } });
const NO_CODEX = claudeEnv.PATH ?? claudeEnv.Path!, WITH_CODEX = [codex.bin, NO_CODEX].join(path.delimiter);
const env: NodeJS.ProcessEnv = { ...acp.env(), ...claudeEnv, CODEX_PATH: '', PLENUM_CODEX_ACP: acp.script, PATH: WITH_CODEX, Path: WITH_CODEX };
const setPath = (p: string) => { env.PATH = p; env.Path = p; };
// 목록·한도를 받는 도우미는 뜰 때의 환경 변수를 쓴다 → 금방 끄게 해서 아래에서 바꾼 한도가 도우미에도 보이게 한다
const HELPER_IDLE = 200;
const handler = createHandler({ cfgDir, env, claudeHome, helperOptions: { idleMs: HELPER_IDLE }, launcher: async () => ({ ok: true }) as const });
const { server, port } = await listen(handler, 0);
const base = `http://127.0.0.1:${port}`;
const H = { 'Content-Type': 'application/json', 'X-Plenum': '1' };
const proj = await (await fetch(`${base}/api/projects`, { method: 'POST', headers: H, body: JSON.stringify({ kind: 'local', path: projDir }) })).json();
const newUrl = `${base}/#/project/${encodeURIComponent(proj.id)}/new`;
const chats = async () => await (await fetch(`${base}/api/projects/${proj.id}/chats`)).json() as any[];

const T = { timeout: 20000 };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', deviceScaleFactor: shots ? 2 : 1 });
// 화면이 이벤트를 몇 번까지 받았는지 적어 둔다(idle 이 본다). E2E_SLOW=<ms>: 상태 이벤트마다 그만큼 늦춰 느린 컴퓨터를 흉내 낸다(순서는 그대로)
// 브라우저에서 도는 코드라 함수에 이름을 붙이지 않는다(tsx 가 넣는 __name 이 거기에는 없다)
await page.addInitScript((slow) => {
  window.EventSource = class extends EventSource {
    set onmessage(f: (m: MessageEvent) => void) {
      let line = Promise.resolve();
      super.onmessage = (m) => {
        const ev = JSON.parse(m.data);
        line = line.then(async () => {
          if (slow && ev.type === 'state') await new Promise((r) => setTimeout(r, slow));
          if (this.readyState !== 2) { f(m); (window as any).seen = { url: this.url, seq: ev.seq }; }
        });
      };
    }
  };
}, Number(process.env.E2E_SLOW ?? 0));
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
let done = 0;
const pass = (s: string) => { done++; console.log(`  ✓ ${s}`); };

const ta = page.getByLabel('메시지', { exact: true });
const sendBtn = page.locator('.composer').getByRole('button', { name: '보내기' });
const aiCard = (id: string) => page.locator(`[data-testid=ai-card][data-ai=${id}]`);
const radio = (name: string) => page.getByRole('radio', { name, exact: true });
const cards = page.getByTestId('permission-card');
const open = page.locator('[data-testid=permission-card][data-open]');
const rows = page.getByTestId('session-row');
const answer = (t: string) => page.getByTestId('assistant-text').filter({ hasText: t }).last().waitFor(T);
const problem = page.getByTestId('ai-problem');
// 턴이 끝났고 화면이 거기까지 따라왔다. 화면의 상태만 보면 보낸 글의 "작업 중"이 오기 전의 옛 idle 에 속는다
async function idle() {
  for (const until = Date.now() + T.timeout; ; await page.waitForTimeout(20)) {
    const seen = await page.evaluate(() => (window as any).seen as { url: string; seq: number } | undefined);
    const chat = seen && (await chats()).find((c) => seen.url.includes(`/chats/${c.chatId}/`));
    if (chat?.state === 'idle' && seen!.seq === chat.lastSeq) break;
    assert.ok(Date.now() < until, `턴이 안 끝났거나 화면이 못 따라왔다: 서버 ${chat?.state} ${chat?.lastSeq}, 화면 ${seen?.seq}`);
  }
  await page.locator('[data-testid=chat-status][data-state=idle]').waitFor({ state: 'attached', ...T });
}
const ended = () => page.locator('[data-testid=chat-status][data-state=ended]').waitFor({ state: 'attached', ...T });
const checked = () => page.locator('.ai-cards[data-checking=false]').waitFor(T);
const say = async (t: string) => { await ta.fill(t); await sendBtn.click(); };
const goNew = async () => { await page.getByRole('link', { name: '새 세션', exact: true }).click(); await page.getByRole('heading', { name: '누구한테 맡길까?' }).waitFor(T); };
const fresh = async () => { await page.goto('about:blank'); await page.goto(newUrl); await page.getByRole('heading', { name: '누구한테 맡길까?' }).waitFor(T); };
const recheck = async () => { await problem.getByRole('button', { name: '다시 확인' }).click(); await checked(); };
// 서버의 감지는 30초 기억한다 → 새로 보게 한 뒤 연다
const freshCheck = async () => { await fetch(`${base}/api/providers?fresh=1`, { headers: H }); await fresh(); await checked(); };
async function noHScroll(where: string) {
  const was = page.viewportSize()!;
  for (const width of [1440, 900, 720, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(120);
    // 화면 전체뿐 아니라 안에서 잘리는 것도 본다: 본문의 칸이 화면 오른쪽을 넘지 않는다
    const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth,
      over: [...document.querySelectorAll<HTMLElement>('.ai-card, .ai-problem, .composer, .c-card, .c-acts .btn, .c-done, .lim, .c-line')].filter((e) => e.offsetWidth > 0 && (e.getBoundingClientRect().right > window.innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1)).map((e) => e.className) }));
    assert.ok(r.sw <= r.iw, `${where} ${width}px: 가로 스크롤 (${r.sw} > ${r.iw})`);
    assert.deepEqual(r.over, [], `${where} ${width}px: 칸이 넘친다`);
  }
  await page.setViewportSize(was);
  await page.waitForTimeout(120);
}
const shot = async (name: string, width = 1440, height = 900) => {
  if (!shots) return;
  const was = page.viewportSize()!;
  await page.setViewportSize({ width, height });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  await page.setViewportSize(was);
};

try {
  // ── (1) 확인이 안 끝나도 화면과 입력이 먼저. 친 글이 남고, 확인 중에도 보낼 수 있다 ──
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  await page.route('**/api/providers*', async (r) => { await hold; await r.continue().catch(() => {}); });
  await fresh();
  assert.deepEqual(await page.locator('.ai-card-st').allInnerTexts(), ['확인하는 중…', '확인하는 중…']);
  await ta.fill('확인하는 동안 친 글');
  assert.equal(await sendBtn.isEnabled(), true, '확인하는 중에 보내기가 꺼졌다');
  await radio('Codex').check();
  release();
  await checked();
  assert.deepEqual([await ta.inputValue(), await radio('Codex').isChecked()], ['확인하는 동안 친 글', true]);
  assert.match(await aiCard('codex').innerText(), /^Codex\n+준비됨/);
  assert.match(await aiCard('claude').innerText(), /^Claude\n+준비됨/);
  await page.unroute('**/api/providers*');
  assert.deepEqual(await placeholders(page), []);
  pass('AI 확인이 늦어도 화면·입력이 먼저 뜬다: "확인하는 중…" → "준비됨", 친 글과 고른 AI 그대로');

  // ── (2) 키보드만: 입력창에서 Shift+Tab 으로 AI 로, 화살표로 고르고, Tab 으로 돌아와 Enter ──
  await radio('Claude').check();
  await fresh();
  await checked();
  assert.equal(await radio('Claude').isChecked(), true);
  await page.waitForFunction(() => document.activeElement?.id === 'composer');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).value), 'claude', '입력창 앞이 고른 AI 가 아니다');
  await page.keyboard.press('ArrowRight');
  assert.equal(await radio('Codex').isChecked(), true);
  assert.notEqual(await aiCard('codex').evaluate((e) => getComputedStyle(e).outlineStyle), 'none', '초점이 안 보인다');
  await page.reload();
  await checked();
  assert.equal(await radio('Codex').isChecked(), true, '고른 AI 를 기억하지 않는다');
  assert.equal(await page.getByLabel('모델', { exact: true }).locator('option').allInnerTexts().then((x) => x.join()), '기본 모델', '모르는 모델을 지어냈다');
  assert.equal(await page.getByLabel('노력도', { exact: true }).count(), 0);
  await shot('new-ready');
  await shot('new-ready-390', 390, 844);
  await noHScroll('새 세션');
  await radio('Codex').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'composer');
  const cwd = fs.realpathSync(projDir), sub = path.join(cwd, 'src');
  fs.writeFileSync(path.join(cwd, '메모.txt'), '하나\n둘\n');
  env.FAKE_ACP_STEPS = JSON.stringify([
    { say: '메모를 먼저 본다.' },
    { cmd: 'npm test' },
    { edit: [{ path: path.join(cwd, '메모.txt'), old: '하나\n둘', new: '하나\n두울' }, { path: path.join(sub, '새.txt'), old: '', new: '두 번째 파일의 내용' }] },
    { cmd: ['git', 'commit', '-m', '메모 고침'], cwd: sub },
    { cmd: 'npm test' },
    { say: '**메모.txt** 를 고쳤다.' }]);
  await page.keyboard.insertText('메모를 고쳐 줘');
  await page.keyboard.press('Enter');
  await open.waitFor(T);
  delete env.FAKE_ACP_STEPS;
  assert.match(page.url(), /\/chat\//);
  pass('키보드만으로 AI 를 고르고(화살표) 보낸다. 새로고침해도 고른 AI 가 남는다');

  // ── (3) 승인 카드 ──
  const c1 = await open.innerText();
  for (const x of ['이 명령을 실행할까?', 'npm test', `명령 · 작업 폴더 ${cwd}`, '거부하면 이번 작업도 멈춘다']) assert.ok(c1.includes(x), `명령 카드에 "${x}"가 없다:\n${c1}`);
  assert.ok(!c1.includes('그 밖의 입력'), c1);
  assert.deepEqual([await page.getByRole('button', { name: '터미널로 열기' }).count(), await page.getByTestId('mode-badge').count(), await page.getByRole('button', { name: '/jh-kit:start' }).count()], [0, 0, 0], 'Claude 만의 것이 보인다');
  assert.equal(await page.locator('.composer .ai-mark').getAttribute('aria-label'), 'Codex');
  assert.equal(await page.getByTestId('chat-model').innerText(), 'Codex · fake-1');
  assert.equal(await rows.first().locator('.ai-mark').getAttribute('aria-label'), 'Codex');
  await shot('codex-card');
  await noHScroll('명령 카드');
  await open.getByRole('button', { name: '이 세션 동안 같은 명령 허용' }).click();
  await open.filter({ hasText: '파일 2개를 바꿀까?' }).waitFor(T);
  const c2 = await open.innerText();
  for (const x of [`고침  ${path.join(cwd, '메모.txt')}`, `새로 만듦  ${path.join(sub, '새.txt')}`, '- 둘', '+ 두울', '+ 두 번째 파일의 내용', '이 세션 동안 허용의 뜻']) assert.ok(c2.includes(x), `고치기 카드에 "${x}"가 없다:\n${c2}`);
  assert.ok(!c2.includes('otherChanges'), '두 번째 파일이 JSON 으로 보인다');
  await shot('codex-edit');
  await noHScroll('고치기 카드');
  await open.getByRole('button', { name: '허용', exact: true }).click();
  await open.filter({ hasText: "git commit -m '메모 고침'" }).waitFor(T);
  const fold = open.locator('summary', { hasText: '그 밖의 입력: commandArgs' });
  await fold.click();
  await open.getByText('"메모 고침"').waitFor(T);
  assert.ok((await open.innerText()).includes(`작업 폴더 ${sub}`));
  await open.getByRole('button', { name: '허용', exact: true }).click();
  await answer('메모.txt 를 고쳤다');
  await idle();
  assert.equal(await cards.count(), 3, '세션 허용한 명령을 또 물었다');
  assert.equal(await page.getByTestId('auto-allowed').innerText(), '자동 허용: npm test');
  assert.deepEqual(await page.getByTestId('tools').locator('summary').allInnerTexts(), ['명령 1개 실행', '파일 2개 고침', '명령 1개 실행', '명령 1개 실행']);
  assert.equal(await cards.nth(0).getByTestId('card-result').innerText(), '허용 · 이 세션 동안 같은 명령은 Plenum이 대신 허용');
  pass('승인 카드: 명령(작업 폴더)·파일 2개(변경 모두)·인자 목록(접힘), 세션 허용 뒤 같은 명령은 안 묻는다. 도구 한 줄');

  // ── (3-2) 지움·덮어씀·옮김: 카드가 하는 일을 말하고, 허용한 것만 디스크에 남는다 ──
  assert.equal(await page.getByTestId('permission-badge').innerText(), '고치기 전에 물어봄');
  const at = (...p: string[]) => path.join(cwd, ...p), text = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  fs.mkdirSync(at('옛'), { recursive: true });
  for (const [f, t] of [['지울 것.txt', '하나\n둘\n'], ['빈 것.txt', ''], ['있던 것.txt', '원래 글\n'], ['이름.txt', '그대로\n'], ['옛/a.txt', '옮긴다\n'], ['막힌 곳.txt', '없어질 글\n']]) fs.writeFileSync(at(f), t);
  const edit = (e: Record<string, string>) => ({ edit: [e], apply: true });
  const wants: [string, Record<string, string>, string[], () => [unknown, unknown]][] = [
    ['지움', { path: at('지울 것.txt'), kind: 'delete', old: '하나\n둘\n' }, ['지울 것.txt를 지울까?', `지움  ${at('지울 것.txt')}`, '- 하나', '- 둘'], () => [text(at('지울 것.txt')), null]],
    ['빈 파일 지움', { path: at('빈 것.txt'), kind: 'delete' }, ['빈 것.txt를 지울까?', '빈 파일이다'], () => [text(at('빈 것.txt')), null]],
    ['덮어씀', { path: at('있던 것.txt'), kind: 'add', new: '새 글\n' }, ['있던 것.txt를 덮어쓸까?', `덮어씀  ${at('있던 것.txt')}`, '있던 것.txt에 지금 있는 내용이 없어진다', '+ 새 글'], () => [text(at('있던 것.txt')), '새 글\n']],
    ['이름 바꿈', { path: at('새 이름.txt'), from: at('이름.txt') }, ['이름.txt를 새 이름.txt로 옮길까?', `옮김  ${at('이름.txt')} → ${at('새 이름.txt')}`, '내용은 그대로다'], () => [[text(at('이름.txt')), text(at('새 이름.txt'))].join(), ',그대로\n']],
    ['있는 파일 위로 옮김', { path: at('막힌 곳.txt'), from: at('옛', 'a.txt') }, ['로 옮길까?', '막힌 곳.txt에 지금 있는 내용이 없어진다', '내용은 그대로다'], () => [[text(at('옛', 'a.txt')), text(at('막힌 곳.txt'))].join(), ',옮긴다\n']],
  ];
  for (const [what, e, shown, disk] of wants) {
    await say(steps(what, [edit(e), { say: `${what} 끝` }]));
    await open.waitFor(T);
    const c = await open.innerText();
    for (const x of shown) assert.ok(c.includes(x), `${what} 카드에 "${x}"가 없다:\n${c}`);
    assert.ok(!/고칠까|그 밖의 입력|비어 있다/.test(c), `${what}:\n${c}`);
    assert.ok((await page.getByTestId('card-live').textContent())!.includes(shown[0]), `${what}: 확인 필요 줄이 다른 말을 한다`);
    assert.notDeepEqual(...disk(), `${what}: 허용하기 전에 디스크가 바뀌었다`);
    await shot(`codex-${what}`);
    await noHScroll(what);
    await open.getByRole('button', { name: '허용', exact: true }).click();
    await answer(`${what} 끝`);
    await idle();
    assert.deepEqual(...disk(), `${what}: 허용한 뒤 디스크`);
  }
  fs.writeFileSync(at('남길 것.txt'), '남는다\n');
  await say(steps('지움 거부', [edit({ path: at('남길 것.txt'), kind: 'delete', old: '남는다\n' })]));
  await open.waitFor(T);
  await open.getByRole('button', { name: '거부…' }).click();
  await page.keyboard.press('Enter');
  await idle();
  assert.equal(text(at('남길 것.txt')), '남는다\n', '거부했는데 지웠다');
  assert.match(await cards.last().locator('.c-done-what').innerText(), /^지움 남길 것\.txt$/);
  pass('지움·빈 파일 지움·덮어씀·이름 바꿈·있는 파일 위로 옮김: 카드가 하는 일을 말하고, 허용 뒤에만 디스크가 바뀐다. 거부하면 그대로');

  await say(steps('지워 줘', [{ cmd: 'rm 메모.txt' }]));
  await open.waitFor(T);
  await open.getByRole('button', { name: '거부…' }).click();
  await page.getByLabel('거부 이유').fill('메모는 남겨 둬');
  await page.keyboard.press('Enter');
  await idle();
  assert.equal(await cards.last().getByTestId('card-result').innerText(), '거부함 · "메모는 남겨 둬"를 다음 글과 함께 Codex에게 전달');
  await say(steps('질문해', [{ ask: { mode: 'form', message: '무엇을 할까', requestedSchema: { type: 'object', properties: { pick: { type: 'string', enum: ['가', '나'] } } } } }]));
  await page.getByRole('button', { name: '답하지 않기' }).click(T);
  await answer('답: {"action":"decline"}');
  await idle();
  await say(steps('예아니오', [{ ask: { mode: 'form', message: '몇 가지', requestedSchema: { type: 'object', properties: { 돌릴까: { type: 'boolean' }, 몇번: { type: 'integer' } }, required: ['돌릴까', '몇번'] } } }]));
  const form = page.locator('[data-testid=question-card][data-open]');
  await form.waitFor(T);
  assert.equal(await form.locator('input').count(), 1, '예·아니오 질문에 직접 쓰는 칸이 있다');
  await form.getByRole('button', { name: '예', exact: true }).click();
  await form.locator('input').fill('3개');
  await form.getByRole('button', { name: '보내기' }).click();
  await form.locator('.c-line.error').filter({ hasText: '정수' }).waitFor(T);
  assert.equal(await form.locator('input').inputValue(), '3개');
  await shot('codex-form');
  await noHScroll('질문 오류');
  await form.locator('input').fill('3');
  await form.getByRole('button', { name: '보내기' }).click();
  await answer('답: {"action":"accept","content":{"돌릴까":true,"몇번":3}}');
  await idle();
  await say(steps('안 골라도', [{ ask: { mode: 'form', message: '골라', requestedSchema: { type: 'object', properties: { 색: { type: 'string', enum: ['빨강', '파랑'] } } } } }, { request: 'x/unknown' }]));
  await form.getByText('안 골라도 된다').waitFor(T);
  await form.getByRole('button', { name: '안 고르고 보내기' }).click();
  await answer('답: {"action":"accept","content":{}}');
  const unk = page.getByTestId('unknown-card');
  await unk.waitFor(T);
  assert.match(await unk.innerText(), /Codex에서 .*Plenum이 거절했다/);
  assert.ok(!/터미널|Claude/.test(await unk.innerText()));
  await idle();
  await say(steps('망가져', [{ error: { code: -32603, message: '모델이 답하지 않는다' } }]));
  await page.locator('.c-line.error').filter({ hasText: '모델이 답하지 않는다' }).first().waitFor(T);   // 보낸 글에도 같은 말이 있다
  await idle();
  assert.equal(await page.locator('.c-line.error').filter({ hasText: '모델이 답하지 않는다' }).count(), 1, '턴 오류가 두 번 보인다');
  await say(steps('이어서', [{ say: '이어졌다' }]));
  await answer('이어졌다');
  await idle();
  pass('거부(이유는 다음 글과 함께)·질문 답하지 않기·모르는 요청(터미널 권하지 않음)·턴 오류 한 번, 그 뒤에도 이어진다');

  // ── (4) 이어하기 ──
  const [chat] = await chats();
  assert.equal(chat.provider, 'codex');
  await goNew();
  await handler.chats.close(chat.chatId);
  // 새로고침 + 목록이 늦게 와도 그 세션의 AI 를 알아내 보낸다
  let list!: () => void;
  const late = new Promise<void>((r) => { list = r; });
  await page.route('**/api/sessions', async (r) => { await late; await r.continue().catch(() => {}); });
  await radio('Claude').check();   // 고른 AI 와 상관없이 그 세션의 AI 로 간다
  await page.goto('about:blank');
  await page.goto(`${base}/#/project/${encodeURIComponent(proj.id)}/session/${chat.sessionId}`);
  await page.getByTestId('past-transcript').getByText('메모를 먼저 본다.', { exact: true }).waitFor(T);
  assert.equal(await page.locator('.composer .ai-mark').getAttribute('aria-label'), 'Codex');
  assert.equal(await page.getByRole('radio').count(), 0, '이미 있는 세션의 AI 를 바꿀 수 있다');
  assert.equal(await page.getByRole('button', { name: '터미널로 열기' }).count(), 0);
  await say('기억나?');
  await answer('끝났다');
  await idle();
  list();
  await rows.first().waitFor(T);
  await page.unroute('**/api/sessions');
  const [again] = await chats();
  assert.deepEqual([again.provider, again.sessionId], ['codex', chat.sessionId], '이어하기가 다른 AI 로 갔다');
  await page.reload();
  await page.getByTestId('past-transcript').getByText('메모를 먼저 본다.', { exact: true }).waitFor(T);
  await page.locator('.chat-inner > .c-user', { hasText: '기억나?' }).waitFor(T);
  assert.equal(await page.locator('.bubble', { hasText: '기억나?' }).count(), 1, '이어한 글이 두 번 보인다');
  await goNew();
  await handler.chats.close(again.chatId);
  await rows.and(page.locator(`[data-sid="${chat.sessionId}"]`)).click(T);
  await page.getByTestId('past-transcript').waitFor(T);
  assert.equal(await rows.first().locator('.ai-mark').getAttribute('data-ai'), 'codex');
  await noHScroll('지난 Codex 세션');
  pass('이어하기: 목록이 늦어도 Codex 로 이어진다, 앞 기록과 새 글이 한 번씩, 목록에 Codex 표시');

  // ── (4-2) 로그인이 풀린 뒤 그 세션을 열면: 어느 AI 의 것인지 몰라 보내지 않는다. 로그인하면 풀린다 ──
  env.FAKE_ACP_LOGIN = 'needed';
  await page.waitForTimeout(HELPER_IDLE * 5);
  await freshCheck();
  const claudes = claude.argsCalls().length;
  await page.goto('about:blank');
  await page.goto(`${base}/#/project/${encodeURIComponent(proj.id)}/session/${chat.sessionId}`);
  await problem.filter({ hasText: 'codex login' }).waitFor(T);
  await ta.fill('다른 AI 로 가면 안 되는 글');
  assert.equal(await sendBtn.isDisabled(), true, '모르는 세션인데 보내기가 켜져 있다');
  await ta.press('Enter');
  await page.waitForTimeout(200);
  assert.deepEqual([await ta.inputValue(), claude.argsCalls().length], ['다른 AI 로 가면 안 되는 글', claudes], '모르는 세션의 글이 나갔다');
  await shot('session-login');
  await noHScroll('모르는 세션');
  delete env.FAKE_ACP_LOGIN;
  await problem.getByRole('button', { name: '다시 확인' }).click();
  await page.getByTestId('past-transcript').getByText('메모를 먼저 본다.', { exact: true }).waitFor(T);
  await problem.waitFor({ state: 'detached', ...T });
  await sendBtn.click();
  await answer('끝났다');
  await idle();
  assert.equal(claude.argsCalls().length, claudes, 'Codex 세션인데 claude 가 떴다');
  assert.deepEqual([(await chats()).at(-1).provider, (await chats()).at(-1).sessionId], ['codex', chat.sessionId]);
  await page.goto('about:blank');
  await page.goto(`${base}/#/project/${encodeURIComponent(proj.id)}/session/aaaaaaaa-9999-4222-8333-444444444444`);
  await page.getByTestId('no-session').waitFor(T);
  await ta.fill('갈 곳 없는 글');
  assert.equal(await sendBtn.isDisabled(), true);
  // Codex 를 안 깔았으면 설치하라고 하지 않고 없는 세션이라고 한다
  setPath(NO_CODEX);
  await page.waitForTimeout(HELPER_IDLE * 5);
  await freshCheck();
  await page.goto('about:blank');
  await page.goto(`${base}/#/project/${encodeURIComponent(proj.id)}/session/aaaaaaaa-9999-4222-8333-444444444444`);
  await page.getByTestId('no-session').waitFor(T);
  assert.deepEqual([await problem.count(), await page.getByTestId('session-problem').count()], [0, 0]);
  setPath(WITH_CODEX);
  await freshCheck();
  pass('로그인이 풀린 Codex 세션: 보내기가 꺼지고 로그인 안내 → 로그인하면 풀려 Codex 로 간다. 정말 없는 세션은 없다고 한다');

  // ── (5) 모델·노력도는 AI 마다 따로 ──
  await fresh();
  await checked();
  await page.getByLabel('모델', { exact: true }).selectOption('opus');
  await radio('Codex').check();
  assert.deepEqual(await page.getByLabel('모델', { exact: true }).locator('option').allInnerTexts(), ['기본 모델', 'Fake 1', 'Fake 2']);
  await page.getByLabel('모델', { exact: true }).selectOption('fake-2');
  await page.getByLabel('노력도', { exact: true }).selectOption('medium');
  await page.getByLabel('모델', { exact: true }).selectOption('fake-1');
  assert.equal(await page.getByLabel('노력도', { exact: true }).inputValue(), '', '이 모델에 없는 노력도가 남았다');
  await page.getByLabel('모델', { exact: true }).selectOption('fake-2');
  await radio('Claude').check();
  assert.equal(await page.getByLabel('모델', { exact: true }).inputValue(), 'opus');
  await radio('Codex').check();
  await say('모델 확인');
  await answer('끝났다');
  assert.equal(await page.getByTestId('chat-model').innerText(), 'Codex · fake-2 · 보통');
  pass('모델·노력도를 AI 마다 따로 기억하고, 고른 모델에 없는 노력도는 기본으로');

  // ── (6) 못 쓰는 상태마다 다른 말, 보내기 꺼짐, 다시 확인 ──
  const said: string[] = [];
  const blocked = async (st: string, hint: RegExp) => {
    assert.equal(await aiCard('codex').locator('.ai-card-st').innerText(), st);
    await radio('Codex').check();
    assert.match(await problem.innerText(), hint);
    said.push(await problem.innerText());
    await ta.fill('못 보내는 글');
    assert.equal(await sendBtn.isDisabled(), true, `${st}: 보내기가 켜져 있다`);
    const n = (await chats()).length;
    await ta.press('Enter');
    await page.waitForTimeout(150);
    assert.deepEqual([(await chats()).length, await ta.inputValue()], [n, '못 보내는 글']);
    await noHScroll(st);
  };
  setPath(NO_CODEX);
  await freshCheck();
  await blocked('안 깔림', /설치하고 다시 확인한다/);
  assert.equal(await problem.getByRole('link', { name: '설치 안내' }).getAttribute('href'), 'https://developers.openai.com/codex/cli');
  setPath(WITH_CODEX);
  fs.mkdirSync(path.join(cfgDir, 'providers'), { recursive: true });
  const over = path.join(cfgDir, 'providers', 'codex.json');
  fs.writeFileSync(over, JSON.stringify({ schema: 1, id: 'codex', minVersion: '999.0.0' }));
  await recheck();
  await blocked('업데이트 필요', /999\.0\.0 이상으로 올린다/);
  fs.rmSync(over);
  env.FAKE_ACP_LOGIN = 'needed';
  await recheck();
  await blocked('로그인 필요', /codex login/);
  await shot('new-login');
  await shot('new-login-390', 390, 844);
  assert.equal(new Set(said).size, 3);
  // 못 쓰는 AI 가 있어도 Claude 는 보낼 수 있다
  await radio('Claude').check();
  assert.deepEqual([await problem.count(), await sendBtn.isEnabled()], [0, true]);
  await radio('Codex').check();
  await recheck();
  assert.equal(await sendBtn.isDisabled(), true, '로그인하지 않았는데 풀렸다');
  delete env.FAKE_ACP_LOGIN;
  await recheck();
  assert.deepEqual([await problem.count(), await sendBtn.isEnabled(), await ta.inputValue()], [0, true, '못 보내는 글']);
  // Claude 도 로그인이 안 됐으면 알린다
  env.FAKE_CLAUDE_AUTH = 'needed';
  await freshCheck();
  assert.equal(await aiCard('claude').locator('.ai-card-st').innerText(), '로그인 필요');
  await radio('Claude').check();
  assert.match(await problem.innerText(), /claude auth login/);
  assert.equal(await sendBtn.isDisabled(), true);
  await shot('claude-login');
  await noHScroll('Claude 로그인');
  delete env.FAKE_CLAUDE_AUTH;
  await recheck();
  assert.equal(await problem.count(), 0);
  await radio('Codex').check();
  // 창으로 돌아오면 저절로
  env.FAKE_ACP_LOGIN = 'needed';
  await freshCheck();
  await problem.waitFor(T);
  delete env.FAKE_ACP_LOGIN;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await problem.waitFor({ state: 'detached', ...T });
  await checked();
  pass('안 깔림·업데이트 필요·로그인 필요가 다른 말을 하고 보내기가 꺼진다. 다시 확인·창으로 돌아오기로 풀린다, 글은 그대로');

  // ── (7) 시작이 실패하면 쓴 글이 돌아온다 ──
  env.FAKE_ACP_LOGIN = 'needed';   // 확인한 뒤에 로그인이 풀렸다
  await say('잃으면 안 되는 글');
  await page.locator('.c-line.error').filter({ hasText: 'Codex 로그인이 필요하다' }).waitFor(T);
  await problem.waitFor(T);
  assert.equal(await ta.inputValue(), '잃으면 안 되는 글');
  assert.equal(await page.getByTestId('unsent').count(), 1, '대화에 못 보냈다는 표시가 없다');
  await shot('unsent');
  await goNew();
  assert.equal(await ta.inputValue(), '잃으면 안 되는 글', '새 세션으로 가니 글이 없어졌다');
  delete env.FAKE_ACP_LOGIN;
  await recheck();
  env.FAKE_ACP_EXIT = 'session/new';
  await sendBtn.click();
  await ended();
  await page.locator('.c-line.error').filter({ hasText: 'Codex 가 끝났다' }).waitFor(T);
  assert.equal(await ta.inputValue(), '잃으면 안 되는 글');
  delete env.FAKE_ACP_EXIT;
  await sendBtn.click();                 // 같은 화면에서 다시
  await answer('끝났다');
  assert.equal(await ta.inputValue(), '');
  assert.equal((await chats()).at(-1).provider, 'codex');
  pass('시작 실패(로그인 풀림·프로세스 죽음): 쓴 글이 입력창에 돌아오고, 새 세션으로 가도 남고, 그 자리에서 다시 보낼 수 있다');

  // ── (7-1) 대화하는 중에 로그인이 만료됐다. 상태를 확인하면 준비됨이다(로그인 파일이 그대로다) → 그래도 로그인 단추가 나오고, 다시 보내면 이어진다 ──
  {
    const logins: string[] = [], lost = page.getByTestId('login-lost');
    await page.route('**/api/setup', (r) => r.fulfill({ json: { canRun: true, git: true, job: null } }));   // 단추는 Windows 에만 있다
    await page.route('**/api/setup/login', (r) => { logins.push(r.request().postDataJSON().ai); return r.fulfill({ json: { ok: true } }); });
    await fresh();
    await radio('Codex').check();
    await say(steps('첫 글', [{ say: '첫 답' }]));
    await answer('첫 답');
    await idle();
    await say(steps('만료', [{ error: { code: -32000, message: 'Authentication required' } }]));
    await lost.waitFor(T);
    await idle();
    await page.locator('.c-line.error').filter({ hasText: /Codex 로그인이 필요하다.*다시 보낸다/ }).waitFor(T);
    assert.equal(await problem.count(), 0);
    await noHScroll('로그인 풀림');
    await shot('login-lost');
    await shot('login-lost-390', 390, 844);
    await lost.getByRole('button', { name: 'Codex 로그인' }).click();
    await lost.getByText('새로 열린 창에서 로그인한다. 로그인했으면 다시 보낸다.').waitFor(T);
    assert.deepEqual(logins, ['codex']);
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
    await page.waitForTimeout(300);
    assert.match(await lost.innerText(), /로그인했으면 다시 보낸다/, '돌아오니 안내가 처음으로 돌아갔다');
    const was = (await chats()).at(-1);
    await say(steps('다시', [{ say: '둘째 답' }]));
    await answer('둘째 답');
    await lost.waitFor({ state: 'detached', ...T });
    const now = (await chats()).at(-1);
    assert.deepEqual([now.sessionId, now.chatId === was.chatId], [was.sessionId, false], '새 로그인을 모르는 프로세스에 보냈다');
    assert.equal(await page.getByTestId('assistant-text').filter({ hasText: '첫 답' }).count(), 1, '앞 대화가 한 번 보이지 않는다');
    // 설정에서도: 준비됨이어도 다시 로그인할 수 있다
    await page.goto(`${base}/#/settings/ai`);
    const row = page.locator('[data-testid=ai-row][data-ai=codex]');
    await row.getByRole('button', { name: 'Codex 다시 로그인' }).click();
    await row.getByTestId('login-opened').waitFor(T);
    await shot('settings-relogin');
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
    await row.getByTestId('login-opened').waitFor({ state: 'detached', ...T });
    assert.deepEqual(logins, ['codex', 'codex']);
    // 준비됨으로 보일 때 눌렀는데, 그때 돌던 확인이 풀린 것을 봤다 → 로그인하고 돌아오면 안내가 바로 사라진다
    const fresh1 = /\/api\/providers\?fresh=1$/;
    let go!: () => void; const held = new Promise<void>((ok) => { go = ok; });
    await page.route(fresh1, async (r) => {
      const res = await r.fetch(), j = await res.json();
      await held;
      Object.assign(j.providers.find((p: any) => p.id === 'codex'), { problem: 'login', hint: '로그인이 필요하다' });
      await r.fulfill({ json: j });
    }, { times: 1 });
    await page.getByRole('button', { name: '다시 확인' }).click();
    await row.getByRole('button', { name: 'Codex 다시 로그인' }).click();
    await row.getByTestId('login-opened').waitFor(T);
    go();
    await row.getByTestId('ai-state').filter({ hasText: '로그인 필요' }).waitFor(T);
    await row.getByTestId('login-opened').waitFor(T);
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
    await row.getByTestId('login-opened').waitFor({ state: 'detached', ...T });
    for (const u of ['**/api/setup', '**/api/setup/login']) await page.unroute(u);
    await fresh();
    await radio('Codex').check();
    pass('대화하는 중에 로그인이 만료됨: 준비됨이어도 로그인 단추, 다시 보내면 새 프로세스로 같은 대화가 이어진다. 설정에는 다시 로그인');
  }

  // ── (7-1b) AI 가 글을 받은 뒤 답이 오기 전에 새로고침: 간 글이 입력칸에 되살아나지 않는다(다시 누르면 두 번 간다). 끊기는 순서가 때마다 달라서 여러 번 ──
  {
    await fresh();
    await radio('Codex').check();
    await say('처음');
    await idle();
    for (let i = 1; i <= 6; i++) {
      let got!: () => void; const arrived = new Promise<void>((ok) => { got = ok; });
      await page.route('**/send', async (r) => { await r.fetch(); got(); }, { times: 1 });   // 화면은 답을 못 받는다
      await say(`간 글 ${i}`);
      await arrived;
      await page.reload();
      await page.getByText(`간 글 ${i}`, { exact: true }).first().waitFor(T);
      assert.equal(await ta.inputValue(), '', `이미 간 글이 되살아났다(${i}번째)`);
      await idle();
    }
    pass('보내는 중에 새로고침 → 간 글은 대화에 있고 입력칸에 되살아나지 않는다');
  }

  // ── (7-2) 승인 방식을 못 정함 · 다른 화면에 있을 때 실패 · 도는 중에 보낸 글 ──
  env.FAKE_ACP_REJECT_MODE = '1';
  await goNew();
  await say('묻지 않고 고치면 안 되는 글');
  await page.locator('.c-line.error').filter({ hasText: '승인 방식(read-only)을 정하지 못하게 했다' }).waitFor(T);
  await page.getByTestId('unsent').waitFor(T);
  assert.equal(await ta.inputValue(), '묻지 않고 고치면 안 되는 글');
  assert.ok(!acp.stdin().some((m) => m.method === 'session/prompt' && JSON.stringify(m).includes('묻지 않고 고치면')), '승인 방식을 못 정했는데 글이 갔다');
  await noHScroll('승인 방식 실패');
  delete env.FAKE_ACP_REJECT_MODE;
  await goNew();
  // 이 글을 받은 어댑터: 보낸 뒤에 뜬 것 중 살아 있는 것을 끝낸다
  const kill = (from: number) => { for (const { pid } of acp.argsCalls().slice(from)) if (isAlive(pid)) process.kill(pid); };
  env.FAKE_ACP_STUCK = 'session/new';
  let from = acp.argsCalls().length;
  await ta.fill('떠난 뒤 실패한 글');
  await sendBtn.click();
  await page.waitForURL(/\/chat\//, T);
  await goNew();
  await ta.fill('그사이 쓴 글');
  while (!acp.argsCalls().slice(from).some((c) => isAlive(c.pid))) await page.waitForTimeout(50);
  delete env.FAKE_ACP_STUCK;
  kill(from);
  await page.waitForFunction(() => (document.getElementById('composer') as HTMLTextAreaElement).value !== '그사이 쓴 글', null, T);
  assert.equal(await ta.inputValue(), '떠난 뒤 실패한 글\n그사이 쓴 글');
  await page.waitForTimeout(500);
  assert.equal(await ta.inputValue(), '떠난 뒤 실패한 글\n그사이 쓴 글', '글이 두 번 들어갔다');
  await ta.fill('');
  from = acp.argsCalls().length;
  await say('먼저 한 턴');               // 가짜는 턴이 끝나야 세션을 남긴다
  await answer('끝났다');
  await idle();
  await say(steps('오래 도는 일', [{ say: '시작했다' }, { hang: true }]));
  await answer('시작했다');
  await say('밀린 글');
  await page.locator('.bubble', { hasText: '밀린 글' }).waitFor(T);
  assert.equal(await ta.inputValue(), '');
  kill(from);
  await page.getByTestId('unsent').waitFor(T);
  assert.equal(await ta.inputValue(), '밀린 글');
  assert.deepEqual(await page.locator('.c-user[data-unsent] .bubble').allInnerTexts(), ['밀린 글'], '이미 간 글까지 못 보냈다고 한다');
  await shot('unsent-queued');
  await sendBtn.click();                 // 같은 세션으로 이어진다
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=assistant-text]').length === 3, null, T);
  await idle();
  assert.equal(await ta.inputValue(), '');
  pass('승인 방식을 못 정하면 시작하지 않는다. 떠난 뒤 실패한 글은 새 세션에, 도는 중에 밀린 글은 그 세션에 한 번씩 돌아온다');

  // ── (8) 한도는 AI 마다 ──
  const resetAt = new Date(Date.now() + 3600e3).toISOString();
  env.FAKE_ACP_QUOTA = JSON.stringify([{ poolId: 'codex', meters: [{ meterId: 'primary', window: 'PT5H', usedPercent: 100, status: 'exceeded', resetsAt: resetAt }, { meterId: 'secondary', window: 'P7D', usedPercent: 61, status: 'ok' }] }]);
  await page.waitForTimeout(HELPER_IDLE * 5);
  await goNew();
  await say('한도까지');
  await page.getByTestId('limit-rejected').filter({ hasText: 'Codex 5시간 한도를 다 썼다' }).waitFor(T);
  assert.match(await page.getByTestId('limit-codex-codex/primary').innerText(), /Codex 5시간\s*100%/);
  assert.match(await page.getByTestId('limit-codex-codex/secondary').innerText(), /Codex 7일\s*61%/);
  await goNew();
  await ta.fill('보낼 글');
  assert.equal(await sendBtn.isDisabled(), true);
  assert.equal(await aiCard('codex').locator('.ai-card-st').innerText(), '한도를 다 씀');
  await noHScroll('Codex 한도');
  await radio('Claude').check();
  assert.equal(await page.getByTestId('limit-rejected').count(), 0, 'Claude 에 Codex 한도가 보인다');
  const ok = path.join(root, 'ok.jsonl');
  replyScript(ok, 'aaaaaaaa-2222-4222-8333-444444444444', '클로드가 답한다');
  env.FAKE_STREAM_SCRIPT = ok;
  await sendBtn.click();
  await answer('클로드가 답한다');
  // 반대: Claude 가 막혀도 Codex 는 된다
  env.FAKE_ACP_QUOTA = JSON.stringify([{ poolId: 'codex', meters: [{ meterId: 'primary', window: 'PT5H', usedPercent: 12, status: 'ok' }] }]);
  await page.waitForTimeout(HELPER_IDLE * 5);
  handler.chats.setProviderLimits('codex', [{ id: 'codex/primary', label: '5시간', usedPct: 12, resetsAt: null, status: 'ok', rawStatus: 'ok' }]);
  const lim = path.join(root, 'limit.jsonl');
  limitScript(lim, Math.floor(Date.now() / 1000) + 3600);
  env.FAKE_STREAM_SCRIPT = lim;
  await goNew();
  await say('클로드 한도');
  await page.getByTestId('limit-rejected').waitFor(T);
  await fresh();
  await checked();
  await page.getByTestId('limit-rejected').waitFor(T);
  await radio('Codex').check();
  await page.getByText('준비됨. 5시간 한도 12% 씀').waitFor(T);
  assert.equal(await page.getByTestId('limit-rejected').count(), 0);
  await say('코덱스는 된다');
  await answer('끝났다');
  pass('한도: Codex 가 막혀도 Claude 로, Claude 가 막혀도 Codex 로 보낼 수 있다. 왼쪽 아래 Codex 줄');

  assert.deepEqual(errors, []);
  console.log(`codex 통과 (${done})`);
} catch (e) {
  const f = path.join(os.tmpdir(), 'plenum-codex-fail.png');
  await page.screenshot({ path: f }).catch(() => {});
  console.error(`실패 화면: ${f}`);
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
  await handler.chats.shutdownAll().catch(() => {});
  await handler.helpers.shutdown();
  await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
  const left = acp.argsCalls().map((c) => c.pid).filter(isAlive);
  if (left.length) { console.error(`남은 어댑터 프로세스: ${left.join(', ')}`); process.exitCode = 1; }
}
