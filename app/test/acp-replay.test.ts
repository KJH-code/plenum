// 진짜 codex-acp 녹화 재생: 녹화의 out 줄을 드라이버에 넣고, 드라이버가 만든 줄이 녹화의 in 과 순서까지 같은지, 이벤트가 기준과 같은지 본다.
// 기준 다시 쓰기: UPDATE_ACP_GOLDEN=1 npx vitest run test/acp-replay.test.ts
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createAcpDriver, type AcpDriverOptions } from '../server/provider/acp.ts';
import type { ProviderEvent } from '../server/provider/events.ts';
import { APP } from './helpers.ts';

const DIR = path.join(APP, 'test', 'fixtures', 'providers', 'codex', '2.18.0');
const TABLE = JSON.parse(fs.readFileSync(path.join(APP, 'providers', 'codex.options.json'), 'utf8'));
const meta = JSON.parse(fs.readFileSync(path.join(DIR, 'meta.json'), 'utf8'));
const UPDATE = process.env.UPDATE_ACP_GOLDEN === '1';
interface Line { dir: 'in' | 'out'; msg: any }
const readLines = (scene: string): Line[] => fs.readFileSync(path.join(DIR, `${scene}.jsonl`), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l));

// 사람이 한 일. 드라이버가 스스로 보낸 줄이 아닌 in 자리에서 차례로 한다
type Act = { say: true } | { pick: 'allow_once' | 'allow_session' | 'reject_once'; why?: string } | { stop: true };
const say: Act = { say: true };
const SCENES: Record<string, { acts: Act[]; options?: Partial<AcpDriverOptions> }> = {
  '01-chat': { acts: [say, say], options: { model: 'gpt-6.3-astra', effort: 'high' } },
  '02-allow': { acts: [say, { pick: 'allow_once' }] },
  '03-deny': { acts: [say, { pick: 'reject_once', why: '지우지 말고 이름만 바꿔' }, say] },
  '04-session': { acts: [say, { pick: 'allow_session' }, { pick: 'allow_once' }] },
  '05-edit': { acts: [say, { pick: 'allow_once' }] },
  '06-interrupt': { acts: [say, { stop: true }, say] },
  '07-resume': { acts: [say] },
  '08-login': { acts: [] },
};

function replay(scene: string) {
  const lines = readLines(scene);
  const load = lines.find((l) => l.dir === 'in' && l.msg.method === 'session/load');
  const d = createAcpDriver({ provider: 'codex', cwd: '/tmp/홍길동/프로젝트', options: TABLE, appVersion: '0.5.0', resume: load?.msg.params.sessionId, ...SCENES[scene].options });
  const acts = [...SCENES[scene].acts];
  const events: ProviderEvent[] = [];
  const cards: string[] = [];
  const sent: unknown[] = [d.initialize()];
  for (const { dir, msg } of lines) {
    if (dir === 'out') {
      const text = JSON.stringify(msg);
      for (const e of d.decode({ provider: 'codex', version: null, channel: 'jsonrpc', text })) {
        events.push(e);
        if (e.type === 'requestPermission') cards.push(e.requestId);
        if (e.type === 'permissionAutoAllowed') sent.push(e.reply);
      }
      sent.push(...d.drain());
      continue;
    }
    if (!sent.length) {
      const a = acts.shift();
      if (!a) throw new Error(`${scene}: 할 일이 모자란다 — ${JSON.stringify(msg).slice(0, 200)}`);
      if ('say' in a) sent.push(d.prompt(msg.params.prompt[0].text.split('\n\n').pop()));
      else if ('stop' in a) { cards.length = 0; sent.push(d.interrupt()); }
      else sent.push(d.answerPermission(cards.shift()!, { outcome: 'selected', optionId: a.pick, ...(a.why ? { message: a.why } : {}) }));
      sent.push(...d.drain());
    }
    expect(sent.shift(), scene).toEqual(msg);
  }
  expect(sent, `${scene}: 녹화보다 더 보냈다`).toEqual([]);
  expect(acts, `${scene}: 남은 할 일`).toEqual([]);
  return { events, history: d.history(), waiting: d.waiting(), models: d.models() };
}

it('장면 목록 = 녹화 파일 = 기준 파일', () => {
  const files = (end: string) => fs.readdirSync(DIR).filter((f) => f.endsWith(end)).map((f) => f.slice(0, -end.length)).sort();
  expect(meta.scenes).toEqual(Object.keys(SCENES));
  expect(files('.jsonl')).toEqual(meta.scenes);
  if (!UPDATE) expect(files('.golden.json')).toEqual(meta.scenes);
});

it.each(Object.keys(SCENES))('재생: %s', (scene) => {
  const r = replay(scene);
  const got = JSON.stringify({ scene, events: r.events, history: r.history }, null, 1) + '\n';
  const file = path.join(DIR, `${scene}.golden.json`);
  if (UPDATE) fs.writeFileSync(file, got);
  expect(got).toBe(fs.readFileSync(file, 'utf8'));
  expect(r.waiting).toBeNull();
  expect(r.events.filter((e) => e.type === 'unknown')).toEqual([]);
  // 화면이 기대하는 모양: 도구마다 시작 한 번·끝 한 번, 글 묶음마다 final 한 번 = 조각을 이은 것
  const starts = r.events.filter((e) => e.type === 'toolCall' && e.status === 'pending').map((e: any) => e.toolCallId);
  const ends = r.events.filter((e) => e.type === 'toolCall' && e.output).map((e: any) => e.toolCallId);
  expect(new Set(starts).size).toBe(starts.length);
  expect([...ends].sort()).toEqual([...starts].sort());
  const finals = r.events.filter((e) => e.type === 'message' && e.phase === 'final') as any[];
  expect(new Set(finals.map((e) => e.messageId)).size).toBe(finals.length);
  for (const f of finals) expect(r.events.filter((e) => e.type === 'message' && e.phase === 'chunk' && e.messageId === f.messageId).map((e: any) => e.text).join('')).toBe(f.text);
});

it('04: 같은 명령은 대신 허용하고 다른 명령은 다시 묻는다', () => {
  const { events } = replay('04-session');
  const cmd = (e: any) => e.toolCall.rawInput.command;
  expect(events.filter((e) => e.type === 'requestPermission').map(cmd)).toEqual(["/bin/bash -lc 'touch b.txt'", "/bin/bash -lc 'touch c.txt'"]);
  expect(events.filter((e) => e.type === 'permissionAutoAllowed').map(cmd)).toEqual(["/bin/bash -lc 'touch b.txt'"]);
});

it('05: 승인 카드에 앞서 온 바뀌는 내용이 모두 들어 있다', () => {
  const card: any = replay('05-edit').events.find((e) => e.type === 'requestPermission');
  expect(card.diff).toEqual([
    { path: '/tmp/홍길동/프로젝트/메모.txt', old: '하나\n둘\n셋\n', new: '하나\n두울\n셋\n', kind: 'update' },
    { path: '/tmp/홍길동/프로젝트/새.txt', old: '', new: '새 파일\n', kind: 'add' },
  ]);
  expect(Object.keys(card.toolCall.rawInput)).toEqual(['paths']); // 바뀌는 내용은 diff 로만 간다
  expect(card.options.map((o: any) => [o.optionId, o.scope])).toEqual([['allow_once', 'once'], ['allow_session', 'session'], ['reject_once', 'once']]);
  expect(card.ext.acp.remembers).toBe(false);
});

it('07: 재생은 지난 기록으로만 가고 새 이벤트와 섞이지 않는다', () => {
  const { events, history } = replay('07-resume');
  expect(events[0]).toMatchObject({ type: 'sessionStarted', resumed: true });
  expect(events.filter((e) => e.type === 'toolCall')).toEqual([]);
  expect(history.map((h) => h.type)).toEqual(['user', 'assistant-text', 'tools', 'assistant-text']);
});

it('01: 모델 목록과 모델마다의 노력도, 바꾸기 전 모델이 기본', () => {
  const { models } = replay('01-chat');
  expect(models.filter((m) => m.isDefault).map((m) => m.id)).toEqual(['gpt-6.2-sol']);
  expect(models.find((m) => m.id === 'gpt-6.3-astra')).toMatchObject({ label: '6.3 Astra', isDefault: false });
  expect(models.find((m) => m.id === 'gpt-6.2-sol')!.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
});
