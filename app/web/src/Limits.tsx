import type { LimitWindow, Limits, ProviderMeter } from './api';
import type { AiLimits, Ais } from './ais';
import { CLAUDE } from './ais';
import { AiMark } from './common';
export { limitGate } from '../../server/chatTypes';

// 유닉스 초 → "HH:MM" (오늘이 아니면 "MM-DD HH:MM")
export function clock(sec: number, now = Date.now()): string {
  const d = new Date(sec * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return new Date(now).toDateString() === d.toDateString() ? hm : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`;
}
export const windowName = (w: string) => (w === 'five_hour' ? '5시간' : w === 'seven_day' ? '주간' : w);

// 한도 신호는 왔지만 리셋 시각을 모를 때(limitGate warn) 입력창 위에 보이는 줄. 서버 경고(같은 말로 시작)와 겹치면 하나만
export const LIMIT_WARN = '사용 한도에 걸렸다는 신호가 왔지만 리셋 시각을 모른다';

const whenText = (resetsAt: number | null, receivedAt: number) => [resetsAt ? `${clock(resetsAt)}에 다시 채워진다` : '다시 채워지는 시각은 모른다', `${clock(Math.floor(receivedAt / 1000))} 기준`].join(' · ');
function Bar({ ai = CLAUDE, label, name, w, receivedAt }: { ai?: string; label?: string; name: string; w: LimitWindow; receivedAt: number }) {
  const pct = Math.max(0, Math.min(100, w.pct));
  const full = w.status === 'rejected' || w.pct >= 100;
  const when = whenText(w.resetsAt, receivedAt);
  const text = label ?? `Claude ${name}`;
  return (
    <div className="lim" data-testid={`limit-${name}`} title={`${label ? `${label} · ` : ''}${when}`}>
      <AiMark ai={ai} />
      <span className="lim-name ell">{text}</span>
      <span className="lim-track" role="meter" aria-label={`${text} 한도 사용량`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <span className={`lim-fill${full ? ' full' : ''}`} style={{ width: `${pct}%` }} />
      </span>
      <b className={full ? 'bad-text' : undefined}>{Math.round(w.pct)}%</b>
      <span className="sr-only">{when}</span>
    </div>
  );
}

// 더 늦게 받은 값만 남긴다. 다시 붙은 채팅이 옛 한도 이벤트를 재생해도 새 값을 덮지 않는다
export const newerLimits = <T extends { receivedAt: number }>(cur: T | null, next: T | null): T | null => (next && (!cur || next.receivedAt > cur.receivedAt) ? next : cur);

// Claude 가 아닌 AI 의 칸. 어댑터가 준 이름에 AI 이름이 이미 있으면 또 붙이지 않는다. 쓴 양을 모르면 막대 없이 말로
export const meterName = (ai: string, label: string) => (label.toLowerCase().startsWith(ai.toLowerCase()) ? label : `${ai} ${label}`);
function Meter({ ai, name, m, receivedAt }: { ai: string; name: string; m: ProviderMeter; receivedAt: number }) {
  const label = meterName(name, m.label), id = `${ai}-${m.id}`;
  if (m.usedPct !== null) return <Bar ai={ai} name={id} label={label} w={{ pct: m.usedPct, resetsAt: m.resetsAt, status: m.status }} receivedAt={receivedAt} />;
  return <div className="lim" data-testid={`limit-${id}`} title={`${label} · ${whenText(m.resetsAt, receivedAt)}`}><AiMark ai={ai} /><span className="lim-name ell">{label}</span><span className={m.status === 'rejected' ? 'bad-text' : 'lim-none'}>{m.status === 'rejected' ? '다 씀' : '모름'}</span></div>;
}

export function LimitsBar({ limits, others, ais }: { limits: Limits | null; others: AiLimits; ais: Ais }) {
  const five = limits?.fiveHour, week = limits?.sevenDay;
  return (
    <div className="lims" role="group" aria-label="한도">
      {limits && five && <Bar name="5시간" w={five} receivedAt={limits.receivedAt} />}
      {limits && week && <Bar name="주간" w={week} receivedAt={limits.receivedAt} />}
      {!five && !week && ais.of(CLAUDE).info?.problem !== 'not-installed' && <div className="lim"><AiMark ai={CLAUDE} /><span className="lim-name">Claude 한도</span><span className="lim-none">첫 답을 받으면 보인다</span></div>}
      {ais.list.filter((a) => a.id !== CLAUDE).flatMap((a) => (others[a.id]?.meters ?? []).map((m) => <Meter key={`${a.id}-${m.id}`} ai={a.id} name={a.name} m={m} receivedAt={others[a.id].receivedAt} />))}
    </div>
  );
}
