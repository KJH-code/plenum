import type { LimitWindow, Limits } from './api';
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

function Bar({ name, w, receivedAt }: { name: string; w: LimitWindow; receivedAt: number }) {
  const pct = Math.max(0, Math.min(100, w.pct));
  const full = w.status === 'rejected' || w.pct >= 100;
  const when = [w.resetsAt ? `${clock(w.resetsAt)}에 다시 채워진다` : '다시 채워지는 시각은 모른다', `${clock(Math.floor(receivedAt / 1000))} 기준`].join(' · ');
  return (
    <div className="lim" data-testid={`limit-${name}`} title={when}>
      <AiMark />
      <span className="lim-name">Claude {name}</span>
      <span className="lim-track" role="meter" aria-label={`Claude ${name} 한도 사용량`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <span className={`lim-fill${full ? ' full' : ''}`} style={{ width: `${pct}%` }} />
      </span>
      <b className={full ? 'bad-text' : undefined}>{Math.round(w.pct)}%</b>
      <span className="sr-only">{when}</span>
    </div>
  );
}

// 더 늦게 받은 값만 남긴다. 다시 붙은 채팅이 옛 한도 이벤트를 재생해도 새 값을 덮지 않는다
export const newerLimits = (cur: Limits | null, next: Limits | null): Limits | null => (next && (!cur || next.receivedAt > cur.receivedAt) ? next : cur);

export function LimitsBar({ limits }: { limits: Limits | null }) {
  const five = limits?.fiveHour, week = limits?.sevenDay;
  return (
    <div className="lims" role="group" aria-label="한도">
      {limits && five && <Bar name="5시간" w={five} receivedAt={limits.receivedAt} />}
      {limits && week && <Bar name="주간" w={week} receivedAt={limits.receivedAt} />}
      {!five && !week && <div className="lim"><AiMark /><span className="lim-name">Claude 한도</span><span className="lim-none">첫 답을 받으면 보인다</span></div>}
    </div>
  );
}
