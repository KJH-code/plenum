// ACP(Agent Client Protocol v1) 드라이버: JSON-RPC 한 줄을 내부 이벤트(provider/events.ts)로 바꾸고, 보낼 줄을 만든다.
// 프로세스도 타이머도 없는 상태 기계다. 채팅마다 하나 만든다. 근거: test/fixtures/providers/codex/2.18.0/*.jsonl (진짜 codex-acp 녹화).
// 드라이버가 스스로 이어 보낼 것(시작 순서, 밀린 글, 취소 답)은 drain() 으로 낸다. 매니저는 initialize·prompt·decode·interrupt 뒤에 부른다.
// 모르는 것은 'unknown' 으로 올리고 예외는 던지지 않는다.
import { toolLabel, type PastToolState, type TranscriptItem } from '../chatTypes.ts';
import type {
  Driver, LimitWindow, Memory, PermissionOption, PermissionOutcome, PermissionRequestEvent, ProviderEvent, QuestionEvent, QuestionOutcome, Raw, StopReason, ToolKind, UnknownEvent,
} from './events.ts';

// 승인 선택지 표(app/providers/<id>.options.json). ACP 의 kind 만으로는 '이 세션'과 '영구'를 못 가른다
export interface OptionRow {
  optionId: string;
  numbered?: boolean;                         // "<optionId>:<번호>" 꼴로 온다
  kind: string;                               // 표의 kind 와 다르게 오면 모르는 선택지로 본다
  scope: PermissionOption['scope'];
  note?: string;                              // 골랐을 때 알아야 할 것. 카드 설명에 넣는다
}
// words: 어댑터가 늘 같은 글자로 보내는 말 → 카드에 쓸 우리말. 글자가 똑같을 때만 바꾼다. ''는 카드 제목이 이미 하는 말이라 안 보인다
export interface OptionTable { adapter?: string; version?: string; options: OptionRow[]; words?: Record<string, string> }

export interface AcpModel { id: string; label: string; efforts: string[]; isDefault: boolean }
export interface AcpMcpServer { type: 'http'; name: string; url: string; headers: { name: string; value: string }[] }
export interface AcpDriverOptions {
  provider: string;
  cwd: string;
  resume?: string | null;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;             // 세션을 연 직후 정할 승인 방식(session/set_mode). 거절되면 시작하지 않는다. 없으면 어댑터 기본
  mcpServers?: AcpMcpServer[];                // 세션에 붙일 도구 서버. 어댑터가 http 를 모르면 안 붙이고 알린다
  options?: OptionTable | null;
  memory?: Memory;                            // 같은 대화의 앞 드라이버가 기억하던 것
  appVersion: string;
  startTimeoutMs?: number;                    // 시간은 매니저가 잰다(waiting() 으로 문구를 만든다). 드라이버는 쓰지 않는다
}
export type AcpDriver = Driver & {
  drain(): unknown[];
  unsent(): string[];
  invalidAnswer(requestId: string, answers: Record<string, string>): string | null;
  /** 시작 단계에서 답을 기다리는 요청 이름. 시작이 끝났거나 실패했으면 null */
  waiting(): string | null;
  /** 턴이 도는 중(session/prompt 의 답을 기다린다). 밀린 글을 이어 보냈는지 매니저가 본다 */
  busy(): boolean;
  models(): AcpModel[];
  /** 같은 세션을 다시 열면서 도구 서버를 붙일 수 있는 어댑터다 */
  canReopenWithTools(): boolean;
  /** 턴은 끝났는데 끝나지 않은 도구가 있다: 켜 둔 서버처럼 뒤에서 도는 명령 */
  background(): boolean;
  /** session/load 가 다시 보내 준 지난 기록 */
  history(): TranscriptItem[];
};

type Obj = Record<string, any>;
type RpcId = string | number;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

// codex 는 한 세션을 한 프로세스만 쓸 수 있다(진짜 codex-acp 2.18.0 의 session/load 답으로 확인)
export const inUse = (e: { data?: unknown }): boolean => isObj(e.data) && e.data.reason === 'thread_active_writer';
const AUTH_REQUIRED = -32000;
export const AUTH_SUBTYPE = `error/${AUTH_REQUIRED}`; // 턴 도중에 로그인이 풀렸을 때의 rawSubtype
const NOT_FOUND = -32601;
const REQUEST_CANCELLED = -32800;
const OUTPUT_MAX = 2000;
const KINDS = new Set<string>(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'other']);
// 알지만 화면에 쓰지 않는 update
const QUIET = new Set(['available_commands_update', 'agent_thought_chunk', 'plan', 'usage_update']);

// 배열로 온 명령을 사람이 읽을 글자로: 안전한 글자만 있으면 그대로, 아니면(빈 인자 포함) 작은따옴표로 감싼다. 인자 경계가 보인다
export function commandText(args: string[]): string {
  return args.map((a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string');

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (isObj(v)) return { entries: Object.keys(v).sort().map((k) => [k, canonical(v[k])]) }; // 배열과 겹치지 않게 감싼다
  return v;
}

// quota/status 답·quota/status_update 알림의 pools → 한도 칸. 채팅 밖(도우미 프로세스)에서도 쓴다
export function windowsFromQuota(q: unknown): LimitWindow[] {
  const out: LimitWindow[] = [];
  for (const pool of arr(isObj(q) ? q.pools : null)) {
    if (!isObj(pool)) continue;
    const available = pool.state === 'available'; // 어댑터가 "이 묶음은 쓸 수 있다"고 한 것. 칸이 100% 여도 막힌 것이 아니다
    // 칸이 없어도 쓸 수 있는 묶음(무제한 크레딧)은 남긴다 — 빠지면 나머지 묶음만 보고 막혔다고 본다(chatTypes.ts providerGate)
    if (available && !arr(pool.meters).length && str(pool.poolId)) out.push({ id: `${pool.poolId}/`, label: text(pool.label) ?? pool.poolId, usedPct: null, resetsAt: null, status: 'ok', rawStatus: null });
    for (const m of arr(pool.meters)) {
      if (!isObj(m) || typeof m.meterId !== 'string') continue;
      const at = typeof m.resetsAt === 'string' ? Date.parse(m.resetsAt) : NaN;
      const label = text(m.label) ?? windowLabel(m.window) ?? m.meterId;
      const rawStatus = str(m.status);
      out.push({
        id: `${str(pool.poolId) ?? ''}/${m.meterId}`, label: text(pool.label) ? `${pool.label} ${label}` : label,
        usedPct: typeof m.usedPercent === 'number' && Number.isFinite(m.usedPercent) ? m.usedPercent : null,
        resetsAt: Number.isFinite(at) ? Math.floor(at / 1000) : null,
        status: rawStatus === 'exceeded' ? (available ? 'warning' : 'rejected') : rawStatus === 'warning' || rawStatus === 'ok' ? rawStatus : null, rawStatus,
      });
    }
  }
  return out;
}
// ISO 8601 기간(PT5H, P7D) → "5시간", "7일". 다른 모양은 받은 그대로
function windowLabel(w: unknown): string | null {
  const s = text(w);
  const m = s ? /^P(?:(\d+)D|T(\d+)H|T(\d+)M)$/.exec(s) : null;
  return m ? (m[1] ? `${m[1]}일` : m[2] ? `${m[2]}시간` : `${m[3]}분`) : s;
}

// ── 도구 ──────────────────────────────────────────────
type Diff = NonNullable<PermissionRequestEvent['diff']>[number];
interface Tool {
  id: string; kind: ToolKind; name: string | null; title: string | null; rawInput: unknown;
  diffs: Diff[]; texts: string[]; paths: string[]; cwd: string | null; cwdConflict: boolean;
  stream: string; rawOutput: unknown; started: boolean;
}
const newTool = (id: string): Tool => ({
  id, kind: 'other', name: null, title: null, rawInput: undefined, diffs: [], texts: [], paths: [], cwd: null, cwdConflict: false, stream: '', rawOutput: undefined, started: false,
});

// codex 는 _meta.kind 로 알려 준다. 없으면 oldText 가 비었을 때(null)만 안다 — ACP 의 새 파일 표시
function diffKind(x: Obj): Diff['kind'] {
  const kind = isObj(x._meta) ? x._meta.kind : undefined;
  if (kind === 'add' || kind === 'update' || kind === 'delete') return kind;
  return x.oldText === null || x.oldText === undefined ? 'add' : undefined;
}

// tool_call·tool_call_update·승인 요청의 toolCall 을 합친다. 온 칸만 바꾼다(content·locations 는 ACP 규칙대로 통째로 바뀐다)
// addInput: 승인 요청은 입력의 일부만 다시 보낼 수 있다 → 앞서 받은 칸도 남겨 카드에 보인다
function mergeTool(t: Tool, u: Obj, addInput = false): void {
  if (typeof u.kind === 'string') t.kind = KINDS.has(u.kind) ? u.kind as ToolKind : 'other';
  if (text(u.name)) t.name = u.name;
  if (text(u.title)) t.title = u.title;
  if (hasInput(u.rawInput)) t.rawInput = addInput && isObj(t.rawInput) && isObj(u.rawInput) ? { ...t.rawInput, ...u.rawInput } : u.rawInput;
  if (u.rawOutput !== undefined) t.rawOutput = u.rawOutput;
  if (Array.isArray(u.locations)) t.paths = [...new Set(u.locations.filter(isObj).map((l) => l.path).filter((p): p is string => typeof p === 'string'))];
  if (Array.isArray(u.content)) {
    const c = u.content.filter(isObj);
    t.texts = c.filter((x) => x.type === 'content' && isObj(x.content) && typeof x.content.text === 'string').map((x) => x.content.text);
    const diffs = c.filter((x) => x.type === 'diff' && typeof x.path === 'string').map((x): Diff => {
      const kind = diffKind(x);
      return { path: x.path, old: str(x.oldText) ?? '', new: str(x.newText) ?? '', ...(kind ? { kind } : {}) };
    });
    if (diffs.length) t.diffs = diffs;        // 끝 갱신에 결과 글만 와도 바뀐 내용은 남긴다
  }
  const m = isObj(u._meta) ? u._meta : {};
  const cwd = isObj(m.terminal_info) ? text(m.terminal_info.cwd) : null;
  if (cwd) { if (t.cwd !== null && t.cwd !== cwd) t.cwdConflict = true; t.cwd = cwd; }
  for (const k of ['terminal_output_delta', 'terminal_output']) {
    const data = isObj(m[k]) ? str(m[k].data) : null;
    if (data && t.stream.length < OUTPUT_MAX) t.stream = (t.stream + data).slice(0, OUTPUT_MAX);
  }
}

const hasInput = (v: unknown) => v !== undefined && v !== null && !(isObj(v) && !Object.keys(v).length);
const nameOf = (t: Tool) => t.name ?? t.kind;  // 어댑터가 이름을 안 주면 ACP 종류(execute·edit …)

// 화면에 넘길 입력. rawInput 은 받은 그대로 다 넘긴다. 명령이 배열이면 command 는 글자로, 원래 배열은 commandArgs 로.
// rawInput 이 없으면 어댑터가 준 경로·제목으로 만든다
function inputOf(t: Tool): unknown {
  if (isObj(t.rawInput) && hasInput(t.rawInput)) {
    if (!isStrings(t.rawInput.command)) return t.rawInput;
    return { ...t.rawInput, command: commandText(t.rawInput.command), commandArgs: t.rawInput.command };
  }
  if (hasInput(t.rawInput)) return t.rawInput;
  const paths = t.paths.length ? t.paths : [...new Set(t.diffs.map((d) => d.path))];
  if (paths.length === 1) return { file_path: paths[0] };
  if (paths.length) return { paths };
  return t.title ? { title: t.title } : {};
}

function outputOf(t: Tool): string {
  const s = t.stream || t.texts.join('\n') || (typeof t.rawOutput === 'string' ? t.rawOutput : '');
  if (s) return s.slice(0, OUTPUT_MAX);
  // 종료 코드만 온 것은 상태(됨·실패)가 말한다
  const r = t.rawOutput;
  if (r === undefined || r === null || (isObj(r) && Object.keys(r).every((k) => k === 'exit_code'))) return '';
  return (JSON.stringify(r) ?? '').slice(0, OUTPUT_MAX);
}

// ── 설정 칸(모델·노력도) ─────────────────────────────────
interface Choice { value: string; name: string }
const choicesOf = (o: Obj): Choice[] => arr(o.options).filter(isObj).flatMap((x) => (Array.isArray(x.options) ? x.options.filter(isObj) : [x]))
  .filter((x) => typeof x.value === 'string').map((x) => ({ value: x.value, name: text(x.name) ?? x.value }));
const findOption = (opts: unknown[], category: string, ids: string[]): Obj | null => {
  const sel = opts.filter(isObj).filter((o) => typeof o.id === 'string' && (o.type === undefined || o.type === 'select'));
  return sel.find((o) => ids.includes(o.id)) ?? sel.find((o) => o.category === category) ?? null;
};
const modelOption = (opts: unknown[]) => findOption(opts, 'model', ['model']);
const effortOption = (opts: unknown[]) => findOption(opts, 'thought_level', ['reasoning_effort']);
const modeOption = (opts: unknown[]) => findOption(opts, 'mode', ['mode']);

// ── 질문(elicitation form) ────────────────────────────────
interface Field {
  name: string; question: string; type: 'text' | 'number' | 'integer' | 'boolean' | 'one' | 'many';
  choices: { label: string; value: string }[]; note?: string; required: boolean;
}
const YES = '예', NO = '아니오';
const OTHER = 'None of the above';             // codex: 보기에 없는 답은 이 값 + 따로 있는 메모 칸

// 못 그리는 모양이면 null
function fieldsFrom(p: Obj): { fields: Field[]; questions: QuestionEvent['questions'] } | null {
  const schema = p.requestedSchema;
  if (p.mode !== 'form' || !isObj(schema) || !isObj(schema.properties)) return null;
  const required = new Set(arr(schema.required));
  const notes = new Map<string, string>();     // 질문 칸 이름 → 메모 칸 이름
  const codexMeta = (v: unknown): Obj => (isObj(v) && isObj(v._meta) && isObj(v._meta.codex) ? v._meta.codex : {});
  for (const [name, v] of Object.entries(schema.properties)) {
    const c = codexMeta(v);
    if (c.role === 'user_note' && typeof c.questionId === 'string' && own(schema.properties, c.questionId)) notes.set(c.questionId, name);
  }
  const noteNames = new Set(notes.values());
  const fields: Field[] = [];
  const questions: QuestionEvent['questions'] = [];
  for (const [name, v] of Object.entries(schema.properties)) {
    if (noteNames.has(name)) continue;
    if (!isObj(v)) return null;
    const c = codexMeta(v);
    if (c.isSecret === true) return null;       // 비밀 값은 카드·기록에 글자로 남는다
    let type: Field['type'];
    let opts: { label: string; value: string; description?: string }[] = [];
    const pick = (named: unknown, plain: unknown): boolean => {
      if (Array.isArray(named)) opts = named.filter(isObj).filter((o) => typeof o.const === 'string')
        .map((o) => ({ value: o.const, label: text(o.title) ?? o.const, ...(text(o.description) ? { description: o.description } : {}) }));
      else if (Array.isArray(plain)) opts = plain.filter((x): x is string => typeof x === 'string').map((x) => ({ value: x, label: x }));
      else return false;
      return true;
    };
    if (v.type === 'string') type = pick(v.oneOf, v.enum) ? 'one' : 'text';
    else if (v.type === 'array') { if (!isObj(v.items) || !pick(v.items.anyOf ?? v.items.oneOf, v.items.enum)) return null; type = 'many'; }
    else if (v.type === 'boolean') { type = 'boolean'; opts = [{ value: YES, label: YES }, { value: NO, label: NO }]; }
    else if (v.type === 'number' || v.type === 'integer') type = v.type;
    else return null;
    if ((type === 'one' || type === 'many') && (!opts.length || new Set(opts.map((o) => o.label)).size !== opts.length)) return null;
    const title = text(v.title) ?? name;
    const desc = text(v.description);
    // codex 의 질문은 title 이 질문, description 이 짧은 머리말이고 message 는 늘 같은 말이다. 그 밖(MCP)은 message 가 무엇을 묻는지 말한다
    const codex = own(c, 'isOther');
    let question = codex ? title : [fields.length ? null : text(p.message), title, desc].filter((s) => s !== null).join(' — ');
    if (type === 'number' || type === 'integer') question += type === 'integer' ? ' (정수)' : ' (숫자)';
    const base = question;
    for (let i = 2; fields.some((f) => f.question === question); i++) question = `${base} (${i})`; // 답은 질문 글로 돌아온다 → 겹치면 안 된다
    const note = notes.get(name);
    fields.push({ name, question, type, choices: opts.map(({ label, value }) => ({ label, value })), ...(note !== undefined ? { note } : {}), required: required.has(name) });
    questions.push({
      question, ...(codex && desc ? { header: desc } : {}), multiSelect: type === 'many',
      options: opts.filter((o) => note === undefined || o.value !== OTHER).map(({ label, description }) => ({ label, ...(description ? { description } : {}), recommended: /\((추천|Recommended)\)/i.test(label) })),
      allowFreeText: type !== 'boolean', ...(required.has(name) ? {} : { required: false as const }),
    });
  }
  return fields.length ? { fields, questions } : null;
}

// "가, 나" → 고른 label 들. label 안에 ", " 가 있어도 긴 것부터 맞춘다. 남는 글은 직접 입력
function splitLabels(answer: string, labels: string[]): string[] {
  const out: string[] = [];
  const sorted = [...labels].sort((a, b) => b.length - a.length);
  let rest = answer;
  while (rest) {
    const l = sorted.find((x) => rest === x || rest.startsWith(`${x}, `));
    const got = l ?? rest.split(', ')[0];
    if (got) out.push(got);
    rest = rest.slice(got.length + 2);
  }
  return out;
}

// 답을 칸의 형에 맞출 수 없는 이유. 맞으면 null
function invalidField(f: Field, answer: string): string | null {
  if (!answer.trim()) return f.required ? '답이 필요하다' : null;
  if (f.type === 'number' && !Number.isFinite(Number(answer))) return '숫자로 쓴다';
  if (f.type === 'integer' && !Number.isInteger(Number(answer))) return '정수로 쓴다';
  if (f.type === 'boolean' && answer !== YES && answer !== NO) return '예 또는 아니오로 답한다';
  return null;
}
const answerOf = (f: Field, answers: Record<string, string>) => (own(answers, f.question) ? answers[f.question] : '');

// 답 → 폼 내용. 빈 칸은 뺀다. 칸의 형에 맞출 수 없으면 null
function contentFrom(fields: Field[], answers: Record<string, string>): Obj | null {
  const out: Obj = {};
  for (const f of fields) {
    const a = answerOf(f, answers);
    if (invalidField(f, a) !== null) return null;
    if (!a.trim()) continue;
    const valueOf = (label: string) => f.choices.find((c) => c.label === label)?.value;
    if (f.type === 'text') out[f.name] = a;
    else if (f.type === 'number' || f.type === 'integer') out[f.name] = Number(a);
    else if (f.type === 'boolean') out[f.name] = a === YES;
    else if (f.type === 'many') out[f.name] = splitLabels(a, f.choices.map((c) => c.label)).map((l) => valueOf(l) ?? l);
    else {
      const v = valueOf(a);
      if (v !== undefined) out[f.name] = v;
      else if (f.note !== undefined) { out[f.note] = a; if (f.choices.some((c) => c.value === OTHER)) out[f.name] = OTHER; }
      else out[f.name] = a;                    // 보기에 없는 글도 사용자의 답이다. 받는 쪽이 검사한다
    }
  }
  return out;
}

// ── 지난 기록(재생) ───────────────────────────────────────
// session/load 가 다시 보내 주는 session/update 를 화면용 기록으로 바꾼다. 드라이버(이어하기)와 도우미(기록 보기, helper.ts)가 같이 쓴다
export function createPast(): { items: TranscriptItem[]; add(update: Record<string, unknown>): void } {
  const items: TranscriptItem[] = [];
  let open: { key: string; item: Extract<TranscriptItem, { text: string }> } | null = null;
  const tools = new Map<string, { tool: Tool; group: Extract<TranscriptItem, { type: 'tools' }>; at: number }>();
  function message(type: 'user' | 'assistant-text', u: Obj) {
    const c = isObj(u.content) ? u.content : {};
    const t = str(c.text) ?? `[${str(c.type) ?? '모름'}]`;
    const key = `${type}/${str(u.messageId) ?? ''}`;
    if (open?.key === key) { open.item.text += t; return; }
    const item = { type, text: t, at: null };
    items.push(item);
    open = { key, item };
  }
  function tool(u: Obj, id: string) {
    open = null;
    let e = tools.get(id);
    if (!e) {
      const last = items[items.length - 1];
      const group = last?.type === 'tools' ? last : { type: 'tools' as const, names: [], count: 0, labels: [], states: [] };
      if (group !== last) items.push(group);
      e = { tool: newTool(id), group, at: group.count++ };
      e.group.states![e.at] = 'stopped';
      tools.set(id, e);
    }
    mergeTool(e.tool, u);
    e.group.names[e.at] = nameOf(e.tool);
    e.group.labels![e.at] = toolLabel(nameOf(e.tool), inputOf(e.tool));
    const state: PastToolState | null = u.status === 'completed' ? 'done' : u.status === 'failed' ? 'failed' : null;
    if (state) e.group.states![e.at] = state;
  }
  return {
    items,
    add(u) {
      if (u.sessionUpdate === 'user_message_chunk') message('user', u);
      else if (u.sessionUpdate === 'agent_message_chunk') message('assistant-text', u);
      else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') { const id = text(u.toolCallId); if (id) tool(u, id); }
    },
  };
}

// ── 드라이버 ────────────────────────────────────────────
type Pending =
  | { kind: 'permission'; rpcId: RpcId; label: string; allow: string | null; session: string | null; reject: string | null; key: string | null; ambiguous: boolean }
  | { kind: 'question'; rpcId: RpcId; fields: Field[]; ambiguous: boolean };

export function createAcpDriver(o: AcpDriverOptions): AcpDriver {
  let phase: 'new' | 'starting' | 'ready' | 'failed' = 'new';
  let waitingFor: string | null = null;
  let sessionId: string | null = null;
  let replaying = false;
  let version: string | null = null;
  let mode: string | null = null;              // 지금 승인 방식
  let modeSet = false;                         // 승인 방식을 정했다. 그 뒤에 바뀌면 알린다
  let config: unknown[] = [];
  let reopens = false;
  let firstModel: string | null = null;        // 우리가 바꾸기 전의 모델 = 기본 모델
  let effortsByModel = new Map<string, string[]>();

  let rpcN = 0, requestN = 0, messageN = 0;
  const calls = new Map<RpcId, { method: string; done: (raw: Raw, r: { result?: unknown; error?: Obj }) => ProviderEvent[] }>();
  let out: unknown[] = [];
  const queue: string[] = [];                  // 아직 못 보낸 사용자 글. 시작에 실패해도 남는다(unsent)
  let posted: string[] = [];                   // out 에 넣었지만 매니저가 아직 안 가져간 글
  let turn = false;                            // session/prompt 의 답을 기다린다
  let interrupted = false;
  let stopped = 0;                             // 시작이 끝나기 전에 중단을 눌렀을 때 밀려 있던 글 수. 그 글은 보내지 않는다
  let denied = 0;
  let lastError: string | null = null;
  const reasons: string[] = [...o.memory?.reasons ?? []];                // 거부 이유. 다음 글 앞에 붙인다

  const pending = new Map<string, Pending>();
  const allowed = new Set<string>(o.memory?.allowed);           // "이 세션 동안 허용"을 누른 요청. 이 드라이버(= 채팅 프로세스) 동안만
  let chosen = false;                          // 어댑터가 기억하는 세션 허용을 골랐다
  const warned = new Set<string>();            // 경고한 optionId

  const tools = new Map<string, Tool>();
  const finished = new Set<string>();
  let message: { id: string; from: string | null; text: string } | null = null;
  const usedMessageIds = new Set<string>();

  const past = createPast();

  const base = () => ({ seq: 0, at: 0, sessionId });
  const unknown = (raw: Raw, reason: UnknownEvent['reason'], hint: string | null, extra: Partial<UnknownEvent> = {}): UnknownEvent =>
    ({ ...base(), type: 'unknown', raw, reason, hint, answeredWithDefault: false, ...extra });
  const reply = (id: RpcId, result: unknown) => ({ jsonrpc: '2.0', id, result });
  const refuse = (id: RpcId, code: number, why: string) => ({ jsonrpc: '2.0', id, error: { code, message: why } });
  const CANCELLED = { outcome: { outcome: 'cancelled' } };
  const cancelReply = (p: Pending) => reply(p.rpcId, p.kind === 'permission' ? CANCELLED : { action: 'cancel' });

  function call(method: string, params: unknown, done: (raw: Raw, r: { result?: unknown; error?: Obj }) => ProviderEvent[]) {
    const id = ++rpcN;
    calls.set(id, { method, done });
    return { jsonrpc: '2.0', id, method, params };
  }
  function step(method: string, params: unknown, done: (raw: Raw, r: { result?: unknown; error?: Obj }) => ProviderEvent[]) {
    waitingFor = method;
    out.push(call(method, params, done));
  }

  // 사람이 읽을 오류 글
  function errorText(e: Obj): string {
    if (inUse(e)) return `이 세션은 다른 곳(터미널의 ${o.provider} 등)에서 열려 있다. 그쪽을 닫고 다시 시작한다`;
    if (e.code === AUTH_REQUIRED) return `${o.provider} 로그인이 필요하다. 터미널에서 ${o.provider} 에 로그인한 뒤 다시 시작한다`;
    const data = isObj(e.data) ? text(e.data.message) ?? text(e.data.details) : text(e.data);
    // 어댑터가 턴 오류의 자세한 글을 session_info_update 로 따로 보낸다. 답에는 "Internal error" 만 온다
    return `${o.provider} 오류: ${lastError ?? [text(e.message), data].filter(Boolean).join(' — ')}${e.code !== undefined ? ` (${String(e.code)})` : ''}`;
  }

  // ── 시작 순서 ──
  function fail(why: 'login' | 'error', message: string, rawSubtype: string): ProviderEvent[] {
    phase = 'failed';
    waitingFor = null;
    replaying = false;
    return [{ ...base(), type: 'turnEnd', stopReason: 'error', text: message, deniedCount: 0, rawSubtype, isError: true, startFailed: why }];
  }
  const failWith = (e: Obj) => fail(e.code === AUTH_REQUIRED ? 'login' : 'error', errorText(e), `error/${String(e.code)}`);

  function onInitialize(raw: Raw, r: { result?: unknown; error?: Obj }): ProviderEvent[] {
    if (r.error) return failWith(r.error);
    const res = isObj(r.result) ? r.result : {};
    if (res.protocolVersion !== 1) return fail('error', `${o.provider} 어댑터의 ACP 버전(${String(res.protocolVersion ?? '모름')})을 모른다. Plenum 은 1 만 안다`, 'error/protocol-version');
    version = isObj(res.agentInfo) ? str(res.agentInfo.version) : null;
    const caps = isObj(res.agentCapabilities) ? res.agentCapabilities : {};
    const http = isObj(caps.mcpCapabilities) && caps.mcpCapabilities.http === true;
    const resume = isObj(caps.sessionCapabilities) && isObj(caps.sessionCapabilities.resume);
    reopens = http && (caps.loadSession === true || resume);
    const mcpServers = http ? o.mcpServers ?? [] : [];
    const evs = !http && o.mcpServers?.length ? [unknown(raw, 'field', 'initialize/mcpCapabilities', { notice: `이 ${o.provider} 어댑터에는 도구를 붙일 수 없어 다른 AI 에게 일을 맡기지 못한다` })] : [];
    if (!o.resume) { step('session/new', { cwd: o.cwd, mcpServers }, onSession); return evs; }
    if (caps.loadSession !== true && !resume) return fail('error', `이 ${o.provider} 어댑터는 이어하기를 못 한다`, 'error/no-resume');
    sessionId = o.resume;                      // 재생은 답보다 먼저 온다
    replaying = caps.loadSession === true;
    step(replaying ? 'session/load' : 'session/resume', { sessionId: o.resume, cwd: o.cwd, mcpServers }, onSession);
    return evs;
  }

  function onSession(raw: Raw, r: { result?: unknown; error?: Obj }): ProviderEvent[] {
    if (r.error) return failWith(r.error);
    const res = isObj(r.result) ? r.result : {};
    if (!o.resume) {
      const sid = text(res.sessionId);
      if (!sid) return fail('error', `${o.provider} 어댑터가 세션 id 를 주지 않았다`, 'error/no-session-id');
      sessionId = sid;
    }
    replaying = false;
    config = arr(res.configOptions);
    firstModel = str(modelOption(config)?.currentValue);
    mode = isObj(res.modes) ? str(res.modes.currentModeId) : null;
    // codex: models.availableModels 의 modelId 가 "모델[노력도]" 꼴이라 모델마다 쓸 수 있는 노력도를 안다
    effortsByModel = new Map();
    for (const m of arr(isObj(res.models) ? res.models.availableModels : null)) {
      const x = isObj(m) && typeof m.modelId === 'string' ? /^(.+)\[([^[\]]+)\]$/.exec(m.modelId) : null;
      if (x) effortsByModel.set(x[1], [...(effortsByModel.get(x[1]) ?? []), x[2]]);
    }
    const choose = (raw: Raw) => setChoice(raw, '모델', modelOption, o.model, () => setChoice(raw, '노력도', effortOption, o.effort, ready));
    const want = o.permissionMode;
    if (!want) { modeSet = true; return choose(raw); }
    // 지금 값이 같아 보여도 보낸다: codex 는 config.toml 이 approval_policy = "never" 여도 read-only 라고 답한다
    step('session/set_mode', { sessionId, modeId: want }, (raw2, r) => {
      if (r.error?.code === AUTH_REQUIRED) return failWith(r.error);
      if (r.error) return fail('error', `${o.provider} 가 승인 방식(${want})을 정하지 못하게 했다. 묻지 않고 고칠 수 있어서 시작하지 않는다`, 'error/permission-mode');
      mode = want;
      modeSet = true;
      return choose(raw2);
    });
    return [];
  }

  // 정한 뒤에 승인 방식이 바뀌었다: 화면이 지금 값을 알게 시작 이벤트를 다시 내고, 우리가 정한 것이 아니면 경고한다
  function onMode(raw: Raw, now: string | null): ProviderEvent[] {
    if (!modeSet || now === null || now === mode) return [];
    mode = now;
    return [
      ...(o.permissionMode && now !== o.permissionMode ? [unknown(raw, 'field', 'session/mode', { notice: `${o.provider} 의 승인 방식이 ${o.permissionMode} 에서 ${now} 로 바뀌었다. 묻지 않고 고칠 수 있다` })] : []),
      ...(phase === 'ready' ? [started()] : []),
    ];
  }
  const onConfig = (raw: Raw, options: unknown[]): ProviderEvent[] => { config = options; return onMode(raw, str(modeOption(config)?.currentValue)); };

  // 거절돼도 채팅은 이어진다(경고만)
  function setChoice(raw: Raw, what: string, find: (opts: unknown[]) => Obj | null, want: string | null | undefined, next: () => ProviderEvent[]): ProviderEvent[] {
    if (!want) return next();
    const opt = find(config);
    const now = () => { const c = str(find(config)?.currentValue); return c ? ` 지금 ${what}: ${c}` : ''; };
    if (!opt) return [unknown(raw, 'field', 'config-option', { notice: `${o.provider} 어댑터가 ${what} 고르기를 알려 주지 않아 ${what} ${want} 을(를) 쓰지 못했다.` }), ...next()];
    if (opt.currentValue === want) return next();
    step('session/set_config_option', { sessionId, configId: opt.id, value: want }, (raw2, r) => {
      if (r.error) return [unknown(raw2, 'field', 'session/set_config_option', { notice: `${o.provider} 가 ${what} ${want} 을(를) 거절했다.${now()}` }), ...next()];
      return [...(isObj(r.result) && Array.isArray(r.result.configOptions) ? onConfig(raw2, r.result.configOptions) : []), ...next()];
    });
    return [];
  }

  const started = (): ProviderEvent => ({
    ...base(), type: 'sessionStarted', sessionId: sessionId ?? '', model: str(modelOption(config)?.currentValue), mode, resumed: !!o.resume, version, permissionMode: mode,
  });
  function ready(): ProviderEvent[] {
    phase = 'ready';
    waitingFor = null;
    const evs: ProviderEvent[] = [started()];
    if (stopped) {
      queue.splice(0, stopped);
      stopped = 0;
      evs.push({ ...base(), type: 'turnEnd', stopReason: 'cancelled', text: null, deniedCount: 0, rawSubtype: 'cancelled', isError: false });
    }
    next();
    return evs;
  }

  // ── 턴 ──
  function next() {
    if (phase !== 'ready' || turn || !queue.length) return;
    const t = queue.shift()!;
    posted.push(t);
    out.push(promptCall(t));
  }
  function promptCall(t: string) {
    turn = true;
    interrupted = false;
    denied = 0;
    lastError = null;
    const why = reasons.splice(0);
    const body = why.length ? `[사용자가 앞의 요청을 거부한 이유]\n${why.join('\n')}\n\n${t}` : t;
    return call('session/prompt', { sessionId, prompt: [{ type: 'text', text: body }] }, onTurnEnd);
  }
  const STOPS: Record<string, { reason: StopReason; text: string | null }> = {
    end_turn: { reason: 'end_turn', text: null },
    cancelled: { reason: 'cancelled', text: null },
    max_tokens: { reason: 'max_tokens', text: '글자 수 한도에 닿아 답이 끊겼다' },
    max_turn_requests: { reason: 'max_turn_requests', text: '한 턴에 할 수 있는 요청 수를 다 썼다' },
    refusal: { reason: 'refusal', text: `${o.provider} 가 답을 거절했다` },
  };
  function onTurnEnd(raw: Raw, r: { result?: unknown; error?: Obj }): ProviderEvent[] {
    const evs = [...flushTools(), ...closeMessage()];
    const end = { ...base(), type: 'turnEnd' as const, deniedCount: denied };
    if (r.error) {
      if (interrupted && r.error.code === REQUEST_CANCELLED) evs.push({ ...end, stopReason: 'cancelled', text: null, rawSubtype: 'cancelled', isError: false });
      else evs.push({ ...end, stopReason: 'error', text: errorText(r.error), rawSubtype: `error/${String(r.error.code)}`, isError: true });
    } else {
      const s = isObj(r.result) ? r.result.stopReason : undefined;
      const known = typeof s === 'string' && own(STOPS, s) ? STOPS[s] : null;
      if (!known) evs.push(unknown(raw, 'field', 'session/prompt/stopReason'));
      evs.push({ ...end, stopReason: known?.reason ?? 'error', text: known ? known.text : `모르는 이유로 턴이 끝났다: ${str(s) ?? '없음'}`, rawSubtype: str(s) ?? '', isError: !known || known.text !== null });
    }
    // 턴이 끝나면 카드도 끝난다(앱도 취소한다)
    for (const p of pending.values()) out.push(cancelReply(p));
    pending.clear();
    turn = false;
    interrupted = false;
    next();
    return evs;
  }

  // ── 글 ──
  function closeMessage(): ProviderEvent[] {
    const m = message;
    message = null;
    return m ? [{ ...base(), type: 'message', role: 'agent', phase: 'final', messageId: m.id, text: m.text }] : [];
  }
  function onText(from: string | null, t: string): ProviderEvent[] {
    const evs = flushTools();
    if (message && message.from !== from) evs.push(...closeMessage());
    if (!message) {
      // 도구 앞에서 끊었던 글이 같은 id 로 이어지면 새 id 를 붙인다(final 은 한 id 에 한 번)
      const root = from ?? `acp-message-${++messageN}`;
      let id = root;
      for (let i = 2; usedMessageIds.has(id); i++) id = `${root}#${i}`;
      usedMessageIds.add(id);
      message = { id, from, text: '' };
    }
    message.text += t;
    evs.push({ ...base(), type: 'message', role: 'agent', phase: 'chunk', messageId: message.id, index: 0, text: t });
    return evs;
  }

  // ── 도구 ──
  function startTool(t: Tool): ProviderEvent[] {
    if (t.started) return [];
    const evs = closeMessage();
    t.started = true;
    const input = inputOf(t);
    evs.push({
      ...base(), type: 'toolCall', toolCallId: t.id, title: t.title ?? toolLabel(nameOf(t), input), kind: t.kind, status: 'pending', toolName: nameOf(t), rawInput: input,
      ...(t.paths.length ? { locations: t.paths.map((path) => ({ path })) } : {}), parentToolCallId: null,
    });
    return evs;
  }
  // 입력을 기다리느라 미뤄 둔 도구를 지금 낸다
  const flushTools = (): ProviderEvent[] => [...tools.values()].flatMap(startTool);
  function onTool(u: Obj, id: string): ProviderEvent[] {
    if (finished.has(id)) return [];
    let t = tools.get(id);
    if (!t) { t = newTool(id); tools.set(id, t); }
    mergeTool(t, u);
    const end = u.status === 'completed' || u.status === 'failed';
    // 'pending' 은 아직 입력을 만드는 중일 수 있다 → 입력이 올 때까지 시작을 미룬다(시작은 한 번만 낸다)
    if (!t.started && !end && u.status === 'pending' && !hasInput(t.rawInput) && !t.diffs.length) return [];
    const evs = startTool(t);
    if (end) {
      const isError = u.status === 'failed';
      evs.push({ ...base(), type: 'toolCall', toolCallId: id, title: t.title ?? '', kind: t.kind, status: isError ? 'failed' : 'completed', output: { text: outputOf(t), isError } });
      tools.delete(id);
      finished.add(id);
    }
    return evs;
  }

  // ── 알림 ──
  function onUpdate(raw: Raw, p: unknown): ProviderEvent[] {
    if (!isObj(p) || !isObj(p.update)) return [unknown(raw, 'field', 'session/update')];
    const u = p.update;
    const kind = str(u.sessionUpdate);
    if (sessionId === null || p.sessionId !== sessionId) return [unknown(raw, 'field', `session/update/${kind ?? ''}/other-session`)];
    switch (kind) {
      case 'user_message_chunk':
        if (replaying) past.add(u);
        return [];
      case 'agent_message_chunk': {
        if (replaying) { past.add(u); return []; }
        const c = u.content;
        if (!isObj(c) || c.type !== 'text' || typeof c.text !== 'string') return [unknown(raw, 'field', 'session/update/agent_message_chunk')];
        return c.text ? onText(str(u.messageId), c.text) : [];
      }
      case 'tool_call':
      case 'tool_call_update': {
        const id = text(u.toolCallId);
        if (!id) return [unknown(raw, 'field', `session/update/${kind}`)];
        // 우리가 붙인 도구 서버를 어댑터가 못 켰다(codex-acp 2.18.0: 사용자의 설정에 같은 이름의 서버가 있으면 우리 것을 건너뛴다)
        const down = o.mcpServers?.find((s) => id.startsWith(`mcp_startup.${s.name}.`));
        if (down) {
          if (u.status !== 'failed') return [];
          const why = /already defines/.test(JSON.stringify(u.content ?? ''))
            ? `${o.provider} 설정에 ${down.name} 이라는 도구 서버가 이미 있어서 Plenum 의 것을 붙이지 못했다. 그 이름을 바꾸고 대화를 다시 연다` : `${o.provider} 가 Plenum 의 도구를 켜지 못했다. 대화를 닫고 다시 연다`;
          return [unknown(raw, 'field', 'mcp_startup', { notice: `이 대화에서는 다른 AI 에게 일을 맡기지 못한다. ${why}` })];
        }
        if (replaying) { past.add(u); return []; }
        return onTool(u, id);
      }
      case 'config_option_update':
        if (!Array.isArray(u.configOptions)) return [unknown(raw, 'field', 'session/update/config_option_update')];
        return onConfig(raw, u.configOptions);
      case 'current_mode_update':
        return onMode(raw, str(u.currentModeId));
      case 'session_info_update': {
        const e = isObj(u._meta) && isObj(u._meta.codex) ? u._meta.codex.error : null;
        if (isObj(e) && text(e.message)) lastError = [e.message, text(e.additionalDetails)].filter(Boolean).join(' — ');
        return [];
      }
      default:
        return kind !== null && QUIET.has(kind) ? [] : [unknown(raw, 'event', `session/update/${kind ?? ''}`)];
    }
  }

  // ── 승인 ──
  const rowOf = (x: Obj): OptionRow | null => o.options?.options.find((r) => r.kind === x.kind
    && (r.numbered ? x.optionId.startsWith(`${r.optionId}:`) && /^\d+$/.test(x.optionId.slice(r.optionId.length + 1)) : x.optionId === r.optionId)) ?? null;

  function onPermission(raw: Raw, id: RpcId, p: Obj): ProviderEvent[] {
    const call = p.toolCall;
    const toolId = isObj(call) ? text(call.toolCallId) : null;
    const options = arr(p.options).filter(isObj).filter((x) => typeof x.optionId === 'string' && typeof x.kind === 'string');
    if (!isObj(call) || !toolId || !options.length) return [unknown(raw, 'field', 'session/request_permission', { answeredWithDefault: true, reply: reply(id, CANCELLED), requestId: `acp-${++requestN}` })];

    const evs: ProviderEvent[] = [];
    let allow: string | null = null, session: string | null = null, reject: string | null = null;
    let sessionName: string | null = null, allowNote: string | null = null;
    let rejectRank = Infinity;
    for (const x of options) {
      const optionId: string = x.optionId;
      const row = rowOf(x);
      const isAllow = x.kind !== 'reject_once' && x.kind !== 'reject_always'; // 모르는 kind 도 허용일 수 있다고 본다
      if (!isAllow) {
        // 거부는 늘 보인다. 보내는 것은 한 번 거부만(영구 차단은 만들지 않는다). 순서: 턴을 잇는 거부 → 턴도 멈추는 cancel → 표에 없는 거부
        const rank = x.kind === 'reject_always' ? Infinity : !row && o.options ? 2 : optionId === 'cancel' ? 1 : 0;
        if (rank < rejectRank) { reject = optionId; rejectRank = rank; }
        continue;
      }
      const scope = o.options ? row?.scope ?? 'unknown' : x.kind === 'allow_once' ? 'once' : 'persistent';
      if (scope === 'once') { if (allow === null) { allow = optionId; allowNote = row?.note ?? null; } }
      else if (scope === 'session') { if (session === null) { session = optionId; sessionName = text(x.name); } }
      else if (scope === 'unknown' && !warned.has(optionId)) {
        warned.add(optionId);
        evs.push(unknown(raw, 'field', `session/request_permission/${optionId}`, { notice: `${o.provider} 가 모르는 허용 선택지(${optionId})를 보내 숨겼다. 얼마나 오래 허용되는지 모른다` }));
      }
    }

    // 승인 요청에는 바뀐 내용이 빠져 있고 앞서 온 도구 갱신에만 있다(codex 파일 변경) → 합쳐서 본다
    const live = tools.get(toolId);
    const t: Tool = live ? { ...live, texts: [] } : newTool(toolId);
    mergeTool(t, call, true);
    if (!finished.has(toolId)) {
      // 승인 요청에 든 글은 도구의 결과가 아니다
      const s: Tool = { ...t, texts: live?.texts ?? [], title: live?.title ?? t.title, started: live?.started ?? false };
      tools.set(toolId, s);
      evs.push(...startTool(s));
    }

    const input = inputOf(t);
    const rawCommand = isObj(t.rawInput) ? t.rawInput.command : undefined;
    const command = isObj(input) ? text(input.command) : null;
    const inputCwd = isObj(t.rawInput) ? text(t.rawInput.cwd) : null;
    const cwd = t.cwdConflict || (inputCwd !== null && t.cwd !== null && inputCwd !== t.cwd) ? null : inputCwd ?? t.cwd;

    // 입력에 없는 말(네트워크 주소 등)은 설명에 넣는다
    const say = (s: string) => { const w = o.options?.words; return w && own(w, s) && typeof w[s] === 'string' ? w[s] : s; };
    const notes: (string | null)[] = [
      command === null && isObj(input) && input.title !== t.title && t.title !== null ? say(t.title) : null,
      command !== null && t.title !== null && !command.includes(t.title) ? t.title : null,
      ...t.texts,
      allowNote,
      session !== null && sessionName ? `이 세션 동안 허용의 뜻: ${say(sessionName)}` : null,
      allow === null ? session === null ? '한 번만 허용하는 선택지가 없어 Plenum 에서는 허용할 수 없다' : '한 번만 허용하는 선택지는 없다. 허용하면 이 세션 동안 이어진다' : null,
    ];

    // Plenum 이 기억하는 세션 허용: 어댑터에 세션 선택지가 없고, 명령과 폴더를 알 때만. 종류·명령 원문·폴더와 함께 온 나머지 입력·제목·설명, 대신 보낼 선택지까지 모두 같아야 한다
    const key = session === null && allow !== null && t.kind === 'execute' && cwd !== null && (text(rawCommand) !== null || isStrings(rawCommand))
      ? JSON.stringify([t.kind, rawCommand, cwd, canonical(t.rawInput), t.title, t.texts, t.paths, t.diffs, allow]) : null;
    const requestId = `acp-${++requestN}`;
    const toolCall: PermissionRequestEvent['toolCall'] = {
      toolCallId: toolId, title: t.title ?? toolLabel(nameOf(t), input), kind: t.kind, toolName: nameOf(t), rawInput: input,
      ...(t.paths.length ? { locations: t.paths.map((path) => ({ path })) } : {}),
    };
    if (key !== null && allowed.has(key)) {
      evs.push({ ...base(), type: 'permissionAutoAllowed', requestId, toolCall, reply: reply(id, { outcome: { outcome: 'selected', optionId: allow } }) });
      return evs;
    }
    pending.set(requestId, { kind: 'permission', rpcId: id, label: command ?? toolLabel(nameOf(t), input), allow, session, reject, key, ambiguous: false });
    const shown: PermissionOption[] = [];
    if (allow !== null) shown.push({ optionId: 'allow_once', name: '허용', kind: 'allow_once', scope: 'once' });
    if (session !== null || key !== null) shown.push({ optionId: 'allow_session', name: '이 세션 동안 허용', kind: 'allow_always', scope: 'session' });
    shown.push({ optionId: 'reject_once', name: '거부', kind: 'reject_once', scope: 'once' });
    const reason = [...new Set(notes.filter((n): n is string => !!n?.trim()))].join('\n');
    evs.push({
      ...base(), type: 'requestPermission', requestId, toolCall, options: shown, ...(t.diffs.length ? { diff: t.diffs } : {}), ...(reason ? { reason } : {}),
      ext: { acp: { ...(cwd !== null ? { cwd } : {}), remembers: key !== null } },
    });
    return evs;
  }

  function onRequest(raw: Raw, id: RpcId, method: string, params: unknown): ProviderEvent[] {
    const rejectWith = (msg: unknown, hint: string, reason: UnknownEvent['reason'] = 'event') => [unknown(raw, reason, hint, { answeredWithDefault: true, reply: msg, requestId: `acp-${++requestN}` })];
    const isPermission = method === 'session/request_permission';
    if (!isPermission && method !== 'elicitation/create') return rejectWith(refuse(id, NOT_FOUND, `Plenum 이 다루지 않는 요청: ${method}`), method);
    const no = reply(id, isPermission ? CANCELLED : { action: 'decline' });
    // 아직 답하지 않은 요청과 id 가 같다: 답이 어느 쪽으로 갈지 모른다 → 먼저 뜬 카드도 무엇을 누르든 거부로 답한다
    const same = [...pending.values()].find((p) => p.rpcId === id);
    if (same) { same.ambiguous = true; return [unknown(raw, 'field', `${method}/duplicate-id`, { notice: `${o.provider} 가 같은 id(${String(id)})의 요청을 또 보냈다. 안전하게 둘 다 거부로 답한다` })]; }
    const p = isObj(params) ? params : {};
    if (sessionId === null || replaying || (p.sessionId !== undefined && p.sessionId !== sessionId) || (isPermission && p.sessionId === undefined)) return rejectWith(no, `${method}/other-session`, 'field');
    // 중단을 누른 뒤에 온 것은 묻지 않는다
    if (interrupted) { out.push(reply(id, isPermission ? CANCELLED : { action: 'cancel' })); return []; }
    if (isPermission) return onPermission(raw, id, p);
    const form = fieldsFrom(p);
    if (!form) return rejectWith(no, `elicitation/create/${str(p.mode) ?? ''}`, 'field');
    const requestId = `acp-${++requestN}`;
    pending.set(requestId, { kind: 'question', rpcId: id, fields: form.fields, ambiguous: false });
    return [...flushTools(), ...closeMessage(), { ...base(), type: 'elicitation', mode: 'form', requestId, questions: form.questions }];
  }

  function onNotification(raw: Raw, method: string, params: unknown): ProviderEvent[] {
    switch (method) {
      case 'session/update': return onUpdate(raw, params);
      case 'auth/status_update':
      case '_auth/status_update': return [];
      case 'quota/status_update': {
        if (!isObj(params) || !Array.isArray(params.pools)) return [unknown(raw, 'field', method)];
        const windows = windowsFromQuota(params);
        return windows.length ? [{ ...base(), type: 'usage', windows, ext: true }] : [];
      }
      case '$/cancel_request': {
        const rpcId = isObj(params) ? params.requestId : undefined;
        for (const [requestId, p] of pending) {
          if (p.rpcId !== rpcId) continue;
          pending.delete(requestId);
          out.push(refuse(p.rpcId, REQUEST_CANCELLED, 'Request cancelled'));
          return [unknown(raw, 'event', method, { withdrawnRequestId: requestId })];
        }
        return [];                             // 이미 답한 요청
      }
      default: return [unknown(raw, 'event', method)];
    }
  }

  function decodeLine(raw: Raw): ProviderEvent[] {
    let m: unknown;
    try { m = JSON.parse(raw.text); } catch { return [unknown(raw, 'parse', null)]; }
    if (!isObj(m)) return [unknown(raw, 'parse', null)];
    const hasId = typeof m.id === 'string' || typeof m.id === 'number';
    if (typeof m.method === 'string') {
      if (hasId) return onRequest(raw, m.id, m.method, m.params);
      return m.id === undefined || m.id === null ? onNotification(raw, m.method, m.params) : [unknown(raw, 'field', m.method)];
    }
    if (!hasId || (!own(m, 'result') && !own(m, 'error'))) return [unknown(raw, 'field', 'jsonrpc')];
    const c = calls.get(m.id);
    if (!c) return [unknown(raw, 'field', 'response/unknown-id')]; // 두 번째 답도 여기로 온다
    calls.delete(m.id);
    if (m.error !== undefined && m.error !== null) return c.done(raw, { error: isObj(m.error) ? m.error : { message: String(m.error) } });
    return c.done(raw, { result: m.result });
  }

  // 예외가 난 줄이 답을 기다리는 요청이면 거절로 답한다(안 하면 하네스가 멈춘다)
  function thrownRequest(line: string): { id: RpcId; method: string } | null {
    try {
      const m: unknown = JSON.parse(line);
      return isObj(m) && typeof m.method === 'string' && (typeof m.id === 'string' || typeof m.id === 'number') ? { id: m.id, method: m.method } : null;
    } catch { return null; }
  }

  return {
    kind: 'acp',
    initialize() {
      phase = 'starting';
      waitingFor = 'initialize';
      return call('initialize', {
        protocolVersion: 1,
        clientInfo: { name: 'plenum', title: 'Plenum', version: o.appVersion },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
      }, onInitialize);
    },
    decode(raw: Raw): ProviderEvent[] {
      try { return decodeLine(raw); } catch {
        const r = thrownRequest(raw.text);
        if (r) return [unknown(raw, 'field', r.method, { thrown: true, answeredWithDefault: true, reply: refuse(r.id, -32603, 'Plenum 이 이 요청을 처리하지 못했다'), requestId: `acp-${++requestN}` })];
        return [unknown(raw, 'field', null, { thrown: true })];
      }
    },
    drain() { const x = out; out = []; posted = []; return x; },
    // 시작하기 전에 중단한 글(stopped)은 사용자가 버린 것이다
    unsent: () => [...posted, ...queue.slice(stopped)],
    waiting: () => waitingFor,
    busy: () => turn,
    history: () => past.items,
    canReopenWithTools: () => reopens,
    background: () => !turn && [...tools.values()].some((t) => t.started && t.kind === 'execute' && isObj(t.rawInput) && t.rawInput.command !== undefined), // 셸 명령만. 거부한 파일 고치기와 중단한 MCP 도구는 끝났다는 말이 안 온다
    memory: () => ({ allowed: [...allowed], reasons: [...reasons], asksAgain: chosen }),
    models() {
      const opt = modelOption(config);
      if (!opt) return [];
      const current = effortOption(config);
      return choicesOf(opt).map((c) => ({
        id: c.value, label: c.name, isDefault: c.value === firstModel,
        efforts: effortsByModel.get(c.value) ?? (c.value === opt.currentValue && current ? choicesOf(current).map((x) => x.value) : []),
      }));
    },
    // 한 번에 한 턴만 보낸다. 시작 전이거나(실패했어도) 턴이 도는 중이면 밀어 두고 null
    prompt(t: string) {
      if (phase === 'ready' && !turn && !queue.length) return promptCall(t);
      queue.push(t);
      return null;
    },
    interrupt() {
      if (phase === 'new' || phase === 'starting') { stopped = queue.length; return null; }
      if (!turn) return null;
      interrupted = true;
      for (const p of pending.values()) out.push(cancelReply(p));
      pending.clear();
      return { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } };
    },
    // 이미 끝난 카드면 null (보낼 것이 없다)
    answerPermission(requestId: string, a: PermissionOutcome) {
      const p = pending.get(requestId);
      if (!p || p.kind !== 'permission') return null;
      pending.delete(requestId);
      const select = (optionId: string | null) => reply(p.rpcId, optionId === null || p.ambiguous ? CANCELLED : { outcome: { outcome: 'selected', optionId } });
      if (a.outcome === 'cancelled') return cancelReply(p);
      if (a.optionId === 'allow_once') return select(p.allow);
      if (a.optionId === 'allow_session' && (p.session !== null || p.key !== null)) {
        if (p.session !== null) { chosen ||= !p.ambiguous; return select(p.session); }
        if (!p.ambiguous) allowed.add(p.key!);
        return select(p.allow);
      }
      denied++;
      // ACP 의 거부에는 이유 칸이 없다
      if (a.message?.trim()) reasons.push(`- ${p.label}: ${a.message.trim()}`);
      return select(p.reject);
    },
    invalidAnswer(requestId: string, answers: Record<string, string>) {
      const p = pending.get(requestId);
      if (!p || p.kind !== 'question' || p.ambiguous) return null;
      for (const f of p.fields) {
        const why = invalidField(f, answerOf(f, answers));
        if (why !== null) return p.fields.length > 1 ? `${f.question}: ${why}` : why;
      }
      return null;
    },
    answerQuestion(requestId: string, a: QuestionOutcome) {
      const p = pending.get(requestId);
      if (!p || p.kind !== 'question') return null;
      pending.delete(requestId);
      if (p.ambiguous) return cancelReply(p);
      const content = a.action === 'accept' ? contentFrom(p.fields, a.answers) : null;
      return reply(p.rpcId, content ? { action: 'accept', content } : { action: a.action === 'cancel' ? 'cancel' : 'decline' });
    },
  };
}
