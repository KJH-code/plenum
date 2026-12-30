// AI 고르기 카드(새 세션 화면)와, 고른 AI 를 못 쓸 때 무엇을 하면 되는지
import type { Limits, ProviderProblem } from './api';
import { CLAUDE, firstLimit, gateOf, PROBLEM, statusText, type Ai, type AiLimits, type Ais } from './ais';
import { AiMark } from './common';

export function AiPicker({ ais, picked, limits, aiLimits, onPick }: { ais: Ais; picked: string; limits: Limits | null; aiLimits: AiLimits; onPick(id: string): void }) {
  const now = Date.now();
  return (
    <div className="ai-cards" role="radiogroup" aria-labelledby="ai-title" data-checking={ais.checking}>
      {ais.list.map((a) => (
        <label key={a.id} className="ai-card" data-testid="ai-card" data-ai={a.id} data-problem={a.info?.problem ?? ''}>
          <input type="radio" name="ai" value={a.id} checked={a.id === picked} onChange={() => onPick(a.id)} aria-label={a.name} aria-describedby={`ai-st-${a.id}`} />
          <span className="ai-card-name"><AiMark ai={a.id} size={16} />{a.name}</span>
          <span id={`ai-st-${a.id}`} className="ai-card-st">{statusText(a, ais.checking, gateOf(a.id, limits, aiLimits, now), firstLimit(a.id, limits, aiLimits, now))}</span>
        </label>
      ))}
    </div>
  );
}

const INSTALL: Record<string, string> = { [CLAUDE]: 'https://code.claude.com/docs', codex: 'https://developers.openai.com/codex/cli' };
const MORE: Record<ProviderProblem, string | null> = {
  'not-installed': '설치했는데도 그대로면 Plenum을 껐다 켠다.',
  'old-version': null,
  login: 'Windows에서는 시작 메뉴의 PowerShell이 터미널이다. 로그인하고 이 창으로 돌아오면 저절로 다시 확인한다.',
  failed: null,
};
export const PROBLEM_ID = 'ai-problem';
// problem 이 없으면 목록 자체를 못 받은 것(ais.error)
export function AiProblem({ ai, ais }: { ai: Ai; ais: Ais }) {
  const problem = ai.info?.problem ?? null;
  const link = problem === 'not-installed' || problem === 'old-version' ? INSTALL[ai.id] : undefined;
  return (
    <div id={PROBLEM_ID} className="notice ai-problem" role="alert" data-testid="ai-problem" data-problem={problem ?? ''}>
      <div data-testid={ai.id === CLAUDE && problem === 'not-installed' ? 'no-claude' : undefined}>
        <b>{problem ? `${ai.name} — ${PROBLEM[problem]}` : 'AI 상태를 확인하지 못했다'}</b>
        <div>{problem ? ai.info!.hint : ais.error}</div>
        {problem && (MORE[problem] || link) && <div className="ai-more">{MORE[problem]}{link && <> <a href={link} target="_blank" rel="noreferrer">설치 안내</a></>}</div>}
      </div>
      <button type="button" className="btn small" disabled={ais.checking} onClick={ais.recheck}>{ais.checking ? '확인하는 중…' : '다시 확인'}</button>
    </div>
  );
}
