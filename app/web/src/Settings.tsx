import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { Ais, AiLimits } from './ais';
import { api, type Limits, type Project, type Settings, type Versions } from './api';
import { GitBadges, subtitle, VersionBar } from './common';
import { Helpers } from './Helpers';
import { href } from './route';
import { InstallPanel } from './InstallPanel';
import { AiSettings } from './Setup';
import { ProjectMenu, type ProjectHost } from './ProjectMenu';
import { Workers, type Drafts } from './WorkerEdit';

const CATS: [id: string, label: string][] = [
  ['general', '일반'], ['projects', '프로젝트'], ['ai', 'AI 연결'], ['helpers', '맡길 AI'], ['kit', 'kit'], ['workers', 'kit 워커'],
];
// kit 은 개발자만 쓴다. 경로를 저장한 적이 없으면(아직 모를 때도) 숨기고, 주소로 바로 왔을 때만 그 분류를 보인다
const isKit = (id: string) => id === 'kit' || id === 'workers';
export const catsFor = (kitPath: string | null | undefined, cat: string) => CATS.filter(([id]) => !isKit(id) || !!kitPath || id === cat);

export function SettingsPage({ cat: wanted, onChanged, versions, refreshVersions, drafts, setDrafts, projects, host, onAdd, menu, ais, limits, aiLimits }: {
  cat: string; onChanged: () => void; versions: Versions | null; refreshVersions: () => void;
  drafts: Drafts; setDrafts: Dispatch<SetStateAction<Drafts>>;
  projects: Project[] | null; host: ProjectHost; onAdd: () => void; menu: ReactNode;
  ais: Ais; limits: Limits | null; aiLimits: AiLimits;
}) {
  const cat = CATS.some(([id]) => id === wanted) ? wanted : 'general'; // 모르는 분류 주소면 일반
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.settings().then(setSettings).catch((e) => setError(e.message)); }, []);
  const save = async (patch: Partial<Settings>) => {
    const s = await api.saveSettings(patch);
    setSettings(s);
    onChanged();
  };
  return (
    <div className="settings">
      <header className="set-head">
        {menu}
        <nav aria-label="설정 분류">
          {catsFor(settings?.kitRepoPath, cat).map(([id, label]) => <a key={id} href={href.settings(id)} aria-current={cat === id ? 'page' : undefined}>{label}</a>)}
        </nav>
        {settings?.kitRepoPath && <VersionBar v={versions} />}
      </header>
      <main>
        {error && <p className="error">{error}</p>}
        {cat === 'general' && settings && <General s={settings} save={save} />}
        {cat === 'projects' && <Projects projects={projects} host={host} onAdd={onAdd} />}
        {cat === 'ai' && <AiSettings ais={ais} />}
        {cat === 'helpers' && <Helpers ais={ais} limits={limits} aiLimits={aiLimits} />}
        {cat === 'kit' && settings && <KitSettings s={settings} save={save} v={versions} refreshVersions={refreshVersions} />}
        {cat === 'workers' && settings && <Workers kitPath={settings.kitRepoPath} versions={versions} refreshVersions={refreshVersions} drafts={drafts} setDrafts={setDrafts} />}
      </main>
    </div>
  );
}

function PathField({ label, value, onSave, hint, mono = true }: { label: string; value: string; onSave: (v: string) => Promise<void>; hint?: string; mono?: boolean }) {
  const [v, setV] = useState(value);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  useEffect(() => setV(value), [value]);
  return (
    <div className="set-field narrow">
      <div className="form-row">
        <label className="field">{label}
          <input className={`input${mono ? ' mono' : ''}`} value={v} onChange={(e) => { setV(e.target.value); setMsg(null); }} />
        </label>
        <button type="button" className="btn" disabled={v === value || !v.trim()} onClick={async () => {
          try { await onSave(v); setMsg({ kind: 'ok', text: '저장했다' }); } catch (e: any) { setMsg({ kind: 'error', text: e.message }); }
        }}>저장</button>
      </div>
      {hint && <div className="hint">{hint}</div>}
      {msg && <div className={msg.kind === 'error' ? 'error' : 'hint'} role="status">{msg.text}</div>}
    </div>
  );
}

function General({ s, save }: { s: Settings; save: (p: Partial<Settings>) => Promise<void> }) {
  return (
    <>
      <h1>일반</h1>
      <PathField label="GitHub clone 폴더" value={s.cloneDir} onSave={(v) => save({ cloneDir: v })} hint="GitHub 주소로 추가하면 이 폴더 아래 <레포 이름>으로 clone한다" />
      <PathField label="외부 에디터 명령" value={s.editorCommand} onSave={(v) => save({ editorCommand: v })} hint="폴더 경로를 인자로 받는 명령. VS Code는 code" mono={false} />
      <p className="hint">설정 파일: <span className="mono">{s.configDir}</span></p>
      <details className="set-dev">
        <summary>개발자용</summary>
        <p className="hint">Claude Code 플러그인(kit)을 직접 만드는 사람만 쓴다. <a href={href.settings('kit')}>kit 레포 연결</a></p>
      </details>
    </>
  );
}

function Projects({ projects, host, onAdd }: { projects: Project[] | null; host: ProjectHost; onAdd: () => void }) {
  return (
    <>
      <div className="title-row plist-head">
        <h1>프로젝트</h1>
        <button type="button" className="btn" onClick={onAdd}>프로젝트 추가</button>
      </div>
      {!projects && <p className="hint">불러오는 중…</p>}
      {projects?.length === 0 && <p className="muted">아직 프로젝트가 없다.</p>}
      {!!projects?.length && (
        <ul className="plist">
          {projects.map((p) => (
            <li key={p.id} data-testid="tile">
              <div className="pinfo">
                <div className="pname"><b>{p.name}</b><GitBadges p={p} /></div>
                <div className="hint">{subtitle(p)}</div>
                <div className="hint mono" data-testid="project-path">{p.path}</div>
              </div>
              <a className="btn ghost" href={href.newSession(p.id)}>새 세션</a>
              <ProjectMenu p={p} host={host} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function KitSettings({ s, save, v, refreshVersions }: { s: Settings; save: (p: Partial<Settings>) => Promise<void>; v: Versions | null; refreshVersions: () => void }) {
  return (
    <>
      <h1>kit</h1>
      <PathField label="kit 레포 경로" value={s.kitRepoPath ?? ''} onSave={(val) => save({ kitRepoPath: val })}
        hint="kit 레포를 clone한 폴더의 전체 경로 (kit/kit.yaml 과 build/claude-code/ 가 있어야 한다). owner/repo·상대 경로는 받지 않는다" />
      {v && <VersionDetail v={v} refreshVersions={refreshVersions} />}
    </>
  );
}

function VersionDetail({ v, refreshVersions }: { v: Versions; refreshVersions: () => void }) {
  // 반영을 누른 뒤 같음이 돼도 결과는 보이게: 한 번 version-differs였으면 패널을 남긴다
  const [showInstall, setShowInstall] = useState(v.status === 'version-differs');
  useEffect(() => { if (v.status === 'version-differs') setShowInstall(true); }, [v.status]);
  const row = (label: string, side: Versions['source'], problem: string | null) => (
    <div><span>{label}</span>{side
      ? <span className="mono">{side.version} · 파일 {side.files} · 해시 {side.hash ? side.hash.slice(0, 12) : '없음'}{side.crFiles > 0 ? ` · CRLF 파일 ${side.crFiles}` : ''}<br />{side.path}</span>
      : <span>{problem || '모름'}</span>}</div>
  );
  const crSide = v.source && v.installed ? (v.source.crFiles > 0 ? 'source' : v.installed.crFiles > 0 ? 'installed' : null) : null;
  return (
    <section aria-label="소스와 설치본" className="stack">
      <h2>소스와 설치본</h2>
      <div className="detect one">
        {row('소스', v.source, v.sourceProblem)}
        {row('설치본', v.installed, v.installedProblem)}
      </div>
      {v.status === 'eol-differs' && (
        <div className="notice" role="note" data-testid="eol-notice">
          <div>
            <b>줄바꿈(CRLF/LF)만 다르다 — 내용은 같다</b>
            {crSide === 'source' ? (
              <>
                <div>소스(kit 레포 클론)에 CRLF 파일이 {v.source!.crFiles}개 있다. <code>.gitattributes</code>가 생기기 전에 받은 Windows 클론에서 생긴다. kit 레포에서 커밋 안 한 변경이 없는지 확인한 뒤:</div>
                <pre className="doc">{'git status\ngit rm -r -q --cached .\ngit reset -q --hard'}</pre>
                <div className="hint">git reset --hard 는 커밋 안 한 변경을 지운다. git status 가 깨끗할 때만.</div>
              </>
            ) : crSide === 'installed' ? (
              <>
                <div>설치본에 CRLF 파일이 {v.installed!.crFiles}개 있다. 설치본을 다시 받는다:</div>
                <pre className="doc">{`claude plugin marketplace update kjh-code\nclaude plugin update ${v.plugin}@kjh-code`}</pre>
              </>
            ) : <div>어느 쪽에 CR이 있는지 모른다</div>}
          </div>
        </div>
      )}
      {v.status === 'content-differs' && <p className="hint">버전은 같은데 파일 내용이 다르다. 소스를 고친 뒤 버전을 안 올렸거나, 설치본이 옛 커밋이다.</p>}
      {v.status === 'version-differs' && <p className="hint">설치본({v.installed?.version ?? '모름'})이 소스({v.source?.version ?? '모름'})와 다르다. 아래 버튼이 두 명령을 차례로 돌린다.</p>}
      {showInstall && <InstallPanel plugin={v.plugin} onFinished={refreshVersions} />}
    </section>
  );
}
