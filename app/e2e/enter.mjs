// 진짜 서버(main.ts)를 띄우는 테스트·스크립트가 열쇠로 들어가는 한곳. smoke.mjs 가 tsx 없이 돌아서 .mjs 다(타입은 enter.d.mts).
// 서버 출력에서 주소를 읽는다. 줄이 다 오지 않았으면 null
export function addressIn(out) {
  const m = /Plenum: ((http:\/\/127\.0\.0\.1:\d+)\/\?k=([\w-]+))\s/.exec(out);
  return m && { url: m[1], base: m[2], key: m[3] };
}
// 주소를 열어 받은 쿠키. 요청의 Cookie 헤더에 그대로 넣는다
export async function enter(url) {
  const res = await fetch(url, { redirect: 'manual' });
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (res.status !== 303 || !cookie) throw new Error(`열쇠 주소로 못 들어갔다 (${res.status})`);
  return cookie;
}
