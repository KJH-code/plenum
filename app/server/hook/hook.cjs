// 폴더 훅의 본문. 설치 프로그램에서만 plenum-hook.cmd 가 부른다(Node 가 없는 컴퓨터). 하는 일은 chat.ts 의 HOOK_CODE 와 같다:
// stdin JSON 을 읽어 "PLENUM_CWD <nonce> {c,i,t}" 한 줄을 쓰고 늘 exit 0. 깨진 입력이면 아무것도 안 쓴다
let d = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { d += c; });
process.stdin.on('end', () => {
  try {
    const j = JSON.parse(d);
    process.stdout.write(`PLENUM_CWD ${process.argv[2]} ${JSON.stringify({ c: j.cwd, i: j.tool_use_id, t: j.tool_name })}\n`);
  } catch { /* 안 쓴다 → 카드로 묻는다 */ }
  process.exit(0);
});
