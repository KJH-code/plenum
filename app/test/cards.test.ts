// 승인 카드 본문: 입력에 문자열 command 가 있는 도구(Bash·PowerShell 등)는 명령 코드 블록 + 설명 줄
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { eul, PermissionCard, permTitle, QuestionCard } from '../web/src/Cards.tsx';
import type { Card } from '../server/chatTypes.ts';

type Perm = Extract<Card, { kind: 'permission' }>;
const render = (toolName: string, input: unknown, extra: Partial<Perm> = {}) => renderToStaticMarkup(createElement(PermissionCard, {
  card: { kind: 'permission', requestId: 'r-1', toolName, input, sessionRules: [], ...extra },
  resolved: null, cwd: 'C:\\Users\\홍길동\\프로젝트', onReply: async () => {},
}));
const codeOf = (html: string) => /<code class="cmd">([\s\S]*?)<\/code>/.exec(html)?.[1] ?? null;

it.each(['PowerShell', 'Bash'])('%s {command, description} → 명령 코드 블록 + 설명 줄, JSON 덩어리 없음', (tool) => {
  const html = render(tool, { command: 'Get-ChildItem -Force', description: '숨긴 파일까지 목록' });
  expect(codeOf(html)).toBe('Get-ChildItem -Force');
  expect(html).toContain('이 명령을 실행할까?');
  expect(html).toContain('>숨긴 파일까지 목록<');
  expect(html).toContain(`${tool} · 작업 폴더 C:\\Users\\홍길동\\프로젝트`);
  expect(html).not.toContain('&quot;command&quot;');
  expect(html).not.toContain('{');
});

it('요청의 description 이 있으면 그것이 먼저, 입력 description 은 겹쳐 쓰지 않는다', () => {
  const html = render('PowerShell', { command: 'ls', description: '입력 설명' }, { description: '요청 설명' });
  expect(html).toContain('>요청 설명<');
  expect(html).not.toContain('입력 설명');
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

it('입력이 아주 길면 잘렸다는 것과 남은 글자 수를 보인다. 긴 칸은 스크롤 안내', () => {
  const html = render('mcp__x', { t: 'a'.repeat(30000) });
  expect(html).toMatch(/… \d+자 더 있다/);
  expect(render('Bash', { command: Array.from({ length: 40 }, (_, i) => `echo ${i}`).join('\n') })).toContain('모두 40줄이다');
  expect(render('Bash', { command: 'ls' })).not.toContain('내려 볼 수 있다');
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
  expect(other).toContain(`<code class="cmd">${rule}</code>`);
});
