// 설치 파일 만들기: 레포에서 돌아가는 데 필요한 것만 stage/ 에 모으고 electron-builder 로 묶는다. 결과는 out/.
//   node build.mjs            Windows 설치 파일 out/Plenum-Setup-<버전>.exe (Windows 에서. 다른 OS 는 NSIS 단계에 wine 이 있어야 한다)
//   node build.mjs --dir      설치 파일 없이 이 OS 의 폴더만 (out/win-unpacked · out/linux-unpacked). --dir --win 이면 어디서든 Windows 폴더
//   node build.mjs --stage    stage/ 까지만
// stage/ 는 레포와 폴더 모양이 같아야 한다: 서버가 import.meta.url 로 dist·providers·vendor·compiler/lib 를 찾는다.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname, root = path.join(here, '..'), app = path.join(root, 'app');
const stage = path.join(here, 'stage'), out = path.join(here, 'out');
const flags = process.argv.slice(2);
const bad = flags.find((f) => !['--dir', '--win', '--stage'].includes(f));
if (bad) throw new Error(`모르는 인자: ${bad}`);
const read = (f) => fs.readFileSync(f, 'utf8');
const json = (f) => JSON.parse(read(f));
const { version, dependencies } = json(path.join(app, 'package.json'));

// ── 모으기 ──
// fs.cpSync 는 Windows 한글 경로에서 파일을 안 만든 적이 있어 쓰지 않는다
function copy(from, to, keep = () => true) {
  if (fs.statSync(from).isDirectory()) { for (const n of fs.readdirSync(from).sort()) copy(path.join(from, n), path.join(to, n), keep); return; }
  if (!keep(from) || from.endsWith('.map')) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}
const put = (rel, keep) => copy(path.join(root, rel), path.join(stage, rel), keep);
const node = (cwd, ...args) => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' });

fs.rmSync(stage, { recursive: true, force: true });
node(app, path.join(app, 'node_modules', 'vite', 'bin', 'vite.js'), 'build');
node(here, path.join(app, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json');
put('app/server', (f) => !f.endsWith('.ts'));   // tsc 가 안 옮기는 것(asnode.js, 훅의 .cmd·.cjs)
for (const d of ['app/dist', 'app/providers', 'app/vendor', 'compiler/lib', 'node_modules/js-yaml', 'node_modules/argparse', 'desktop/preload.cjs', 'LICENSE']) put(d);
copy(path.join(here, 'icon', 'icon.png'), path.join(stage, 'desktop', 'icon.png'));
const write = (rel, v) => fs.writeFileSync(path.join(stage, rel), typeof v === 'string' ? v : JSON.stringify(v, null, 2) + '\n');
// 루트에는 type 을 적지 않는다: compiler/ 는 CommonJS 다
write('package.json', { name: 'plenum', productName: 'Plenum', version, description: 'Plenum', author: 'KJH-code', license: 'MIT', main: 'desktop/main.js', dependencies: { 'js-yaml': json(path.join(root, 'node_modules', 'js-yaml', 'package.json')).version } });
write('app/package.json', { name: 'plenum-app', version, private: true, type: 'module' });
write('desktop/package.json', { private: true, type: 'module' });

// ── 남의 코드의 라이선스 글 ── 모르는 것이 들어오거나 글이 없으면 여기서 멈춘다
const NOT_SHIPPED = ['loose-envify', 'js-tokens']; // react 의 의존성이지만 빌드 때만 쓰여 dist 에 안 들어간다
const packages = new Map();                        // 이름 → 폴더
const walk = (names, modules) => {
  for (const n of names) {
    if (packages.has(n) || NOT_SHIPPED.includes(n)) continue;
    const dir = path.join(modules, n);
    packages.set(n, dir);
    walk(Object.keys(json(path.join(dir, 'package.json')).dependencies ?? {}), modules);
  }
};
walk(Object.keys(dependencies), path.join(app, 'node_modules'));
walk(fs.readdirSync(path.join(stage, 'node_modules')), path.join(root, 'node_modules'));
const notices = [];
const notice = (name, file) => {
  const text = fs.existsSync(file) ? read(file).trim() : '';
  if (!text) throw new Error(`라이선스 글이 없다: ${name} (${file})`);
  notices.push(`${'='.repeat(78)}\n${name}\n${'='.repeat(78)}\n\n${text}\n`);
};
for (const [n, dir] of packages) notice(`${n} ${json(path.join(dir, 'package.json')).version}`, path.join(dir, 'LICENSE'));
for (const v of fs.readdirSync(path.join(app, 'vendor')).sort()) for (const f of ['LICENSE', 'THIRD-PARTY.txt']) notice(`${v} (${f})`, path.join(app, 'vendor', v, f));
notice('IBM Plex Sans KR (글꼴)', path.join(app, 'web', 'src', 'fonts', 'LICENSE.txt'));
write('THIRD-PARTY.txt', `Plenum 에 들어 있는 다른 사람의 코드와 글꼴의 라이선스 글이다.\nElectron 과 Chromium 의 것은 프로그램 폴더의 LICENSE.electron.txt 와 LICENSES.chromium.html 에 있다.\n\n${notices.join('\n')}`);

// ── 확인 ── 있어야 할 것이 있고, 들어가면 안 되는 것이 없다
const staged = fs.readdirSync(stage, { recursive: true }).map((f) => f.split(path.sep).join('/')).filter((f) => fs.statSync(path.join(stage, f)).isFile());
for (const f of ['desktop/main.js', 'desktop/server.js', 'desktop/preload.cjs', 'app/server/start.js', 'app/server/provider/asnode.js', 'app/server/hook/plenum-hook.cmd', 'app/server/hook/hook.cjs', 'app/dist/index.html', 'app/providers/codex.json', 'app/vendor/codex-acp/index.js', 'compiler/lib/kit.js']) {
  if (!staged.includes(f)) throw new Error(`stage 에 없다: ${f}`);
}
const wrong = staged.filter((f) => /\.(ts|tsx|map)$|(^|\/)(test|e2e|fixtures)\//.test(f));
if (wrong.length) throw new Error(`설치 파일에 들어가면 안 된다: ${wrong.join(', ')}`);
console.log(`stage: 파일 ${staged.length}개, ${(staged.reduce((n, f) => n + fs.statSync(path.join(stage, f)).size, 0) / 1e6).toFixed(1)}MB`);
if (flags.includes('--stage')) process.exit(0);

// ── 묶기 ──
const { Arch, build, Platform } = await import('electron-builder');
const dirOnly = flags.includes('--dir');
const win = !dirOnly || flags.includes('--win') || process.platform === 'win32';
await build({
  targets: (win ? Platform.WINDOWS : Platform.LINUX).createTarget(dirOnly ? 'dir' : 'nsis', Arch.x64),
  projectDir: here, publish: 'never',
  config: {
    appId: 'io.github.kjhcode.plenum', // main.ts 의 APP_ID 와 같다
    productName: 'Plenum', electronVersion: json(path.join(here, 'package.json')).devDependencies.electron,
    directories: { app: stage, output: out }, files: ['**/*'],
    // asar 로 묶지 않는다: 플러그인 스크립트(앱 밖의 node)가 $PLENUM_APP_DIR/providers/ 를 읽고, 어댑터(vendor/codex-acp)와 asnode.js 를 파일로 띄운다
    asar: false,
    npmRebuild: false, electronLanguages: ['ko', 'en-US'], publish: null,
    electronFuses: {
      runAsNode: true,                               // 켬: 어댑터·컴파일러·폴더 훅을 Plenum.exe 로 돌린다(컴퓨터에 node 가 없다)
      enableNodeCliInspectArguments: false,          // 디버거로 메인에 들어와 열쇠를 읽지 못하게
      enableNodeOptionsEnvironmentVariable: false,   // NODE_OPTIONS 로 다른 코드를 끼워 넣지 못하게
      enableCookieEncryption: true,                  // 우리 쿠키는 저장하지 않지만, 생기더라도 평문으로 두지 않는다
      grantFileProtocolExtraPrivileges: false,       // file:// 화면을 안 쓴다
      enableEmbeddedAsarIntegrityValidation: false, onlyLoadAppFromAsar: false, // asar 가 없다. 켜면 앱이 안 뜬다
      loadBrowserProcessSpecificV8Snapshot: false,   // 따로 만든 스냅숏이 없다. 켜면 앱이 안 뜬다
    },
    win: { icon: path.join(here, 'icon', 'icon.ico') }, // 서명하지 않는다(인증서 없음)
    linux: { icon: path.join(here, 'icon', 'icon.png'), category: 'Development' },
    nsis: {
      oneClick: true, perMachine: false,             // 묻지 않고, 관리자 권한 없이, 이 사용자만
      createDesktopShortcut: true, createStartMenuShortcut: true, runAfterFinish: true,
      deleteAppDataOnUninstall: false,               // 설정(%APPDATA%\plenum)은 남긴다
      artifactName: 'Plenum-Setup-${version}.${ext}', differentialPackage: false, installerLanguages: ['ko_KR', 'en_US'],
    },
  },
});
if (!dirOnly) {
  const file = path.join(out, `Plenum-Setup-${version}.exe`), data = fs.readFileSync(file);
  // 만들다 실패하면 160KB 짜리 껍데기만 남는다
  if (data.length < 50e6) throw new Error(`설치 파일이 너무 작다(${data.length}바이트): 만들다 만 것이다`);
  console.log(`${path.basename(file)}  ${(data.length / 1e6).toFixed(1)}MB  SHA256 ${createHash('sha256').update(data).digest('hex')}`);
}
