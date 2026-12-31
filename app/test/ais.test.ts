// AI 고르기의 순수 함수(web/src/ais.ts)와 카드·안내 그리기(AiPick.tsx), 한도 줄(Limits.tsx)
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProviderInfo, ProviderLimits } from '../server/chatTypes.ts';
import { aiName, choicesOf, firstLimit, gateOf, pickAi, seenList, statusText, type Ai, type Ais } from '../web/src/ais.ts';
import { AiPicker, AiProblem, SessionProblem } from '../web/src/AiPick.tsx';
import { LimitsBar, meterName } from '../web/src/Limits.tsx';

const NOW = 1_800_000_000_000, SEC = NOW / 1000;
const ai = (id: string, o: Partial<Ai> = {}, info: Partial<ProviderInfo> | null = {}): Ai => ({ id, name: aiName(id, id), models: [], effortSelect: false, info: info && ({ id, name: id, problem: null, hint: null, models: [], effortSelect: false, ...info } as ProviderInfo), ...o });
const lim = (usedPct: number | null, status: string, resetsAt: number | null = SEC + 60): ProviderLimits => ({ receivedAt: NOW, meters: [{ id: 'codex/primary', label: '5시간', usedPct, resetsAt, status }] } as unknown as ProviderLimits);
const ais = (list: Ai[], o: Partial<Ais> = {}): Ais => ({ list, checking: false, warnings: [], error: null, of: (id) => list.find((a) => a.id === id)!, recheck() {}, reload() {}, ...o });
const open = { kind: 'open' as const };

describe('목록과 고른 AI', () => {
  it('저장된 것이 없거나 깨지면 들어 있는 둘, 모양이 틀린 항목·모델은 버린다', () => {
    for (const raw of ['', 'x{', 'null', '[]', '[1,{}]']) expect(seenList(raw).map((a) => a.name)).toEqual(['Claude', 'Codex']);
    const [a] = seenList(JSON.stringify([{ id: 'codex', name: 'Codex', effortSelect: true, models: [{ id: 'm', label: 'M', isDefault: true, efforts: ['low'] }, { id: 'n' }] }]));
    expect([a.models.map((m) => m.id), a.effortSelect, a.info]).toEqual([['m'], true, null]);
  });
  it('고른 적이 없으면 바로 쓸 수 있는 AI, 골랐으면 지금 안 돼도 그것', () => {
    const bad = (id: string, problem: ProviderInfo['problem']) => ai(id, {}, { problem });
    const l = [bad('claude', 'not-installed'), ai('codex')];
    expect([pickAi(l, '').id, pickAi(l, 'claude').id, pickAi([bad('claude', 'login'), bad('codex', 'login')], '').id]).toEqual(['codex', 'claude', 'claude']);
  });
  it('없어진 AI 를 골라 뒀으면 첫 번째', () => { const l = [ai('claude'), ai('codex')]; expect([pickAi(l, 'codex').id, pickAi(l, '사라짐').id, pickAi(l, '').id]).toEqual(['codex', 'claude', 'claude']); });
  it('이름: Claude 는 줄여서, 나머지는 서버가 준 이름, 없으면 id', () => { expect([aiName('claude', 'Claude Code'), aiName('codex', 'Codex'), aiName('my-ai')]).toEqual(['Claude', 'Codex', 'my-ai']); });
});

describe('모델·노력도', () => {
  const models = [{ id: 'a', label: 'A', isDefault: true, efforts: ['low'] }, { id: 'b', label: 'B', isDefault: false, efforts: [] }];
  const codex = ai('codex', { models, effortSelect: true });
  it('없어진 값은 기본으로, 노력도는 고른 모델(없으면 기본 모델)의 것만', () => {
    expect(choicesOf(codex, { model: '사라짐', effort: 'low' }, true)).toMatchObject({ model: '', effort: 'low', efforts: ['low'] });
    expect(choicesOf(codex, { model: 'b', effort: 'low' }, true)).toMatchObject({ model: 'b', effort: '', efforts: [] });
    expect(choicesOf(ai('codex', { models }), { model: 'a', effort: 'low' }, true).efforts).toEqual([]);
    expect(choicesOf(ai('codex'), { model: 'opus', effort: 'low' }, true)).toEqual({ models: [], efforts: [], model: '', effort: '' });
  });
  it('Claude 는 --effort 를 아는 버전에서만 노력도', () => {
    expect(choicesOf(ai('claude'), { model: 'opus', effort: 'max' }, true)).toMatchObject({ model: 'opus', effort: 'max' });
    expect(choicesOf(ai('claude'), { model: 'opus', effort: 'max' }, false)).toMatchObject({ effort: '', efforts: [] });
  });
});

describe('상태 글', () => {
  it('확인 전·확인 중·문제마다 다르다', () => {
    const none = ai('codex', {}, null), bad = (problem: any) => ai('codex', {}, { problem });
    expect([statusText(none, true, open, null), statusText(none, false, open, null)]).toEqual(['확인하는 중…', '확인하지 못함']);
    expect(['not-installed', 'old-version', 'login', 'failed'].map((p) => statusText(bad(p), false, open, null))).toEqual(['안 깔림', '업데이트 필요', '로그인 필요', '확인하지 못함']);
    expect(statusText(bad('login'), true, open, null)).toBe('확인하는 중…');
    expect(statusText(ai('codex'), true, open, null)).toBe('준비됨');   // 다시 확인하는 동안 되던 것은 그대로
    expect(statusText(ai('codex'), false, open, { label: '5시간', pct: 41.6 })).toBe('준비됨. 5시간 한도 42% 씀');
  });
  it('다시 채워질 시각이 지난 값·모르는 값은 쓰지 않는다', () => {
    expect(firstLimit('codex', null, { codex: lim(12, 'ok') }, NOW)).toEqual({ label: '5시간', pct: 12 });
    expect(firstLimit('codex', null, { codex: lim(12, 'ok', SEC - 1) }, NOW)).toBeNull();
    expect(firstLimit('codex', null, { codex: lim(null, 'ok') }, NOW)).toBeNull();
    expect(firstLimit('codex', null, {}, NOW)).toBeNull();
  });
  it('막힘은 그 AI 에만', () => {
    const others = { codex: lim(100, 'rejected') };
    expect([gateOf('codex', null, others, NOW).kind, gateOf('claude', null, others, NOW).kind]).toEqual(['blocked', 'open']);
  });
});

describe('그리기', () => {
  it('라디오 묶음, 모르는 AI 도 나온다', () => {
    const html = renderToStaticMarkup(createElement(AiPicker, { ais: ais([ai('claude'), ai('my-ai')]), picked: 'my-ai', limits: null, aiLimits: {}, onPick() {} }));
    expect(html).toContain('role="radiogroup"');
    expect(html).toMatch(/aria-label="my-ai"/);
    expect(html.match(/checked=""/g)).toHaveLength(1);
  });
  it('안내: hint 와 설치 링크, Claude 는 no-claude 를 유지, 목록을 못 받으면 그 오류', () => {
    const draw = (a: Ai, o: Partial<Ais> = {}) => renderToStaticMarkup(createElement(AiProblem, { ai: a, ais: ais([a], o) }));
    const c = draw(ai('claude', {}, { problem: 'not-installed', hint: '설치한다' }));
    for (const x of ['no-claude', 'https://code.claude.com/docs', '설치한다', '다시 확인']) expect(c).toContain(x);
    expect(draw(ai('codex', {}, { problem: 'not-installed', hint: 'h' }))).toContain('https://developers.openai.com/codex/cli');
    expect(draw(ai('codex', {}, { problem: 'login', hint: 'codex login' }))).not.toContain('<a ');
    expect(draw(ai('codex', {}, null), { error: '서버 오류' })).toContain('서버 오류');
  });
  it('로그인·설치 안내: Codex 는 PowerShell 에서 막힐 때의 명령, 설치 뒤에는 새 창. Claude 에는 Codex 명령이 없다', () => {
    const draw = (id: string, problem: any) => renderToStaticMarkup(createElement(AiProblem, { ai: ai(id, {}, { problem, hint: 'h' }), ais: ais([]) }));
    expect(draw('codex', 'login')).toContain('PowerShell에서 막히면 <code>codex.cmd login</code>');
    expect(draw('claude', 'login')).toContain('다시 확인한다');
    expect(draw('claude', 'login')).not.toContain('codex.cmd');
    for (const id of ['claude', 'codex']) expect(draw(id, 'not-installed')).toContain('Plenum을 켠 창을 닫고 새 PowerShell 창에서 다시 켠다');
    expect(draw('codex', 'old-version')).not.toContain('PowerShell');
  });
  it('설정 경고: AI 마다의 것과 목록의 것을 카드 아래에. 없으면 칸도 없다', () => {
    const draw = (list: Ai[], warnings: string[]) => renderToStaticMarkup(createElement(AiPicker, { ais: ais(list, { warnings }), picked: 'codex', limits: null, aiLimits: {}, onPick() {} }));
    const html = draw([ai('claude'), ai('codex', {}, { warnings: ['auth.allowMethods: 아직 쓰지 않는 칸'] })], ['x.json 을 읽지 못했다']);
    expect(html.slice(html.lastIndexOf('ai-card-st'))).toMatch(/codex 설정: auth.allowMethods: 아직 쓰지 않는 칸<\/li><li>x.json 을 읽지 못했다/);
    expect(draw([ai('claude', {}, null), ai('codex', {}, { warnings: [] })], [])).not.toContain('ai-warnings');
  });
  it('지난 세션의 AI 를 모를 때: 못 받은 AI 가 하나면 그 AI 의 안내, 아니면 이유와 다시 확인. 없는 세션은 여기서 말하지 않는다', () => {
    const list = [ai('claude'), ai('codex', {}, { problem: 'login', hint: '터미널에서 codex login' })];
    const draw = (lost: any, looking = false) => renderToStaticMarkup(createElement(SessionProblem, { lost, ais: ais(list), looking, onRetry() {} }));
    const one = draw({ kind: 'unsure', why: [{ ai: 'codex', message: '목록을 못 받았다' }] });
    for (const x of ['로그인 필요', '터미널에서 codex login', '>다시 확인<']) expect(one).toContain(x);
    for (const ids of [['claude'], ['claude', 'codex'], [null]]) {
      const html = draw({ kind: 'unsure', why: ids.map((ai) => ({ ai, message: '목록을 못 받았다' })) });
      for (const x of ['어느 AI의 세션인지 확인하지 못했다', '목록을 못 받았다', '>다시 확인<']) expect(html).toContain(x);
    }
    expect(draw({ kind: 'unsure', why: [{ ai: 'codex', message: 'x' }] }, true)).toMatch(/disabled=""[^>]*>확인하는 중…/);
    expect(draw({ kind: 'none' })).toBe('');
  });
  it('한도 줄: 이름을 두 번 붙이지 않고, 모르는 양은 모름', () => {
    expect([meterName('Codex', '5시간'), meterName('Codex', 'codex 주간')]).toEqual(['Codex 5시간', 'codex 주간']);
    const draw = (l: Record<string, ProviderLimits>) => renderToStaticMarkup(createElement(LimitsBar, { limits: null, others: l, ais: ais([ai('claude'), ai('codex')]) }));
    expect(draw({})).not.toContain('limit-codex');
    expect(draw({})).toContain('Claude 한도');
    expect(renderToStaticMarkup(createElement(LimitsBar, { limits: null, others: {}, ais: ais([ai('claude', {}, { problem: 'not-installed' }), ai('codex')]) }))).not.toContain('Claude 한도'); // 안 깔린 AI 의 한도는 말하지 않는다
    expect(draw({ codex: lim(null, 'ok') })).toContain('모름');
    expect(draw({ codex: lim(61, 'ok') })).toContain('61%');
  });
});
