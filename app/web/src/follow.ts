// 대화 스크롤 판단 (순수 함수): 맨 아래에 있을 때만 새 글을 따라간다
export interface Box { scrollTop: number; scrollHeight: number; clientHeight: number }
export interface Follow { stuck: boolean; top: number }

export const NEAR = 32; // 이만큼 안쪽이면 맨 아래로 본다
export const atBottom = (b: Box): boolean => b.scrollHeight - b.clientHeight - b.scrollTop <= NEAR;

// 스크롤된 뒤: 맨 아래면 따라가고, 위로 올렸으면 멈춘다. 올리지 않았는데 멀어진 것(글이 늘었거나 칸이 줄어듦)은 그대로 둔다
export function afterScroll(f: Follow, b: Box): Follow {
  return { top: b.scrollTop, stuck: atBottom(b) || (f.stuck && b.scrollTop >= f.top) };
}

// 카드까지 내려갈 자리: 카드 윗부분이 보이는 곳까지, 끝을 넘지 않는다. cardTop 은 스크롤 내용 안의 위치
export const cardScroll = (b: Box, cardTop: number, gap = 16): number => Math.max(0, Math.min(b.scrollHeight - b.clientHeight, cardTop - gap));
