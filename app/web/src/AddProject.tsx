import { useEffect, useRef, useState } from 'react';
import { api, type Detection } from './api';
import { NotGitNotice, ParentRepoNotice } from './common';
import { desktop } from './desktop';
import { Close } from './icons';

const gitText = (d: Detection) => (!d.exists ? '폴더 없음' : d.git === 'none' ? '아님' : d.git === 'empty' ? '커밋 없음' : `있음 · ${d.branch || '브랜치 없음'}`);

export function AddProject({ hasKit, onClose, onAdded }: { hasKit: boolean; onClose: () => void; onAdded: () => void }) {
  const [tab, setTab] = useState<'github' | 'local'>('local');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 로컬
  const [path, setPath] = useState('');
  const [name, setName] = useState('');
  const [found, setFound] = useState<{ path: string; name: string; detection: Detection } | null>(null);
  // GitHub
  const [url, setUrl] = useState('');
  const [target, setTarget] = useState<{ dest: string; exists: boolean; receiving: boolean } | null>(null);

  useEffect(() => { setError(null); }, [tab]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  // 이 레포를 이미 받는 중이면(받다가 새로고침했을 때) 끝날 때까지 본다. 다 받았으면 목록에 들어가 있다. 폴더만 남았으면 받다 만 것이다
  const receiving = !busy && !!target?.receiving;
  const added = useRef(onAdded);
  added.current = onAdded;
  useEffect(() => {
    if (!receiving) return;
    const t = setInterval(() => void api.cloneTarget(url).then((r) => { if (r.receiving) return; if (r.listed) added.current(); else setTarget(r); }).catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [receiving, url]);

  const inspect = async (dir = path) => {
    setError(null); setFound(null);
    try { const r = await api.inspect(dir); setFound(r); setName(r.name); } catch (e: any) { setError(e.message); }
  };
  const pick = async () => {
    try { const dir = await desktop!.pickFolder(); if (dir) { setPath(dir); await inspect(dir); } } catch (e: any) { setError(e.message); }
  };
  const checkUrl = async (u: string) => {
    setUrl(u); setTarget(null); setError(null);
    if (!u.trim()) return;
    try { setTarget(await api.cloneTarget(u)); } catch (e: any) { setError(e.message); }
  };
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      if (tab === 'local') await api.addLocal(found ? found.path : path, name || undefined);
      else await api.addGitHub(url);
      onAdded();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const canSubmit = !busy && (tab === 'local' ? !!found && found.detection.exists : !!target && !target.exists);

  const byHand = (
    <div className="form-row">
      <label className="field">폴더 경로
        <input className="input mono" value={path} onChange={(e) => { setPath(e.target.value); setFound(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') void inspect(); }} placeholder="C:\Users\…\프로젝트 폴더" />
      </label>
      <button type="button" className="btn" onClick={() => void inspect()} disabled={!path.trim()}>확인</button>
    </div>
  );
  return (
    <div className="dialog-backdrop" role="presentation">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="add-title">
        <div className="dhead">
          <h1 id="add-title">프로젝트 추가</h1>
          <button type="button" className="btn ghost" aria-label="닫기" onClick={onClose} disabled={busy}><Close /></button>
        </div>
        <div className="tabs" role="tablist" aria-label="추가 방법">
          <button type="button" role="tab" className="tab" aria-selected={tab === 'github'} onClick={() => setTab('github')}>GitHub에서</button>
          <button type="button" role="tab" className="tab" aria-selected={tab === 'local'} onClick={() => setTab('local')}>로컬 폴더에서</button>
        </div>
        <div className="dbody">
          {tab === 'local' ? (
            <>
              {desktop ? (
                <>
                  <div className="row-wrap"><button type="button" className="btn" onClick={() => void pick()} disabled={busy}>폴더 고르기</button>{found && <span className="mono hint">{found.path}</span>}</div>
                  <details><summary className="hint">경로를 직접 적기</summary>{byHand}</details>
                </>
              ) : byHand}
              {found && (
                <>
                  <section aria-label="감지 결과" className="detect">
                    <div><span>git</span><b>{gitText(found.detection)}</b></div>
                    <div><span>GitHub</span>{found.detection.github ? `${found.detection.github.owner}/${found.detection.github.repo}` : '없음'}</div>
                    <div><span>CLAUDE.md</span>{found.detection.hasClaudeMd ? '있음' : '없음'}</div>
                    <div><span>.claude/</span>{found.detection.hasClaudeDir ? '있음' : '없음'}</div>
                  </section>
                  {hasKit && found.detection.exists && found.detection.git === 'none' && <NotGitNotice />}
                  {found.detection.exists && found.detection.git === 'none' && found.detection.parentRepo && <ParentRepoNotice parent={found.detection.parentRepo} />}
                  <label className="field">표시 이름
                    <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                </>
              )}
            </>
          ) : (
            <>
              <label className="field">GitHub 레포 주소
                <input className="input mono" value={url} onChange={(e) => checkUrl(e.target.value)} placeholder="https://github.com/<owner>/<repo>" />
              </label>
              {target && (
                <div className="detect one">
                  <div><span>clone 위치</span><span className="mono">{target.dest}</span></div>
                  {target.receiving ? <div role="status">지금 받는 중이다. 다 받으면 목록에 들어간다.</div> : target.exists && <div className="error">이 폴더가 이미 있다. 로컬 폴더로 추가하거나 설정 › 일반에서 clone 폴더를 바꾼다.</div>}
                </div>
              )}
              <span className="hint">비공개 레포는 이 PC의 git 자격 증명으로 받는다.</span>
            </>
          )}
          {busy && tab === 'github' && <p className="hint" role="status">clone 중…</p>}
          {error && <p className="error" role="alert">{error}</p>}
        </div>
        <div className="dfoot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>취소</button>
          <button type="button" className="btn primary" onClick={submit} disabled={!canSubmit}>{tab === 'github' ? 'clone 후 추가' : '추가'}</button>
        </div>
      </div>
    </div>
  );
}
