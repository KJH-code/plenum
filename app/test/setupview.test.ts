// 설치·로그인 단추의 화면 쪽: 지금 눌러야 할 것(web/src/setupState.ts), 안내와 단추 그리기(AiPick.tsx·Setup.tsx)
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProviderInfo, SetupInfo, SetupJob } from '../server/chatTypes.ts';
import { aiName, type Ai, type Ais } from '../web/src/ais.ts';
import { AiPicker, AiProblem, LoginLost } from '../web/src/AiPick.tsx';
import { catsFor } from '../web/src/Settings.tsx';
import { AiSettings, StartPage } from '../web/src/Setup.tsx';
import { elapsed, nextStep, NO_SETUP, SetupContext, type Setup } from '../web/src/setupState.ts';

const ai = (id: string, problem: ProviderInfo['problem'] | undefined, hint = 'h'): Ai => ({ id, name: aiName(id, id === 'codex' ? 'Codex' : id), models: [], effortSelect: false, info: problem === undefined ? null : ({ id, installed: problem !== 'not-installed', problem, hint, warnings: [], models: [] } as unknown as ProviderInfo) });
const ais = (list: Ai[], o: Partial<Ais> = {}): Ais => ({ list, checking: false, warnings: [], error: null, of: (id) => list.find((a) => a.id === id)!, recheck() {}, reload() {}, ...o });
const job = (o: Partial<SetupJob> = {}): SetupJob => ({ tool: 'codex', state: 'running', startedAt: Date.now() - 80_500, message: null, output: '', manual: 'irm x | iex', ...o });
const setup = (info: Partial<SetupInfo> | null = {}, o: Partial<Setup> = {}): Setup => ({ ...NO_SETUP, info: info && { canRun: true, git: true, job: null, ...info }, ...o });
const draw = (s: Setup, el: any) => renderToStaticMarkup(createElement(SetupContext.Provider, { value: s }, el));
const problem = (a: Ai, s = setup()) => draw(s, createElement(AiProblem, { ai: a, ais: ais([a]) }));
const start = (list: Ai[], s = setup(), o: Partial<Ais> = {}) => draw(s, createElement(StartPage, { ais: ais(list, o), menu: null, onAdd() {}, onAdded() {} }));

it('걸린 시간', () => { expect([0, -5, 59_999, 60_000, 80_500, 3_600_000].map(elapsed)).toEqual(['0초', '0초', '59초', '1분 0초', '1분 20초', '60분 0초']); });

describe('지금 눌러야 할 것', () => {
  const c = (p: any) => ai('claude', p), x = (p: any) => ai('codex', p);
  it('되는 AI 가 있으면 폴더, 없으면 준비에 가까운 AI, 확인·설치하는 동안은 없다', () => {
    expect(nextStep([c('not-installed'), x(null)], setup())).toBe('folder');
    expect(nextStep([c('not-installed'), x('not-installed')], setup())).toEqual(['claude', 'codex']);          // 하나만 있으면 된다 → 어느 쪽도 먼저 권하지 않는다
    expect(nextStep([c('not-installed'), x('not-installed')], setup({ job: job({ state: 'failed' }) }))).toEqual(['codex']);
    expect(nextStep([c('not-installed'), x('not-installed')], setup({ job: job({ state: 'cancelled' }) }))).toEqual(['claude', 'codex']);
    expect(nextStep([c('not-installed'), x('old-version')], setup())).toEqual(['codex']);
    expect(nextStep([c('not-installed'), x('login')], setup())).toEqual(['codex']);
    expect(nextStep([c('failed'), x('failed')], setup())).toBe('folder');
    expect(nextStep([c(undefined), x('login')], setup())).toEqual([]);
    expect(nextStep([c('login'), x('not-installed')], setup({ job: job() }))).toEqual([]);
    expect(nextStep([c('login')], setup({}, { settling: true }))).toEqual([]);
    expect(nextStep([c('login')], setup(null))).toEqual([]);
    expect(nextStep([c('login'), x('login')], NO_SETUP)).toBe('folder');          // 단추로 할 수 없는 OS
    expect(nextStep([ai('my-ai', 'login'), x('not-installed')], setup())).toEqual(['codex']);
    expect(nextStep([], setup())).toBe('folder');
  });
  it('화면의 주 단추는 한 단계의 것만: 폴더 하나이거나, 똑같이 가까운 AI 들', () => {
    for (const s of [setup(), NO_SETUP, setup({ job: job() }), setup(null)]) for (const a of ['not-installed', 'old-version', 'login', 'failed', null, undefined] as any[]) for (const b of ['not-installed', 'login', null, undefined] as any[]) {
      const html = start([c(a), x(b)], s), n = (html.match(/class="btn[^"]* primary/g) ?? []).length;
      expect(n, `${a} ${b}`).toBeLessThanOrEqual(a === b && !/class="btn big primary/.test(html) ? 2 : 1);
    }
  });
});

describe('안내와 단추(Windows)', () => {
  it('문제마다 단추 하나. 터미널·PowerShell 을 열라거나 다시 켜라는 말이 없다', () => {
    for (const [p, label] of [['not-installed', '설치'], ['old-version', '업데이트'], ['login', '로그인']] as const) for (const id of ['claude', 'codex']) {
      const html = problem(ai(id, p, '올린다'));
      expect(html).toContain(`>${label}</button>`);
      expect(html).toContain('>다시 확인</button>');
      expect(html).not.toMatch(/PowerShell|터미널|켠 창|설치 안내/);
    }
    const failed = problem(ai('codex', 'failed', 'Codex 상태를 확인하지 못했다(응답이 없다). 터미널에서 codex --version 이 되는지 보고 다시 확인한다'));
    expect(failed).toContain('Codex 상태를 확인하지 못했다(응답이 없다). 잠시 뒤 다시 확인하고, 그래도 안 되면 다시 설치한다<');
    expect(failed.match(/<button/g)).toHaveLength(2);
    expect(failed).toContain('<button type="button" class="btn" aria-label="Codex 다시 설치">다시 설치</button>');
    expect(draw(NO_SETUP, createElement(AiProblem, { ai: ai('codex', 'failed'), ais: ais([]) }))).not.toContain('다시 설치');
    // Codex 를 다시 깔아도 안 고쳐지는 실패(Plenum 의 연결 파일이 없다)에는 그 단추가 없다
    const ours = ai('codex', 'failed', 'Codex 연결 파일(codex-acp)이 없다. Plenum 을 다시 설치한다');
    ours.info!.installed = false;
    for (const html of [problem(ours), start([ours])]) { expect(html).toContain('Plenum 을 다시 설치한다'); expect(html).not.toContain('>다시 설치</button>'); }
  });
  it('다시 하기로 안 풀리는 실패: 그 단추가 돋보이지 않고, 직접 쓸 명령이 있으면 펼쳐 둔다', () => {
    const at = (stuck?: SetupJob['stuck']) => start([ai('claude', 'not-installed'), ai('codex', 'not-installed')], setup({ job: job({ state: 'failed', message: '이유', stuck }) }));
    const redo = (html: string) => /class="([^"]*)" aria-label="Codex 설치 다시 하기"/.exec(html)![1];
    expect([at(), at('by-hand'), at('other-copy')].map(redo)).toEqual(['btn primary', 'btn', 'btn']);
    expect([at(), at('by-hand'), at('other-copy')].map((h) => /<details open="">\s*<summary>직접 해 보기/.test(h))).toEqual([false, true, false]);
  });
  it('준비됨이어도 설정에서는 다시 로그인할 수 있다(만료된 로그인은 준비됨으로 보인다). 첫 화면에는 없다', () => {
    const list = [ai('claude', 'not-installed'), ai('codex', null), ai('my-ai', null)];
    const set = (s: Setup) => draw(s, createElement(AiSettings, { ais: ais(list) }));
    expect(set(setup()).match(/aria-label="[^"]* 다시 로그인"/g)).toEqual(['aria-label="Codex 다시 로그인"']);
    expect(set(setup({}, { opened: 'codex' }))).toContain('새로 열린 창에서 로그인한다');
    expect(set(setup({ job: job() }))).not.toContain('다시 로그인');
    for (const html of [set(NO_SETUP), set(setup(null)), start(list)]) expect(html).not.toContain('다시 로그인');
  });
  it('대화하다가 로그인이 풀렸다: 상태가 준비됨이어도 로그인 단추. 단추가 없는 OS 에서는 대화 줄의 글만', () => {
    const lost = (s: Setup) => draw(s, createElement(LoginLost, { ai: ai('codex', null) }));
    expect(lost(setup())).toMatch(/로그인이 풀렸다[\s\S]*다시 보낸다[\s\S]*>로그인<\/button>/);
    expect(lost(setup({}, { error: { tool: 'codex', text: '창을 열지 못했다' } }))).toContain('창을 열지 못했다');
    expect([lost(NO_SETUP), lost(setup(null))]).toEqual(['', '']);
  });
  it('설정으로 더한 AI 에는 단추가 없고 서버의 안내를 그대로', () => {
    const html = problem(ai('my-ai', 'not-installed', 'my-ai 를 설치하고 다시 확인한다'));
    expect(html).toContain('my-ai 를 설치하고 다시 확인한다');
    expect(html).not.toMatch(/>설치<|다시 켠다/);
  });
  it('단추가 있는지 모르는 동안은 어느 쪽 말도 하지 않는다', () => {
    const html = problem(ai('codex', 'login', '터미널에서 codex login'), setup(null));
    expect(html).toContain('로그인 필요');
    expect(html).not.toMatch(/터미널|>로그인</);
  });
  it('설치 중: 걸린 시간은 role=timer(저절로 읽지 않는다), 취소. 다른 AI 의 설치는 꺼지고 로그인은 된다', () => {
    const s = setup({ job: job() });
    const html = problem(ai('codex', 'not-installed'), s);
    expect(html).toMatch(/설치하는 중… <span role="timer">1분 2\d초<\/span>/);
    expect(html).toContain('>취소</button>');
    expect(html.slice(html.indexOf('role="alert"'), html.indexOf('</div><span class="s-now"'))).not.toContain('timer');
    expect(problem(ai('claude', 'not-installed'), s)).toMatch(/disabled=""[^>]*>설치</);
    expect(problem(ai('claude', 'login'), s)).not.toMatch(/disabled=""[^>]*>로그인</);
  });
  it('실패: 이유, 다시 하기, 접힌 출력과 직접 해 볼 명령. 확인이 끝나기 전에는 안 보이고, 그 AI 가 되면 사라진다', () => {
    const j = job({ state: 'failed', message: '종료 코드 1', output: '<b>오류</b>' });
    const html = problem(ai('codex', 'not-installed'), setup({ job: j }));
    for (const x of ['종료 코드 1', '>다시 하기</button>', '&lt;b&gt;오류', 'irm x | iex', '>복사</button>']) expect(html).toContain(x);
    expect(html).not.toContain('<details open');
    for (const h of [problem(ai('codex', 'not-installed'), setup({ job: j }, { settling: true })), problem(ai('codex', 'login'), setup({ job: j })), problem(ai('claude', 'not-installed'), setup({ job: j }))]) expect(h).not.toContain('종료 코드 1');
    expect(problem(ai('codex', 'not-installed'), setup({ job: { ...j, output: '' } }))).toContain('남긴 글이 없다');
  });
  it('설치가 끝나고 다시 확인하는 동안에는 옛 단추를 보이지 않는다', () => {
    expect(problem(ai('codex', 'not-installed'), setup({ job: job({ state: 'ok' }) }, { settling: true }))).not.toContain('>설치<');
  });
  it('설치 중과 그 뒤 첫 확인 동안은 안 깔렸다고 하지 않는다: 카드·안내·첫 화면이 같은 말', () => {
    const a = ai('codex', 'not-installed');
    const picker = (s: Setup) => draw(s, createElement(AiPicker, { ais: ais([a, ai('claude', 'not-installed')]), picked: 'codex', limits: null, aiLimits: {}, onPick() {} }));
    for (const [s, text] of [[setup({ job: job() }), '설치하는 중…'], [setup({ job: job({ state: 'ok' }) }, { settling: true }), '확인하는 중…']] as const) {
      expect(picker(s)).toMatch(new RegExp(`ai-card-st">${text}</span>[\\s\\S]*ai-card-st">안 깔림`));  // 다른 AI 는 그대로
      expect(problem(a, s)).toContain(`<b>Codex — ${text}</b>`);
      expect(problem(a, s)).not.toMatch(/안 깔림|설치를 누르면/);
      expect(start([a], s)).toContain(text);
      expect(start([a], s)).not.toContain('안 깔림');
    }
    expect(picker(setup({ job: job({ state: 'ok' }) }))).not.toContain('하는 중');
  });
  it('로그인 창을 연 뒤의 말, 누른 것이 안 됐을 때의 이유는 그 AI 에만', () => {
    const s = setup({}, { opened: 'codex', error: { tool: 'claude', text: '창을 열지 못했다' } });
    expect(problem(ai('codex', 'login'), s)).toContain('새로 열린 창에서 로그인한다. 끝나면 여기로 돌아온다');
    expect(problem(ai('codex', 'login'), s)).not.toContain('창을 열지 못했다');
    expect(problem(ai('claude', 'login'), s)).toContain('창을 열지 못했다');
  });
});

it('kit 분류는 경로를 저장한 사람에게만. 모르는 동안은 숨기고, 주소로 바로 오면 그것만 보인다', () => {
  const ids = (p: string | null | undefined, cat = 'general') => catsFor(p, cat).map(([id]) => id), base = ['general', 'projects', 'ai', 'helpers'];
  for (const none of [undefined, null, '']) expect(ids(none)).toEqual(base);
  expect(ids(null, 'kit')).toEqual([...base, 'kit']);
  expect(ids(null, 'workers')).toEqual([...base, 'workers']);
  expect(ids('/없는 폴더')).toEqual([...base, 'kit', 'workers']);
});

describe('첫 화면과 설정', () => {
  it('둘 중 하나면 된다. 필요한 구독, 두 단계의 단추가 모두 있다', () => {
    const html = start([ai('claude', 'not-installed'), ai('codex', 'login')]);
    for (const x of ['둘 중 하나만 있으면 된다', 'Claude 유료 구독', 'ChatGPT 계정', '1. AI 연결하기', '2. 폴더 고르기', '>폴더 고르기</button>', '안 깔림', '로그인 필요']) expect(html).toContain(x);
    expect(start([ai('claude', undefined)], setup(), { checking: true })).toContain('확인하는 중…');
    expect(start([ai('claude', undefined)], setup(), { error: '서버 오류' })).toContain('서버 오류');
  });
  it('Windows 가 아니면 단추 대신 서버의 안내와 링크', () => {
    const html = start([ai('claude', 'not-installed', '설치하고 다시 확인한다'), ai('codex', 'login', '터미널에서 codex login')], NO_SETUP);
    for (const x of ['설치하고 다시 확인한다', 'https://code.claude.com/docs', '터미널에서 codex login']) expect(html).toContain(x);
    expect(html).not.toMatch(/>설치<|>로그인</);
  });
  it('git 줄: 있음·없음·모름', () => {
    const page = (s: Setup) => { const h = draw(s, createElement(AiSettings, { ais: ais([]) })); return h.slice(h.indexOf('git-row')); };
    expect(page(setup())).toMatch(/있음(?![\s\S]*<button)/);
    expect(page(setup({ git: false }))).toMatch(/없음[\s\S]*복사본에서 맡기기와 GitHub 레포 받기[\s\S]*>설치</);
    expect(page(setup({ git: false }, { error: { tool: 'git', text: 'winget 이 없다' } }))).toContain('winget 이 없다');
    expect(page(setup(null))).toContain('확인하는 중…');
    expect(page(NO_SETUP)).toContain('모름');
    const linux = page(setup({ canRun: false, git: false }));
    expect([linux.includes('없음'), linux.includes('<button')]).toEqual([true, false]);
  });
});
