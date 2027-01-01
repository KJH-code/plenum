// Plenum 을 윈도우 프로그램으로 열었을 때만 있는 것(desktop/ 의 preload 가 넣는다). 브라우저에서는 null
export interface PlenumDesktop { pickFolder(): Promise<string | null> } // 고르면 절대 경로, 취소하면 null
declare global { interface Window { plenumDesktop?: PlenumDesktop } }

export const desktop: PlenumDesktop | null = (typeof window !== 'undefined' && window.plenumDesktop) || null;
