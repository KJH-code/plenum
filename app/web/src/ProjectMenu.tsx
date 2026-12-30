// 프로젝트 ⋯ 메뉴 (왼쪽 목록과 설정 › 프로젝트가 같이 쓴다). 결과 알림과 CLAUDE.md 창은 App 이 그린다
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKey } from 'react';
import { api, type Project } from './api';
import { Close } from './icons';

export interface ProjectHost {
  say(kind: 'ok' | 'error', text: string): void;
  showDoc(p: Project, text: string): void;
  removed(p: Project): void;
}
interface Action { label: string; off: string | null; run?: () => Promise<void>; link?: string }

function actionsOf(p: Project, host: ProjectHost): Action[] {
  const d = p.detection;
  const noDir = d.exists ? null : '폴더 없음';
  const act = (f: () => Promise<void>) => async () => { try { await f(); } catch (e: any) { host.say('error', e.message); } };
  return [
    { label: '폴더 열기', off: noDir, run: act(async () => { await api.openFolder(p.id); host.say('ok', '폴더를 열었다'); }) },
    { label: '외부 에디터로 열기', off: noDir, run: act(async () => { await api.openEditor(p.id); host.say('ok', '에디터를 열었다'); }) },
    { label: 'GitHub에서 보기', off: d.github ? null : '원격 없음', link: d.github?.url },
    { label: 'CLAUDE.md 보기', off: d.hasClaudeMd ? null : '없음', run: act(async () => host.showDoc(p, (await api.claudeMd(p.id)).text)) },
    { label: '목록에서 빼기', off: null, run: act(async () => {
      if (!window.confirm(`"${p.name}"을 목록에서 뺄까? 폴더는 지우지 않는다.`)) return;
      await api.remove(p.id);
      host.removed(p);
    }) },
  ];
}

const MENU_W = 240;
export function ProjectMenu({ p, host }: { p: Project; host: ProjectHost }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = (focus: boolean) => { setOpen(false); setPos(null); if (focus) btn.current?.focus(); };

  // 목록이 스크롤 칸 안이라 잘리지 않게 화면 기준으로 놓는다. 아래가 모자라면 위로
  useLayoutEffect(() => {
    if (!open || !btn.current || !menu.current) return;
    const b = btn.current.getBoundingClientRect(), h = menu.current.offsetHeight;
    const top = b.bottom + 4 + h > window.innerHeight ? Math.max(8, b.top - 4 - h) : b.bottom + 4;
    setPos({ left: Math.max(8, Math.min(b.left, window.innerWidth - MENU_W - 8)), top });
  }, [open]);
  const placed = pos !== null;
  useEffect(() => { if (placed) menu.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus(); }, [placed]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { const t = e.target as Node; if (!menu.current?.contains(t) && !btn.current?.contains(t)) close(false); };
    const gone = () => close(false);
    // 단추가 움직이는 스크롤만 닫는다. 대화 칸이 새 글을 따라 내려가는 것은 상관없다
    const scrolled = (e: Event) => { if ((e.target as Node).contains(btn.current)) close(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', gone);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('scroll', scrolled, true); window.removeEventListener('resize', gone); };
  }, [open]);

  const onKey = (e: ReactKey) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (i + 1) % items.length, ArrowUp: (i - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); items[to]?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') close(true);
  };

  return (
    <>
      <button ref={btn} type="button" className="icon-btn" aria-label={`${p.name} 메뉴`} aria-haspopup="menu" aria-expanded={open} onClick={() => (open ? close(false) : setOpen(true))}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" /></svg>
      </button>
      {open && (
        <div ref={menu} className="menu" role="menu" aria-label={`${p.name} 메뉴`} onKeyDown={onKey} style={{ width: MENU_W, ...(pos ?? { left: 0, top: 0, visibility: 'hidden' }) }}>
          {actionsOf(p, host).map((a) => (a.link && !a.off
            ? <a key={a.label} role="menuitem" tabIndex={-1} className="menu-item" href={a.link} target="_blank" rel="noreferrer" onClick={() => close(true)}>{a.label}</a>
            : (
              <button key={a.label} type="button" role="menuitem" tabIndex={-1} className="menu-item" aria-disabled={a.off !== null}
                onClick={() => { if (a.off) return; close(true); void a.run?.(); }}>
                {a.label}{a.off && <span className="why">{a.off}</span>}
              </button>
            )))}
        </div>
      )}
    </>
  );
}

export function DocDialog({ name, text, onClose }: { name: string; text: string; onClose(): void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" role="presentation" onClick={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="CLAUDE.md" onClick={(e) => e.stopPropagation()}>
        <div className="dhead"><h1>CLAUDE.md · {name}</h1><button ref={first} type="button" className="btn ghost" aria-label="닫기" onClick={onClose}><Close /></button></div>
        <div className="dbody"><pre className="doc">{text}</pre></div>
      </div>
    </div>
  );
}
