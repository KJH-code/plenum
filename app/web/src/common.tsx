import type { Project, Versions } from './api';
import { href } from './route';

// AI 표시: 색 + 모양. 모르는 AI(설정 파일로 더한 것)는 빈 동그라미. name 을 주면 화면 읽기가 읽는다
const SHAPES = new Map([
  ['claude', <circle cx="8" cy="8" r="6" fill="var(--ai-claude)" />],
  ['codex', <rect x="2.5" y="2.5" width="11" height="11" rx="2" fill="var(--ai-codex)" />],
  ['qwen', <path d="M8 1.5 14.5 8 8 14.5 1.5 8z" fill="var(--ai-qwen)" />],
  ['agy', <path d="M8 2 14.5 13.5h-13z" fill="var(--ai-agy)" />],
]);
export function AiMark({ ai, name, size = 12 }: { ai: string; name?: string; size?: number }) {
  return (
    <svg className="ai-mark" data-ai={ai} width={size} height={size} viewBox="0 0 16 16" {...(name ? { role: 'img', 'aria-label': name } : { 'aria-hidden': true })}>
      {SHAPES.get(ai) ?? <circle cx="8" cy="8" r="5" fill="none" stroke="var(--fg-muted)" strokeWidth="2" />}
    </svg>
  );
}

export function subtitle(p: Project): string {
  const d = p.detection;
  if (d.github) return `GitHub · ${d.branch || '브랜치 없음'}`;
  if (!d.exists || d.git === 'none') return '로컬 폴더';   // 폴더 없음·git 아님은 배지가 말한다
  return `로컬 git · ${d.branch || '브랜치 없음'}`;
}

export function GitBadges({ p }: { p: Project }) {
  const d = p.detection;
  return (
    <>
      {!d.exists && <span className="badge bad">폴더 없음</span>}
      {d.exists && d.git === 'none' && <span className="badge warn">git 아님</span>}
      {d.exists && d.git === 'empty' && <span className="badge">커밋 없음</span>}
      {d.exists && d.git === 'none' && d.parentRepo && <span className="badge warn">상위 폴더가 레포</span>}
    </>
  );
}

// jh-kit 의 모드 이야기다. kit 레포를 설정하지 않은 사람에게는 보이지 않는다
export function NotGitNotice() {
  return (
    <div className="notice" role="note">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--fg-warn)" strokeWidth="2" aria-hidden="true" style={{ flex: '0 0 auto', marginTop: 2 }}><path d="M12 3l9 16H3z" /><path d="M12 10v4M12 17h.01" /></svg>
      <div>
        <b>git이 아니라서 절약~극한 모드는 끝까지 못 간다</b>
        <div>편집은 되지만 커밋과 검수(check)가 막힌다. 폴더에서 <code>git init</code> 을 하면 풀린다.</div>
      </div>
    </div>
  );
}

export function ParentRepoNotice({ parent, claude = true }: { parent: string; claude?: boolean }) {
  return (
    <div className="notice" role="note" data-testid="parent-repo-notice">
      <div>
        <b>이 폴더엔 .git이 없는데 상위 폴더가 git 레포다</b>
        <div>상위 레포: <span className="mono">{parent}</span>. 여기서 {claude ? 'Claude Code를 쓰면' : 'AI에게 맡기면'} 커밋·diff가 그 레포에 걸린다. 의도한 게 아니면 그 폴더의 <code>.git</code>을 확인한다.</div>
      </div>
    </div>
  );
}

export function FolderMissingNotice({ path }: { path: string }) {
  return (
    <div className="notice" role="note">
      <div>
        <b>프로젝트 폴더가 없다</b>
        <div><span className="mono">{path}</span> 폴더를 옮겼거나 지웠으면 <a href={href.settings('projects')}>설정 › 프로젝트</a>에서 빼고 다시 추가한다.</div>
      </div>
    </div>
  );
}

// 새 세션 화면의 안내(설정 › 프로젝트에는 배지만 있다). 없으면 아무것도 안 그린다. 모드 이야기는 Claude 만의 것이다
export function ProjectNotices({ p, claude, hasKit }: { p: Project; claude: boolean; hasKit: boolean }) {
  const d = p.detection;
  if (!d.exists) return <FolderMissingNotice path={p.path} />;
  if (d.git !== 'none') return null;
  return <>{claude && hasKit && <NotGitNotice />}{d.parentRepo && <ParentRepoNotice parent={d.parentRepo} claude={claude} />}</>;
}

// 소스와 설치본 버전 (설정 화면 머리)
export function VersionBar({ v }: { v: Versions | null }) {
  if (!v) return <span className="version">버전 확인 중…</span>;
  if (!v.source) {
    return <span className="version" data-testid="version"><a href={href.settings('kit')}>{v.sourceProblem || 'kit 레포 경로 지정 안 됨'}</a></span>;
  }
  const short = (h: string | null) => (h ? h.slice(0, 12) : '없음');
  const badge = {
    same: <span className="badge ok">같음</span>,
    'version-differs': <a className="badge warn" href={href.settings('kit')}>버전 다름</a>,
    'content-differs': <a className="badge warn" href={href.settings('kit')}>내용 다름</a>,
    'eol-differs': <a className="badge warn" href={href.settings('kit')}>줄바꿈만 다름</a>,
    unknown: <a className="badge" href={href.settings('kit')}>비교 못 함</a>,
  }[v.status];
  return (
    <span className="version" data-testid="version" title={`소스 ${short(v.source.hash)} · 설치본 ${v.installed ? short(v.installed.hash) : '모름'}`}>
      <span>{v.plugin}</span>
      <span>소스 <b>{v.source.version}</b></span>
      {v.installed ? <span>설치본 <b>{v.installed.version}</b></span> : <span>{v.installedProblem || '설치본 모름'}</span>}
      {badge}
    </span>
  );
}
