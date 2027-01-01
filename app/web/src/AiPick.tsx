// AI 고르기 카드(새 세션 화면)와, 고른 AI 를 못 쓸 때 무엇을 하면 되는지
import { useContext, useState } from 'react';
import type { Limits, ProviderProblem } from './api';
import { CLAUDE, firstLimit, gateOf, PROBLEM, type Ai, type AiLimits, type Ais } from './ais';
import { AiMark } from './common';
import type { Lost } from './lookup';
import { AiButton, AiMore, DOCS, failedHint } from './Setup';
import { aiState, hasButtons, SetupContext, workText } from './setupState';

// labelId: 묶음의 이름이 있는 곳. off: 고를 수 없는 AI(맡길 AI 등록에서만 쓴다)
export function AiPicker({ ais, picked, limits, aiLimits, onPick, labelId = 'ai-title', off }: { ais: Ais; picked: string; limits: Limits | null; aiLimits: AiLimits; onPick(id: string): void; labelId?: string; off?: (ai: Ai) => boolean }) {
  const setup = useContext(SetupContext);
  const now = Date.now();
  // 설정 파일에서 버린 칸 등. 쓰는 데는 지장이 없어서 조용히 둔다
  const warnings = [...ais.list.flatMap((a) => (a.info?.warnings ?? []).map((w) => `${a.name} 설정: ${w}`)), ...ais.warnings];
  return (
    <>
      <div className="ai-cards" role="radiogroup" aria-labelledby={labelId} data-checking={ais.checking}>
        {ais.list.map((a) => (
          <label key={a.id} className="ai-card" data-testid="ai-card" data-ai={a.id} data-problem={a.info?.problem ?? ''}>
            <input type="radio" name="ai" value={a.id} checked={a.id === picked} disabled={off?.(a)} onChange={() => onPick(a.id)} aria-label={a.name} aria-describedby={`ai-st-${a.id}`} />
            <span className="ai-card-name"><AiMark ai={a.id} size={16} />{a.name}</span>
            <span id={`ai-st-${a.id}`} className="ai-card-st">{aiState(setup, a, ais.checking, gateOf(a.id, limits, aiLimits, now), firstLimit(a.id, limits, aiLimits, now))}</span>
          </label>
        ))}
      </div>
      {warnings.length > 0 && <ul className="ai-warns" aria-label="AI 설정에서 고칠 것" data-testid="ai-warnings">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
    </>
  );
}

const MORE: Record<ProviderProblem, string | null> = {
  'not-installed': '설치한 뒤에는 Plenum을 켠 창을 닫고 새 PowerShell 창에서 다시 켠다.',
  'old-version': null,
  login: 'Windows에서는 시작 메뉴의 PowerShell이 터미널이다. 로그인하고 이 창으로 돌아오면 저절로 다시 확인한다.',
  failed: null,
};
// PowerShell 이 .ps1 실행을 막아 두면 npm 으로 깐 명령이 안 된다. .cmd 는 된다
const LOGIN_CMD: Record<string, string> = { codex: 'codex.cmd login' };
// 단추가 있을 때(Windows)의 말
const BUTTON_HINT = {
  'not-installed': '설치를 누르면 만든 회사의 설치 프로그램을 받아서 깐다.',
  login: '로그인을 누르면 새 창이 열린다. 그 창에서 로그인하고 돌아오면 저절로 다시 확인한다.',
};
export const PROBLEM_ID = 'ai-problem';
// problem 이 없으면 목록 자체를 못 받은 것(ais.error)
export function AiProblem({ ai, ais, id = PROBLEM_ID }: { ai: Ai; ais: Ais; id?: string }) {
  const setup = useContext(SetupContext);
  const problem = ai.info?.problem ?? null;
  const buttons = hasButtons(setup, ai.id), work = workText(setup, ai.id);
  const knows = setup.info !== null;   // 단추가 있는지 알기 전에는 어느 쪽 말도 하지 않는다
  const more = !problem || !knows || buttons || (setup.info!.canRun && problem === 'not-installed') ? null : MORE[problem];
  const link = !buttons && knows && (problem === 'not-installed' || problem === 'old-version') ? DOCS[ai.id] : undefined;
  const hint = work ? null : !problem ? ais.error : !buttons ? knows && ai.info!.hint : problem === 'not-installed' || problem === 'login' ? BUTTON_HINT[problem] : problem === 'failed' ? failedHint(ai) : ai.info!.hint;
  return (
    <div id={id} className="notice ai-problem" data-testid="ai-problem" data-problem={problem ?? ''}>
      <div role="alert" data-testid={ai.id === CLAUDE && problem === 'not-installed' ? 'no-claude' : undefined}>
        <b>{problem ? `${ai.name} — ${work ?? PROBLEM[problem]}` : 'AI 상태를 확인하지 못했다'}</b>
        {hint && <div>{hint}</div>}
        {(more || link) && <div className="ai-more">{more}{more && problem === 'login' && LOGIN_CMD[ai.id] && <> PowerShell에서 막히면 <code>{LOGIN_CMD[ai.id]}</code></>}{link && <> <a href={link} target="_blank" rel="noreferrer">설치 안내</a></>}</div>}
      </div>
      <AiButton ai={ai} />
      <button type="button" className="btn small again" disabled={ais.checking} onClick={ais.recheck}>{ais.checking ? '확인하는 중…' : '다시 확인'}</button>
      <AiMore ai={ai} />
    </div>
  );
}

// 대화하는 중에 로그인이 풀렸다. 만료된 것은 상태를 확인해도 준비됨으로 나온다 → 확인 결과와 상관없이 단추를 준다. 단추가 없는 OS 는 대화 줄의 글이 방법을 말한다
export function LoginLost({ ai }: { ai: Ai }) {
  const s = useContext(SetupContext);
  const [went, setWent] = useState(false);   // 돌아온 뒤에도 남는다: 로그인이 됐는지는 다시 보내 봐야 안다
  if (!hasButtons(s, ai.id)) return null;
  const id = ai.id, error = s.error?.tool === id ? s.error.text : null;
  return (
    <div className="notice ai-problem" data-testid="login-lost">
      <div role="status"><b>{ai.name} — 로그인이 풀렸다</b><div>{went && !error ? '새로 열린 창에서 로그인한다. 로그인했으면 다시 보낸다.' : '로그인을 누르면 새 창이 열린다. 그 창에서 로그인하고 돌아와서 다시 보낸다.'}</div></div>
      <button type="button" className="btn" aria-label={`${ai.name} 로그인`} onClick={() => { setWent(true); s.login(id); }}>로그인</button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

// 지난 세션이 어느 AI 의 것인지 모를 때. 모르는 채로 보내면 다른 AI 로 시작되므로 보내기는 꺼져 있다
export function SessionProblem({ lost, ais, looking, onRetry }: { lost: Lost; ais: Ais; looking: boolean; onRetry(): void }) {
  if (lost.kind === 'none') return null;   // 대화 자리가 말한다
  const again: Ais = { ...ais, checking: ais.checking || looking, recheck: onRetry };
  const one = lost.why.length === 1 && lost.why[0].ai !== null ? ais.of(lost.why[0].ai) : null;
  if (one?.info?.problem) return <AiProblem ai={one} ais={again} />;
  return (
    <div id={PROBLEM_ID} className="notice ai-problem" role="alert" data-testid="session-problem">
      <div><b>어느 AI의 세션인지 확인하지 못했다</b>{[...new Set(lost.why.map((w) => w.message))].map((m) => <div key={m}>{m}</div>)}</div>
      <button type="button" className="btn small" disabled={again.checking} onClick={onRetry}>{again.checking ? '확인하는 중…' : '다시 확인'}</button>
    </div>
  );
}
