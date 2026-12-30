// 선 아이콘 (장식이라 aria-hidden)
const P = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': true } as const;
export const Plus = () => <svg {...P}><path d="M12 5v14M5 12h14" /></svg>;
export const Warn = () => <svg {...P} width={16} height={16} style={{ flex: '0 0 auto', marginTop: 2, color: 'var(--fg-warn)' }}><path d="M12 3l9 16H3z" /><path d="M12 10v4M12 17h.01" /></svg>;
export const Close = () => <svg {...P} width={16} height={16}><path d="M6 6l12 12M18 6L6 18" /></svg>;
