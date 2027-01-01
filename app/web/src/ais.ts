// 쓸 수 있는 AI: 목록 받아 오기, 고른 값 기억, 상태 글 (순수 함수는 test/ais.test.ts)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Limits, type ProviderInfo, type ProviderLimits, type ProviderModel, type ProviderProblem } from './api';
import { limitGate, providerGate, type LimitGate } from '../../server/chatTypes';

export const CLAUDE = 'claude';
// info: 서버가 확인한 값. 아직 못 받았으면 null (이름·모델은 지난번에 본 것)
export interface Ai { id: string; name: string; models: ProviderModel[]; effortSelect: boolean; info: ProviderInfo | null }
export interface Ais {
  list: Ai[];
  checking: boolean;
  warnings: string[];              // 어느 AI 에도 붙일 수 없는 설정 경고(통째로 버린 파일)
  error: string | null;            // 목록을 못 받았다(서버가 답하지 않음). 이때는 보내기를 막지 않는다
  of(id: string): Ai;
  recheck(): void;                 // 새로 확인한다. 확인하는 중이면 그것이 끝난 뒤에 한 번 더
  reload(): void;                  // 서버가 가진 값만 조용히 다시 읽는다(채팅이 시작돼 모델 목록을 알게 됐을 때)
}

// 화면에서는 줄여 부른다. 나머지는 서버가 준 이름
export const aiName = (id: string, name?: string): string => (id === CLAUDE ? 'Claude' : name || id);
const fromInfo = (p: ProviderInfo): Ai => ({ id: p.id, name: aiName(p.id, p.name), models: p.models, effortSelect: p.effortSelect, info: p });
const blank = (id: string, name?: string): Ai => ({ id, name: aiName(id, name), models: [], effortSelect: false, info: null });

// ── 브라우저에 남기는 것 ──
const read = (k: string): string => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 저장 못 해도 동작 */ } };

// 확인이 끝나기 전에도 고를 수 있게 지난번 목록을 쓴다. 처음이면 앱에 들어 있는 둘. 상태는 남기지 않는다(그사이 바뀐다)
const SEEN = 'plenum.ais';
const isModel = (m: any): m is ProviderModel => !!m && typeof m.id === 'string' && typeof m.label === 'string' && typeof m.isDefault === 'boolean' && Array.isArray(m.efforts) && m.efforts.every((e: unknown) => typeof e === 'string');
export function seenList(raw: string): Ai[] {
  try {
    const v = JSON.parse(raw);
    const list = (Array.isArray(v) ? v : []).filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string')
      .map((x): Ai => ({ ...blank(x.id, x.name), models: Array.isArray(x.models) ? x.models.filter(isModel) : [], effortSelect: x.effortSelect === true }));
    if (list.length) return list;
  } catch { /* 없거나 깨짐 */ }
  return [blank(CLAUDE), blank('codex', 'Codex')];
}

const PICKED = 'plenum.chat.ai';
export const savedAi = () => read(PICKED);
export const saveAi = (id: string) => write(PICKED, id);
// 고른 적이 없으면 바로 쓸 수 있는 첫 번째. 고른 것이 있으면 지금 안 되더라도 그것(왜 안 되는지 보인다)
export const pickAi = (list: Ai[], saved: string): Ai => list.find((a) => a.id === saved) ?? list.find((a) => a.info && !a.info.problem) ?? list[0];

// 모델·노력도는 AI 마다 따로. Claude 는 전부터 쓰던 이름 그대로
const choiceKey = (what: 'model' | 'effort', id: string) => `plenum.chat.${what}${id === CLAUDE ? '' : `.${id}`}`;
export const savedChoice = (what: 'model' | 'effort', id: string) => read(choiceKey(what, id));
export const saveChoice = (what: 'model' | 'effort', id: string, v: string) => write(choiceKey(what, id), v);

const CLAUDE_MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export interface Choices { models: { id: string; label: string | null }[]; efforts: string[]; model: string; effort: string } // label null = 화면이 줄여 쓴다. '' = 기본
// 고를 수 있는 것과 지금 고른 것. 목록에 없어진 값은 기본('')으로 본다.
// claudeEffort: 이 claude 가 --effort 를 아는지
export function choicesOf(ai: Ai, want: { model: string; effort: string }, claudeEffort: boolean): Choices {
  const claude = ai.id === CLAUDE;
  const models = claude ? CLAUDE_MODELS.map((id) => ({ id, label: null })) : ai.models.map((m) => ({ id: m.id, label: m.label }));
  const model = models.some((m) => m.id === want.model) ? want.model : '';
  const picked = ai.models.find((m) => (model ? m.id === model : m.isDefault));
  const efforts = claude ? (claudeEffort ? CLAUDE_EFFORTS : []) : ai.effortSelect ? picked?.efforts ?? [] : [];
  return { models, efforts, model, effort: efforts.includes(want.effort) ? want.effort : '' };
}

// ── 한도 ──
export type AiLimits = Record<string, ProviderLimits>;
export const gateOf = (id: string, limits: Limits | null, others: AiLimits, now: number): LimitGate => (id === CLAUDE ? limitGate(limits, now) : providerGate(others[id], now));
// 카드에 쓸 첫 한도. 다시 채워질 시각이 지난 값은 옛것이라 쓰지 않는다
export function firstLimit(id: string, limits: Limits | null, others: AiLimits, now: number): { label: string; pct: number } | null {
  const fresh = (at: number | null) => at === null || at * 1000 > now;
  if (id === CLAUDE) { const w = limits?.fiveHour; return w && fresh(w.resetsAt) ? { label: '5시간', pct: w.pct } : null; }
  const m = others[id]?.meters.find((x) => x.usedPct !== null && fresh(x.resetsAt));
  return m ? { label: m.label, pct: m.usedPct! } : null;
}

// ── 상태 글 ──
export const PROBLEM: Record<ProviderProblem, string> = { 'not-installed': '안 깔림', 'old-version': '업데이트 필요', login: '로그인 필요', failed: '확인하지 못함' };
export function statusText(ai: Ai, checking: boolean, gate: LimitGate, limit: { label: string; pct: number } | null): string {
  if (!ai.info || ai.info.problem) return checking ? '확인하는 중…' : ai.info?.problem ? PROBLEM[ai.info.problem] : '확인하지 못함';
  if (gate.kind === 'blocked') return '한도를 다 씀';
  return limit ? `준비됨. ${limit.label} 한도 ${Math.round(limit.pct)}% 씀` : '준비됨';
}

// 다시 확인하면(로그인했을 수 있다) onReady 로 세션 목록·한도도 새로 읽는다
export function useAis(onReady: () => void): Ais {
  const [list, setList] = useState<Ai[]>(() => seenList(read(SEEN)));
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const busy = useRef(false);
  const again = useRef(false);
  const ready = useRef(onReady);
  ready.current = onReady;
  const put = useCallback(({ providers, warnings: w }: { providers: ProviderInfo[]; warnings?: string[] }) => {
    setWarnings(w ?? []);
    if (!providers.length) return;
    setError(null);
    setList(providers.map(fromInfo));
    write(SEEN, JSON.stringify(providers.map(({ id, name, models, effortSelect }) => ({ id, name, models, effortSelect }))));
  }, []);
  const check = useCallback(async (fresh: boolean) => {
    // 도는 확인은 그사이 바뀐 것(로그인)을 못 봤을 수 있다 → 버리지 않고 끝난 뒤 한 번 더. 여러 번 와도 한 번
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    setChecking(true);
    do {
      again.current = false;
      try { put(await api.providers(fresh)); ready.current(); } catch (e: any) { setError(e.message); }
      fresh = true;
    } while (again.current);
    busy.current = false;
    setChecking(false);
  }, [put]);
  useEffect(() => { void check(false); }, [check]);
  const recheck = useCallback(() => { void check(true); }, [check]);
  const reload = useCallback(() => { if (!busy.current) api.providers().then((r) => { if (!busy.current) put(r); }).catch(() => {}); }, [put]);
  return useMemo(() => ({ list, checking, warnings, error, recheck, reload, of: (id: string) => list.find((a) => a.id === id) ?? blank(id) }), [list, checking, warnings, error, recheck, reload]);
}
