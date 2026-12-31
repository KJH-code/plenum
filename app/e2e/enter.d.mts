export function addressIn(out: string): { url: string; base: string; key: string } | null;
export function enter(url: string): Promise<{ Cookie: string; 'X-Plenum-Page': string }>;
