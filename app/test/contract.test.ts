// 계약 테스트: 녹화(fixtures/providers/<제공자>/<버전>/)를 지금 채팅 매니저로 재생한 결과가 커밋된 기준(<장면>.golden.json)과
// 바이트 단위로 같은지 본다. 기준은 손으로 쓰지 않는다 — UPDATE_GOLDEN=1 npx vitest run test/contract.test.ts 로 지금 코드 출력을 쓴다.
// 장면 목록·비교 함수는 test/contract/replay.ts 에 있다(decode 단위 검사도 같은 것을 쓴다). 버전 폴더는 claude/<버전>/ 전부, 장면 → 폴더는 각 meta.json scenes.
// decode 단위 검사((b)(c)(e)(f)(h))는 드라이버(server/provider/claude.ts)만 돌린다. (c) 기준은
// UPDATE_EXPECT=1 npx vitest run test/contract.test.ts 로 지금 드라이버 출력을 쓴다(golden 은 건드리지 않는다).
// (c) 의 unknown 수는 래칫: 장면별로 기준보다 늘면 실패, 같거나 줄면 통과(줄면 경고). 나머지 칸은 정확히 같아야 한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createChatManager, type ChatManager } from '../server/chat.ts';
import type { ChatEvent } from '../server/chatTypes.ts';
import { BRANCHES, DENIED, branchHits, createClaudeDriver } from '../server/provider/claude.ts';
import type { ProviderEvent } from '../server/provider/events.ts';
import { makeFakeStreamClaude, writeScript } from './fakeclaudeStream.ts';
import {
  FOLDERS, NONCE_MARK, PROVIDERS_DIR, SCENES, commandOf, expectPath, folderOf, goldenPath, humanAnswer, probeScenePath, readScript, replay, sameDump,
  sceneChooser, scenePath, serialize, type Dump,
} from './contract/replay.ts';

const UPDATE = process.env.UPDATE_GOLDEN === '1';
const UPDATE_EXPECT = process.env.UPDATE_EXPECT === '1';
const subdirs = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)) : []);

describe('계약: fixture', () => {
  it('(a) 제공자/버전 폴더 ≥1, 버전 폴더마다 녹화 jsonl ≥1 = meta.scenes, 장면마다 녹화와 기준이 있다', () => {
    const versions = subdirs(PROVIDERS_DIR).flatMap(subdirs);
    expect(versions.length).toBeGreaterThanOrEqual(1);
    expect(FOLDERS.length).toBeGreaterThanOrEqual(1);
    for (const f of FOLDERS) expect(versions).toContain(f.dir);
    expect(SCENES.length).toBeGreaterThan(0);
    for (const f of FOLDERS) {
      const jsonl = fs.readdirSync(f.dir).filter((x) => x.endsWith('.jsonl'));
      expect(jsonl.length, f.dir).toBeGreaterThanOrEqual(1);
      expect(jsonl.sort(), f.dir).toEqual(f.meta.scenes.map((s) => `${s}.jsonl`).sort());
      expect(path.basename(f.dir), f.dir).toBe(f.meta.version);
    }
    for (const s of SCENES) expect(fs.existsSync(scenePath(s)), s).toBe(true);
    // 훅 폴더 장면은 녹화 장면 파일(답 규칙)이 꼭 있어야 한다 — 없으면 세션 허용을 녹화 글자로 못 가른다(재생기·decode 도 throw)
    expect(FOLDERS.some((f) => f.hooks)).toBe(true);
    for (const f of FOLDERS) if (f.hooks) for (const s of f.meta.scenes) expect(fs.existsSync(probeScenePath(s)), `${s}: ${probeScenePath(s)}`).toBe(true);
    if (UPDATE) return;
    for (const f of FOLDERS) {
      const golden = fs.readdirSync(f.dir).filter((x) => x.endsWith('.golden.json'));
      expect(golden.sort(), f.dir).toEqual(f.meta.scenes.map((s) => `${s}.golden.json`).sort());
    }
  });
});

describe('계약: 재생 = 기준', () => {
  // 표가 비면 아래 it.each 가 0개가 되므로 (a)가 장면 수를 단언한다
  it.each(SCENES)('(d) %s', async (scene) => {
    const r = await replay(scene);
    const actual = serialize({ scene, ...r });
    if (UPDATE) {
      // 결정적인지 한 번 더 돌려 보고 쓴다
      const again = serialize({ scene, ...(await replay(scene)) });
      expect(again).toBe(actual);
      fs.writeFileSync(goldenPath(scene), actual);
      return;
    }
    const golden = fs.readFileSync(goldenPath(scene), 'utf8');
    if (!sameDump(actual, golden)) expect(actual).toBe(golden); // 다르면 차이를 보여 준다
    expect(sameDump(actual, golden)).toBe(true);
  }, 60000);

  // 07 고정 단언: golden 과 무관하게 테스트 코드 안 상수로. 자동 허용 키에서 cwd·blocked_path 가 빠지는 회귀 뒤 golden 을 다시 만들어도 여기서 걸린다.
  // 녹화 요청 id(녹화 jsonl 의 request_id) 순서대로: 단계 → 카드 | 자동 허용 (9단계 Set-Location 은 승인 요청 없음)
  it('(d-07) 07-powershell-session: 자동 허용은 2·5·7단계, 카드는 1·3·4·6·8·10단계. stdin 의 답 줄은 녹화 in 과 바이트까지 같다', async () => {
    const scene = '07-powershell-session';
    const STEPS: [number, string, 'card' | 'auto'][] = [
      [1, '7aca1a7c-5f88-4539-95cb-ba340ecd8ba6', 'card'], // ps-a (세션 허용)
      [2, '5cee9830-926b-4bcc-96a4-d9f822ce2fe5', 'auto'], // 같은 ps-a
      [3, 'eb32cd55-bd45-4853-ae81-bf4d0f04c0b2', 'card'], // ps-b
      [4, '28e78330-8347-44eb-a4e8-7b058edf53c3', 'card'], // $env:TEMP\plenum-ps-x.txt (세션 허용, addRules)
      [5, '3b3c97b8-64ae-40bf-907e-b868471dfc43', 'auto'], // 같은 명령
      [6, 'c41b726c-6253-433d-aea0-d6de8fd496d1', 'card'], // 고정 경로 plenum-ps-y.txt (세션 허용)
      [7, 'eba6f70c-022f-400c-bf52-64eb58415ba9', 'auto'], // 같은 명령
      [8, '61c490f8-d61e-449b-b38b-0666d10c3768', 'card'], // sub 폴더 만들기
      [10, '3d212c98-64de-4798-a0f9-8c822574c96d', 'card'], // Set-Location .\sub 뒤 ps-a (훅 cwd 가 sub)
    ];
    const r = await replay(scene);
    const seen = (r.events as any[]).flatMap((e) => (e.type === 'card' ? [[e.card.requestId, 'card']] : e.type === 'autoAllowed' ? [[e.requestId, 'auto']] : []));
    expect(seen).toEqual(STEPS.map(([, rid, k]) => [rid, k]));
    // 재생 stdin 의 control_response 줄 = 녹화 in 의 control_response 줄(같은 순서, 글자 그대로)
    const recorded = readScript(scenePath(scene)).filter((x) => x.dir === 'in' && x.msg?.type === 'control_response').map((x) => JSON.stringify(x.msg));
    const sent = r.stdin.filter((l) => JSON.parse(l).type === 'control_response');
    expect(recorded.length).toBe(STEPS.length);
    expect(sent).toEqual(recorded);
    // 같은 단언을 decode 단위로도: 드라이버가 자동 허용한 요청 id
    expect(decodeScene(scene).answered.filter((a) => a.auto).map((a) => a.rid)).toEqual(STEPS.filter(([, , k]) => k === 'auto').map(([, rid]) => rid));
  }, 60000);
});

describe('계약: 비교기 자가검사', () => {
  it('(g) 이벤트 하나를 빼거나 문자열 칸 한 글자를 바꾼 사본은 다르다고 판정한다', () => {
    let checked = 0;
    for (const scene of SCENES) {
      if (!fs.existsSync(goldenPath(scene))) continue;
      const golden = fs.readFileSync(goldenPath(scene), 'utf8');
      const d = JSON.parse(golden) as Dump;
      expect(d.scene).toBe(scene);
      expect(d.events.length).toBeGreaterThan(0);
      expect(d.stdin.length).toBeGreaterThan(0);
      // 그대로 다시 직렬화하면 같다(직렬화 모양이 기준 파일과 맞는다)
      expect(sameDump(serialize(d), golden)).toBe(true);

      // 이벤트 하나 빼기(가운데)
      const dropped: Dump = { ...d, events: d.events.filter((_e, i) => i !== Math.floor(d.events.length / 2)) };
      expect(sameDump(serialize(dropped), golden)).toBe(false);

      // 문자열 칸 한 글자 바꾸기: 처음 만나는 길이 ≥1 문자열 값의 첫 글자
      const mutated = JSON.parse(golden) as Dump;
      let done = false;
      const flip = (o: any): void => {
        if (done || !o || typeof o !== 'object') return;
        for (const k of Object.keys(o)) {
          if (done) return;
          if (typeof o[k] === 'string' && o[k].length > 0) {
            o[k] = (o[k][0] === 'X' ? 'Y' : 'X') + o[k].slice(1);
            done = true;
          } else flip(o[k]);
        }
      };
      flip(mutated.events);
      expect(done).toBe(true);
      expect(sameDump(serialize(mutated), golden)).toBe(false);

      // stdin 줄 한 글자 바꾸기
      const s0 = d.stdin[0];
      const stdinMut: Dump = { ...d, stdin: [(s0[0] === 'X' ? 'Y' : 'X') + s0.slice(1), ...d.stdin.slice(1)] };
      expect(sameDump(serialize(stdinMut), golden)).toBe(false);
      checked++;
    }
    if (!UPDATE) expect(checked).toBe(SCENES.length);
    // 빈 기준과의 비교는 같음이 아니라 오류
    expect(() => sameDump('', '')).toThrow();
  });
});

// ── decode 단위 검사 ─────────────────────────────────────
const rawOf = (text: string, version = '2.1.323') => ({ provider: 'claude', version, channel: 'stdout' as const, text });
// 녹화 in 의 control_response 하나에 대해 드라이버가 만든 답. auto = 드라이버가 그 요청을 스스로 허용했다(permissionAutoAllowed.reply)
interface Answered { scene: string; rid: string; recorded: unknown; mine: unknown; auto: boolean }
// 녹화 한 장면의 out 줄을 새 드라이버 하나에 순서대로 넣는다. 가짜 claude 가 쓰는 줄과 같은 글자(JSON.stringify).
// 훅 폴더(meta.command 에 --include-hook-events)면 드라이버 nonce = __PLENUM_NONCE__(녹화의 우리 훅 줄이 그 글자로 치환돼 있다).
// in 의 interrupt 자리에서는 매니저처럼 d.interrupt() 를 부른다(드라이버가 그 턴을 cancelled 로 본다).
// in 의 control_response 자리: 드라이버가 자동 허용한 요청이면 그 답, 아니면 재생기와 같은 규칙(humanAnswer)으로 드라이버에 답하게 한다
// (세션 허용이 기억돼야 뒤 요청의 자동 허용이 녹화대로 나온다)
function decodeScene(scene: string): { events: ProviderEvent[]; throws: number; thrown: number; answered: Answered[] } {
  const folder = folderOf(scene);
  const d = createClaudeDriver(folder.hooks ? { hookNonce: NONCE_MARK } : {});
  const choose = sceneChooser(scene);
  const events: ProviderEvent[] = [];
  const answered: Answered[] = [];
  const perms = new Map<string, { command: string; offered: string[] } | null>();
  const autos = new Map<string, unknown>();
  let throws = 0;
  for (const x of readScript(scenePath(scene))) {
    if (x.dir === 'in' && x.msg?.type === 'control_request' && x.msg?.request?.subtype === 'interrupt') { d.interrupt(); continue; }
    if (x.dir === 'in' && x.msg?.type === 'control_response') {
      const rid: string = x.msg.response?.request_id;
      if (autos.has(rid)) { answered.push({ scene, rid, recorded: x.msg, mine: autos.get(rid), auto: true }); continue; }
      if (!perms.has(rid)) throw new Error(`${scene}: 드라이버가 카드도 자동 허용도 안 낸 요청의 답 ${rid}`);
      const perm = perms.get(rid)!;
      const h = humanAnswer(`${scene} ${rid}`, x.msg, perm, choose);
      let mine: unknown;
      if (h.action === 'allow-session') mine = d.answerPermission(rid, { outcome: 'selected', optionId: 'allow_session' });
      else if (h.action === 'answer') mine = d.answerQuestion(rid, { action: 'accept', answers: h.answers });
      else if (h.action === 'allow') mine = d.answerPermission(rid, { outcome: 'selected', optionId: 'allow_once' });
      else mine = d.answerPermission(rid, { outcome: 'selected', optionId: 'reject_once', message: h.message });
      answered.push({ scene, rid, recorded: x.msg, mine, auto: false });
      continue;
    }
    if (x.dir !== 'out') continue;
    let evs: ProviderEvent[] = [];
    try { evs = d.decode(rawOf(JSON.stringify(x.msg), folder.meta.version)); } catch { throws++; }
    for (const e of evs) {
      if (e.type === 'requestPermission') perms.set(e.requestId, { command: commandOf(e.toolCall.rawInput), offered: e.options.map((o) => o.optionId) });
      else if (e.type === 'elicitation') perms.set(e.requestId, null);
      else if (e.type === 'permissionAutoAllowed') autos.set(e.requestId, e.reply);
    }
    events.push(...evs);
  }
  return { events, throws, thrown: d.stats().thrown, answered };
}

interface Expect { types: string[]; permissionCards: number; questionCards: number; sessionScopeOption: boolean; stopReasons: string[]; windows: string[]; unknown: number }
function summarize(events: ProviderEvent[]): Expect {
  const windows: string[] = [];
  for (const e of events) if (e.type === 'usage') for (const w of e.windows ?? []) if (!windows.includes(w.id)) windows.push(w.id);
  return {
    types: events.map((e) => e.type),
    permissionCards: events.filter((e) => e.type === 'requestPermission').length,
    questionCards: events.filter((e) => e.type === 'elicitation').length,
    sessionScopeOption: events.some((e) => e.type === 'requestPermission' && e.options.some((o) => o.scope === 'session')),
    stopReasons: events.flatMap((e) => (e.type === 'turnEnd' ? [e.stopReason] : [])),
    windows,
    unknown: events.filter((e) => e.type === 'unknown').length,
  };
}

// 키 집합(중첩 포함)과 값 타입. 배열은 원소마다
function shape(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(shape);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape((v as any)[k])]));
  return v === null ? 'null' : typeof v;
}

describe('계약: decode', () => {
  // decode 는 예외를 안에서 잡아 unknown 으로 바꾸므로 밖으로 나온 throw 만 세면 늘 0 이다 → 드라이버의 예외 카운터와 thrown 표시를 본다
  it.each(SCENES)('(b) %s: out 줄 전부 decode 해도 예외 0', (scene) => {
    const { events, throws, thrown } = decodeScene(scene);
    expect(throws).toBe(0);
    expect(thrown).toBe(0);
    expect(events.filter((e) => e.type === 'unknown' && e.thrown)).toEqual([]);
    expect(events.length).toBeGreaterThan(0);
  });

  // unknown 수는 래칫(늘면 실패). types 는 unknown 을 뺀 순서로 정확히 비교한다(unknown 이 매핑으로 줄어도 나머지 순서는 그대로)
  it.each(SCENES)('(c) %s: 이벤트 요약이 기준(<장면>.expect.json)과 같다(unknown 수는 늘지 않는다)', (scene) => {
    const actual = summarize(decodeScene(scene).events);
    if (UPDATE_EXPECT) { fs.writeFileSync(expectPath(scene), `${JSON.stringify(actual, null, 2)}\n`); return; }
    const want = JSON.parse(fs.readFileSync(expectPath(scene), 'utf8')) as Expect;
    const known = (e: Expect) => ({ ...e, types: e.types.filter((t) => t !== 'unknown'), unknown: 0 });
    expect(known(actual)).toEqual(known(want));
    expect(actual.unknown, `${scene}: unknown 수가 기준 ${want.unknown} 보다 늘었다`).toBeLessThanOrEqual(want.unknown);
    if (actual.unknown < want.unknown) console.warn(`[contract (c)] ${scene}: unknown ${want.unknown} → ${actual.unknown}. expect 갱신 가능(UPDATE_EXPECT=1)`);
  });

  // 사람 답: 키 집합·값 타입이 같다. 자동 허용 답(녹화 도구가 드라이버의 permissionAutoAllowed.reply 를 그대로 보낸 것): 글자까지 같다
  it('(e) 녹화 in 의 control_response 마다 드라이버가 만든 답의 키 집합·값 타입이 같다(자동 허용 답은 글자까지)', () => {
    let human = 0;
    let auto = 0;
    for (const scene of SCENES) {
      for (const a of decodeScene(scene).answered) {
        if (a.auto) { expect(JSON.stringify(a.mine), `${scene} ${a.rid} 자동 허용`).toBe(JSON.stringify(a.recorded)); auto++; }
        else { expect(shape(a.mine), `${scene} ${a.rid}`).toEqual(shape(a.recorded)); human++; }
      }
    }
    expect(human).toBeGreaterThanOrEqual(4);
    expect(auto).toBeGreaterThanOrEqual(1);
  });

  it('(f) 합성 줄: 모르는 것은 unknown 으로, 모르는 요청은 거절 답과 함께', () => {
    const d = createClaudeDriver();
    const one = (text: string) => { const evs = d.decode(rawOf(text)); expect(evs).toHaveLength(1); return evs[0]; };
    for (const t of ['{bad json', '"str"', '[]', 'null', '']) {
      const e = one(t);
      expect(e.type === 'unknown' && e.reason, t).toBe('parse');
      expect(e.type === 'unknown' && e.raw.text).toBe(t);
    }
    const weird = one('{"type":"weird"}');
    expect(weird).toMatchObject({ type: 'unknown', reason: 'event', hint: 'weird', answeredWithDefault: false });
    const mystery = one('{"type":"control_request","request_id":"x","request":{"subtype":"mystery"}}');
    expect(mystery).toMatchObject({ type: 'unknown', reason: 'event', hint: 'mystery', answeredWithDefault: true, requestId: 'x' });
    expect(mystery.type === 'unknown' && JSON.stringify(mystery.reply))
      .toBe('{"type":"control_response","response":{"subtype":"error","request_id":"x","error":"Plenum 채팅이 처리하지 못하는 요청"}}');
    expect(one('{"type":"control_request","request":{"subtype":"can_use_tool"}}')).toMatchObject({ type: 'unknown', reason: 'field' });
    expect(d.stats().thrown).toBe(0);

    // decode 중 예외가 난 control_request 도 거절로 답한다(subtype 을 String() 하다 터지는 값)
    const r9 = one('{"type":"control_request","request_id":"r9","request":{"subtype":{"toString":1}}}');
    expect(r9).toMatchObject({ type: 'unknown', reason: 'field', thrown: true, answeredWithDefault: true, requestId: 'r9', hint: null });
    expect(r9.type === 'unknown' && JSON.stringify(r9.reply))
      .toBe('{"type":"control_response","response":{"subtype":"error","request_id":"r9","error":"Plenum 채팅이 처리하지 못하는 요청"}}');
    expect(d.stats().thrown).toBe(1);

    // Skill 판정용: 원래 name 이 문자열이 아니면 표시한다
    const arrName = one(JSON.stringify({ type: 'assistant', message: { id: 'ms', content: [{ type: 'tool_use', id: 't1', name: ['Skill'], input: { skill: 'plus' } }] } }));
    expect(arrName).toMatchObject({ type: 'toolCall', toolName: 'Skill', toolNameNotString: true });
    const strName = one(JSON.stringify({ type: 'assistant', message: { id: 'ms', content: [{ type: 'tool_use', id: 't2', name: 'Skill', input: { skill: 'plus' } }] } }));
    expect(strName.type === 'toolCall' && 'toolNameNotString' in strName).toBe(false);

    // 중단: interrupt() 를 만든 턴의 error_during_execution 만 cancelled. result 를 받으면 플래그가 내려간다
    const ede = '{"type":"result","subtype":"error_during_execution","is_error":true}';
    expect(one(ede)).toMatchObject({ type: 'turnEnd', stopReason: 'error' });
    const di = createClaudeDriver();
    di.interrupt();
    expect(di.decode(rawOf(ede))[0]).toMatchObject({ type: 'turnEnd', stopReason: 'cancelled', rawSubtype: 'error_during_execution' });
    expect(di.decode(rawOf(ede))[0]).toMatchObject({ type: 'turnEnd', stopReason: 'error' });
    di.interrupt();
    expect(di.decode(rawOf('{"type":"result","subtype":"success","is_error":false}'))[0]).toMatchObject({ stopReason: 'end_turn' });
    expect(di.decode(rawOf(ede))[0]).toMatchObject({ stopReason: 'error' });

    // 값 몇 개를 직접: 조각 번호, 세션 규칙의 ruleContent, 거부 문구
    d.decode(rawOf('{"type":"stream_event","event":{"type":"message_start","message":{"id":"m1"}}}'));
    expect(one('{"type":"stream_event","event":{"type":"content_block_delta","index":3,"delta":{"type":"text_delta","text":"hi"}}}'))
      .toMatchObject({ type: 'message', phase: 'chunk', messageId: 'm1', index: 3, text: 'hi' });
    const perm = one(JSON.stringify({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'touch c.txt' },
      permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch c.txt' }], behavior: 'allow', destination: 'session' }, { type: 'setMode', mode: 'acceptEdits', destination: 'session' }] } }));
    expect(perm.type === 'requestPermission' && perm.options.map((o) => o.optionId)).toEqual(['allow_once', 'allow_session', 'reject_once']);
    expect(JSON.stringify(d.answerPermission('p1', { outcome: 'selected', optionId: 'allow_session' })))
      .toBe('{"type":"control_response","response":{"subtype":"success","request_id":"p1","response":{"behavior":"allow","updatedInput":{"command":"touch c.txt"},"updatedPermissions":[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"touch c.txt"}],"behavior":"allow","destination":"session"}]}}}');
    expect(JSON.stringify(d.answerPermission('p1', { outcome: 'selected', optionId: 'reject_once', message: '싫다' })))
      .toBe(`{"type":"control_response","response":{"subtype":"success","request_id":"p1","response":{"behavior":"deny","message":"${DENIED}. 이유: 싫다"}}}`);
    expect(DENIED).toBe('사용자가 직접 거부했다(훅 아님)');
    expect(JSON.stringify(d.interrupt())).toBe('{"type":"control_request","request_id":"int-1","request":{"subtype":"interrupt"}}');
    expect(JSON.stringify(d.interrupt())).toBe('{"type":"control_request","request_id":"int-2","request":{"subtype":"interrupt"}}');
  });

  it('(h) 매핑 분기 도달: fixture 전체를 돈 뒤 안 닿은 분기를 출력한다(실패 아님)', () => {
    branchHits.clear();
    for (const scene of SCENES) decodeScene(scene);
    const missed = BRANCHES.filter((b) => !branchHits.has(b));
    console.log(`[contract (h)] 안 닿은 분기 ${missed.length}/${BRANCHES.length}: ${missed.join(', ') || '없음'}`);
    expect(branchHits.size).toBeGreaterThan(0);
  });
});

// ── 매니저 수준: 가짜 claude 합성 대본(chat.test.ts 의 합성 대본과 같은 방식) ─────
const INIT = { type: 'system', subtype: 'init', session_id: '11111111-2222-3333-4444-555555555555', claude_code_version: '2.1.323', model: 'claude-haiku-5-5', permissionMode: 'default' };
const RESULT = { type: 'result', subtype: 'success', is_error: false, result: '끝', permission_denials: [] };
const HELLO = [{ dir: 'in', msg: { type: 'control_request', request_id: 'init-1', request: { subtype: 'initialize' } } }, { dir: 'in', msg: { type: 'user' } }] as const;
const roots: string[] = [];
const managers: ChatManager[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.shutdownAll()));
  for (const r of roots.splice(0)) { try { fs.rmSync(r, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 경고 없이 남긴다 */ } }
});
async function runScript(items: Parameters<typeof writeScript>[1]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-contract-m-'));
  roots.push(root);
  const projDir = path.join(root, 'project');
  fs.mkdirSync(projDir);
  const fake = makeFakeStreamClaude(path.join(root, 'fake'));
  const file = path.join(root, 'script.jsonl');
  writeScript(file, items);
  const m = createChatManager({ cfgDir: path.join(root, 'cfg'), env: fake.env({ script: file, extra: { CLAUDE_CONFIG_DIR: path.join(root, 'claude-config') } }), closeWaitMs: 3000 });
  managers.push(m);
  const id = (await m.start({ id: 'p1', path: projDir }, { text: '안녕' })).chat.chatId;
  const evs = () => { const out: ChatEvent[] = []; m.subscribe(id, 0, (e) => out.push(e))(); return out; };
  const until = async (f: () => boolean, ms = 15000) => {
    const end = Date.now() + ms;
    while (!f()) { if (Date.now() > end) throw new Error(`조건이 ${ms}ms 안에 안 됐다: ${JSON.stringify(evs().map((e) => e.type))}`); await new Promise((r) => setTimeout(r, 10)); }
  };
  return { m, id, fake, evs, until };
}

describe('계약: 매니저', () => {
  it('(f) decode 중 예외가 난 control_request(r9) → stdin 에 error 답, unknown 카드·notice, 채팅은 멈추지 않는다', async () => {
    const { fake, evs, until } = await runScript([...HELLO, { dir: 'out', msg: INIT },
      { dir: 'out', msg: { type: 'control_request', request_id: 'r9', request: { subtype: { toString: 1 } } } },
      // 답이 오기 전에는 가짜가 여기서 멈춘다 → 뒤 result 가 오면 답이 갔다는 뜻
      { dir: 'in', msg: { type: 'control_response', response: { request_id: 'r9' } } },
      { dir: 'out', msg: RESULT }, { dir: 'exit', code: 0 }]);
    await until(() => evs().some((e) => e.type === 'result'));
    expect(fake.stdin().filter((x) => x.type === 'control_response'))
      .toEqual([{ type: 'control_response', response: { subtype: 'error', request_id: 'r9', error: 'Plenum 채팅이 처리하지 못하는 요청' } }]);
    const e = evs();
    expect(e.find((x) => x.type === 'card')).toMatchObject({ card: { kind: 'unknown', requestId: 'r9', subtype: '', version: '2.1.323' } });
    expect(e.some((x) => x.type === 'notice' && x.code === 'unknown-request')).toBe(true);
    expect(e.filter((x) => x.type === 'state').at(-1)).toMatchObject({ state: 'idle' });
  }, 30000);

  it('(B2) Skill 모드 감지는 원래 name 이 문자열 "Skill" 일 때만', async () => {
    const tool = (id: string, name: unknown) => ({ dir: 'out' as const, msg: { type: 'assistant', message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input: { skill: 'jh-kit:plus' } }] } } });
    const arr = await runScript([...HELLO, { dir: 'out', msg: INIT }, tool('t1', ['Skill']), { dir: 'out', msg: RESULT }, { dir: 'exit', code: 0 }]);
    await arr.until(() => arr.evs().some((e) => e.type === 'result'));
    expect(arr.evs().find((e) => e.type === 'tool')).toMatchObject({ toolUseId: 't1', name: 'Skill' });
    expect(arr.evs().filter((e) => e.type === 'mode')).toEqual([]);

    const str = await runScript([...HELLO, { dir: 'out', msg: INIT }, tool('t2', 'Skill'), { dir: 'out', msg: RESULT }, { dir: 'exit', code: 0 }]);
    await str.until(() => str.evs().some((e) => e.type === 'result'));
    expect(str.evs().filter((e) => e.type === 'mode')).toMatchObject([{ mode: expect.any(String) }]);
  }, 30000);
});
