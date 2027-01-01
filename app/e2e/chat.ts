// 프로젝트 창 채팅 흐름 (실패하면 종료 코드 1, 스크린샷을 남긴다).
// 가짜 claude(stream 모드)로 진짜 녹화(test/fixtures/providers/claude/2.1.323)를 재생한다. 진짜 claude·~/.claude 는 건드리지 않는다.
// 쓰는 법: npm run e2e  (vite build 뒤 flows.ts 다음에 돈다)  ·  따로: npx tsx e2e/chat.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { chromium, type Locator } from 'playwright';
import { createHandler, listen } from '../server/app.ts';
import type { Command } from '../server/open.ts';
import { makeFakeStreamClaude } from '../test/fakeclaudeStream.ts';
import { makeKitRepo } from '../test/kitrepo.ts';
import { ask, cardScript, copyHistory, next, say, stepsScript, turnEnd, use, used, longScript, DENY_ENTER_ID, denyEnterScript, KIT_WORKER, kitWorkerScript, limitScript, placeholders, REC, replyScript, twoTurnScript } from './chatfix.ts';

const SERVER_DOWN = 'Plenum 서버가 꺼져 있음 — 터미널에서 다시 켜기';
const root = fs.mkdtempSync(path.join(os.tmpdir(), '홍길동 채팅-'));
const projDir = path.join(root, '내 프로젝트');
fs.mkdirSync(projDir);
const claudeHome = path.join(root, 'claude home');
fs.mkdirSync(claudeHome);
const fake = makeFakeStreamClaude(path.join(root, '가짜'));
const env = fake.env({ script: REC('01-cards.jsonl'), extra: { CLAUDE_CONFIG_DIR: claudeHome } });
const launched: Command[] = [];
const PAST = '279fe3c2-3715-4f89-ac82-284e5c2f6842';
copyHistory(claudeHome, projDir, '-tmp-plenum-rec-----AbCdEf', PAST);
copyHistory(claudeHome, projDir, '-tmp-plenum-rec-----AbCdEf', '4b6b568b-6d83-4d93-ba05-7c608b2d16f6');
// 질문 a.txt 답 + rm a.txt 거부가 있는 진짜 기록(b5b49096). 01 녹화 채팅과 세션 ID 가 같아 다른 ID 로 복사한다
const S01 = 'e01e01e0-5604-499f-a80b-49f35d8d09bb';
copyHistory(claudeHome, projDir, '-tmp-plenum-rec-----AbCdEg', 'b5b49096-5604-499f-a80b-49f35d8d09bb', S01);

// 워커 모델: kit 레포 대신 같은 자리(workerModel)에 넣는다. kit 워커 정의에서 찾는 부분(접두어 떼기)은 단위 테스트(chat.test)가 본다
const handler = createHandler({ cfgDir: path.join(root, '설정'), env, claudeHome, workerModel: (t) => (t === KIT_WORKER ? 'haiku' : null), launcher: async (c) => { launched.push(c); return { ok: true } as const; } });
let { server, port } = await listen(handler, 0);
const base = `http://127.0.0.1:${port}`;
const H = { 'Content-Type': 'application/json', 'X-Plenum': '1' };
const proj = await (await fetch(`${base}/api/projects`, { method: 'POST', headers: H, body: JSON.stringify({ kind: 'local', path: projDir }) })).json();
const projUrl = `${base}/#/project/${encodeURIComponent(proj.id)}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 860 }, colorScheme: 'dark' });
const T = { timeout: 20000 };
const ok: string[] = [];
const pass = (s: string) => { ok.push(s); console.log(`  ✓ ${s}`); };

const composer = () => page.locator('.composer');
async function sendText(t: string) {
  await page.getByLabel('메시지', { exact: true }).fill(t);
  await composer().getByRole('button', { name: '보내기' }).click();
}
async function noHScroll(where: string) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(r.sw <= r.iw, `${where}: 가로 스크롤 생김 (scrollWidth ${r.sw} > ${r.iw})`);
}
const newSession = async () => { await page.getByRole('link', { name: '새 세션', exact: true }).click(); await page.getByRole('heading', { name: '누구한테 맡길까?' }).waitFor(T); };
// 지난 세션 줄을 누르면 바로 열린다(버튼을 한 번 더 누르지 않는다)
const expand = async () => { const more = page.getByRole('button', { name: /^더 보기/ }); while (await more.count()) await more.first().click(); };
const openRow = async (r: Locator) => { await expand(); await r.click(); await page.locator('[data-testid=session-row][aria-current=page]').and(r).waitFor(T); await page.getByTestId('past-transcript').waitFor(T); assert.equal(await page.getByRole('button', { name: '이어하기' }).count(), 0); };
const liveBubbles = () => page.locator('.chat-inner > .c-user .bubble').allInnerTexts(); // 지난 기록(.c-past) 안의 글은 빼고
const hash = () => page.evaluate(() => window.location.hash);
async function noPlaceholder(where: string) {
  const found = await placeholders(page);
  assert.deepEqual(found, [], `${where}: 자리표시가 보인다`);
}
const waitChat = async (pid: string, chatId: string, state: string) => {
  for (let i = 0; i < 200; i++) {
    const cs = await (await fetch(`${base}/api/projects/${pid}/chats`)).json();
    if (cs.some((c: any) => c.chatId === chatId && c.state === state)) return;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error(`채팅이 ${state} 가 안 됐다`);
};
const startChat = async (pid: string, body: unknown) => (await (await fetch(`${base}/api/projects/${pid}/chats`, { method: 'POST', headers: H, body: JSON.stringify(body) })).json()).chat;
const status = () => page.getByTestId('chat-status');
// 위 줄 상태: 글은 "확인 필요"·"작업 중"뿐이고 끝나면 비어 있다. data-state 는 늘 있다
const needsMe = () => page.locator('[data-testid=chat-status][data-state=waiting]').filter({ hasText: /^확인 필요$/ }).waitFor(T);
const finished = async () => {
  await page.locator('[data-testid=chat-status]:is([data-state=idle],[data-state=ended])').waitFor({ state: 'attached', ...T });
  assert.equal(await status().innerText(), '', '끝났는데 상태 글이 남았다');
};
const responses = () => fake.stdin().filter((x) => x.type === 'control_response').map((x) => x.response);
function closeServer(s: http.Server) { return new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }); }

try {
  // ── 노력도 드롭다운: --effort 가 있으면 보인다 ──
  await page.goto(projUrl);
  await page.getByRole('link', { name: '새 세션', exact: true }).waitFor(T);
  await page.getByLabel('노력도', { exact: true }).waitFor(T);
  await page.locator('.c-opts[data-caps=effort]').waitFor(T);
  assert.equal(await page.getByLabel('모델', { exact: true }).inputValue(), '');
  assert.equal(await page.getByLabel('모델', { exact: true }).locator('option').first().innerText(), '기본 모델');
  assert.equal(await page.getByLabel('노력도', { exact: true }).locator('option').first().innerText(), '기본 노력도');
  pass('(c) 노력도 드롭다운 보임(--effort 있음), 기본 글자 "기본 모델"·"기본 노력도"');

  await noPlaceholder('새 세션');
  // 검사가 진짜로 잡는지: 화면 글이면 어떤 낱말이든, 대화 내용이면 아니다
  await page.evaluate(() => { const d = document.createElement('div'); d.id = 'fake-ph'; d.innerHTML = '<p>용량 [<b>아무</b> 낱말]</p><p class="bubble">배열 [1]</p><input placeholder="[이름]">'; document.querySelector('main')!.append(d); });
  assert.deepEqual(await placeholders(page), ['[아무 낱말]', '[이름]']);
  await page.evaluate(() => document.getElementById('fake-ph')!.remove());
  assert.equal(await hash(), `#/project/${encodeURIComponent(proj.id)}/new`, '돌고 있는 채팅이 없는데 새 세션 주소가 아니다');
  // 모드 이야기는 jh-kit 을 쓰는 사람에게만 한다
  assert.equal(await page.getByText('git이 아니라서 절약~극한 모드는').count(), 0, 'kit 레포가 없는데 모드 안내가 있다');

  // ── (1) 01 녹화: 질문 → 허용 → 이 세션 동안 허용 → 거부+이유 ──
  await sendText('시작');
  const q = page.getByTestId('question-card').last();
  await q.getByRole('button', { name: /^a\.txt/ }).waitFor(T);
  await needsMe();
  await noHScroll('질문 카드');

  // 새 채팅이 시작되면 주소만 그 채팅으로 바뀐다 (쓴 글은 그대로)
  assert.match(await hash(), /^#\/project\/[^/]+\/chat\/[^/]+$/, '채팅이 시작됐는데 주소가 그 채팅이 아니다');
  const chatHash = await hash();

  // (7) 응답 중 새로고침 → 대기 카드가 다시 보인다
  await page.reload();
  await page.getByTestId('question-card').last().getByRole('button', { name: /^a\.txt/ }).waitFor(T);
  assert.equal(await page.getByTestId('question-card').last().getByTestId('card-result').count(), 0, '새로고침 뒤 카드가 답한 것으로 보인다');
  await needsMe();
  assert.equal(await hash(), chatHash, '새로고침 뒤 다른 세션이 나왔다');
  assert.deepEqual(await page.locator('.bubble').allInnerTexts(), ['시작']);
  pass('(7) 응답 중 새로고침 → 대기 질문 카드 복원·상태 "확인 필요"');

  await page.getByTestId('question-card').last().getByRole('button', { name: /^a\.txt/ }).click();
  await page.getByTestId('question-card').last().getByTestId('card-result').filter({ hasText: '→ a.txt (Recommended)' }).waitFor(T);
  const perm = (cmd: string) => page.getByTestId('permission-card').filter({ hasText: cmd });
  await perm('touch a.txt').getByRole('button', { name: '허용', exact: true }).click(T);
  await perm('touch a.txt').getByTestId('card-result').filter({ hasText: /^허용$/ }).waitFor(T);
  await needsMe();
  const sess = perm('touch c.txt').getByRole('button', { name: /이 세션 동안/ });
  await sess.waitFor(T);
  assert.equal((await sess.innerText()).replace(/\s+/g, ' '), '이 세션 동안 이 명령 허용');
  await sess.click();
  await perm('touch c.txt').getByTestId('card-result').filter({ hasText: '허용 · 이 세션 동안 같은 명령은 다시 묻지 않음' }).waitFor(T);
  await perm('rm a.txt').getByRole('button', { name: '거부…' }).click(T);
  // 이유는 한 글자씩 타이핑(fill 아님) → "거부 보내기" 클릭
  await page.getByLabel('거부 이유').pressSequentially('지우지마', { delay: 40 });
  await noHScroll('승인 카드(거부 이유)');
  await perm('rm a.txt').getByRole('button', { name: '거부 보내기' }).click();
  await perm('rm a.txt').getByTestId('card-result').filter({ hasText: '거부함 · "지우지마"를 Claude에게 전달' }).waitFor(T);
  const shownReason = /"(.*)"를 Claude에게 전달/.exec(await perm('rm a.txt').getByTestId('card-result').innerText())?.[1];
  await page.getByTestId('assistant-text').filter({ hasText: 'Not done: step 5 failed' }).waitFor(T);
  await finished();
  const r = responses();
  assert.equal(r.length, 4, JSON.stringify(r));
  assert.deepEqual(r[0].response.updatedInput.answers, { 'Which file name?': 'a.txt (Recommended)' });
  assert.equal(r[0].response.behavior, 'allow');
  assert.deepEqual(r[1].response, { behavior: 'allow', updatedInput: { command: 'touch a.txt', description: 'Create a.txt' } });
  assert.deepEqual(r[2].response.updatedPermissions, [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch c.txt' }], behavior: 'allow', destination: 'session' }]);
  assert.deepEqual(r[3].response, { behavior: 'deny', message: '사용자가 직접 거부했다(훅 아님). 이유: 지우지마' });
  assert.equal(r[3].response.message.split('이유: ')[1], shownReason, '카드 결과 줄의 이유와 message 의 이유가 다르다');
  const tools = page.getByTestId('tools');
  assert.ok(await tools.count() >= 1);
  assert.match(await tools.first().locator('summary').innerText(), /^명령 \d+개 실행/);
  assert.equal(await tools.first().evaluate((d) => (d as HTMLDetailsElement).open), false, '도구 줄은 기본 접힘');
  // 끝 메시지의 마크다운: 굵게·인라인 코드가 요소로
  const last = page.getByTestId('assistant-text').filter({ hasText: 'Not done' });
  assert.ok(await last.locator('strong').count() > 0 && await last.locator('code').count() > 0, '마크다운이 그려지지 않았다');
  assert.match(await page.getByTestId('limit-5시간').innerText(), /\d+%/);
  await noHScroll('끝남');
  await noPlaceholder('대화');
  pass('(1) 01 녹화: 질문 a.txt → 허용 → 이 세션 동안 `touch c.txt` 허용 → 거부+이유(타이핑·클릭) → 끝 메시지, stdin 응답 4개 모양 맞음, 도구 접힘, 한도 표시');

  // ── (2) 03 녹화: 모드 질문 → 모드 없음 → 헤더 ──
  env.FAKE_STREAM_SCRIPT = REC('03-mode.jsonl');
  await newSession();
  await sendText('README.md 첫 줄을 "# fake project" 로 바꿔줘');
  const mq = page.getByTestId('question-card').last();
  await mq.locator('.c-tag', { hasText: '모드' }).waitFor(T);
  await mq.getByRole('button', { name: /^모드 없음/ }).click();
  await page.getByTestId('mode-badge').filter({ hasText: /^모드 없음$/ }).waitFor(T);
  const edit = page.getByTestId('permission-card').last();
  await edit.getByText('README.md를 고칠까?').waitFor(T);
  assert.equal(await edit.locator('details').count(), 1, 'Edit 승인 카드에 접힌 diff 가 없다');
  assert.equal(await edit.getByRole('button', { name: /이 세션 동안/ }).count(), 0, 'addRules 가 없는데 이 세션 동안 허용이 보인다');
  await edit.getByRole('button', { name: '허용', exact: true }).click();
  await page.getByTestId('assistant-text').filter({ hasText: '바꿨습니다' }).waitFor(T);
  pass('(2) 03 녹화: 모드 질문 → "모드 없음" → 헤더 "모드 없음", Edit 카드(diff 접힘, 이 세션 동안 없음)');

  // ── (3) 04 녹화: 워커 표 2줄 → 끝남 ──
  env.FAKE_STREAM_SCRIPT = REC('04-agents.jsonl');
  await newSession();
  await sendText('워커 두 개');
  const runs = page.getByTestId('worker-run');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=worker-run]').length === 2, null, T);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=worker-run]')].every((e) => e.getAttribute('data-state') === 'done'), null, T);
  for (let i = 0; i < 2; i++) assert.match(await runs.nth(i).innerText(), /끝남/);
  assert.equal(await page.getByTestId('worker-table').count(), 1, '턴 하나에 워커 표 하나');
  await page.getByTestId('assistant-text').filter({ hasText: 'ALL DONE' }).waitFor(T);
  await noHScroll('워커 표');
  assert.equal(await page.getByTestId('worker-table').getByTestId('model-chip').count(), 0, 'general-purpose(모델 없음)에 모델 칩이 보인다');
  pass('(3) 04 녹화: 워커 표 2줄(count files·say hi) → 둘 다 끝남, general-purpose 는 모델 칩 없음');

  // ── (g) kit 워커(jh-kit:w-implement-lite): 워커 표에 모델 칩, 도는 동안 왼쪽 작동 중에 그 줄, 턴이 끝나면 사라짐 ──
  const gScript = path.join(root, 'kit-worker.jsonl');
  kitWorkerScript(gScript, 'eeeeeeee-1111-4222-8333-444444444444', 9000);
  env.FAKE_STREAM_SCRIPT = gScript;
  await newSession();
  await sendText('kit 워커');
  const kitRun = page.getByTestId('worker-run').filter({ hasText: 'w-implement-lite' });
  await kitRun.locator('[data-testid=model-chip]', { hasText: 'haiku' }).waitFor(T);
  assert.equal(await kitRun.getAttribute('data-state'), 'running');
  assert.match(await kitRun.getByTestId('model-chip').getAttribute('class') ?? '', /\bchip\b/);
  const actRow = page.getByTestId('activity-row').filter({ hasText: 'w-implement-lite' });
  await actRow.waitFor(T);
  assert.equal(await actRow.getByTestId('model-chip').innerText(), 'haiku', '작동 중 줄과 워커 표 칩이 다르다');
  assert.equal(await kitRun.getAttribute('data-state'), 'running', '작동 중 줄을 보기 전에 워커가 끝났다(대본 지연이 짧다)');
  // 왼쪽 경과 시간: 1초 시계로 오른다(0:00 에 멈추지 않고, 2초 폴링 박자로 건너뛰지도 않음)
  const secs = async () => { const m = /실행 중 · (\d+):(\d\d)/.exec((await actRow.locator('.astate').innerText()).replace(/\s+/g, ' ')); return m ? Number(m[1]) * 60 + Number(m[2]) : -1; };
  const seen = [await secs()];
  for (let t = Date.now(); Date.now() - t < 5000 && !(seen[seen.length - 1] >= seen[0] + 2 && seen.some((v, i) => i > 0 && v - seen[i - 1] === 1));) {
    await page.waitForTimeout(100);
    const v = await secs();
    if (v !== seen[seen.length - 1]) seen.push(v);
  }
  assert.ok(seen[0] >= 0 && seen[seen.length - 1] >= seen[0] + 2, `왼쪽 작동 중 경과가 안 오른다: ${seen.join(' → ')}`);
  assert.ok(seen.some((v, i) => i > 0 && v - seen[i - 1] === 1), `왼쪽 작동 중 경과가 1초씩 안 오른다: ${seen.join(' → ')}`);
  assert.equal(await kitRun.getAttribute('data-state'), 'running', '경과를 보는 동안 워커가 끝났다(대본 지연이 짧다)');
  await page.getByTestId('assistant-text').filter({ hasText: '워커가 끝났다' }).waitFor(T);
  await finished();
  await actRow.waitFor({ state: 'detached', ...T });
  assert.equal(await kitRun.getAttribute('data-state'), 'done');
  assert.equal(await kitRun.getByTestId('model-chip').innerText(), 'haiku', '끝난 뒤 워커 표 칩이 사라졌다');
  await noHScroll('kit 워커 표');
  pass('(g) kit 워커 jh-kit:w-implement-lite → 워커 표 모델 칩 haiku, 도는 동안 왼쪽 작동 중 줄(같은 칩, 경과 1초씩 오름), 턴 끝나면 작동 중에서 사라짐');

  // ── (h) PowerShell 카드: 명령 코드 블록, 거부 이유 타이핑 → Enter 로 보내기 → stdin message 에 이유 ──
  const hScript = path.join(root, 'deny-enter.jsonl');
  denyEnterScript(hScript, '99999999-1111-4222-8333-444444444444');
  env.FAKE_STREAM_SCRIPT = hScript;
  await newSession();
  await sendText('메모 지워');
  const ps = page.getByTestId('permission-card').filter({ hasText: 'Remove-Item 메모.txt' });
  await ps.waitFor(T);
  assert.equal(await ps.locator('code.cmd').innerText(), 'Remove-Item 메모.txt');
  assert.match(await ps.locator('.c-title').innerText(), /^이 명령을 실행할까\?$/);
  assert.ok(!(await ps.innerText()).includes('"command"'), 'PowerShell 카드에 입력 JSON 이 보인다');
  await ps.getByRole('button', { name: '거부…' }).click();
  const why = ps.getByLabel('거부 이유');
  await why.pressSequentially('메모는 남겨 둬', { delay: 40 });
  await why.press('Enter');
  await ps.getByTestId('card-result').filter({ hasText: '거부함 · "메모는 남겨 둬"를 Claude에게 전달' }).waitFor(T);
  await page.getByTestId('assistant-text').filter({ hasText: '거부를 받았다' }).waitFor(T);
  const hShown = /"(.*)"를 Claude에게 전달/.exec(await ps.getByTestId('card-result').innerText())?.[1];
  const hResp = fake.stdin().find((x) => x.type === 'control_response' && x.response.request_id === DENY_ENTER_ID)?.response.response;
  assert.deepEqual(hResp, { behavior: 'deny', message: '사용자가 직접 거부했다(훅 아님). 이유: 메모는 남겨 둬' });
  assert.equal(hResp.message.split('이유: ')[1], hShown, '카드 결과 줄의 이유와 message 의 이유가 다르다');
  pass('(h) PowerShell 카드 → 명령 코드 블록(JSON 없음), 이유 타이핑 → Enter → stdin message 에 같은 이유');

  // ── (4) 지난 세션을 누르면 기록이 보인다 ──
  const transcript = await (await fetch(`${base}/api/projects/${proj.id}/sessions/${PAST}/transcript`)).json();
  const firstUser = transcript.find((x: any) => x.type === 'user').text as string;
  const row = page.locator(`[data-testid=session-row][data-sid="${PAST}"]`);
  // 5개까지만 보이고 나머지는 "더 보기 (n)"
  await page.getByRole('button', { name: /^더 보기 \(\d+\)$/ }).waitFor(T);
  assert.equal(await row.count(), 0, '다섯 줄 밖의 지난 세션이 접히지 않았다');
  await expand();
  await row.waitFor(T);
  await openRow(row);
  const pastBox = page.getByTestId('past-transcript');
  await pastBox.waitFor(T);
  assert.ok((await pastBox.innerText()).includes(firstUser.slice(0, 20)), `지난 기록에 첫 질문이 없다: ${firstUser.slice(0, 20)}`);
  pass(`(4) 지난 세션을 누르면 바로 지난 기록(${transcript.length}줄) 그려짐`);

  // ── (a) 지난 기록의 카드 줄: 접두어가 한 번씩만 ──
  const row01 = page.locator(`[data-testid=session-row][data-sid="${S01}"]`);
  await openRow(row01);
  await page.getByTestId('past-answered').first().waitFor(T);
  assert.deepEqual(await page.getByTestId('past-answered').allInnerTexts(), ['답함: a.txt', '거부함: Bash rm a.txt']);
  pass('(a) 지난 기록 카드 줄 "답함: a.txt"·"거부함: Bash rm a.txt" (접두어 한 번씩)');
  // 지난 기록 도구 줄: 채팅 화면처럼 명령까지("Bash" 만이 아니라)
  const pastTools = await page.getByTestId('past-tools').locator('summary').allInnerTexts();
  assert.deepEqual(pastTools, ['명령 3개 실행', '명령 1개 실행'], '거부한 rm 은 실행으로 세지 않는다');
  await page.getByTestId('past-tools').first().locator('summary').click();
  assert.deepEqual((await page.getByTestId('past-tools').first().locator('.c-tools-body').innerText()).split('\n').filter(Boolean), ['Bash touch a.txt', 'Bash touch c.txt', 'Bash touch c.txt', 'Bash rm a.txt']);
  pass('(a2) 지난 기록 도구 줄 "명령 3개 실행"(거부한 것은 뺌), 펼치면 명령 하나하나');
  await openRow(row);
  await pastBox.waitFor(T);

  // ── (4b) 지난 세션에서 글을 보내면 --resume 으로 이어진다: 기록은 그대로 두고 주소는 그 채팅으로 ──
  const R = '4b6b568b-6d83-4d93-ba05-7c608b2d16f6';
  const rScript = path.join(root, 'resume.jsonl');
  replyScript(rScript, R, '이어서 답한다');
  env.FAKE_STREAM_SCRIPT = rScript;
  const rowR = page.locator(`[data-testid=session-row][data-sid="${R}"]`);
  await openRow(rowR);
  assert.equal(await rowR.getAttribute('aria-current'), 'page');
  await sendText('이어서');
  await page.getByTestId('assistant-text').filter({ hasText: '이어서 답한다' }).waitFor(T);
  assert.equal(await pastBox.count(), 1, '이어 보냈더니 지난 기록이 사라졌다');
  const rArgs = fake.argsCalls();
  assert.deepEqual(rArgs[rArgs.length - 1].args.slice(-2), ['--resume', R]);
  assert.match(await hash(), /\/chat\//);
  assert.equal(await rowR.getAttribute('aria-current'), 'page', '이어 보낸 뒤 고른 줄이 풀렸다');
  assert.equal(await rowR.count(), 1, '기록과 채팅이 두 줄로 보인다');
  // 다른 세션에 갔다 와도, 새로고침해도 앞 기록과 새 글이 둘 다 있다
  await openRow(row);
  await rowR.click();
  await page.getByTestId('assistant-text').filter({ hasText: '이어서 답한다' }).waitFor(T);
  await pastBox.waitFor(T);
  assert.deepEqual(await liveBubbles(), ['이어서']);
  await page.reload();
  await page.getByTestId('assistant-text').filter({ hasText: '이어서 답한다' }).waitFor(T);
  await pastBox.waitFor(T);
  pass('(4b) 지난 세션을 누르고 글을 보냄 → --resume 으로 이어지고 기록이 그대로(갔다 와도·새로고침해도), 목록은 한 줄');
  await openRow(row);

  // ── (5) 터미널로 열기 ──
  await page.locator('.bar-top').getByRole('button', { name: '터미널로 열기' }).click();
  const dlg = page.getByRole('dialog', { name: '터미널로 열기' });
  await dlg.waitFor(T);
  await dlg.getByRole('button', { name: '터미널로', exact: true }).click();
  const lines = (await dlg.getByTestId('terminal-lines').innerText({ timeout: T.timeout })).split('\n');
  assert.equal(lines.length, 2, lines.join(' / '));
  assert.equal(lines[1], `claude --resume ${PAST}`);
  if (process.platform === 'win32') {
    assert.equal(launched.length, 1, '가짜 launcher 가 불리지 않았다');
    assert.ok(launched[0].args.join(' ').includes(PAST));
  } else {
    assert.match(await dlg.innerText(), /이 두 줄을 터미널에 붙여 넣는다/);
    assert.equal(launched.length, 0, 'mac·Linux 는 자동으로 열지 않는다');
  }
  await page.keyboard.press('Escape');
  assert.equal(await dlg.count(), 0, 'Esc 로 닫히지 않았다');
  pass(`(5) 터미널로 열기 → ${process.platform === 'win32' ? '가짜 launcher 호출' : '수동(붙여 넣기) 안내'}, 확인창에 두 줄, Esc 닫기`);

  // ── (d) 끝난 채팅 → 터미널로 열기(채팅 닫힘) → 훅 SessionStart → 이어 보내기 409 → "이미 닫았다" → 다시 시작 ──
  const D = 'dddddddd-1111-4222-8333-444444444444';
  const dScript = path.join(root, 'reply-d.jsonl');
  replyScript(dScript, D, '첫 답이다');
  env.FAKE_STREAM_SCRIPT = dScript;
  await newSession();
  await sendText('터미널 전');
  await page.getByTestId('assistant-text').filter({ hasText: '첫 답이다' }).waitFor(T);
  await finished();
  await page.locator('.bar-top').getByRole('button', { name: '터미널로 열기' }).click();
  const dlg2 = page.getByRole('dialog', { name: '터미널로 열기' });
  await dlg2.getByRole('button', { name: '채팅 끝내고 터미널로' }).click(T);
  await dlg2.getByTestId('terminal-lines').waitFor(T);
  await page.keyboard.press('Escape');
  await page.locator('[data-testid=chat-status][data-state=ended]').waitFor({ state: 'attached', ...T });
  const hook = await fetch(`${base}/api/hook`, { method: 'POST', headers: H, body: JSON.stringify({ event: 'SessionStart', session_id: D, cwd: projDir }) });
  assert.deepEqual(await hook.json(), { ok: true });
  replyScript(dScript, D, '다시 시작했다');
  await sendText('터미널 뒤');
  const forget = composer().locator('..').getByRole('button', { name: '이미 닫았다' });
  await forget.waitFor(T);
  assert.equal(await page.getByLabel('메시지', { exact: true }).inputValue(), '터미널 뒤', '409 뒤 입력창 글이 지워졌다');
  // 막힌 뒤 고쳐 쓴 글이 간다(막힐 때의 글이 아니라)
  await page.getByLabel('메시지', { exact: true }).fill('고친 글');
  await forget.click();
  await page.getByTestId('assistant-text').filter({ hasText: '다시 시작했다' }).waitFor(T);
  await page.locator('.bubble', { hasText: /^고친 글$/ }).waitFor(T);
  assert.equal(await page.locator('.bubble', { hasText: '터미널 뒤' }).count(), 0, '고치기 전 글이 갔다');
  assert.equal(await page.getByLabel('메시지', { exact: true }).inputValue(), '');
  assert.equal(await forget.count(), 0);
  const act = await (await fetch(`${base}/api/projects/${proj.id}/activity`)).json();
  assert.equal(act.sessions.some((x: any) => x.sessionId === D && x.source === 'terminal'), false, '이미 닫았다 뒤에도 터미널 세션이 남았다');
  const args = fake.argsCalls();
  assert.deepEqual(args[args.length - 1].args.slice(-2), ['--resume', D]);
  pass('(d) 끝난 채팅에서 터미널(훅)로 열린 세션 이어 보내기 → 409 → 글을 고치고 "이미 닫았다" → 고친 글이 --resume 으로 간다');

  // ── (e) 살아 있는 채팅(다른 탭에서 시작) 세션의 지난 기록 화면에서 글을 보냄 → 서버가 글을 그 채팅에 전달 → 그 채팅 화면 ──
  const eScript = path.join(root, 'two-turn.jsonl');
  twoTurnScript(eScript, PAST);
  env.FAKE_STREAM_SCRIPT = eScript;
  await openRow(row);
  await page.getByTestId('past-transcript').waitFor(T);
  const other = await (await fetch(`${base}/api/projects/${proj.id}/chats`, { method: 'POST', headers: H, body: JSON.stringify({ text: '다른 탭', resume: PAST }) })).json();
  for (let i = 0; i < 100; i++) {
    const cs = await (await fetch(`${base}/api/projects/${proj.id}/chats`)).json();
    if (cs.some((c: any) => c.chatId === other.chat.chatId && c.sessionId === PAST && c.state === 'idle')) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const argsBefore = fake.argsCalls().length;
  await sendText('이 탭에서 이어');
  await page.getByTestId('assistant-text').filter({ hasText: '둘째 턴 답' }).waitFor(T);
  assert.equal(await hash(), `#/project/${proj.id}/chat/${other.chat.chatId}`, '그 채팅 화면으로 바뀌지 않았다');
  assert.deepEqual(await liveBubbles(), ['다른 탭', '이 탭에서 이어']);
  await page.getByTestId('past-transcript').waitFor(T); // 이어한 채팅이라 앞 기록도 보인다
  assert.equal(fake.argsCalls().length, argsBefore, '살아 있는 채팅이 있는데 claude 를 새로 띄웠다');
  pass('(e) 살아 있는 채팅 세션의 지난 기록 화면에서 보내기 → forwarded → 같은 채팅 화면에 글이 감(새 claude 없음)');

  // ── (f) 카드 대기 채팅(다른 탭) 세션의 지난 기록 화면에서 글을 보냄 → 409 awaiting-card → 글 유지·안내·"그 채팅으로 가기" → 그 채팅에 카드와 넘어간 글 ──
  const fScript = path.join(root, 'card-wait.jsonl');
  cardScript(fScript, S01);
  env.FAKE_STREAM_SCRIPT = fScript;
  await openRow(row01);
  await page.getByTestId('past-transcript').waitFor(T);
  const waiting = await (await fetch(`${base}/api/projects/${proj.id}/chats`, { method: 'POST', headers: H, body: JSON.stringify({ text: '카드 탭', resume: S01 }) })).json();
  for (let i = 0; i < 100; i++) {
    const cs = await (await fetch(`${base}/api/projects/${proj.id}/chats`)).json();
    if (cs.some((c: any) => c.chatId === waiting.chat.chatId && c.state === 'waiting')) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const argsF = fake.argsCalls().length;
  await sendText('카드 때문에 막힐 글');
  const blocked = page.getByTestId('card-blocked');
  await blocked.waitFor(T);
  assert.match(await blocked.innerText(), /답을 기다리는 카드가 있다/);
  assert.equal(await page.getByLabel('메시지', { exact: true }).inputValue(), '카드 때문에 막힐 글', '409 뒤 입력창 글이 지워졌다');
  assert.equal(await page.getByTestId('past-transcript').count(), 1, '409 인데 화면이 바뀌었다');
  assert.equal(fake.argsCalls().length, argsF, '카드 대기 채팅이 있는데 claude 를 새로 띄웠다');
  await blocked.getByRole('button', { name: '그 채팅으로 가기' }).click();
  const wCard = page.getByTestId('permission-card').filter({ hasText: 'touch 카드.txt' });
  await wCard.getByRole('button', { name: '허용', exact: true }).waitFor(T);
  assert.equal(await hash(), `#/project/${proj.id}/chat/${waiting.chat.chatId}`, '그 채팅 화면으로 바뀌지 않았다');
  assert.equal(await page.getByLabel('메시지', { exact: true }).inputValue(), '카드 때문에 막힐 글', '그 채팅 입력창에 글이 넘어가지 않았다');
  assert.deepEqual(await liveBubbles(), ['카드 탭']);
  // 뒤 흐름이 "응답 중인 세션" 경고를 받지 않게 카드에 답해 끝낸다
  await wCard.getByRole('button', { name: '허용', exact: true }).click();
  await page.getByTestId('assistant-text').filter({ hasText: '카드 답을 받았다' }).waitFor(T);
  pass('(f) 카드 대기 채팅 세션의 지난 기록 화면에서 보내기 → 409 awaiting-card → 글 유지·안내 → "그 채팅으로 가기" → 그 채팅에 카드와 넘어간 글');

  // ── (i) 주소의 채팅이 끝나 없어졌으면: 세션을 알면 그 세션, 모르면 새 세션 ──
  await page.goto(`${base}/#/project/${proj.id}/session/${PAST}`);
  await page.locator('.bubble', { hasText: '이 탭에서 이어' }).waitFor(T); // 살아 있는 채팅이면 그 채팅에 붙는다
  assert.equal(await hash(), `#/project/${proj.id}/chat/${other.chat.chatId}`);
  await fetch(`${base}/api/projects/${proj.id}/sessions/${PAST}/terminal`, { method: 'POST', headers: H });
  await page.reload();
  await page.getByTestId('past-transcript').waitFor(T);
  assert.equal(await hash(), `#/project/${proj.id}/session/${PAST}`);
  await page.goto(`${base}/#/project/${proj.id}/chat/none`);
  await page.getByRole('heading', { name: '누구한테 맡길까?' }).waitFor(T);
  assert.equal(await hash(), `#/project/${proj.id}/new`);
  pass('(i) 세션 주소에 살아 있는 채팅이 있으면 그 채팅, 끝난 채팅 주소는 그 세션, 모르는 채팅은 새 세션');

  // ── (j) 프로젝트 2개: 다른 프로젝트가 카드를 기다리면 2초 안에 "확인 필요", 오가도 각자 대화, 뒤로 가기·새로고침 ──
  const projDir2 = path.join(root, '둘째 프로젝트');
  fs.mkdirSync(projDir2);
  const proj2 = await (await fetch(`${base}/api/projects`, { method: 'POST', headers: H, body: JSON.stringify({ kind: 'local', path: projDir2 }) })).json();
  await page.reload();
  const group = (id: string) => page.locator(`[data-testid=project-group][data-project="${id}"]`);
  await group(proj2.id).waitFor(T);
  const j1 = path.join(root, 'j1.jsonl'), j2 = path.join(root, 'j2.jsonl');
  replyScript(j1, '11111111-1111-4222-8333-444444444444', '첫 프로젝트의 답');
  cardScript(j2, '22222222-1111-4222-8333-444444444444');
  env.FAKE_STREAM_SCRIPT = j1;
  await newSession();
  assert.equal(await page.getByLabel('프로젝트', { exact: true }).inputValue(), proj.id);
  await sendText('첫 프로젝트 글');
  await page.getByTestId('assistant-text').filter({ hasText: '첫 프로젝트의 답' }).waitFor(T);
  const hash1 = await hash();
  env.FAKE_STREAM_SCRIPT = j2;
  const c2 = await startChat(proj2.id, { text: '둘째 프로젝트 글' });
  await waitChat(proj2.id, c2.chatId, 'waiting');
  const t0 = Date.now();
  const row2 = group(proj2.id).getByTestId('session-row').filter({ hasText: '둘째 프로젝트 글' });
  await row2.filter({ hasText: '확인 필요' }).waitFor({ timeout: 2500 });
  const took = Date.now() - t0;
  assert.equal(await hash(), hash1, '다른 프로젝트의 카드가 보던 화면을 바꿨다');
  await row2.click();
  await page.getByTestId('permission-card').filter({ hasText: 'touch 카드.txt' }).waitFor(T);
  assert.deepEqual(await page.locator('.bubble').allInnerTexts(), ['둘째 프로젝트 글']);
  const row1 = group(proj.id).getByTestId('session-row').filter({ hasText: '첫 프로젝트 글' });
  await row1.click();
  await page.getByTestId('assistant-text').filter({ hasText: '첫 프로젝트의 답' }).waitFor(T);
  assert.deepEqual(await page.locator('.bubble').allInnerTexts(), ['첫 프로젝트 글']);
  await page.goBack();
  await page.getByTestId('permission-card').filter({ hasText: 'touch 카드.txt' }).waitFor(T);
  assert.deepEqual(await page.locator('.bubble').allInnerTexts(), ['둘째 프로젝트 글'], '뒤로 가기가 다른 대화를 열었다');
  await page.reload();
  await page.getByTestId('permission-card').filter({ hasText: 'touch 카드.txt' }).waitFor(T);
  assert.equal(await row2.getAttribute('aria-current'), 'page', '새로고침 뒤 고른 줄이 다르다');
  await page.getByRole('button', { name: '허용', exact: true }).click();
  await page.getByTestId('assistant-text').filter({ hasText: '카드 답을 받았다' }).waitFor(T);
  await row2.filter({ hasNotText: '확인 필요' }).waitFor(T);
  // 새 세션에서 프로젝트를 바꿔도 쓰던 글이 남는다
  await newSession();
  await page.getByLabel('메시지', { exact: true }).fill('쓰던 글');
  await page.getByLabel('프로젝트', { exact: true }).selectOption(proj.id);
  await page.waitForFunction((h) => window.location.hash === h, `#/project/${proj.id}/new`, T);
  assert.equal(await page.getByLabel('메시지', { exact: true }).inputValue(), '쓰던 글', '프로젝트를 바꿨더니 쓰던 글이 사라졌다');
  pass(`(j) 프로젝트 2개: 다른 프로젝트 카드 → 목록 "확인 필요"(${took}ms), 오가도 각자 대화, 뒤로 가기·새로고침 같은 세션, 프로젝트 바꿔도 쓰던 글 유지`);

  // ── (k) 200줄 대화: 목록·위 줄·입력창이 제자리, 바깥 스크롤 없음 ──
  const kScript = path.join(root, 'long.jsonl');
  longScript(kScript, '33333333-1111-4222-8333-444444444444', 200);
  env.FAKE_STREAM_SCRIPT = kScript;
  await newSession();
  await sendText('길게');
  await page.getByText('줄 200', { exact: true }).waitFor(T);
  const boxes = async () => JSON.stringify(await Promise.all(['#side', '.bar-top', '.composer'].map((q) => page.locator(q).boundingBox())));
  const atEnd = await boxes();
  const moved = await page.locator('.chat').evaluate((e) => { const a = e.scrollTop; e.scrollTop = 0; return a; });
  assert.ok(moved > 2000, `대화가 자기 칸에서 스크롤되지 않는다 (${moved})`);
  assert.equal(await boxes(), atEnd, '대화를 스크롤했더니 목록·위 줄·입력창이 움직였다');
  const outer = await page.evaluate(() => { window.scrollTo(0, 9999); return [window.scrollY, document.documentElement.scrollHeight - window.innerHeight]; });
  assert.deepEqual(outer, [0, 0], '바깥이 스크롤된다');
  pass('(k) 200줄 대화 → 스크롤 전후 목록·위 줄·입력창 위치 같음, 바깥 스크롤 없음');

  // ── (l) 720px: 가로 스크롤 없음, "목록" 버튼으로 열고 Esc·바깥 클릭·세션 선택으로 닫힘 ──
  await page.setViewportSize({ width: 720, height: 860 });
  await noHScroll('720 대화');
  const side = page.locator('#side'), listBtn = page.getByRole('button', { name: '목록', exact: true });
  await side.waitFor({ state: 'hidden', ...T });
  await listBtn.click();
  await side.waitFor(T);
  await noHScroll('720 목록 열림');
  await page.keyboard.press('Escape');
  await side.waitFor({ state: 'hidden', ...T });
  await page.waitForFunction(() => document.activeElement?.textContent === '목록', null, T);
  await listBtn.click();
  await page.mouse.click(700, 400);
  await side.waitFor({ state: 'hidden', ...T });
  await listBtn.click();
  await row1.click();
  await side.waitFor({ state: 'hidden', ...T });
  await page.getByTestId('assistant-text').filter({ hasText: '첫 프로젝트의 답' }).waitFor(T);
  for (const h of [`project/${proj.id}/new`, 'settings/general', 'settings/projects', 'settings/kit', 'settings/workers']) {
    await page.goto(`${base}/#/${h}`);
    await page.locator('main h1').first().waitFor(T);
    await noHScroll(`720 ${h}`);
    await noPlaceholder(h);
  }
  await page.setViewportSize({ width: 1024, height: 860 });
  pass('(l) 720px: 가로 스크롤 없음(대화·목록·새 세션·설정 4개), 목록은 Esc·바깥 클릭·세션 선택으로 닫힘, 자리표시 0개');

  // ── (m) 프로젝트 ⋯ 메뉴: 키보드·Esc·바깥 클릭, 안 되는 항목은 이유와 함께 꺼짐, 목록에서 빼기 ──
  await page.goto(`${base}/#/project/${proj2.id}/new`);
  const mBtn = group(proj2.id).getByRole('button', { name: '둘째 프로젝트 메뉴' });
  await mBtn.click();
  const menu = page.getByRole('menu', { name: '둘째 프로젝트 메뉴' });
  await menu.waitFor(T);
  const items = menu.getByRole('menuitem');
  assert.deepEqual((await items.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), ['폴더 열기', '외부 에디터로 열기', 'GitHub에서 보기 원격 없음', 'CLAUDE.md 보기 없음', '목록에서 빼기']);
  assert.deepEqual(await items.evaluateAll((e) => e.map((x) => x.getAttribute('aria-disabled'))), ['false', 'false', 'true', 'true', 'false']);
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  assert.equal(await focused(), '폴더 열기');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(), '외부 에디터로 열기');
  await page.keyboard.press('End');
  assert.equal(await focused(), '목록에서 빼기');
  await page.keyboard.press('Escape');
  assert.equal(await menu.count(), 0, 'Esc 로 메뉴가 닫히지 않았다');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '둘째 프로젝트 메뉴');
  await mBtn.click();
  await page.mouse.click(900, 700);
  assert.equal(await menu.count(), 0, '바깥 클릭으로 메뉴가 닫히지 않았다');
  // CLAUDE.md 가 있으면 켜지고, 누르면 내용 창. Esc 로 닫힌다
  fs.writeFileSync(path.join(projDir2, 'CLAUDE.md'), '# 둘째 규칙\n');
  await page.reload();
  await mBtn.click();
  await items.filter({ hasText: 'CLAUDE.md 보기' }).click();
  const docDlg = page.getByRole('dialog', { name: 'CLAUDE.md' });
  await docDlg.getByText('# 둘째 규칙').waitFor(T);
  await page.keyboard.press('Escape');
  await docDlg.waitFor({ state: 'detached', ...T });
  const nLaunch = launched.length;
  await mBtn.click();
  await items.filter({ hasText: '폴더 열기' }).click();
  await page.getByRole('status').filter({ hasText: '폴더를 열었다' }).waitFor(T);
  assert.equal(launched.length, nLaunch + 1);
  page.once('dialog', (d) => { void d.accept(); });
  await mBtn.click();
  await items.filter({ hasText: '목록에서 빼기' }).click();
  await group(proj2.id).waitFor({ state: 'detached', ...T });
  await page.waitForFunction((h) => window.location.hash === h, `#/project/${proj.id}/new`, T);
  assert.ok(fs.existsSync(projDir2), '목록에서 빼기가 폴더를 지웠다');
  pass('(m) ⋯ 메뉴: 방향키·End·Esc·바깥 클릭, 꺼진 항목 이유, CLAUDE.md 창, 폴더 열기 알림, 목록에서 빼기 → 남은 프로젝트의 새 세션');

  // ── (n) 스크롤: 위를 읽는 중이면 새 글이 와도 그대로, "아래로", 내가 보내면 내려감, 새 카드가 오면 카드까지 ──
  const nScript = path.join(root, 'scroll.jsonl');
  const lines200 = Array.from({ length: 200 }, (_, i) => `줄 ${i + 1}`).join('\n\n');
  stepsScript(nScript, '44444444-1111-4222-8333-444444444444', [
    say('n1', lines200), turnEnd(), next, use('t1', 'Bash', { command: 'npm test' }), used('t1', '통과', 1500), say('n2', `${lines200}\n\n둘째 답 끝`), turnEnd(),
    next, use('t2', 'Bash', { command: 'touch 카드.txt' }), ...ask('t2', 'Bash', { command: 'touch 카드.txt' }, undefined, 1500), used('t2', ''), say('n3', '셋째 답 끝'), turnEnd()]);
  env.FAKE_STREAM_SCRIPT = nScript;
  await newSession();
  await sendText('하나');
  await page.getByText('줄 200', { exact: true }).waitFor(T);
  const chatBox = page.locator('.chat'), down = page.getByRole('button', { name: '아래로' });
  const gap = () => chatBox.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop);
  const setTop = (n: number) => chatBox.evaluate((e, v) => { e.scrollTop = v; }, n);
  const top = () => chatBox.evaluate((e) => e.scrollTop);
  assert.ok(await gap() < 2, '긴 답이 왔는데 맨 아래가 아니다');
  assert.equal(await down.count(), 0);
  await setTop(500);
  await down.waitFor(T);
  await sendText('둘');
  await page.waitForFunction(() => { const e = document.querySelector('.chat')!; return e.scrollHeight - e.clientHeight - e.scrollTop < 2; }, null, T);
  await page.getByTestId('tools').filter({ hasText: '실행 중: npm test' }).waitFor(T);
  // 도는 중: 모델 고르기 대신 지금 모델, 보내기 대신 중단(글이 있으면 둘 다)
  assert.equal(await page.getByLabel('모델', { exact: true }).count() + await page.getByLabel('노력도', { exact: true }).count(), 0, '도는 중인데 모델 고르기가 있다');
  assert.equal(await page.getByTestId('chat-model').innerText(), 'Haiku 5.5');
  assert.equal(await status().innerText(), '작업 중');
  const sendBtn = composer().getByRole('button', { name: '보내기' }), stopBtn = composer().getByRole('button', { name: '중단' });
  assert.deepEqual([await stopBtn.count(), await sendBtn.count()], [1, 0]);
  await page.getByLabel('메시지', { exact: true }).fill('도는 중에 쓴 글');
  assert.deepEqual([await stopBtn.count(), await sendBtn.count(), await sendBtn.isEnabled()], [1, 1, true]);
  await page.getByLabel('메시지', { exact: true }).fill('');
  await setTop(700);
  await down.waitFor(T);
  await page.getByText('둘째 답 끝', { exact: true }).waitFor({ state: 'attached', ...T });
  await finished();
  assert.match(await page.getByTestId('tools').last().locator('summary').innerText(), /^명령 1개 실행 · 1초$/);
  assert.equal(await top(), 700, '위를 읽는 중인데 스크롤이 움직였다');
  await down.click();
  assert.ok(await gap() < 2, '"아래로"를 눌렀는데 맨 아래가 아니다');
  await down.waitFor({ state: 'detached', ...T });
  await sendText('셋');
  await page.locator('.bubble', { hasText: /^셋$/ }).waitFor(T);
  await setTop(300);
  const nCard = page.getByTestId('permission-card');
  await nCard.waitFor(T);
  await page.waitForFunction(() => { const c = document.querySelector('[data-testid=permission-card]')!.getBoundingClientRect(), b = document.querySelector('.chat')!.getBoundingClientRect(); return c.top >= b.top && c.bottom <= b.bottom; }, null, T);
  assert.equal(await page.getByTestId('card-live').textContent(), '확인 필요: 이 명령을 실행할까?');
  await nCard.getByRole('button', { name: '허용', exact: true }).click();
  await page.getByText('셋째 답 끝', { exact: true }).waitFor(T);
  assert.equal(await page.getByTestId('card-live').textContent(), '');
  assert.ok((await nCard.boundingBox())!.height < 40, '답한 카드가 한 줄이 아니다');
  assert.ok(await gap() < 2);
  pass('(n) 위를 읽는 중 새 글 → 자리 그대로·"아래로", 보내면 내려감, 새 카드가 오면 카드가 다 보임·화면 읽기에 알림, 도는 중 모델 고르기 없음·중단/보내기');

  // ── (o) 입력창: 2줄 → 10줄까지 늘고 멈춤, 대화는 맨 아래 유지, 한글 조합 중 Enter 는 보내지 않는다 ──
  const ta = page.getByLabel('메시지', { exact: true });
  const size = async (n: number) => { await ta.fill(Array.from({ length: n }, (_, i) => `${i + 1}`).join('\n')); return ta.evaluate((e) => [e.clientHeight, e.scrollHeight]); };
  const [h1, h2, h5, h10, h11, h30] = [await size(1), await size(2), await size(5), await size(10), await size(11), await size(30)];
  assert.deepEqual([h1[0], h2[0], h5[0], h10[0], h11[0], h30[0]], [48, 48, 120, 240, 240, 240]);
  assert.equal(h10[1], 240, '10줄인데 안에서 스크롤된다');
  assert.ok(h30[1] > 700, '30줄이 안에서 스크롤되지 않는다');
  assert.ok(await gap() < 2, '입력창이 늘었더니 대화가 맨 아래에서 벗어났다');
  // 스크롤 이벤트는 다음 화면 갱신 때 온다. 그 전에 글자가 들어가도 끌어내리지 않는다(느린 컴퓨터에서 드러났다)
  const early = await ta.evaluate(async (e) => {
    const c = document.querySelector('.chat')!;
    c.scrollTop = 400;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(e, '바로 쓴 글');
    e.dispatchEvent(new Event('input', { bubbles: true }));
    for (let i = 0; i < 5; i++) await null;
    return c.scrollTop;
  });
  assert.equal(early, 400, '스크롤하자마자 쓴 글이 읽던 자리를 끌어내렸다');
  assert.equal(await ta.inputValue(), '바로 쓴 글');
  await ta.press('End');
  await ta.pressSequentially('가');
  assert.equal(await top(), 400, '글을 쓰는 동안 읽던 자리가 움직였다');
  const nBubble = await page.locator('.bubble').count();
  await ta.evaluate((e) => e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })));
  await page.waitForTimeout(200);
  assert.notEqual(await ta.inputValue(), '', '한글 조합 중 Enter 로 보내졌다');
  assert.equal(await page.locator('.bubble').count(), nBubble);
  await size(1);
  assert.equal((await ta.boundingBox())!.height, 48, '지워도 입력창이 줄지 않는다');
  await ta.fill('');
  pass('(o) 입력창 2줄 → 10줄까지 늘고 그 뒤는 안에서 스크롤, 지우면 줄어듦, 조합 중 Enter 는 보내지 않음');

  // ── (p) /jh-kit:start 는 kit 레포가 있을 때만 ──
  const startBtn = page.getByRole('button', { name: '/jh-kit:start' });
  await newSession();
  assert.equal(await startBtn.count(), 0, 'kit 레포가 없는데 /jh-kit:start 단추가 있다');
  const kit = makeKitRepo();
  const putKit = async (v: string | null) => { const res = await fetch(`${base}/api/settings`, { method: 'PUT', headers: H, body: JSON.stringify({ kitRepoPath: v }) }); assert.equal(res.status, 200, await res.text()); };
  await putKit(kit.repo);
  await page.reload();
  await startBtn.waitFor(T);
  await page.getByText('git이 아니라서 절약~극한 모드는 끝까지 못 간다').waitFor(T);
  await ta.fill('할 일');
  await startBtn.click();
  await startBtn.click();
  assert.equal(await ta.inputValue(), '/jh-kit:start 할 일');
  await putKit(null);
  await page.reload();
  await page.locator('.c-opts[data-caps=effort]').waitFor(T);
  assert.equal(await startBtn.count(), 0);
  pass('(p) /jh-kit:start 단추와 모드 안내는 kit 레포가 있을 때만, 누르면 글 앞에 한 번만 붙음');

  // ── (q) 코드 복사 단추, 긴 줄·넓은 표는 칸 안에서만 스크롤 ──
  const qScript = path.join(root, 'code.jsonl');
  const longLine = `const a = '${'x'.repeat(400)}';`;
  const wide = Array.from({ length: 20 }, (_, i) => `머리${i}`);
  stepsScript(qScript, '55555555-1111-4222-8333-444444444444', [say('q1', `\`\`\`ts\n${longLine}\n\`\`\`\n\n| ${wide.join(' | ')} |\n| ${wide.map(() => '---').join(' | ')} |\n| ${wide.join(' | ')} |`), turnEnd()]);
  env.FAKE_STREAM_SCRIPT = qScript;
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  await sendText('코드');
  const pre = page.locator('.md-pre');
  await pre.waitFor(T);
  for (const w of [1024, 720, 400]) {
    await page.setViewportSize({ width: w, height: 860 });
    await noHScroll(`코드·표 ${w}`);
    assert.deepEqual(await page.evaluate(() => ['.chat', '.md-pre pre', '.md-table'].map((q) => { const e = document.querySelector(q)!; return e.scrollWidth > e.clientWidth; })), [false, true, true], `${w}: 코드·표가 칸 안에서 스크롤되지 않는다`);
  }
  await page.setViewportSize({ width: 1024, height: 860 });
  const copyBtn = pre.getByRole('button');
  await page.mouse.move(5, 5);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.md-copy')!).opacity === '0', null, T);
  await copyBtn.focus();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.md-copy')!).opacity === '1', null, T);
  await copyBtn.click();
  await copyBtn.filter({ hasText: '복사함' }).waitFor(T);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), longLine);
  pass('(q) 코드 칸 복사(초점이 가면 보임), 긴 줄·넓은 표는 1024·720·400px 에서 칸 안에서만 스크롤');

  // ── 여기부터 상태·쓰던 글 흐름: 새 프로젝트 하나에 지난 세션 두 개 ──
  const projDir3 = path.join(root, '상태 프로젝트');
  fs.mkdirSync(projDir3);
  const proj3 = await (await fetch(`${base}/api/projects`, { method: 'POST', headers: H, body: JSON.stringify({ kind: 'local', path: projDir3 }) })).json();
  const OLD1 = 'aaaaaaaa-0001-4222-8333-444444444444', OLD2 = 'aaaaaaaa-0002-4222-8333-444444444444';
  for (const sid of [OLD1, OLD2]) copyHistory(claudeHome, projDir3, '-tmp-plenum-rec-----AbCdEf', PAST, sid);
  const new3 = `${base}/#/project/${proj3.id}/new`;
  const g3 = group(proj3.id);
  const sidRow = (sid: string) => g3.locator(`[data-testid=session-row][data-sid="${sid}"]`);
  const script3 = (name: string, sid: string, steps: Parameters<typeof stepsScript>[2]) => { const f = path.join(root, `${name}.jsonl`); stepsScript(f, sid, steps); env.FAKE_STREAM_SCRIPT = f; };
  const heading = () => page.getByRole('heading', { name: '누구한테 맡길까?' }).waitFor(T);
  const pastShown = () => page.getByTestId('past-transcript').waitFor(T);
  const answer = (t: string) => page.getByTestId('assistant-text').filter({ hasText: t }).waitFor(T);
  const draftIs = async (want: string, where: string) => assert.equal(await ta.inputValue(), want, `${where}: 입력창 글이 다르다`);

  // ── (r) 쓰던 글: 다른 세션·설정·뒤로 가기로 다녀와도 남는다. 새 세션·지난 세션·살아 있는 채팅이 각자 ──
  await page.goto(new3);
  await page.reload();
  await sidRow(OLD1).waitFor(T);
  await ta.fill('새 세션에 쓰던 글');
  await sidRow(OLD1).click();
  await pastShown();
  await draftIs('', '처음 연 지난 세션');
  await ta.fill('지난 세션에 쓰던 글');
  await page.goBack();
  await heading();
  await draftIs('새 세션에 쓰던 글', '지난 세션에서 뒤로');
  await page.getByRole('link', { name: '설정', exact: true }).click();
  await page.locator('.settings').waitFor(T);
  await page.goBack();
  await heading();
  await draftIs('새 세션에 쓰던 글', '설정에서 뒤로');
  script3('r1', '66666666-1111-4222-8333-444444444444', [say('r1', '첫째 답이다'), turnEnd(), next, say('r2', '둘째 답이다'), turnEnd(), next, say('r3', '셋째 답이다'), turnEnd()]);
  await sendText('쓰던 글 채팅');
  await answer('첫째 답이다');
  await draftIs('', '보낸 뒤');
  await ta.fill('채팅에 쓰던 글');
  await sidRow(OLD1).click();
  await pastShown();
  await draftIs('지난 세션에 쓰던 글', '다시 연 지난 세션');
  const rowC = g3.getByTestId('session-row').filter({ hasText: '쓰던 글 채팅' });
  await rowC.click();
  await answer('첫째 답이다');
  await draftIs('채팅에 쓰던 글', '다시 연 채팅');
  // 지난 세션이 (다른 탭에서) 채팅으로 살아나도 같은 글
  replyScript(path.join(root, 'r-old.jsonl'), OLD1, '살아난 답');
  env.FAKE_STREAM_SCRIPT = path.join(root, 'r-old.jsonl');
  const old1Chat = await startChat(proj3.id, { text: '다른 탭에서 이어', resume: OLD1 });
  await waitChat(proj3.id, old1Chat.chatId, 'idle');
  await page.locator(`[data-testid=session-row][href="#/project/${proj3.id}/chat/${old1Chat.chatId}"]`).click(T);
  await answer('살아난 답');
  await draftIs('지난 세션에 쓰던 글', '같은 세션의 채팅 화면');
  await page.reload();
  await ta.waitFor();
  await draftIs('지난 세션에 쓰던 글', '새로고침');
  pass('(r) 쓰던 글: 지난 세션·설정·뒤로 가기로 다녀와도 남음, 새 세션·지난 세션·채팅이 각자, 같은 세션이면 지난 화면과 채팅 화면이 같은 글');

  // ── (s) 보내는 사이: 더 쓴 글은 남고, 다른 화면에 가 있어도 성공하면 지우고 실패하면 남긴다 ──
  await rowC.click();
  await answer('첫째 답이다');
  let release = () => {};
  const hold = async (glob: string, fail = false) => {
    const gate = new Promise<void>((r) => { release = r; });
    await page.route(glob, async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await gate; await (fail ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"일부러 실패"}' }) : r.continue()); });
  };
  await hold('**/api/chats/*/send');
  await ta.fill('둘째 글');
  await ta.press('Enter');
  await ta.press('End');
  await ta.pressSequentially(' 그리고 더 쓴 글');
  release();
  await answer('둘째 답이다');
  await draftIs(' 그리고 더 쓴 글', '보내는 사이 더 쓴 글');
  assert.equal(await page.locator('.bubble').last().innerText(), '둘째 글');
  await page.unroute('**/api/chats/*/send');
  await hold('**/api/chats/*/send', true);
  await ta.fill('실패할 글');
  await ta.press('Enter');
  await sidRow(OLD2).click();
  await pastShown();
  const failed = page.waitForResponse('**/api/chats/*/send');
  release();
  await failed;
  await rowC.click();
  await answer('둘째 답이다');
  await draftIs('실패할 글', '다른 화면에 있는 사이 실패');
  await page.unroute('**/api/chats/*/send');
  await page.goto(new3);
  await heading();
  script3('s2', '77777777-1111-4222-8333-444444444444', [say('s1', '떠난 뒤의 답'), turnEnd()]);
  const startUrl = `**/api/projects/${proj3.id}/chats`;
  await hold(startUrl);
  await sendText('보내고 떠난 글');
  await sidRow(OLD2).click();
  await pastShown();
  const oldHash = await hash();
  release();
  await g3.getByTestId('session-row').filter({ hasText: '보내고 떠난 글' }).waitFor(T);
  assert.equal(await hash(), oldHash, '떠난 화면의 채팅이 보던 화면을 바꿨다');
  await page.unroute(startUrl);
  await page.goBack();
  await heading();
  await draftIs('', '다른 화면에 있는 사이 성공');
  pass('(s) 보내는 사이 더 쓴 글은 남고 보낸 글만 지워짐. 다른 화면에 가 있어도 성공하면 지우고 실패하면 남음');

  // ── (t) 도구 기록과 허용의 순서: 읽음 → 허용 → 고침. 카드가 떠 있을 때는 뒤 줄이 없다 ──
  const editIn = { file_path: '/p/가.txt', old_string: 'a', new_string: 'b' };
  script3('t', '88888888-1111-4222-8333-444444444444', [use('u1', 'Read', { file_path: '/p/a' }), used('u1', 'x'), use('u2', 'Read', { file_path: '/p/b' }), used('u2', 'x'),
    use('u3', 'Edit', editIn), ...ask('u3', 'Edit', editIn), used('u3', 'ok'), say('t1', '고쳤다'), turnEnd()]);
  await sendText('순서');
  const tCard = page.getByTestId('permission-card');
  await tCard.getByRole('button', { name: '허용', exact: true }).waitFor(T);
  const lineTexts = () => page.locator('.chat-inner').locator('[data-testid=tools] > summary, [data-testid=permission-card] .c-title, [data-testid=permission-card] summary').allInnerTexts().then((x) => x.map((t) => t.replace(/\s+/g, ' ').trim()));
  assert.deepEqual((await lineTexts()).slice(0, 2), ['파일 2개 읽음', '가.txt를 고칠까?']);
  assert.equal(await page.getByTestId('tools').count(), 1, '카드가 떠 있는데 뒤 묶음 줄이 보인다');
  await tCard.getByRole('button', { name: '허용', exact: true }).click();
  await answer('고쳤다');
  const ordered = ['파일 2개 읽음', '가.txt 허용', '파일 1개 고침'];
  assert.deepEqual(await lineTexts(), ordered);
  await page.reload();
  await answer('고쳤다');
  assert.deepEqual(await lineTexts(), ordered, '새로고침(재생) 뒤 순서가 다르다');
  pass('(t) "파일 2개 읽음 → 가.txt 허용 → 파일 1개 고침", 카드가 떠 있을 때 뒤 줄 없음, 새로고침해도 같음');

  // ── (u) 옛 카드: 채팅이 서버에 없다고 밝혀지면 누를 수 없고, 이어서 온 새 카드는 화면에 보인다. 모르는 요청 카드도 ──
  const U = '99999999-2222-4222-8333-444444444444';
  script3('u', U, [{ dir: 'out', msg: { type: 'control_request', request_id: 'el-9', request: { subtype: 'elicit_something' } } }, ...ask('v1', 'Bash', { command: 'echo 옛카드' }), turnEnd()]);
  await page.goto(new3);
  await heading();
  await sendText('카드 채팅');
  const pCard = page.getByTestId('permission-card'), uCard = page.getByTestId('unknown-card');
  await pCard.getByRole('button', { name: '허용', exact: true }).waitFor(T);
  assert.equal(await uCard.getByRole('button', { name: '터미널로 열기' }).count(), 1);
  const deadId = (await hash()).split('/').pop()!;
  await page.route('**/api/chats/*/events*', (r) => r.abort());
  await page.route(startUrl, (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }) : r.fallback()));
  server.closeAllConnections();
  await page.getByText('서버에 이 채팅이 없다').waitFor(T);
  assert.equal(await page.locator('.chat .c-card').count(), 0, '끝난 채팅에 답할 수 있는 카드가 남았다');
  assert.deepEqual([await pCard.getByRole('button').count(), await uCard.getByRole('button').count()], [0, 0]);
  assert.deepEqual(await page.getByTestId('card-result').allInnerTexts(), ['답하기 전에 턴이 끝났다', '답하기 전에 턴이 끝났다']);
  assert.equal(await page.getByTestId('card-live').textContent(), '', '옛 카드를 확인 필요라고 알린다');
  await page.unroute('**/api/chats/*/events*');
  await page.unroute(startUrl);
  await fetch(`${base}/api/projects/${proj3.id}/sessions/${U}/terminal`, { method: 'POST', headers: H });   // 서버 쪽 채팅도 끝낸다
  const visibleIn = (testid: string) => page.waitForFunction((id) => { const c = [...document.querySelectorAll(`[data-testid=${id}]`)].pop()?.getBoundingClientRect(), b = document.querySelector('.chat')!.getBoundingClientRect(); return !!c && c.top >= b.top && c.bottom <= b.bottom; }, testid, T);
  script3('u2', U, [say('uu', lines200), ...ask('v2', 'Bash', { command: 'echo 새카드' }, undefined, 2000), say('u3', lines200), turnEnd(), next,
    { dir: 'out', delayMs: 2000, msg: { type: 'control_request', request_id: 'el-10', request: { subtype: 'elicit_something' } } }, turnEnd()]);
  await sendText('이어서');
  await page.getByText('줄 200', { exact: true }).waitFor(T);
  assert.notEqual((await hash()).split('/').pop(), deadId);
  await setTop(300);
  await pCard.filter({ hasText: 'echo 새카드' }).waitFor(T);
  await visibleIn('permission-card');
  await pCard.getByRole('button', { name: '허용', exact: true }).click();
  await finished();
  await sendText('모르는 요청');
  await page.locator('.bubble', { hasText: /^모르는 요청$/ }).waitFor(T);
  await setTop(300);
  await uCard.getByRole('button', { name: '터미널로 열기' }).waitFor(T);
  await visibleIn('unknown-card');
  pass('(u) 서버에 없는 채팅의 카드(승인·모르는 요청)는 "답하기 전에" 한 줄로 닫힘, 다시 시작한 뒤 새 카드와 모르는 요청 카드는 화면에 보임');

  // ── (v) 도는 중 ⋯ 메뉴: 대화가 따라 내려가고 목록이 다시 그려져도 메뉴와 초점이 그대로. 목록을 스크롤하면 닫힌다 ──
  const delta = (i: number) => ({ dir: 'out' as const, delayMs: 60, msg: { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `흐름 ${i}\n\n` } }, api_message_id: 'vs', parent_tool_use_id: null } });
  script3('v', 'aaaaaaaa-3333-4222-8333-444444444444', [...Array.from({ length: 160 }, (_, i) => delta(i)), turnEnd()]);
  await page.goto(new3);
  await heading();
  await sendText('긴 흐름');
  await page.getByText('흐름 40', { exact: true }).waitFor(T);
  const btn3 = g3.getByRole('button', { name: '상태 프로젝트 메뉴' }), menu3 = page.getByRole('menu', { name: '상태 프로젝트 메뉴' });
  await btn3.click();
  await page.keyboard.press('ArrowDown');
  await menu3.evaluate((e) => { (e as any).mark = 1; });
  const topV = await top();
  await startChat(proj3.id, { text: '목록에 새로 생긴 줄' });
  await g3.getByTestId('session-row').filter({ hasText: '목록에 새로 생긴 줄' }).waitFor(T);
  await page.waitForTimeout(1500);
  assert.ok(await top() > topV, '대화가 따라 내려가지 않아서 시험이 안 된다');
  assert.equal(await status().getAttribute('data-state'), 'running');
  assert.equal(await menu3.evaluate((e) => (e as any).mark), 1, '도는 중에 메뉴가 닫히거나 새로 그려졌다');
  assert.equal(await focused(), '외부 에디터로 열기');
  await page.setViewportSize({ width: 1024, height: 420 });      // 목록이 넘치게
  await btn3.click();
  if (!await menu3.count()) await btn3.click();
  await page.getByTestId('session-list').evaluate((e) => { e.scrollTop = e.scrollTop > 5 ? 0 : 60; });
  await menu3.waitFor({ state: 'detached', ...T });
  await page.setViewportSize({ width: 1024, height: 860 });
  await finished();
  pass('(v) 도는 중 ⋯ 메뉴: 대화 자동 스크롤·목록 다시 그리기에도 메뉴와 초점 그대로, 목록을 스크롤하면 닫힘');

  // ── (w) 좁은 화면 목록: 지금 주소와 같은 링크도 닫는다. 새 세션이면 입력창, 나머지는 "목록" 버튼에 초점 ──
  await page.setViewportSize({ width: 720, height: 860 });
  await page.goto(new3);
  await heading();
  const focusIs = (want: string) => page.waitForFunction((w) => { const a = document.activeElement; return !document.querySelector('.side.open') && !(document.querySelector('.body') as any).inert && (a?.id || a?.textContent) === w; }, want, T);
  const via = async (l: Locator, want: string, where: string) => { await listBtn.click(); await side.waitFor(T); await l.click(); await focusIs(want).catch(() => { throw new Error(`${where}: 목록이 안 닫혔거나 초점이 ${want} 이 아니다`); }); };
  await via(page.getByRole('link', { name: '새 세션', exact: true }), 'composer', '새 세션에서 새 세션');
  await listBtn.click();
  await expand();
  await page.keyboard.press('Escape');
  await via(sidRow(OLD2), '목록', '다른 세션');
  await pastShown();
  await focusIs('목록');
  await via(sidRow(OLD2), '목록', '같은 세션');
  await via(page.getByRole('link', { name: '설정', exact: true }), '목록', '설정');
  await page.locator('.settings').waitFor(T);
  await focusIs('목록');
  await via(page.getByRole('link', { name: '설정', exact: true }), '목록', '설정에서 설정');
  await via(page.getByRole('link', { name: '상태 프로젝트에 새 세션' }), 'composer', '설정에서 새 세션');
  await page.setViewportSize({ width: 1024, height: 860 });
  await page.getByRole('link', { name: '새 세션', exact: true }).click();
  await focusIs('composer');
  pass('(w) 720px 목록: 같은 주소의 새 세션·세션·설정 링크도 닫힘, 초점은 입력창 또는 "목록" 버튼, 넓은 화면은 그대로');

  // ── (x) 첫 화면: 세션 목록이 안 와도 새 세션·채팅·지난 세션이 바로 열리고, 늦게 온 목록이 화면과 글을 건드리지 않는다 ──
  const lateList = async () => { const gate = new Promise<void>((r) => { release = r; }); await page.route('**/api/sessions', async (r) => { await gate; await r.continue(); }); };
  const chatRow3 = g3.getByTestId('session-row').filter({ hasText: '쓰던 글 채팅' });
  await expand();
  const chatHref = (await chatRow3.getAttribute('href'))!;
  for (const [name, h, ready] of [['새 세션', `#/project/${proj3.id}/new`, heading], ['채팅', chatHref, () => answer('둘째 답이다')], ['지난 세션', `#/project/${proj3.id}/session/${OLD2}`, pastShown],
    ['프로젝트', `#/project/${proj3.id}`, () => page.locator('.chat').waitFor(T)]] as const) {
    await lateList();
    await page.goto('about:blank');
    const t0 = Date.now();
    await page.goto(`${base}/${h}`);
    await ta.waitFor(T);
    const ms = Date.now() - t0;
    await ready();
    assert.ok(ms < 1000, `${name}: 입력창이 ${ms}ms 만에 나왔다`);
    await page.getByTestId('session-list').getByText('불러오는 중…').waitFor(T);
    assert.equal(await page.getByText('아직 세션이 없다').count(), 0);
    await ta.fill('목록보다 먼저 쓴 글');
    await ta.evaluate((e) => { (e as any).mark = 1; });
    const at = await hash();
    release();
    await g3.getByTestId('session-row').first().waitFor(T);
    await page.waitForTimeout(200);
    assert.deepEqual([await ta.evaluate((e) => (e as any).mark), await ta.inputValue(), await hash()], [1, '목록보다 먼저 쓴 글', at], `${name}: 늦게 온 목록이 화면을 다시 열었다`);
    assert.equal(await page.getByText('불러오는 중…').count(), 0);
    await page.unroute('**/api/sessions');
  }
  pass('(x) 세션 목록이 늦어도 새 세션·채팅·지난 세션·프로젝트 주소가 1초 안에 열림, 목록은 "불러오는 중…" → 채워짐, 쓰던 글 그대로');

  // ── (y) 목록을 못 읽음: 오류를 말하고, 전에 읽은 목록은 그대로 ──
  await page.goto(new3);
  await heading();
  const fail500 = () => page.route('**/api/sessions', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"디스크 오류"}' }));
  const nRows = await page.getByTestId('session-row').count();
  await fail500();
  const listErr = page.getByTestId('side-error');
  await listErr.filter({ hasText: '세션 목록을 못 읽었다: 디스크 오류' }).waitFor(T);
  assert.equal(await page.getByTestId('session-row').count(), nRows, '못 읽었더니 전에 읽은 목록이 사라졌다');
  await page.reload();
  await listErr.waitFor(T);
  await g3.waitFor(T);   // 프로젝트 목록이 더 늦게 오면 그동안의 "불러오는 중…"은 맞는 표시다
  assert.deepEqual([await page.getByText('아직 세션이 없다').count(), await page.getByTestId('session-list').getByText('불러오는 중…').count()], [0, 0]);
  await page.unroute('**/api/sessions');
  await g3.getByTestId('session-row').first().waitFor(T);
  assert.equal(await listErr.count(), 0);
  pass('(y) 목록 요청이 500 → 오류 글(전에 읽은 목록은 그대로, 처음이면 "아직 세션이 없다"고 하지 않음), 되면 사라짐');

  // ── (z) 새 세션 화면에서 서버가 꺼짐: 목록 위 안내, "작업 중"·워커 시계 없음 → 다시 켜면 돌아온다 ──
  const zScript = path.join(root, 'z.jsonl');
  kitWorkerScript(zScript, 'bbbbbbbb-3333-4222-8333-444444444444', 60000);
  env.FAKE_STREAM_SCRIPT = zScript;
  const zChat = await startChat(proj3.id, { text: '오래 도는 채팅' });
  const zRow = g3.getByTestId('session-row').filter({ hasText: '오래 도는 채팅' }), sideDown = page.getByTestId('side-down');
  await zRow.filter({ hasText: '작업 중' }).waitFor(T);
  await g3.getByTestId('activity-row').waitFor(T);
  // 한 번 끊긴 것으로는 꺼졌다고 하지 않는다: 첫 요청만 끊고, 다음 요청에 답하기 전에 본다
  let cuts = 0;
  const blip = await new Promise<number>((ok, no) => {
    page.route('**/api/activity', async (r) => {
      if (++cuts === 1) return r.abort();
      if (cuts === 2) ok(await sideDown.count());
      await r.fallback();
    }).catch(no);
  });
  assert.equal(blip, 0, '한 번 끊겼는데 서버가 꺼졌다고 한다');
  await page.unroute('**/api/activity');
  await closeServer(server);
  await sideDown.filter({ hasText: SERVER_DOWN }).waitFor(T);
  assert.equal(await page.locator('.s-run, .s-ask').count(), 0, '서버가 꺼졌는데 작업 중·확인 필요가 남았다');
  assert.deepEqual([await page.getByTestId('activity-row').count(), await zRow.count()], [0, 1]);
  ({ server } = await listen(handler, port));
  await sideDown.waitFor({ state: 'detached', ...T });
  await zRow.filter({ hasText: '작업 중' }).waitFor(T);
  await g3.getByTestId('activity-row').waitFor(T);
  // 도는 채팅 화면에서 꺼져도 위 줄에 "작업 중"이 남지 않는다
  await zRow.click();
  await status().filter({ hasText: '작업 중' }).waitFor(T);
  await closeServer(server);
  await page.getByTestId('server-down').waitFor(T);
  assert.equal(await status().innerText(), '', '서버가 꺼졌는데 위 줄에 상태가 남았다');
  ({ server } = await listen(handler, port));
  await status().filter({ hasText: '작업 중' }).waitFor(T);
  await fetch(`${base}/api/chats/${zChat.chatId}/interrupt`, { method: 'POST', headers: H });
  await zRow.waitFor({ state: 'detached', ...T });   // 끝난 채팅이고 기록 파일도 없다
  await page.goto(`${base}/#/project/${proj.id}/new`);
  pass('(z) 새 세션 화면에서 서버 끔 → 목록 위 안내, 작업 중·워커 시계 지움, 다시 켜면 돌아옴. 도는 채팅 화면의 위 줄도 같다');

  // ── 노력도: --effort 없는 claude → 드롭다운 없음 ──
  await newSession();
  env.FAKE_CLAUDE_HELP_EFFORT = '0';
  env.FAKE_CLAUDE_VERSION = '2.1.248'; // 기능 캐시는 버전별
  await page.reload();
  await page.locator('.c-opts[data-caps=no-effort]').waitFor(T); // 기능을 다 읽은 뒤에 본다(읽기 전에도 드롭다운은 없다)
  assert.equal(await page.getByLabel('노력도', { exact: true }).count(), 0, '--effort 가 없는데 노력도 드롭다운이 보인다');
  delete env.FAKE_CLAUDE_HELP_EFFORT;
  delete env.FAKE_CLAUDE_VERSION;
  pass('FAKE_CLAUDE_HELP_EFFORT=0 → 노력도 드롭다운 없음');

  // ── (b) 리셋 시각 없는 rejected → 보내기 켜짐 + 경고 한 줄 ──
  const lim0 = path.join(root, 'limit-unknown.jsonl');
  limitScript(lim0, null);
  env.FAKE_STREAM_SCRIPT = lim0;
  await newSession();
  await sendText('한도 모름');
  const lw = page.getByTestId('limit-warn');
  await lw.waitFor(T);
  assert.equal(await lw.innerText(), '사용 한도에 걸렸다는 신호가 왔지만 리셋 시각을 모른다');
  assert.equal(await page.getByTestId('limit-rejected').count(), 0, '리셋 시각을 모르는데 막힘 안내가 보인다');
  await page.getByLabel('메시지', { exact: true }).fill('또');
  assert.equal(await composer().getByRole('button', { name: '보내기' }).isDisabled(), false, '리셋 시각을 모르는데 보내기가 꺼졌다');
  await composer().getByRole('button', { name: '보내기' }).click();
  await page.locator('.bubble', { hasText: /^또$/ }).waitFor(T);
  assert.equal(await page.locator('.composer-wrap .c-line.warn', { hasText: '리셋 시각을 모른다' }).count(), 1, '경고 줄이 겹친다');
  assert.equal(await status().filter({ hasText: '한도 초과' }).count(), 0);
  pass('(b) resetsAt 없는 rejected → 보내기 켜짐·보내짐, 입력창 위 경고 한 줄, 막힘 안내 없음');

  // ── (6) 한도 rejected → 보내기 비활성 + 리셋 시각 ──
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const lim = path.join(root, 'limit.jsonl');
  limitScript(lim, reset);
  env.FAKE_STREAM_SCRIPT = lim;
  await newSession();
  await sendText('한도');
  const alert = page.getByTestId('limit-rejected');
  await alert.waitFor(T);
  const hhmm = await page.evaluate((s) => { const d = new Date(s * 1000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }, reset);
  assert.equal(await alert.innerText(), `5시간 한도를 다 썼다. ${hhmm}에 다시 열린다. 채팅·터미널 둘 다 같은 한도라 기다려야 한다.`);
  await page.getByLabel('메시지', { exact: true }).fill('또');
  assert.equal(await composer().getByRole('button', { name: '보내기' }).isDisabled(), true, '한도 초과인데 보내기가 켜져 있다');
  await finished();
  assert.equal(await page.getByTestId('limit-5시간').locator('b').innerText(), '100%');
  pass(`(6) 한도 rejected → 보내기 비활성, "${hhmm}에 다시 열린다", 목록 아래 막대 100%`);

  // ── 서버 꺼짐: 채팅 화면 → 같은 문구 한 줄, 다시 켜면 사라짐 ──
  await closeServer(server);
  await page.getByTestId('server-down').filter({ hasText: SERVER_DOWN }).waitFor(T);
  ({ server } = await listen(handler, port));
  await page.waitForFunction(() => !document.querySelector('[data-testid=server-down]'), null, T);
  pass('채팅 화면에서 서버 끔 → "Plenum 서버가 꺼져 있음 — 터미널에서 다시 켜기", 다시 켜면 사라짐');

  // ── 레포를 받다가 새로고침했다: 같은 주소를 넣으면 받는 중이라고 하고(로컬로 넣으라고 하지 않는다), 다 받으면 창이 닫힌다.
  // 받다 만 폴더만 남았으면(listed 아님) 넣은 것처럼 닫지 않는다 ──
  for (const listed of [false, true]) {
    let left = 2;
    await page.route('**/api/clone-target', (r) => r.fulfill({ json: { repo: 'big', owner: 'test-owner', dest: '/받는 곳/big', exists: true, receiving: left-- > 0, listed: left < 0 && listed } }));
    await page.goto(`${base}/#/settings/projects`);
    await page.getByRole('button', { name: '프로젝트 추가' }).first().click();
    const box = page.getByRole('dialog', { name: '프로젝트 추가' });
    await box.getByRole('tab', { name: 'GitHub에서' }).click();
    await box.getByLabel('GitHub 레포 주소').fill('https://github.com/test-owner/big');
    await box.getByText('지금 받는 중이다. 다 받으면 목록에 들어간다.').waitFor(T);
    assert.equal(await box.getByText('이 폴더가 이미 있다').count(), 0);
    assert.equal(await box.getByRole('button', { name: 'clone 후 추가' }).isDisabled(), true);
    if (listed) await box.waitFor({ state: 'detached', timeout: 15000 });
    else { await box.getByText('이 폴더가 이미 있다').waitFor(T); await page.keyboard.press('Escape'); }
    await page.unroute('**/api/clone-target');
  }
  pass('레포를 받는 중에 같은 주소 → 받는 중이라고 하고, 끝나면 창이 닫힌다. 폴더만 남았으면 닫지 않고 알린다');

  // ── 서버 꺼짐: 설정 › 프로젝트에서 프로젝트 추가 ──
  await page.goto(`${base}/#/settings/projects`);
  await page.getByTestId('tile').first().waitFor(T);
  await closeServer(server);
  await page.getByRole('button', { name: '프로젝트 추가' }).first().click();
  await page.getByRole('tab', { name: '로컬 폴더에서' }).click();
  await page.getByLabel('폴더 경로').fill(projDir);
  await page.getByRole('button', { name: '확인' }).click();
  const err = page.getByRole('dialog').getByRole('alert');
  await err.waitFor(T);
  assert.equal(await err.innerText(), SERVER_DOWN);
  assert.equal(await page.getByText('Failed to fetch').count(), 0);
  pass('설정 › 프로젝트에서 서버 끄고 프로젝트 추가 → 서버 꺼짐 문구("Failed to fetch" 없음)');

  console.log(`chat 통과 (${ok.length})`);
} catch (e) {
  const shot = path.join(os.tmpdir(), `plenum-chat-fail-${Date.now()}.png`);
  try { await page.screenshot({ path: shot, fullPage: true }); console.error(`실패 스크린샷: ${shot}`); } catch { /* 무시 */ }
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
  await (handler as any).chats.shutdownAll().catch(() => {});
  if (server.listening) await closeServer(server);
}
