// 왼쪽 목록: 모든 프로젝트의 세션, 아래에 한도와 설정
import { useEffect, useState } from 'react';
import { SERVER_DOWN, type ActiveSession, type Project, type Versions, type WorkerRun } from './api';
import { Line } from './Cards';
import { ModelChip, workerState } from './Chat';
import { AiMark } from './common';
import { Plus } from './icons';
import { LimitsBar } from './Limits';
import type { Live } from './live';
import { ProjectMenu, type ProjectHost } from './ProjectMenu';
import { href } from './route';
import { buildRows, isPicked, visibleRows, withoutState, type Picked } from './sessionList';

// 경과 시계: 활동 폴링(2초)과 따로 1초마다 다시 그린다. 폴링 응답이 오면 그 받은 시각으로 맞춘다
// (요청 전에 잰 시각으로 그리면 방금 시작한 워커가 음수 → 0:00 에 머문다)
function WorkerLines({ workers }: { workers: WorkerRun[] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { setNow(Date.now()); }, [workers]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <ul className="alist" data-testid="activity" aria-label="작동 중인 워커">
      {workers.map((w) => (
        <li key={w.id} className="arow" data-testid="activity-row">
          <span className="aname ell" title={w.description ?? undefined}>{w.worker.replace(/^[^:]+:/, '') || '이름 모름'}</span>
          <ModelChip model={w.model} />
          {/* 이름이 잘리지 않게 도는 동안은 시간만 보인다(글은 화면 읽기용) */}
          <span className="astate">{w.state === 'running' && <span className="sr-only">실행 중 · </span>}{workerState(w, now).replace(/^실행 중 · /, '')}</span>
        </li>
      ))}
    </ul>
  );
}

// 프로젝트 머리의 짧은 표시 하나. "확인 필요"보다 눈에 띄지 않게 조용히 쓴다(배지는 새 세션 화면·설정 › 프로젝트, 자세한 안내는 새 세션 화면)
function HeadNote({ p }: { p: Project }) {
  const d = p.detection;
  if (!d.exists) return <span className="sgroup-note bad-text">폴더 없음</span>;
  return d.git === 'none' ? <span className="sgroup-note">{d.parentRepo ? '상위 폴더가 레포' : 'git 아님'}</span> : null;
}

function Group({ p, live, activity, picked, now, host }: { p: Project; live: Live; activity: ActiveSession[]; picked: Picked | null; now: number; host: ProjectHost }) {
  const [expanded, setExpanded] = useState(false);
  const g = live.sessionsOf(p.id);
  const built = buildRows(g?.sessions ?? [], g?.chats ?? [], activity, now);
  const rows = live.unsure ? withoutState(built) : built;
  const { shown, hidden } = visibleRows(rows, picked, expanded);
  const canFold = expanded && visibleRows(rows, picked, false).hidden > 0;
  return (
    <section className="sgroup" aria-label={p.name} data-testid="project-group" data-project={p.id}>
      <div className="sgroup-head">
        <h2 className="ell" title={p.path}>{p.name}</h2>
        <HeadNote p={p} />
        <span className="sgroup-acts">
          <a className="icon-btn" href={href.newSession(p.id)} aria-label={`${p.name}에 새 세션`}><Plus /></a>
          <ProjectMenu p={p} host={host} />
        </span>
      </div>
      {g?.error && <p className="error side-note" role="alert">{g.error}</p>}
      {live.ready && !rows.length && !g?.error && <p className="hint side-note">{live.loading ? '불러오는 중…' : '아직 세션이 없다'}</p>}
      <ul className="slist">
        {live.ready && shown.map((r) => (
          <li key={r.key}>
            <a className="srow" data-testid="session-row" data-sid={r.sid ?? ''} data-status={r.status.kind} title={r.title}
              href={r.chatId ? href.chat(p.id, r.chatId) : href.session(p.id, r.sid!)} aria-current={isPicked(r, picked) ? 'page' : undefined}>
              <AiMark ai={r.ai} name={live.ais.of(r.ai).name} />
              <span className="ell grow1">{r.title}</span>
              <span className={`sstate s-${r.status.kind}`}>{r.status.text}</span>
            </a>
            {r.workers.length > 0 && <WorkerLines workers={r.workers} />}
          </li>
        ))}
      </ul>
      {(hidden > 0 || canFold) && (
        <button type="button" className="more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '접기' : `더 보기 (${hidden})`}</button>
      )}
    </section>
  );
}

export function SessionSide({ live, picked, pickedProject, newHref, onNew, inSettings, versions, host }: {
  live: Live; picked: Picked | null; pickedProject: string | null; newHref: string; onNew: boolean; inSettings: boolean; versions: Versions | null; host: ProjectHost;
}) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 60000); return () => clearInterval(t); }, []); // 날짜 글자
  return (
    <>
      <div className="side-top">
        <div className="brand">Plenum</div>
        <a className="side-link" href={newHref} aria-current={onNew ? 'page' : undefined} onClick={() => { if (onNew) document.getElementById('composer')?.focus(); }}><Plus />새 세션</a>
      </div>
      <div className="side-scroll" data-testid="session-list">
        {live.down && <div className="side-warn"><Line level="error" testid="side-down">{SERVER_DOWN}</Line></div>}
        {live.listError && <div className="side-warn"><Line level="error" testid="side-error">{live.listError}</Line></div>}
        {live.projects && !live.ready && !live.down && !live.listError && <p className="hint side-note" role="status">불러오는 중…</p>}
        {!live.projects && !live.down && <p className={live.error ? 'error side-note' : 'hint side-note'} role={live.error ? 'alert' : undefined}>{live.error ?? '불러오는 중…'}</p>}
        {live.projects?.map((p) => <Group key={p.id} p={p} live={live} activity={live.activityOf(p.id)} picked={p.id === pickedProject ? picked : null} now={Date.now()} host={host} />)}
      </div>
      <div className="side-foot">
        <LimitsBar limits={live.limits} others={live.aiLimits} ais={live.ais} />
        <div className="side-set">
          <a className="side-link" href={href.settings('general')} aria-current={inSettings ? 'page' : undefined}>설정</a>
          {versions?.status === 'version-differs' && <a className="badge warn" href={href.settings('kit')}>버전 다름</a>}
        </div>
      </div>
    </>
  );
}
