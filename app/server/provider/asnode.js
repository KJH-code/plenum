// 설치된 프로그램(Electron) 안에서 node 스크립트를 돌리는 첫 파일: ELECTRON_RUN_AS_NODE=1 Plenum.exe asnode.js <스크립트> …  (launch.ts asNode)
// 스크립트를 부르기 전에 세 가지를 맞춘다. 빌드가 그대로 복사하므로 .js 다
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

// 1. 스크립트가 띄우는 프로그램이 물려받으면, 그중 Electron 으로 만든 것(사용자의 앱, code)이 창 없이 node 로 켜진다
delete process.env.ELECTRON_RUN_AS_NODE;

// 2. [exe, asnode.js, 스크립트, …] → [exe, 스크립트, …]
process.argv.splice(1, 1);

// 3. Plenum.exe 는 콘솔이 없다. 콘솔 프로그램(codex.exe 등)을 그냥 띄우면 검은 창이 새로 뜬다. 부른 쪽이 정했으면 그대로 둔다
// 옵션은 (명령, 인자?, 옵션?, 콜백?)에서 인자 배열 다음 자리다. exec 류는 인자 배열이 없다
function hidden(args, hasList) {
  const out = [...args];
  const at = hasList && (Array.isArray(out[1]) || (out[1] == null && out.length > 2)) ? 2 : 1;
  const given = out[at];
  if (given != null && typeof given !== 'object') out.splice(at, 0, { windowsHide: true }); // 콜백이 바로 왔다
  else out[at] = { ...given, windowsHide: given?.windowsHide ?? true };
  return out;
}
for (const [name, hasList] of Object.entries({ spawn: true, spawnSync: true, execFile: true, execFileSync: true, fork: true, exec: false, execSync: false })) {
  const real = childProcess[name];
  const custom = real[promisify.custom];
  childProcess[name] = Object.assign(function (...args) { return real.apply(this, hidden(args, hasList)); },
    custom ? { [promisify.custom]: (...args) => custom(...hidden(args, hasList)) } : {});
}
syncBuiltinESMExports();

await import(pathToFileURL(process.argv[1]).href);
