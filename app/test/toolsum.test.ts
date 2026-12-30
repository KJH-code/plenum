// 도구 기록 한 줄(web/src/toolsum.ts)과 채팅 이벤트 → 도구 상태(Chat.tsx applyEvent·runInfo)
import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../server/chatTypes.ts';
import { applyEvent, effortName, emptyView, modelName, runInfo, type Item } from '../web/src/Chat.tsx';
import { busyMs, duration, pastRuns, toolParts, toolText, type RunInfo } from '../web/src/toolsum.ts';

const run = (name: string, target = '', extra: Partial<RunInfo> = {}): RunInfo => ({ name, target, state: 'done', ...extra });

describe('묶음 문구', () => {
  it('0개면 빈 글, 1개', () => {
    expect(toolText([])).toBe('');
    expect(toolText([run('Bash', 'npm test')])).toBe('명령 1개 실행');
  });
  it('섞이면 읽음·찾음·실행·고침 차례, 같은 파일은 한 개, 시간은 맨 끝', () => {
    expect(toolText([
      run('Edit', 'a.ts', { from: 0, to: 1000 }), run('Read', 'a.ts', { from: 1000, to: 3000 }), run('Read', 'b.ts'), run('Read', 'a.ts'),
      run('Grep', '"x"'), run('LS'), run('Bash', 'npm test', { from: 5000, to: 11500 }), run('Write', 'a.ts'), run('PowerShell', 'dir'),
    ])).toBe('파일 2개 읽음 · 2번 찾음 · 명령 2개 실행 · 파일 1개 고침 · 9초');
  });
  it('파일 이름을 모르면 호출마다 하나로 센다', () => { expect(toolText([run('Read'), run('Read')])).toBe('파일 2개 읽음'); });
  it('실패: 붉은 글. 실패한 고치기를 "고침"이라고 하지 않는다', () => {
    expect(toolText([run('Bash', 'npm test', { state: 'failed' })])).toBe('명령 1개 실행 · 실패 1');
    expect(toolText([run('Read', 'a'), run('Edit', 'a', { state: 'failed' })])).toBe('파일 1개 읽음 · 실패 1');
    expect(toolText([run('Edit', 'a', { state: 'failed' })])).toBe('고치기 실패 1');
    expect(toolParts([run('Bash', '', { state: 'failed' })]).filter((p) => p.tone === 'bad').map((p) => p.text)).toEqual(['실패 1']);
  });
  it('거부한 것·끝나지 않은 것은 실행으로 세지 않는다', () => {
    expect(toolText([run('Bash', 'ls'), run('Bash', 'rm a', { state: 'denied' })])).toBe('명령 1개 실행');
    expect(toolText([run('Bash', 'ls', { state: 'stopped' })])).toBe('끝나지 않음 1');
  });
  it('도는 중이면 지금 하는 일(시간은 아직 없음). 승인을 기다리는 것은 카드가 말한다', () => {
    const done = run('Read', 'a.ts', { from: 0, to: 5000 });
    expect(toolText([run('Bash', 'npm test', { state: 'running' })])).toBe('실행 중: npm test');
    expect(toolText([done, run('Edit', 'a.ts', { state: 'running' })])).toBe('파일 1개 읽음 · 고치는 중: a.ts');
    expect(toolText([run('Read', 'a', { state: 'running' }), run('Read', 'b', { state: 'running' })])).toBe('읽는 중: b 외 1개');
    expect(toolText([run('WebFetch', '', { state: 'running' })])).toBe('WebFetch 쓰는 중');
    expect(toolText([run('Bash', 'rm a', { state: 'waiting' })])).toBe('');
    expect(toolText([done, run('Bash', 'rm a', { state: 'waiting' })])).toBe('파일 1개 읽음 · 5초');
  });
  it('모르는 도구는 이름과 횟수. 이름이 비었거나 객체 속성 이름이어도', () => {
    expect(toolText([run('WebFetch'), run('mcp__x__y'), run('WebFetch')])).toBe('WebFetch 2번 · mcp__x__y 1번');
    expect(toolText([run(''), run('constructor')])).toBe('이름 모를 도구 1번 · constructor 1번');
  });
});

it('시간: 겹친 것은 한 번, 1초 미만은 없음', () => {
  expect(busyMs([run('Read', '', { from: 0, to: 3000 }), run('Read', '', { from: 1000, to: 2000 }), run('Read', '', { from: 9000, to: 10000 }), run('Read')])).toBe(4000);
  expect([0, 999, 1000, 59999, 60000, 68000, NaN].map(duration)).toEqual(['', '', '1초', '59초', '1분', '1분 8초', '']);
});

it('지난 기록: 시간 없음, 바로 뒤에 거부한 호출은 뺀다(긴 명령은 앞부분으로 맞춘다)', () => {
  expect(toolText(pastRuns(['Bash touch a.txt', 'Bash rm a.txt', 'Read a.txt'], ['Bash rm a.txt']))).toBe('파일 1개 읽음 · 명령 1개 실행');
  expect(toolText(pastRuns(['Bash 0123456789…'], ['Bash 0123456789abc']))).toBe('');
  expect(toolText(pastRuns(['Bash ls'], ['Bash pwd']))).toBe('명령 1개 실행');
  expect(toolText(pastRuns(['Bash', 'Read']))).toBe('파일 1개 읽음 · 명령 1개 실행');
  expect(toolText(pastRuns([]))).toBe('');
});

describe('이벤트 → 도구 상태', () => {
  type Body = ChatEvent extends infer E ? (E extends { seq: number } ? Omit<E, 'seq' | 'at'> : never) : never;
  const play = (evs: [number, Body][]) => {
    const v = emptyView();
    evs.forEach(([at, e], i) => applyEvent(v, { ...e, seq: i + 1, at } as ChatEvent));
    return v.items.filter((x) => x.k === 'tools').map((x) => toolText((x as Extract<Item, { k: 'tools' }>).tools.map(runInfo)));
  };
  const tool = (id: string, command: string): Body => ({ type: 'tool', toolUseId: id, name: 'Bash', input: { command }, parentToolUseId: null });
  const done = (id: string, isError = false): Body => ({ type: 'tool-result', toolUseId: id, isError, text: '' });
  const card = (id: string): Body => ({ type: 'card', card: { kind: 'permission', requestId: `r-${id}`, toolUseId: id, toolName: 'Bash', input: {}, sessionRules: [] } });
  const answer = (id: string, outcome: 'allow' | 'deny' | 'cancelled'): Body => ({ type: 'card-resolved', requestId: `r-${id}`, outcome });

  it('사람을 기다린 시간은 도구 시간에 넣지 않는다', () => {
    expect(play([[0, tool('a', 'x')], [10, card('a')]])).toEqual(['']);
    expect(play([[0, tool('a', 'x')], [10, card('a')], [60000, answer('a', 'allow')]])).toEqual(['실행 중: x']);
    expect(play([[0, tool('a', 'x')], [10, card('a')], [60000, answer('a', 'allow')], [63000, done('a')]])).toEqual(['명령 1개 실행 · 3초']);
  });
  it('거부한 도구의 오류 결과는 실패가 아니다', () => {
    expect(play([[0, tool('a', 'x')], [1, card('a')], [2, answer('a', 'deny')], [3, done('a', true)]])).toEqual(['']);
  });
  it('결과 없이 턴이 끝나면 도는 중으로 남지 않는다. 늦게 온 결과는 받는다', () => {
    expect(play([[0, tool('a', 'x')], [1, { type: 'state', state: 'idle' }]])).toEqual(['끝나지 않음 1']);
    expect(play([[0, tool('a', 'x')], [1, { type: 'state', state: 'idle' }], [2, done('a')]])).toEqual(['명령 1개 실행']);
  });
  it('질문 도구는 카드가 보이므로 기록 줄을 만들지 않는다', () => {
    expect(play([[0, { type: 'tool', toolUseId: 'q', name: 'AskUserQuestion', input: {}, parentToolUseId: null }]])).toEqual([]);
  });
});

it('모델·노력도 이름: 아는 모양만 줄이고 나머지는 그대로', () => {
  expect(['opus', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-opus-5', 'inherit', 'gpt-x', ''].map(modelName)).toEqual(['Opus', 'Haiku 5.5', 'Haiku 4.5', 'Opus 5', 'inherit', 'gpt-x', '']);
  expect(['low', 'max', '몰라'].map(effortName)).toEqual(['낮음', '최대', '몰라']);
});
