// 설치·로그인 단추와 진행. 첫 화면, 설정 › AI 연결, AI 를 못 쓸 때의 안내(AiPick.tsx)가 같이 쓴다.
// 로그인 화면은 여기에 만들지 않는다: 새로 열린 창에서 그 회사의 프로그램이 직접 한다
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { api, type Project } from './api';
import type { Ai, Ais } from './ais';
import { AiMark } from './common';
import { desktop } from './desktop';
import { aiState, elapsed, hasButtons, isRunning, isSetupAi, jobOf, nextStep, NO_SETUP, SetupContext, useBackCheck, type SetupAi } from './setupState';

export const DOCS: Record<string, string> = { claude: 'https://code.claude.com/docs', codex: 'https://developers.openai.com/codex/cli' };
const GIT_PAGE = 'https://git-scm.com/downloads';
// 무엇이 있어야 하는지. 공식 문서에서 확인한 것만(2026-12-31: code.claude.com/docs/en/setup, developers.openai.com/codex/auth)
const NEEDS: Record<SetupAi, string> = { claude: 'Claude 유료 구독이 있어야 한다. 무료 계정으로는 안 된다.', codex: 'ChatGPT 계정으로 로그인한다.' };

// 1초마다 바뀌는 글은 화면 읽기가 저절로 읽지 않는다(role=timer)
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <span role="timer">{elapsed(now - since)}</span>;
}

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="btn small" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); } catch { setDone(false); } }}>{done ? '복사함' : '복사'}</button>;
}

const VERB = { 'not-installed': '설치', 'old-version': '업데이트', login: '로그인', failed: '다시 설치' } as const;
// 지금 할 일 단추 하나. 설치하는 동안은 걸린 시간과 취소
export function AiButton({ ai, primary = false }: { ai: Ai; primary?: boolean }) {
  const s = useContext(SetupContext);
  if (!hasButtons(s, ai.id)) return null;
  const id = ai.id, job = jobOf(s, id), problem = ai.info?.problem;
  if (job?.state === 'running') return <><span className="s-now" data-testid="installing">설치하는 중… <Elapsed since={job.startedAt} /></span><button type="button" className="btn" aria-label={`${ai.name} 설치 취소`} onClick={s.cancel}>취소</button></>;
  if (!problem || (s.settling && s.info!.job?.tool === id)) return null;
  if (problem === 'failed' && !ai.info!.installed) return null; // Plenum 쪽 파일이 없는 것이다. AI 를 다시 깔아도 그대로다
  const again = problem !== 'login' && problem !== 'failed' && (job?.state === 'failed' || job?.state === 'cancelled');
  return (
    <button type="button" className={`btn${primary && !(again && job.stuck) ? ' primary' : ''}`} aria-label={`${ai.name} ${VERB[problem]}${again ? ' 다시 하기' : ''}`} disabled={problem !== 'login' && isRunning(s)}
      onClick={() => (problem === 'login' ? s.login(id) : s.install(id))}>{again ? '다시 하기' : VERB[problem]}</button>
  );
}

// 단추 아래에 붙는 것: 진행 안내, 열린 창 안내, 안 된 이유
export function AiMore({ ai }: { ai: Ai }) {
  const s = useContext(SetupContext);
  if (!hasButtons(s, ai.id)) return null;
  const job = jobOf(s, ai.id), problem = ai.info?.problem;
  if (job?.state === 'running') return <div className="s-more hint">몇 분 걸릴 수 있다. 다른 화면에 가 있어도 계속된다.</div>;
  const bad = job && problem && problem !== 'login' && !s.settling && (job.state === 'failed' || job.state === 'cancelled') ? job : null;
  const error = s.error?.tool === ai.id ? s.error.text : null;
  const opened = (problem === 'login' || !problem) && s.opened === ai.id;   // 준비됨이어도 다시 로그인할 수 있다
  if (!bad && !error && !opened) return null;
  return (
    <div className="s-more">
      {opened && <p data-testid="login-opened" role="status">새로 열린 창에서 로그인한다. 끝나면 여기로 돌아온다.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {bad?.state === 'cancelled' && <p className="muted">{bad.message}</p>}
      {bad?.state === 'failed' && (
        <div className="s-failed" data-testid="install-failed">
          <p className="error">{bad.message}</p>
          <details><summary>설치 프로그램이 남긴 글</summary><pre className="doc raw">{bad.output || '남긴 글이 없다'}</pre></details>
          <details open={bad.stuck === 'by-hand'}>
            <summary>직접 해 보기</summary>
            <p className="muted">시작 메뉴에서 PowerShell을 찾아 열고, 이 줄을 붙여 넣은 뒤 Enter를 누른다.</p>
            <div className="s-cmd"><code className="cmd">{bad.manual}</code><Copy text={bad.manual} /></div>
          </details>
        </div>
      )}
    </div>
  );
}

const OPEN = { kind: 'open' } as const;
// relogin: 준비됨이어도 다시 로그인할 수 있게 한다. 만료된 로그인은 확인할 때는 멀쩡해 보인다(로그인 파일이 그대로 있다)
function AiRows({ ais, primary = [], relogin = false }: { ais: Ais; primary?: SetupAi[]; relogin?: boolean }) {
  const s = useContext(SetupContext);
  return (
    <ul className="s-rows" aria-label="AI 목록" data-checking={ais.checking}>
      {ais.list.map((a) => {
        const problem = a.info?.problem ?? null, running = jobOf(s, a.id)?.state === 'running', mine = hasButtons(s, a.id);
        return (
          <li key={a.id} className="s-row" data-testid="ai-row" data-ai={a.id} data-problem={problem ?? ''}>
            <AiMark ai={a.id} size={16} />
            <div className="s-what">
              <b>{a.name}</b>
              {!running && <span className="s-st" data-testid="ai-state">{aiState(s, a, ais.checking, OPEN, null)}</span>}
              {problem && isSetupAi(a.id) && <div className="hint">{NEEDS[a.id]}</div>}
              {problem && !running && s.info && (!mine || problem === 'old-version') && <div className="hint">{a.info!.hint}{!mine && DOCS[a.id] && problem !== 'login' && <> <a href={DOCS[a.id]} target="_blank" rel="noreferrer">설치 안내</a></>}</div>}
              {problem === 'failed' && mine && <div className="hint">{failedHint(a)}</div>}
            </div>
            <div className="s-acts">
              <AiButton ai={a} primary={primary.some((id) => id === a.id)} />
              {relogin && mine && a.info && !problem && !running && <button type="button" className="btn ghost" aria-label={`${a.name} 다시 로그인`} onClick={() => s.login(a.id as SetupAi)}>다시 로그인</button>}
            </div>
            <AiMore ai={a} />
          </li>
        );
      })}
    </ul>
  );
}
// 서버의 안내는 터미널을 아는 사람에게 하는 말로 끝난다. 이유만 남긴다
export const failedHint = (a: Ai): string => (a.info?.hint ?? '').replace(/\. 터미널에서 .*$/s, '. 잠시 뒤 다시 확인하고, 그래도 안 되면 다시 설치한다');

const Recheck = ({ ais }: { ais: Ais }) => <button type="button" className="btn ghost" disabled={ais.checking} onClick={ais.recheck}>{ais.checking ? '확인하는 중…' : '다시 확인'}</button>;
const anyProblem = (ais: Ais) => ais.list.some((a) => a.info?.problem) || !!ais.error;

// ── 첫 화면: 프로젝트가 하나도 없을 때 ──
export function StartPage({ ais, menu, onAdd, onAdded }: { ais: Ais; menu: ReactNode; onAdd(): void; onAdded(p: Project): void }) {
  const s = useContext(SetupContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useBackCheck(anyProblem(ais), ais.recheck);
  const next = nextStep(ais.list, s);
  const pick = async () => {
    if (!desktop) return onAdd();
    setBusy(true); setError(null);
    try {
      const dir = await desktop.pickFolder();
      if (dir) onAdded(await api.addLocal(dir));
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <main className="pmain s-start">
      <div className="bar-top only-menu">{menu}</div>
      <div className="s-inner">
        <h1>두 가지만 하면 시작할 수 있다</h1>
        <section aria-labelledby="s-ai">
          <div className="s-head"><h2 id="s-ai">1. AI 연결하기</h2><Recheck ais={ais} /></div>
          <p className="muted">둘 중 하나만 있으면 된다. 나머지는 나중에 설정에서 더할 수 있다.</p>
          {ais.error && <p className="error" role="alert">AI 상태를 확인하지 못했다. {ais.error}</p>}
          <AiRows ais={ais} primary={next === 'folder' ? [] : next} />
        </section>
        <section aria-labelledby="s-folder">
          <h2 id="s-folder">2. 폴더 고르기</h2>
          <p className="muted">AI가 일할 폴더를 고른다. 새 폴더를 만들어서 골라도 된다.</p>
          <div><button type="button" className={`btn big${next === 'folder' ? ' primary' : ''}`} disabled={busy} onClick={() => void pick()}>폴더 고르기</button></div>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      </div>
    </main>
  );
}

// ── 설정 › AI 연결 ──
export function AiSettings({ ais }: { ais: Ais }) {
  const s = useContext(SetupContext);
  const noGit = s.info?.git === false;
  const { recheck } = ais;
  useEffect(() => { recheck(); }, [recheck]);   // 대화하다가 로그인이 풀려서 왔을 수 있다
  useBackCheck(anyProblem(ais) || noGit, recheck);
  const error = s.error?.tool === 'git' ? s.error.text : null;
  return (
    <>
      <div className="title-row plist-head"><h1>AI 연결</h1><Recheck ais={ais} /></div>
      {ais.error && <p className="error" role="alert">AI 상태를 확인하지 못했다. {ais.error}</p>}
      <div className="narrow"><AiRows ais={ais} relogin /></div>
      <div className="narrow">
        <h2>함께 쓰는 프로그램</h2>
        <ul className="s-rows" aria-label="함께 쓰는 프로그램">
          <li className="s-row" data-testid="git-row">
            <div className="s-what">
              <b>git</b>
              <span className="s-st">{!s.info ? '확인하는 중…' : s.info === NO_SETUP.info ? '모름' : noGit ? '없음' : '있음'}</span>
              <div className="hint">파일이 바뀐 기록을 남기는 프로그램이다. 없으면 복사본에서 맡기기와 GitHub 레포 받기가 안 된다.</div>
            </div>
            {noGit && s.info!.canRun && <div className="s-acts"><button type="button" className="btn" aria-label="git 설치" disabled={isRunning(s)} onClick={() => s.install('git')}>설치</button></div>}
            {noGit && (
              <div className="s-more">
                {s.opened === 'git' && <p role="status">새로 열린 창에서 설치한다. 묻는 것에 답하고, 끝나면 여기로 돌아온다.</p>}
                {error && <p className="error" role="alert">{error}</p>}
                <a href={GIT_PAGE} target="_blank" rel="noreferrer">직접 받기</a>
              </div>
            )}
          </li>
        </ul>
      </div>
    </>
  );
}
