// 도구 기록 한 줄(web/src/toolsum.ts)과 채팅 이벤트 → 도구 상태(Chat.tsx applyEvent·runInfo)
import { describe, expect, it } from 'vitest';
import { toolLabel, type ChatEvent } from '../server/chatTypes.ts';
import { applyEvent, closeCards, effortName, emptyView, workerState, modelName, openUnknown, pendingCard, runInfo, type Item } from '../web/src/Chat.tsx';
import { bareCommand, busyMs, duration, execKind, jobOf, pastRuns, toolParts, toolText, withTitle, type RunInfo } from '../web/src/toolsum.ts';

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

it('지난 기록: 시간 없음, 호출마다의 끝(states)대로. 거부한 것뿐이면 글이 없다. states 가 없으면(옛 서버) 된 것으로', () => {
  expect(toolText(pastRuns(['Bash touch a.txt', 'Bash rm a.txt', 'Read a.txt'], ['done', 'denied', 'done']))).toBe('파일 1개 읽음 · 명령 1개 실행');
  expect(toolText(pastRuns(['Bash rm a.txt'], ['denied']))).toBe('');
  expect(toolText(pastRuns(['Edit a.txt'], ['failed']))).toBe('고치기 실패 1');
  expect(toolText(pastRuns(['Bash npm test', 'Bash sleep 9'], ['failed', 'stopped']))).toBe('명령 1개 실행 · 실패 1 · 끝나지 않음 1');
  expect(toolText(pastRuns(['Bash', 'Read']))).toBe('파일 1개 읽음 · 명령 1개 실행');
  expect(toolText(pastRuns([], []))).toBe('');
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

describe('물어본 도구는 카드 뒤 묶음에', () => {
  type Body = ChatEvent extends infer E ? (E extends { seq: number } ? Omit<E, 'seq' | 'at'> : never) : never;
  const play = (evs: Body[], v = emptyView()) => { const n = v.lastSeq; evs.forEach((e, i) => applyEvent(v, { ...e, seq: n + i + 1, at: 0 } as ChatEvent)); return v; };
  // 화면에 보이는 줄만 (글이 없는 묶음은 안 그려진다)
  const seen = (v: ReturnType<typeof emptyView>) => v.items.map((x) => (x.k === 'tools' ? toolText(x.tools.map(runInfo)) : x.k === 'card' ? `카드 ${x.card.requestId.slice(2)} ${x.resolved?.outcome ?? '?'}` : x.k === 'auto' ? `자동 ${x.summary}` : x.k)).filter(Boolean);
  const tool = (id: string, name = 'Edit'): Body => ({ type: 'tool', toolUseId: id, name, input: { file_path: `/p/${id}` }, parentToolUseId: null });
  const done = (id: string, isError = false): Body => ({ type: 'tool-result', toolUseId: id, isError, text: '' });
  const card = (id: string): Body => ({ type: 'card', card: { kind: 'permission', requestId: `r-${id}`, toolUseId: id, toolName: 'Edit', input: {}, sessionRules: [] } });
  const answer = (id: string, outcome: 'allow' | 'deny' | 'cancelled' = 'allow'): Body => ({ type: 'card-resolved', requestId: `r-${id}`, outcome });
  const reads = [tool('x', 'Read'), done('x'), tool('y', 'Read'), done('y')];

  it('읽음 → 허용 → 고침. 떠 있는 동안과 거부했을 때는 뒤 줄이 없다', () => {
    expect(seen(play([...reads, tool('a'), card('a')]))).toEqual(['파일 2개 읽음', '카드 a ?']);
    expect(seen(play([...reads, tool('a'), card('a'), answer('a')]))).toEqual(['파일 2개 읽음', '카드 a allow', '고치는 중: a']);
    expect(seen(play([...reads, tool('a'), card('a'), answer('a'), done('a')]))).toEqual(['파일 2개 읽음', '카드 a allow', '파일 1개 고침']);
    expect(seen(play([...reads, tool('a'), card('a'), answer('a', 'deny'), done('a', true)]))).toEqual(['파일 2개 읽음', '카드 a deny']);
  });
  it('앞 묶음이 비면 없앤다. 다음 도구는 카드 뒤 묶음에 이어진다', () => {
    const v = play([tool('a'), card('a'), answer('a'), done('a'), tool('b'), done('b')]);
    expect(v.items.map((x) => x.k)).toEqual(['card', 'tools']);
    expect(seen(v)).toEqual(['카드 a allow', '파일 2개 고침']);
  });
  it('카드가 먼저 와도(답까지 끝났어도) 같은 결과', () => {
    const want = ['파일 2개 읽음', '카드 a allow', '파일 1개 고침'];
    expect(seen(play([...reads, card('a'), tool('a'), answer('a'), done('a')]))).toEqual(want);
    expect(seen(play([...reads, card('a'), answer('a'), tool('a'), done('a')]))).toEqual(want);
    expect(seen(play([...reads, card('a'), answer('a', 'deny'), tool('a'), done('a', true)]))).toEqual(['파일 2개 읽음', '카드 a deny']);
  });
  it('여러 개를 한꺼번에 물어도 각자 자기 카드 뒤에', () => {
    const want = ['파일 2개 읽음', '카드 a allow', '파일 1개 고침', '카드 b allow', '파일 1개 고침'];
    const end = [answer('b'), answer('a'), done('b'), done('a')];
    expect(seen(play([...reads, tool('a'), tool('b'), card('a'), card('b'), ...end]))).toEqual(want);
    expect(seen(play([...reads, tool('a'), card('a'), tool('b'), card('b'), ...end]))).toEqual(want);
    expect(seen(play([...reads, card('a'), card('b'), tool('a'), tool('b'), ...end]))).toEqual(want);
    expect(seen(play([...reads, card('a'), card('b'), tool('b'), tool('a'), ...end]))).toEqual(want);
  });
  it('재생: 같은 이벤트를 또 받아도, 끊겼다 이어 받아도 같다', () => {
    const evs = [...reads, tool('a'), card('a'), answer('a'), done('a')].map((e, i) => ({ ...e, seq: i + 1, at: 0 }) as ChatEvent);
    const v = emptyView();
    for (const e of [...evs.slice(0, 6), ...evs]) applyEvent(v, e);
    const w = emptyView();
    for (const e of evs) applyEvent(w, e);
    expect(v.items).toEqual(w.items);
    expect(new Set(v.items.map((x) => x.key)).size).toBe(v.items.length);
  });
  it('자동 허용 줄도 같다', () => {
    const auto = (id: string): Body => ({ type: 'autoAllowed', toolName: 'Edit', summary: id, requestId: `r-${id}`, toolUseId: id });
    expect(seen(play([...reads, tool('a'), auto('a'), done('a')]))).toEqual(['파일 2개 읽음', '자동 a', '파일 1개 고침']);
    expect(seen(play([...reads, auto('a'), tool('a'), done('a')]))).toEqual(['파일 2개 읽음', '자동 a', '파일 1개 고침']);
  });
  it('도구 ID 가 없는 카드·모르는 ID 는 묶음을 건드리지 않는다', () => {
    expect(seen(play([...reads, card('없음')]))).toEqual(['파일 2개 읽음', '카드 없음 ?']);
  });

  const unknown: Body = { type: 'card', card: { kind: 'unknown', requestId: 'r-u', subtype: 'x', version: null } };
  it.each<[string, Body]>([['exit', { type: 'exit', code: 1, signal: null }], ['ended', { type: 'state', state: 'ended' }]])('채팅이 끝나면(%s) 답 안 한 카드는 모두 닫힌다(모르는 요청도)', (_n, end) => {
    const v = play([tool('a'), card('a'), unknown]);
    expect([pendingCard(v)?.requestId, openUnknown(v)?.requestId]).toEqual(['r-a', 'r-u']);
    play([end], v);
    expect([pendingCard(v), openUnknown(v)]).toEqual([null, null]);
    expect(seen(v)).toEqual(['카드 a cancelled', '끝나지 않음 1', '카드 u cancelled']);
  });
  it('채팅이 끝나면 돌던 워커도 멈춘다. 턴만 끝나면 백그라운드 워커는 계속 돈다', () => {
    const w = (id: string, state: 'running' | 'done'): Body => ({ type: 'worker', worker: { id, worker: 'w', model: null, description: null, background: true, state, startedAt: 0, endedAt: state === 'done' ? 5000 : null } });
    const v = play([w('1', 'running'), w('2', 'done'), { type: 'state', state: 'idle' }]);
    expect(workerState(v.workers['1'], 9000)).toBe('실행 중 · 0:09');
    play([{ type: 'exit', code: 1, signal: null }], v);
    expect([workerState(v.workers['1'], 9000), workerState(v.workers['2'], 9000)]).toEqual(['채팅이 끝나 멈춤', '끝남 · 0:05']);
  });
  it('이미 답한 카드는 그대로. 다시 시작한 채팅의 같은 요청 ID 는 새 카드에 적용된다', () => {
    const v = play([card('a'), answer('a', 'deny'), card('b')]);
    closeCards(v);
    play([card('b'), answer('b')], v);
    expect(seen(v)).toEqual(['카드 a deny', '카드 b cancelled', '카드 b allow']);
  });
  it('모르는 요청: 다음 글을 보낸 뒤에는 지난 일이다', () => {
    expect(openUnknown(play([unknown, { type: 'user', text: '다음' }]))).toBeNull();
    expect(openUnknown(emptyView())).toBeNull();
  });
});

it('모델·노력도 이름: 아는 모양만 줄이고 나머지는 그대로', () => {
  expect(['opus', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-opus-5', 'inherit', 'gpt-x', ''].map(modelName)).toEqual(['Opus', 'Haiku 5.5', 'Haiku 4.5', 'Opus 5', 'inherit', 'gpt-x', '']);
  expect(['low', 'max', '몰라'].map(effortName)).toEqual(['낮음', '최대', '몰라']);
});

describe('Codex(ACP) 도구', () => {
  const tool = (name: string, input: unknown) => runInfo({ id: 't', name, input, result: { isError: false, text: '' }, at: 0, endAt: 0, hold: null });
  it('exec_command 는 입력으로 명령·읽기·찾기를 가른다', () => {
    expect([{ command: 'ls', cwd: '/p' }, { file_path: '/p/a' }, { paths: ['/p/a'] }, { title: 'List /p' }, {}, null].map(execKind)).toEqual(['run', 'read', 'read', 'find', 'other', 'other']);
  });
  it('묶음 문구가 Claude 와 같은 말. 여러 파일은 파일 수만큼, 같은 파일은 한 개', () => {
    expect(toolText([tool('exec_command', { file_path: '/p/a.txt' }), tool('exec_command', { file_path: '/p/b.txt' }), tool('exec_command', { command: "/bin/bash -lc 'npm test'", cwd: '/p' })])).toBe('파일 2개 읽음 · 명령 1개 실행');
    expect(toolText([tool('edit', { paths: ['/p/a.txt', '/p/b.txt'] }), tool('edit', { file_path: '/p/a.txt' })])).toBe('파일 2개 고침');
  });
  it('모르는 종류는 이름 그대로', () => { expect(toolText([tool('fetch', { url: 'x' })])).toContain('fetch'); });
  it('셸 포장은 확실할 때만 벗긴다', () => {
    expect(["/bin/bash -lc 'npm test'", 'bash -c "npm test"', '/bin/zsh -lc ls', "/bin/bash -lc 'echo '\\''a'\\'''", 'bash -c "echo $HOME"', 'npm test', ''].map(bareCommand))
      .toEqual(['npm test', 'npm test', 'ls', "/bin/bash -lc 'echo '\\''a'\\'''", 'bash -c "echo $HOME"', 'npm test', '']);
  });
  it('지난 기록: 파일 수를 모르는 고치기는 지어내지 않는다', () => {
    expect(toolText(pastRuns(["exec_command /bin/bash -lc 'touch a.txt'", 'exec_command a.txt', 'edit']))).toBe('파일 1개 읽음 · 명령 1개 실행 · 파일 고치기 1번');
  });
});

describe('맡긴 일 도구', () => {
  const tool = (name: string, input: unknown, isError: boolean | null = false) => {
    const v = emptyView();
    applyEvent(v, { seq: 1, at: 0, type: 'tool', toolUseId: 't', name, input, parentToolUseId: null });
    if (isError !== null) applyEvent(v, { seq: 2, at: 0, type: 'tool-result', toolUseId: 't', isError, text: '' });
    return runInfo((v.items[0] as Extract<Item, { k: 'tools' }>).tools[0]);
  };
  const codex = (t: string, args: unknown) => ['execute', { server: 'plenum', tool: t, arguments: args }] as const;
  it('Claude 와 Codex 가 같은 말이 된다', () => {
    for (const [name, input] of [['mcp__plenum__start_worker', { worker: 'Codex', title: '자막', task: 'x' }], codex('start_worker', { worker: 'Codex', title: '자막', task: 'x' })] as const) {
      expect(toolText([tool(name, input)])).toBe('일 맡김: 자막');
      expect(toolText([tool(name, input, null)])).toBe('일 맡기는 중: 자막');
      expect(toolParts([tool(name, input, true)])).toEqual([{ text: '일 맡기기 실패: 자막', tone: 'bad' }]);
    }
  });
  it('기다리기는 횟수로, 합치기는 번호를 아는 제목으로. 다른 도구와 섞여도 따로 센다', () => {
    const wait = tool('mcp__plenum__wait_workers', {}), merge = tool(...codex('merge_run', { run: 'r-1' }));
    expect(toolText([run('Bash', 'ls'), wait, wait, tool('mcp__plenum__review_run', { run: 'r-1' }), merge])).toBe('명령 1개 실행 · 맡긴 일을 기다림 2번 · 바뀐 내용을 봄: r-1 · 합치기: r-1');
    expect(withTitle(merge, (id) => (id === 'r-1' ? '자막' : undefined)).target).toBe('자막');
    expect(withTitle(merge, () => undefined).target).toBe('r-1');
  });
  it('다른 서버·모르는 도구·이상한 입력은 전과 같다', () => {
    expect(jobOf('execute', { server: 'mine', tool: 'start_worker' })).toBeNull();
    expect(jobOf('execute', { server: 'plenum', tool: 'constructor' })).toBeNull();
    expect(toolText([tool('mcp__mine__start_worker', { title: 'x' })])).toBe('mcp__mine__start_worker 1번');
    expect(toolText([tool(...codex('start_worker', null))])).toBe('일 맡김');
    expect(toolText([tool('mcp__plenum__start_worker', null)])).toBe('일 맡김');
  });
  it('지난 기록: 서버의 한 줄(toolLabel)에서도 같은 말이 된다', () => {
    const labels = [toolLabel('mcp__plenum__start_worker', { title: '자막 당기기' }), toolLabel(...codex('merge_run', { run: 'r-1' })), toolLabel(...codex('wait_workers', {}))];
    expect(labels).toEqual(['mcp__plenum__start_worker 자막 당기기', 'mcp__plenum__merge_run r-1', 'mcp__plenum__wait_workers']);
    expect(toolText(pastRuns(labels))).toBe('일 맡김: 자막 당기기 · 합치기: r-1 · 맡긴 일을 기다림');
  });
});
