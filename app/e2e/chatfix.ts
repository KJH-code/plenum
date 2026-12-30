// 채팅 e2e·스크린샷 준비: 진짜 녹화 경로, 합성 대본(한도 rejected·모르는 요청·kit 워커), 지난 세션 기록 복사.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { APP } from '../test/helpers.ts';
import { writeScript } from '../test/fakeclaudeStream.ts';

export const REC = (name: string) => path.join(APP, 'test', 'fixtures', 'providers', 'claude', '2.1.323', name);
const HISTORY = path.join(APP, 'test', 'fixtures', 'history', 'projects');

const HELLO = [{ dir: 'in', msg: { type: 'control_request', request_id: 'init-1', request: { subtype: 'initialize' } } }, { dir: 'in', msg: { type: 'user' } }] as const;
const INIT = (sid: string) => ({ type: 'system', subtype: 'init', session_id: sid, claude_code_version: '2.1.323', model: 'claude-haiku-5-5', permissionMode: 'default' });
const RESULT = (text: string) => ({ type: 'result', subtype: 'success', is_error: false, result: text, permission_denials: [] });
const TEXT = (id: string, text: string) => ({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null });

// 5시간 한도 rejected (리셋은 resetsAt 초). null 이면 resetsAt 칸을 아예 뺀다(리셋 시각 모름)
export function limitScript(file: string, resetsAt: number | null) {
  const at = (n: number | null) => (n === null ? {} : { resetsAt: n });
  writeScript(file, [...HELLO, { dir: 'out', msg: INIT('aaaaaaaa-1111-4222-8333-444444444444') },
    { dir: 'out', msg: { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', ...at(resetsAt), rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 1, ...at(resetsAt), status: 'rejected' }, seven_day: { utilization: 0.41, ...at(resetsAt === null ? null : resetsAt + 86400 * 3), status: 'allowed' } } } } },
    { dir: 'out', msg: TEXT('msg_limit', '사용 한도에 걸렸다.') },
    { dir: 'out', msg: RESULT('사용 한도에 걸렸다.') }, { dir: 'exit', code: 0 }]);
}

// 글 한 번 답하고 끝(sid 세션). 이어 보내기·다시 시작 흐름용
export function replyScript(file: string, sid: string, reply: string) {
  writeScript(file, [...HELLO, { dir: 'out', msg: INIT(sid) },
    { dir: 'out', msg: TEXT(`msg_${reply.length}`, reply) }, { dir: 'out', msg: RESULT(reply) }, { dir: 'exit', code: 0 }]);
}

// 답이 n 줄인 긴 대화. 틀이 제자리에 있는지 보는 흐름용
export function longScript(file: string, sid: string, n: number) {
  replyScript(file, sid, Array.from({ length: n }, (_, i) => `줄 ${i + 1}`).join('\n\n'));
}

// 두 턴(sid 세션): 첫 글에 답한 뒤 다음 user 를 기다렸다 다시 답한다. 살아 있는 채팅에 이어하기(전달) 흐름용
export function twoTurnScript(file: string, sid: string) {
  writeScript(file, [...HELLO, { dir: 'out', msg: INIT(sid) },
    { dir: 'out', msg: TEXT('msg_turn1', '첫 턴 답') }, { dir: 'out', msg: RESULT('첫 턴 답') },
    { dir: 'in', msg: { type: 'user' } },
    { dir: 'out', msg: TEXT('msg_turn2', '둘째 턴 답') }, { dir: 'out', msg: RESULT('둘째 턴 답') }, { dir: 'exit', code: 0 }]);
}

// 승인 카드 하나를 내고 답을 기다린다(sid 세션). 카드 대기 채팅을 목록에서 이어하기(409 awaiting-card) 흐름용
export function cardScript(file: string, sid: string) {
  writeScript(file, [...HELLO, { dir: 'out', msg: INIT(sid) },
    { dir: 'out', msg: { type: 'control_request', request_id: 'card-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'touch 카드.txt', description: '카드 대기' }, permission_suggestions: [] } } },
    { dir: 'in', msg: { type: 'control_response', response: { request_id: 'card-1' } } },
    { dir: 'out', msg: TEXT('msg_card', '카드 답을 받았다') }, { dir: 'out', msg: RESULT('카드 답을 받았다') }, { dir: 'exit', code: 0 }]);
}

// PowerShell 승인 카드 하나(거부 Enter 흐름용). request_id deny-enter-1
export const DENY_ENTER_ID = 'deny-enter-1';
export function denyEnterScript(file: string, sid: string) {
  writeScript(file, [...HELLO, { dir: 'out', msg: INIT(sid) },
    { dir: 'out', msg: { type: 'control_request', request_id: DENY_ENTER_ID, request: { subtype: 'can_use_tool', tool_name: 'PowerShell', input: { command: 'Remove-Item 메모.txt', description: '메모 지우기' }, permission_suggestions: [] } } },
    { dir: 'in', msg: { type: 'control_response', response: { request_id: DENY_ENTER_ID } } },
    { dir: 'out', msg: TEXT('msg_deny_enter', '거부를 받았다') }, { dir: 'out', msg: RESULT('거부를 받았다') }, { dir: 'exit', code: 0 }]);
}

// kit 워커 하나(subagent_type jh-kit:w-implement-lite)를 전경으로 돌린다. 줄 모양은 녹화 04 와 같고 이름만 kit 워커.
// 워커가 runMs 동안 실행 중(작동 중 2초 폴링이 잡게) → 끝 → 턴 끝
export const KIT_WORKER = 'jh-kit:w-implement-lite';
export function kitWorkerScript(file: string, sid: string, runMs: number) {
  const tid = 'toolu_e2eKitWorker0000000001';
  const task = { task_id: 'ae2e00000000000001', tool_use_id: tid, session_id: sid };
  writeScript(file, [...HELLO, { dir: 'out', msg: INIT(sid) },
    { dir: 'out', msg: { type: 'assistant', message: { id: 'msg_kitw_1', role: 'assistant', content: [{ type: 'tool_use', id: tid, name: 'Agent', input: { description: '가벼운 구현', prompt: 'a.txt 만들기', subagent_type: KIT_WORKER } }] }, parent_tool_use_id: null } },
    { dir: 'out', msg: { type: 'system', subtype: 'task_started', ...task, description: '가벼운 구현', subagent_type: KIT_WORKER, is_backgrounded: false, task_type: 'local_agent' } },
    { dir: 'out', delayMs: runMs, msg: { type: 'system', subtype: 'task_updated', task_id: task.task_id, patch: { status: 'completed' }, session_id: sid } },
    { dir: 'out', msg: { type: 'system', subtype: 'task_notification', ...task, status: 'completed', summary: '만들었다' } },
    { dir: 'out', msg: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: [{ type: 'text', text: '만들었다' }] }] }, parent_tool_use_id: null } },
    { dir: 'out', msg: TEXT('msg_kitw_2', '워커가 끝났다') }, { dir: 'out', msg: RESULT('워커가 끝났다') }, { dir: 'exit', code: 0 }]);
}

// 채팅이 처리 못 하는 control_request
export function unknownScript(file: string) {
  writeScript(file, [...HELLO, { dir: 'out', msg: INIT('bbbbbbbb-1111-4222-8333-444444444444') },
    { dir: 'out', msg: TEXT('msg_unknown', '확인할 게 있다.') },
    { dir: 'out', msg: { type: 'control_request', request_id: 'el-1', request: { subtype: 'elicit_something', foo: 1 } } },
    { dir: 'in', msg: { type: 'control_response', response: { request_id: 'el-1' } } },
    { dir: 'out', msg: RESULT('확인할 게 있다.') }, { dir: 'exit', code: 0 }]);
}

// 진짜 기록(fixtures/history) 한 세션을 claudeHome 으로 복사하고 줄의 cwd 를 이 프로젝트로 바꾼다.
// asSid: 다른 세션 ID 로 복사(녹화 채팅과 같은 ID 라 "실행 중"으로 잡히지 않게)
export function copyHistory(claudeHome: string, projectPath: string, folder: string, sid: string, asSid = sid) {
  const src = path.join(HISTORY, folder, `${sid}.jsonl`);
  const out = fs.readFileSync(src, 'utf8').split('\n').filter(Boolean).map((l) => {
    const j = JSON.parse(l);
    if (typeof j.cwd === 'string') j.cwd = projectPath;
    if (j.sessionId === sid) j.sessionId = asSid;
    return JSON.stringify(j);
  });
  const dest = path.join(claudeHome, 'projects', 'e2e-project', `${asSid}.jsonl`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, out.join('\n') + '\n');
}

// ── 합성 대본 조각 (긴 대화·도구 기록·카드·README 그림) ──
type Step = { dir: 'in' | 'out'; msg: unknown; delayMs?: number } | { dir: 'exit'; code: number };
export const say = (id: string, text: string, delayMs?: number): Step => ({ dir: 'out', msg: TEXT(id, text), ...(delayMs ? { delayMs } : {}) });
export const use = (id: string, name: string, input: unknown): Step => ({ dir: 'out', msg: { type: 'assistant', message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null } });
export const used = (id: string, text: string, delayMs?: number, isError = false): Step => ({ dir: 'out', ...(delayMs ? { delayMs } : {}), msg: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: [{ type: 'text', text }] }] }, parent_tool_use_id: null } });
// 승인 카드를 내고 답을 기다린다. rule 이 있으면 "이 세션 동안 허용"도 나온다
export const ask = (id: string, name: string, input: unknown, rule?: string, delayMs?: number): Step[] => [
  { dir: 'out', ...(delayMs ? { delayMs } : {}), msg: { type: 'control_request', request_id: `ask-${id}`, request: { subtype: 'can_use_tool', tool_name: name, tool_use_id: id, input, permission_suggestions: rule ? [{ type: 'addRules', rules: [{ toolName: name, ruleContent: rule }], behavior: 'allow', destination: 'session' }] : [] } } },
  { dir: 'in', msg: { type: 'control_response', response: { request_id: `ask-${id}` } } },
];
// 승인 카드: 규칙(addRules)을 여러 개·다른 도구 이름으로 줄 때, 요청의 description 까지
export const askRules = (id: string, name: string, input: unknown, rules: { toolName: string; ruleContent?: string }[], description?: string): Step[] => [
  { dir: 'out', msg: { type: 'control_request', request_id: `ask-${id}`, request: { subtype: 'can_use_tool', tool_name: name, tool_use_id: id, input, ...(description ? { description } : {}), permission_suggestions: rules.length ? [{ type: 'addRules', rules, behavior: 'allow', destination: 'localSettings' }] : [] } } },
  { dir: 'in', msg: { type: 'control_response', response: { request_id: `ask-${id}` } } },
];
export const next: Step = { dir: 'in', msg: { type: 'user' } };   // 다음 글을 기다린다
export const turnEnd = (text = '끝'): Step => ({ dir: 'out', msg: RESULT(text) });
export function stepsScript(file: string, sid: string, steps: Step[]) {
  writeScript(file, [...HELLO, { dir: 'out', msg: INIT(sid) }, ...steps, { dir: 'exit', code: 0 }] as Parameters<typeof writeScript>[1]);
}

// 화면 글에 남은 자리표시([…] 꼴)를 모두 찾는다. 대화 내용·사용자 데이터(제목·이름·경로)·카드의 명령에는 대괄호가 있을 수 있어 뺀다
const NOT_OURS = ['.bubble', '[data-testid=assistant-text]', '.c-past', '.cmd', '.diff', '.c-tools', '.c-q', '.c-done', '.c-worker', '.srow .grow1', '.aname', '.chat-title', '.c-proj',
  '.sgroup-head h2', '#new-project', '.mono', 'pre', '.pname'].join();
export const placeholders = (page: Page): Promise<string[]> => page.evaluate((skip) => {
  const off = [...document.querySelectorAll<HTMLElement>(skip)].map((e) => [e, e.style.display] as const);
  for (const [e] of off) e.style.display = 'none';
  const shown = document.body.innerText;
  for (const [e, d] of off) e.style.display = d;
  const labels = [...document.querySelectorAll('[placeholder], [aria-label]')].filter((e) => !e.closest(skip)).flatMap((e) => [e.getAttribute('placeholder') ?? '', e.getAttribute('aria-label') ?? '']);
  return [shown, ...labels].flatMap((t) => t.match(/\[[^[\]\n]*\]/g) ?? []);
}, NOT_OURS);
