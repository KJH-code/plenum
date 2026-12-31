// 승인 카드 본문: 입력에 문자열 command 가 있는 도구(Bash·PowerShell 등)는 명령 코드 블록 + 설명 줄
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { eul, PermissionCard, permTitle, QuestionCard, resolvedText, sessionScope } from '../web/src/Cards.tsx';
import type { Card, Change } from '../server/chatTypes.ts';

type Perm = Extract<Card, { kind: 'permission' }>;
const render = (toolName: string, input: unknown, extra: Partial<Perm> = {}) => renderToStaticMarkup(createElement(PermissionCard, {
  card: { kind: 'permission', requestId: 'r-1', toolName, input, sessionRules: [], ...extra },
  resolved: null, cwd: 'C:\\Users\\홍길동\\프로젝트', onReply: async () => {},
}));
// 태그 자리를 | 로 바꾼 화면 글
const textOf = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const codeOf = (html: string) => /<code class="cmd">([\s\S]*?)<\/code>/.exec(html)?.[1] ?? null;

it.each(['PowerShell', 'Bash'])('%s {command, description} → 명령 코드 블록 + 설명 줄, JSON 덩어리 없음', (tool) => {
  const html = render(tool, { command: 'Get-ChildItem -Force', description: '숨긴 파일까지 목록' });
  expect(codeOf(html)).toBe('Get-ChildItem -Force');
  expect(html).toContain('이 명령을 실행할까?');
  expect(html).toContain('>숨긴 파일까지 목록<');
  expect(html).toContain(`${tool} · 지금 작업 폴더는 모른다 · 프로젝트 C:\\Users\\홍길동\\프로젝트`);
  expect(html).not.toContain('&quot;command&quot;');
  expect(html).not.toContain('{');
});

it('요청의 description 이 있으면 그것이 설명 줄. 입력 description 이 다르면 그 밖의 입력에 나온다', () => {
  const html = render('PowerShell', { command: 'ls', description: '입력 설명' }, { description: '요청 설명' });
  expect(html).toContain('>요청 설명<');
  expect(textOf(html)).toContain('description: 입력 설명');
  expect(textOf(render('PowerShell', { command: 'ls', description: '같은 설명' }, { description: '같은 설명' })).split('같은 설명').length).toBe(2);
});

it('command 가 문자열이 아니면 명령 카드가 아니다(제목·JSON 그대로)', () => {
  const html = render('PowerShell', { command: ['ls'] });
  expect(html).toContain('PowerShell 도구를 쓸까?');
  expect(codeOf(html)).toContain('&quot;command&quot;');
});

it('빈 command 도 명령 카드(빈 코드 블록), file_path 도구는 그대로 경로', () => {
  expect(codeOf(render('PowerShell', { command: '' }))).toBe('');
  const w = render('Write', { file_path: 'C:\\a\\b.txt', content: 'x' });
  expect(w).toContain('b.txt를 쓸까?');
  expect(codeOf(w)).toBe('C:\\a\\b.txt');
});

it('카드 질문: 도구와 파일 이름, 조사(을·를)', () => {
  expect(permTitle('Edit', { file_path: '/p/a.txt' })).toBe('a.txt를 고칠까?');
  expect(permTitle('NotebookEdit', { notebook_path: '/p/실험.ipynb' })).toBe('실험.ipynb를 고칠까?');
  expect(permTitle('Edit', {})).toBe('파일을 고칠까?');
  expect(permTitle('Read', { file_path: 'C:\\a\\글' })).toBe('글을 읽을까?');
  expect(permTitle('mcp__x__write', { path: '/p/a.txt' })).toBe('mcp__x__write 도구를 쓸까?');
  expect(['a.html', 'a.json', '메모', '글', 'a7', 'a2', ''].map(eul)).toEqual(['a.html을', 'a.json을', '메모를', '글을', 'a7을', 'a2를', '를']);
});

it('모르는 도구는 경로가 있어도 입력을 통째로 보인다(허용하는 것이 가려지지 않게)', () => {
  const html = render('mcp__x__write', { path: '/p/a.txt', content: '덮어쓸 글' });
  expect(codeOf(html)).toContain('덮어쓸 글');
  expect(codeOf(html)).toContain('/p/a.txt');
});

it('입력이 아주 길어도 자르지 않는다: 어느 칸이든 마지막 글자까지 있다', () => {
  const big = `${'a'.repeat(30000)}끝말`;
  for (const html of [render('mcp__x', { t: big }), render('execute', { command: 'ls', more: big }), render('execute', { command: 'ls', commandArgs: [big] }), render('Bash', { command: big }), render('Write', { file_path: '/p/a', content: big })]) {
    expect(html).toContain('끝말');
    expect(html).not.toContain('자 더 있다');
    expect(html.split('a').length).toBeGreaterThan(30000);
  }
  const many = Array.from({ length: 5000 }, (_, i) => `줄${i}`).join('\n');
  const w = render('Write', { file_path: '/p/a', content: many });
  expect(w).toContain('바뀌는 내용 보기 +5000줄');
  expect(textOf(w)).toMatch(/\+ \|?줄4999\|/);
  expect(w.match(/class="add c-chunk"/g)!.length).toBeLessThan(100);
});
it('답한 줄은 짧게 줄이고 펼친 칸에는 전부 있다', () => {
  const card: Perm = { kind: 'permission', requestId: 'r', toolName: 'Bash', input: { command: `${'b'.repeat(400)}끝말` }, sessionRules: [] };
  const html = renderToStaticMarkup(createElement(PermissionCard, { card, resolved: { outcome: 'allow' }, cwd: '/p', onReply: async () => {} }));
  const cut = html.indexOf('</summary>');
  expect([html.slice(0, cut).includes('끝말'), html.slice(cut).includes('끝말')]).toEqual([false, true]);
});

it('명령 글자 말고도 알아야 하는 것을 말한다', () => {
  expect(render('Bash', { command: 'ls', dangerouslyDisableSandbox: true })).toContain('밖에서 실행한다');
  expect(render('Bash', { command: 'ls', run_in_background: true })).toContain('뒤에서 계속 돈다');
  expect(render('Edit', { file_path: 'a', replace_all: true })).toContain('모두 바꾼다');
  expect(render('Bash', { command: 'ls' })).not.toContain('c-line');
});

it('답한 카드: 버튼 없이 한 줄, 펼치면 전체 명령', () => {
  const card: Perm = { kind: 'permission', requestId: 'r-1', toolName: 'Bash', input: { command: 'rm a.txt' }, sessionRules: [] };
  const html = renderToStaticMarkup(createElement(PermissionCard, { card, resolved: { outcome: 'deny', detail: '안 돼' }, cwd: '/p', onReply: async () => {} }));
  expect(html).not.toContain('<button');
  expect(html).toContain('거부함 · &quot;안 돼&quot;를 Claude에게 전달');
  expect(codeOf(html)).toBe('rm a.txt');
  const q: Card = { kind: 'question', requestId: 'q', isModeQuestion: false, questions: [{ question: '무엇?', multiSelect: false, options: [{ label: '가', recommended: false }] }] };
  const done = renderToStaticMarkup(createElement(QuestionCard, { card: q, resolved: { outcome: 'answered', detail: '가' }, onReply: async () => {} }));
  expect(done).not.toContain('<button');
  expect(done).toContain('→ 가');
});

it('세션 허용 규칙이 길면 버튼에 다 넣지 않는다: 위의 명령과 같으면 "이 명령", 다르면 따로 칸에', () => {
  const command = Array.from({ length: 5 }, (_, i) => `echo ${i}`).join('\n');
  const same = render('Bash', { command }, { sessionRules: [{ toolName: 'Bash', ruleContent: command }] });
  expect(same).toContain('이 세션 동안 이 명령 허용');
  expect(same.split('echo 4').length).toBe(2);
  const rule = 'x'.repeat(90);
  const other = render('Bash', { command: 'ls' }, { sessionRules: [{ toolName: 'Bash', ruleContent: rule }] });
  expect(other).toContain('>이 세션 동안 허용</button>');
  expect(textOf(other)).toContain(`이 세션 동안 허용되는 것|명령  ${rule}|`);
});

// ── 보이는 것 = 허용되는 것 ──
it('명령은 실제로 도는 폴더를 보인다. 프로젝트 밖이면 경고하고, 파일 도구는 프로젝트만 말한다', () => {
  const cmd = (x: Partial<Perm>) => textOf(render('Bash', { command: 'rm -rf ./*' }, x));
  expect(cmd({ cwd: 'C:\\Users\\홍길동\\프로젝트\\sub' })).toContain('Bash · 작업 폴더 C:\\Users\\홍길동\\프로젝트\\sub|');
  expect(cmd({ cwd: 'C:\\Users\\홍길동\\프로젝트\\sub' })).not.toContain('프로젝트 폴더 밖');
  expect(cmd({ cwd: 'D:\\백업', outside: true })).toMatch(/프로젝트 폴더 밖에서 실행한다.*Bash · 작업 폴더 D:\\백업\|/);
  expect(cmd({})).toContain('지금 작업 폴더는 모른다');
  expect(textOf(render('Edit', { file_path: '/p/a', old_string: 'a', new_string: 'b' }))).toContain('Edit · 프로젝트 C:\\Users\\홍길동\\프로젝트');
});
it('줄바꿈 문자만 바뀌는 수정은 똑같아 보이므로 말한다. 빈 셀 종류도 빠뜨리지 않는다', () => {
  const e = (a: string, b: string) => textOf(render('Edit', { file_path: '/p/a.sh', old_string: a, new_string: b }));
  expect(e('a\nb\n', 'a\r\nb\r\n')).toContain('줄바꿈 문자(CRLF·LF)도 바뀐다');
  expect(e('a\r\nb', 'a\nc')).toContain('줄바꿈 문자(CRLF·LF)도 바뀐다');
  expect(e('a\r\nb\n', 'a\nb\r\n')).toContain('줄바꿈 문자(CRLF·LF)도 바뀐다');   // 섞인 파일에서 줄마다
  for (const [a, b] of [['a\nb', 'a\nc'], ['a\r\nb', 'a\r\nc'], ['a', 'b\r\nc'], ['a\r\nb', 'a']]) expect(e(a, b)).not.toContain('줄바꿈 문자');
  expect(textOf(render('NotebookEdit', { notebook_path: '/p/a.ipynb', cell_id: 'c', cell_type: '', edit_mode: 'replace', new_source: 'x' }))).toContain('cell_type: ""');
});
it('카드에 안 나온 입력 칸은 그 밖의 입력에 모두 나온다', () => {
  const t = textOf(render('Bash', { command: 'ls', timeout: 600000, 새칸: { a: [1] }, dangerouslyDisableSandbox: false, run_in_background: 'true' }));
  expect(t).toContain('이 명령을 실행할까?');
  for (const x of ['그 밖의 입력', 'timeout: 600000', '새칸: {', 'run_in_background: true']) expect(t).toContain(x);
  expect(t).not.toContain('dangerouslyDisableSandbox');   // 꺼져 있으면(false) 기본값이라 말하지 않는다
  expect(textOf(render('Edit', { file_path: '/p/a', old_string: 'a', new_string: 'b', replace_all: false }))).not.toMatch(/그 밖의 입력|모두 바꾼다/); // 진짜 claude 는 늘 false 를 보낸다
  expect(textOf(render('Read', { file_path: '/p/a', offset: 0, pages: '' }))).toMatch(/offset: 0.*pages: ""/);
  expect(textOf(render('Edit', { file_path: '/p/a', old_string: { x: 1 }, new_string: 'b' }))).toMatch(/old_string: \{\s+"x": 1/);
  expect(textOf(render('Bash', { command: 'ls', description: '목록' }))).not.toContain('그 밖의 입력');
});

it('command 칸이 있는 MCP·모르는 도구는 명령 카드가 아니다: 제목은 도구, 입력 전체, 작업 폴더 없음', () => {
  for (const tool of ['mcp__ssh__exec', 'shell', 'constructor']) {
    const t = textOf(render(tool, { host: 'db.example.com', user: 'root', command: 'systemctl stop x' }));
    expect(t).toContain(`${tool} 도구를 쓸까?`);
    expect(t).not.toContain('이 명령을');
    expect(t).not.toContain('작업 폴더');
    for (const x of ['"host": "db.example.com"', '"user": "root"', '"command": "systemctl stop x"']) expect(t).toContain(x);
  }
});

it.each([null, undefined, [], 'x', 0, {}])('입력이 %j 여도 죽지 않는다', (input) => {
  for (const tool of ['Bash', 'Edit', 'NotebookEdit', 'mcp__x', '']) expect(render(tool, input)).toContain('까?');
});

it('NotebookEdit: 바꾸기·넣기·지우기·모르는 방식을 다르게 말하고 셀과 넣을 내용을 보인다', () => {
  const nb = (edit_mode: unknown, more = {}) => textOf(render('NotebookEdit', { notebook_path: '/p/분석.ipynb', cell_id: 'c3', cell_type: 'code', new_source: 'import os', ...(edit_mode === undefined ? {} : { edit_mode }), ...more }, { description: '분석.ipynb' }));
  const rep = nb('replace');
  for (const x of ['분석.ipynb의 셀을 바꿀까?', '셀 ID c3 · 종류 code', '원래 내용은 요청에 없다', '넣을 내용|import os']) expect(rep).toContain(x);
  const ins = nb('insert');
  expect(ins).toContain('분석.ipynb에 셀을 새로 넣을까?');
  expect(ins).toContain('import os');
  expect(ins).not.toContain('원래 내용');
  const del = nb('delete', { new_source: '' });
  expect(del).toContain('분석.ipynb에서 셀을 지울까?');
  expect(del).toContain('셀 ID c3');
  expect(del).not.toContain('넣을 내용');
  expect(nb('delete')).toContain('new_source: import os');
  expect(nb('뒤집기')).toContain('edit_mode: 뒤집기');
  expect(nb(3)).toContain('edit_mode: 3');
  expect(nb(undefined)).toContain('edit_mode가 요청에 없다');
  expect(nb('replace', { new_source: '' })).toContain('넣을 내용이 비어 있다');
});

it('MultiEdit: 몇 번째 수정이 모두 바꾸는지, 모르는 칸이 있는 수정은 통째로', () => {
  const e = (edits: unknown) => textOf(render('MultiEdit', { file_path: '/p/a.txt', edits }));
  const t = e([{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd', replace_all: true }]);
  expect(t).toContain('2번째 수정: 파일에서 같은 글자를 모두 바꾼다');
  expect(t).not.toContain('1번째 수정: ');
  expect(t).toMatch(/1번째 수정\|- \|?a\|\+ \|?b\|2번째 수정 · 모두 바꿈\|- \|?c\|\+ \|?d/);
  expect(e([{ old_string: 'a', new_string: 'b', 몰래: 1 }])).toContain('"몰래": 1');
  expect(e([])).toContain('edits: []');
  expect(e('x')).toContain('edits: x');
});

it('설명이 파일 이름·경로·명령과 같으면 안 보인다', () => {
  for (const description of ['README.md', '/p/README.md']) {
    const html = render('Write', { file_path: '/p/README.md', content: 'x' }, { description });
    expect(html).not.toContain(`>${description}</span>`);
  }
  expect(textOf(render('Bash', { command: 'npm test' }, { description: 'npm test' })).split('npm test').length).toBe(2);
  expect(textOf(render('Write', { file_path: '/p/README.md', content: 'x' }, { description: '소개 글' }))).toContain('소개 글');
});

it('바뀌는 줄 20줄까지는 펼치고, 21줄부터 접고 줄 수를 말한다', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `줄${i}`).join('\n');
  const w = (content: string) => render('Write', { file_path: '/p/a', content });
  expect(w(lines(20))).toMatch(/<details class="c-diff" open=""/);
  expect(w(`${lines(20)}\n`)).toMatch(/<details class="c-diff" open=""/);
  expect(w(lines(21))).toMatch(/<details class="c-diff"><summary>바뀌는 내용 보기 \+21줄<\/summary>/);
  const other = (n: number) => lines(n).replaceAll('줄', '다른 줄');
  expect(textOf(render('Edit', { file_path: '/p/a', old_string: lines(11), new_string: other(10) }))).toContain('+10줄 −11줄');
  expect(render('Edit', { file_path: '/p/a', old_string: lines(10), new_string: other(10) })).toContain('open=""');
  // 안 바뀐 줄은 지움·더함으로 세지 않지만 보이는 줄에는 든다
  expect(textOf(render('Edit', { file_path: '/p/a', old_string: `${lines(25)}\n끝`, new_string: `${lines(25)}\n마지막` }))).toContain('바뀌는 내용 보기 +1줄 −1줄');
  const small = render('Edit', { file_path: '/p/a', old_string: '앞\n가운데\n뒤', new_string: '앞\n바뀜\n뒤' });
  expect([...small.matchAll(/<div class="(same|del|add)">(.*?)<\/div>/g)].map((m) => `${m[1]}:${m[2]}`)).toEqual(['same:  앞', 'del:- 가운데', 'add:+ 바뀜', 'same:  뒤']);
  expect(textOf(render('Edit', { file_path: '/p/a', old_string: '앞\n뒤', new_string: '앞\n뒤\n' }))).toContain('마지막 줄 끝의 줄바꿈도 바뀐다');
  expect(w('')).toContain('내용이 비어 있다');
});

const perm = (toolName: string, command: string, sessionRules: Perm['sessionRules'], remembers = false): Perm => ({ kind: 'permission', requestId: 'r', toolName, input: { command }, sessionRules, remembers });
it('세션 허용: 명령과 완전히 같을 때만 "이 명령", 아니면 무엇이 허용되는지 목록으로', () => {
  expect(sessionScope(perm('Bash', 'npm test', [{ toolName: 'Bash', ruleContent: 'npm test' }]))).toEqual({ button: '이 세션 동안 이 명령 허용', list: [], star: false });
  expect(sessionScope(perm('Bash', 'npm test', [], true))).toEqual({ button: '이 세션 동안 같은 명령 허용', list: [], star: false });
  const wide = (r: Perm['sessionRules'], c = 'x', rem = false) => { const s = sessionScope(perm('Bash', c, r, rem)); expect(s.button).toBe('이 세션 동안 허용'); return s; };
  expect(wide([{ toolName: 'Write', ruleContent: '//srv/**' }])).toMatchObject({ list: ['쓰기  //srv/**'], star: true });
  expect(wide([{ toolName: 'Edit', ruleContent: '//a' }, { toolName: 'Read', ruleContent: '//b' }, { toolName: 'PowerShell', ruleContent: 'ls' }, { toolName: 'WebFetch', ruleContent: 'domain:a' }])).toMatchObject({ list: ['쓰기  //a', '읽기  //b', '명령  ls', 'WebFetch  domain:a'], star: false });
  expect(wide([{ toolName: 'Bash' }, { toolName: 'WebFetch' }]).list).toEqual(['명령  Bash 전부', 'WebFetch 전부']);
  expect(wide([{ toolName: 'Bash', ruleContent: 'rm *' }], 'rm *').star).toBe(true);           // 같은 글이어도 * 가 있으면
  wide([{ toolName: 'PowerShell', ruleContent: 'ls' }], 'ls');                                   // 도구가 다르면
  wide([{ toolName: 'Bash', ruleContent: 'ls' }, { toolName: 'Bash', ruleContent: 'pwd' }], 'ls');
  expect(wide([{ toolName: 'Read', ruleContent: '//etc/**' }], 'cat /etc/hosts', true).list).toEqual(['읽기  //etc/**', '명령  위와 같은 명령(Plenum이 대신 허용)']);
  const html = textOf(renderToStaticMarkup(createElement(PermissionCard, { card: perm('Bash', 'cp a /srv', [{ toolName: 'Write', ruleContent: '//srv/**' }]), resolved: null, cwd: '/p', onReply: async () => {} })));
  expect(html).toContain('이 세션 동안 허용되는 것|쓰기  //srv/**|*| 자리에는 무엇이든 들어간다');
});
it('답한 뒤 한 줄: 추가된 규칙과 기억을 둘 다 말한다', () => {
  const r = { outcome: 'allow-session' } as const;
  for (const rem of [true, false]) expect(resolvedText(r, perm('Bash', 'touch 가.txt', [{ toolName: 'Bash', ruleContent: 'touch 가.txt' }], rem))).toBe('허용 · 이 세션 동안 같은 명령은 다시 묻지 않음');
  expect(resolvedText(r, perm('Bash', 'cat /etc/hosts', [{ toolName: 'Read', ruleContent: '//etc/**' }], true))).toBe('허용 · 이 세션 동안 같은 명령은 Plenum이 대신 허용 · 이 세션 동안 다시 묻지 않음: 읽기  //etc/**');
  expect(resolvedText(r, perm('Bash', 'x', [{ toolName: 'Write', ruleContent: '//srv/**' }]))).toBe('허용 · 이 세션 동안 다시 묻지 않음: 쓰기  //srv/**');
});

it('숨은 문자: 제목·명령·설명·diff·규칙·그 밖의 입력·답한 줄 모두 표시로 바꾸고 경고한다', () => {
  const R = '\u202E';
  const views: [string, string][] = [
    ['제목·경로', render('Read', { file_path: `/p/a${R}b` })],
    ['명령', render('Bash', { command: `a${R}b` })],
    ['설명', render('Bash', { command: 'ls' }, { description: `a${R}b` })],
    ['diff', render('Write', { file_path: '/p/a', content: `a${R}b` })],
    ['규칙', render('Bash', { command: 'ls' }, { sessionRules: [{ toolName: 'Bash', ruleContent: `a${R}b` }] })],
    ['그 밖', render('Bash', { command: 'ls', [`x${R}`]: `a${R}b` })],
    ['모르는 도구', render(`t${R}`, { x: `a${R}b` })],
    ['셀', render('NotebookEdit', { notebook_path: '/p/a', cell_id: `a${R}b`, new_source: `a${R}b`, edit_mode: 'insert' })],
    ['답한 줄', renderToStaticMarkup(createElement(PermissionCard, { card: perm('Bash', `a${R}b`, [{ toolName: 'Bash', ruleContent: `a${R}b` }]), resolved: { outcome: 'allow-session' }, cwd: '/p', onReply: async () => {} }))],
  ];
  for (const [name, html] of views) {
    expect(html, name).not.toContain(R);
    expect(textOf(html), name).toContain('a|[U+202E]|b');
    expect(html, name).toContain('눈에 안 보이거나 글 방향을 바꾸는 문자가 있다');
  }
  expect(render('Bash', { command: 'echo 안녕 👩‍💻\r\nls\t-a' })).not.toContain('눈에 안 보이거나');
});

it('추천 선택지는 표시가 있고 라벨은 그대로', () => {
  const card: Card = { kind: 'question', requestId: 'q', isModeQuestion: false, questions: [{ question: '무엇?', multiSelect: false, options: [{ label: '가 (추천)', recommended: true }, { label: '나', recommended: false }] }] };
  const html = renderToStaticMarkup(createElement(QuestionCard, { card, resolved: null, onReply: async () => {} }));
  expect(html.match(/data-rec/g)).toHaveLength(1);
  expect(html).toMatch(/data-rec=""[^>]*><span class="c-pick-label">가 \(추천\)</);
});

// ── Codex(ACP) 카드 ──
it('Codex 명령: 작업 폴더가 카드와 같으면 한 번만, 다르면 그 밖의 입력에. commandArgs 는 접어서 보인다', () => {
  const same = textOf(render('execute', { command: 'npm test', cwd: '/p' }, { cwd: '/p' }));
  expect(same).toContain('명령 · 작업 폴더 /p');
  expect(same).not.toContain('그 밖의 입력');
  expect(textOf(render('execute', { command: 'npm test', cwd: '/q' }, { cwd: '/p' }))).toContain('cwd: /q');
  const args = textOf(render('execute', { command: 'git x', commandArgs: ['git', 'x'], extra: 1 }));
  expect(args).toContain('그 밖의 입력: commandArgs');
  expect(args).toContain('extra: 1');
});
const ch = (op: Change['op'], path: string, o: Partial<Change> = {}): Change => ({ op, path, old: '', new: '', ...o });
const files = (changes: Change[], input: unknown = {}, extra: Partial<Perm> = {}) => textOf(render('edit', input, { changes, ...extra }));
it('Codex 파일 카드: 지움·새로·옮김·고침·모름마다 제목·머리 줄·경고가 다르다', () => {
  const del = files([ch('delete', '/p/a.txt', { old: '하나\n둘\n' })], { file_path: '/p/a.txt' });
  for (const x of ['a.txt를 지울까?', '지움  /p/a.txt', '하나', '둘']) expect(del).toContain(x);
  expect(del).not.toMatch(/고칠까|그 밖의 입력|\{/);
  expect(files([ch('delete', '/p/a.txt')])).toMatch(/a.txt를 지울까\?.*빈 파일이다/);
  expect(files([ch('add', '/p/a.txt', { new: '글' })])).toMatch(/a.txt를 새로 만들까\?.*새로 만듦  \/p\/a.txt.*글/);
  expect(files([ch('add', '/p/a.txt')])).toContain('내용이 비어 있다');
  expect(files([ch('add', '/p/a.txt', { new: '글', replaces: 'yes' })])).toMatch(/a.txt를 덮어쓸까\?.*덮어씀  \/p\/a.txt.*a.txt에 지금 있는 내용이 없어진다/);
  const mv = files([ch('move', '/p/b.txt', { from: '/p/a.txt' })], { paths: ['/p/a.txt', '/p/b.txt'] });
  for (const x of ['a.txt를 b.txt로 옮길까?', '옮김  /p/a.txt → /p/b.txt', '내용은 그대로다']) expect(mv).toContain(x);
  expect(mv).not.toMatch(/비어 있다|그 밖의 입력/);
  const huh = files([ch('unknown', '/p/a.txt')]);
  expect(huh).toMatch(/a.txt를 바꿀까\?.*지우는 것일 수도 있다/);
  expect(huh).not.toContain('바뀌는 내용');
});
it('Codex 여러 파일: 파일마다 하는 일과 바뀌는 내용. 섞이면 "바꿀까?"', () => {
  const t = files([ch('update', '/p/a.txt', { old: '하나\r\n', new: '두울\n' }), ch('add', '/p/b.txt', { new: '둘째 내용' }), ch('delete', '/p/c.txt')], { paths: ['/p/a.txt', '/p/b.txt', '/p/c.txt'] });
  for (const x of ['파일 3개를 바꿀까?', '고침  /p/a.txt', '새로 만듦  /p/b.txt', '지움  /p/c.txt', '하나', '두울', '둘째 내용', '빈 파일이다', 'a.txt: 줄바꿈 문자(CRLF·LF)도 바뀐다']) expect(t).toContain(x);
  expect(files([ch('delete', '/a'), ch('delete', '/b')])).toContain('파일 2개를 지울까?');
});
it('Codex 파일 카드의 입력: 머리 줄에 없는 경로·otherChanges·cwd 는 그 밖의 입력에', () => {
  const t = files([ch('update', '/p/a.txt', { old: 'a', new: 'b' })], { file_path: '/p/딴것.txt', otherChanges: [{ path: '/p/b.txt', old: '', new: '숨은 내용' }], cwd: '/p' }, { cwd: '/p' });
  for (const x of ['그 밖의 입력', 'file_path: /p/딴것.txt', 'otherChanges', '숨은 내용', 'cwd: /p']) expect(t).toContain(x);
  expect(files([ch('update', '/p/a.txt')], '이상한 입력')).toContain('입력: 이상한 입력');
  for (const input of [null, undefined]) expect(files([ch('update', '/p/a.txt')], input)).not.toContain('그 밖의 입력');
});
it('changes 는 도구 이름과 상관없이 그린다. 명령 카드면 제목은 명령', () => {
  const changes = [ch('delete', '/p/a.txt', { old: '옛글' })];
  for (const tool of ['edit', 'other', 'delete', 'apply_patch', 'Edit']) expect(textOf(render(tool, { x: 1 }, { changes }))).toMatch(/a.txt를 지울까\?.*지움  \/p\/a.txt.*x: 1.*옛글/);
  expect(textOf(render('execute', { command: 'rm a.txt' }, { changes }))).toMatch(/이 명령을 실행할까\?.*rm a.txt.*지움  \/p\/a.txt.*옛글/);
});
it('변경을 받지 못한 Codex 고치기: 고친다고 하지 않는다', () => {
  expect(textOf(render('edit', { file_path: '/p/a.txt' }))).toMatch(/a.txt를 바꿀까\?.*무엇이 바뀌는지 받지 못했다/);
  expect(textOf(render('edit', { paths: ['/p/a', '/p/b'] }, { changes: [] }))).toContain('파일 2개를 바꿀까?');
  expect(textOf(render('edit', {}))).toContain('파일을 바꿀까?');
});
it('답한 파일 카드의 한 줄도 하는 일을 말한다. 세션 허용의 뜻은 묻는 카드에 보인다', () => {
  const changes = [ch('delete', '/p/a.txt')];
  const card: Perm = { kind: 'permission', requestId: 'r', toolName: 'edit', input: {}, sessionRules: [], sessionAllow: true, changes, description: '이 세션 동안 허용의 뜻: 이 파일들은 다시 묻지 않는다' };
  const draw = (resolved: any) => textOf(renderToStaticMarkup(createElement(PermissionCard, { card, resolved, cwd: '/p', onReply: async () => {}, ai: 'Codex' })));
  expect(draw({ outcome: 'allow' })).toContain('지움 a.txt');
  expect(draw(null)).toMatch(/이 파일들은 다시 묻지 않는다.*이 세션 동안 허용\|/);
});
it('허용할 수 없는 요청: 허용 단추가 없고 이유를 한 번만 말한다', () => {
  const why = '한 번만 허용하는 선택지가 없어 Plenum 에서는 허용할 수 없다';
  const html = render('execute', { command: 'ls' }, { canAllow: false, sessionAllow: false, description: `다른 설명\n${why}` });
  const t = textOf(html);
  expect(t.split(why)).toHaveLength(2);
  for (const x of ['다른 설명', '거부만 할 수 있다', '거부…']) expect(t).toContain(x);
  expect(t).not.toMatch(/\|허용\||이 세션 동안/);
  expect(textOf(render('execute', { command: 'ls' }))).toContain('|허용|');
  // 세션 허용은 된다: 그 단추는 남고 거부만 된다고 하지 않는다
  const s = textOf(render('execute', { command: 'ls' }, { canAllow: false, sessionAllow: true, description: '한 번만 허용하는 선택지는 없다. 허용하면 이 세션 동안 이어진다' }));
  expect(s).toMatch(/허용하면 이 세션 동안 이어진다.*\|이 세션 동안 같은 명령 허용\|/);
  expect(s).not.toMatch(/\|허용\||거부만/);
});
it('질문: 예·아니오면 직접 쓰는 칸이 없고, 필수가 아니면 비워도 보낼 수 있다', () => {
  const opts = [{ label: '예', recommended: false }, { label: '아니오', recommended: false }];
  const draw = (...questions: any[]) => renderToStaticMarkup(createElement(QuestionCard, { card: { kind: 'question', requestId: 'q', isModeQuestion: false, questions: questions.map((q, i) => ({ question: `질문${i}`, multiSelect: false, options: opts, ...q })) }, resolved: null, onReply: async () => {}, canDecline: true }));
  const send = (html: string) => /<button[^>]*>보내기<\/button>/.exec(html)?.[0] ?? null;
  const yn = draw({ allowFreeText: false });
  expect([yn.includes('<input'), yn.includes('안 골라도 된다'), send(yn)]).toEqual([false, false, null]);
  expect(draw({ allowFreeText: false, required: false })).toMatch(/안 골라도 된다.*안 고르고 보내기/);
  expect(draw({})).toContain('<input');
  expect(send(draw({ options: [] }))).toContain('disabled');
  const blank = draw({ options: [], required: false });
  expect(blank).toContain('비워도 된다');
  expect(send(blank)).not.toContain('disabled');
  expect(send(draw({}, { required: false }))).toContain('disabled');
  expect(send(draw({ required: false }, { required: false }))).not.toContain('disabled');
  const done = renderToStaticMarkup(createElement(QuestionCard, { card: { kind: 'question', requestId: 'q', isModeQuestion: false, questions: [] }, resolved: { outcome: 'answered', detail: '' }, onReply: async () => {} }));
  expect(done).toContain('비워 두고 보냄');
});
it('Codex 이유(여러 줄)·거부 알림. 이유가 글자가 아니면 그 밖의 입력에', () => {
  expect(textOf(render('execute', { command: 'ls', reason: '첫 줄\n둘째 줄' }))).toContain('이유: 첫 줄\n둘째 줄');
  expect(textOf(render('execute', { command: 'ls', reason: { a: 1 } }))).toContain('reason');
  const card: Perm = { kind: 'permission', requestId: 'r', toolName: 'execute', input: { command: 'ls' }, sessionRules: [] };
  const html = renderToStaticMarkup(createElement(PermissionCard, { card, resolved: null, cwd: '/p', onReply: async () => {}, ai: 'Codex', denyNote: '거부하면 이번 작업도 멈춘다' }));
  expect(html).toContain('거부하면 이번 작업도 멈춘다');
  const scope = { ...card, sessionAllow: true };
  expect([sessionScope(scope, 'Codex').button, sessionScope({ ...scope, remembers: true }, 'Codex').button, sessionScope(scope).button]).toEqual(['이 세션 동안 허용', '이 세션 동안 같은 명령 허용', '이 세션 동안 같은 명령 허용']);
  expect(render('Bash', { command: 'ls' })).not.toContain('이번 작업도 멈춘다');
  expect(resolvedText({ outcome: 'deny', detail: '싫다' } as any, card, 'Codex')).toBe('거부함 · "싫다"를 다음 글과 함께 Codex에게 전달');
  expect(resolvedText({ outcome: 'deny', detail: '싫다' } as any, card)).toBe('거부함 · "싫다"를 Claude에게 전달');
});
