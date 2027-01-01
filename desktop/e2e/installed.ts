// 포장된 프로그램을 진짜로 켜서 처음부터 끝까지 본다. 진짜 Codex 를 가짜 모델에 붙인다(로그인·과금 없음). 하나라도 틀리면 종료 코드 1.
// 쓰는 법: CODEX_PATH=<codex> npm run e2e [-- <그림 폴더>]
//   Windows: out/Plenum-Setup-<버전>.exe 를 한글 폴더에 조용히 깔고, 끝나면 지운다
//            PLENUM_E2E_INSTALL=1 이면 CODEX_PATH 없이 첫 화면의 "설치" 단추로 진짜 Codex·Claude Code 를 깐다. 이 사용자 계정과 PATH 가 바뀌므로 버릴 컴퓨터(CI)에서만 켠다
//   Linux:   out/linux-unpacked 를 그대로 켠다(npm run pack). 화면이 없으면 xvfb-run -a 를 앞에 붙인다. 설치·삭제·콘솔 창·폴더 훅은 건너뛴다
// 장면마다 함수 하나다. 새 장면은 함수를 만들어 맨 아래 차례에 끼운다.
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Page, Request } from '../../app/node_modules/playwright/index.js';
import { fakeModel, task } from '../../app/e2e/fakemodel.ts';
import { HOOK_BIN, hookCommand, newHookNonce, withHookExe } from '../../app/server/chat.ts';
import { resolveCommand } from '../../app/server/open.ts';
import { codexExe } from '../../app/server/provider/launch.ts';

const here = import.meta.dirname, app = path.join(here, '..', '..', 'app'), out = path.join(here, '..', 'out');
const { chromium } = createRequire(path.join(app, 'package.json'))('playwright') as typeof import('../../app/node_modules/playwright/index.js');
const WIN = process.platform === 'win32';
const { version } = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pass = (what: string) => console.log(`  통과: ${what}`);
const skip = (what: string, why = 'Windows 에서만') => console.log(`  건너뜀(${why}): ${what}`);
function check(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(`실패: ${what}`); pass(what); }
async function until<T>(f: () => T | Promise<T>, what: string, ms = 30000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    const v = await f();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`시간 안에 안 됨: ${what}`);
  }
}

// ── 자리 ── 이름은 모두 한글과 공백
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '홍길동 데스크톱-'))); // Windows 의 짧은 이름(RUNNER~1)을 푼다
const INSTALL = WIN && process.env.PLENUM_E2E_INSTALL === '1';
// 공식 설치 스크립트가 쓰는 폴더만 영어 이름이다: 압축을 푸는 tar 가 영어 Windows(CI)에서는 한글 경로를 못 읽는다. 한국어 Windows 는 노트북에서 본다
const plain = INSTALL ? fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.homedir(), 'plenum-install-')) : root;
const cfgDir = path.join(root, '설정'), project = path.join(root, '내 프로젝트'), codexHome = path.join(plain, 'codex-home');
// 임시 폴더는 CODEX_HOME 의 밖이다: 안이면 codex 가 --version 에도 경고를 찍고, PowerShell 5.1 의 설치 스크립트가 그것을 실패로 본다
const plainTemp = path.join(plain, 'temp');
for (const d of [cfgDir, project, codexHome, plainTemp]) fs.mkdirSync(d);
const progDir = WIN ? path.join(root, '플레넘 프로그램') : path.join(out, 'linux-unpacked');
const exe = path.join(progDir, WIN ? 'Plenum.exe' : 'plenum');
const setup = path.join(out, `Plenum-Setup-${version}.exe`);

// ── 진짜 Codex ── 껍데기(.cmd·codex.js)는 node 가 있어야 돈다 → 그 안의 본체를 쓴다
function realCodex(): string {
  const given = process.env.CODEX_PATH || resolveCommand('codex');
  if (!given) throw new Error('codex 를 못 찾았다. CODEX_PATH 에 실행 파일 경로를 넣는다');
  if (WIN) { const f = codexExe(given); if (!f) throw new Error(`codex.exe 를 못 찾았다: ${given}`); return f; }
  const real = fs.realpathSync(given);
  if (!real.endsWith('.js')) return real;
  const scope = path.resolve(path.dirname(real), '..', '..');
  const found = fs.readdirSync(scope, { recursive: true }).map(String).find((f) => /vendor\/[^/]+\/bin\/codex$/.test(f));
  if (!found) throw new Error(`codex 본체를 못 찾았다: ${scope}`);
  return path.join(scope, found);
}
const CODEX_RELEASE = '0.180.0'; // 공식 스크립트가 이 환경 변수를 보고 그 버전을 깐다. test.yml 의 것과 같은 버전
const codex = INSTALL ? path.join(process.env.LOCALAPPDATA!, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe') : realCodex();
// 설치 단추가 놓는 bin 은 CODEX_HOME 의 packages 로 이어진 폴더다. Windows 는 어느 쪽 이름으로든 알려 준다
const codexAt = INSTALL ? [codex, path.join(codexHome, 'packages')] : [codex];

// ── 포트 ── 실제처럼 정해진 번호를 쓰고 모든 장면이 같은 것을 쓴다. 나가는 연결이 쓰는 번호대(32768~)는 피한다
async function freePort(): Promise<number> {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 10000);
    if (await new Promise<boolean>((r) => { const s = net.createServer().once('error', () => r(false)).listen(port, '127.0.0.1', () => s.close(() => r(true))); })) return port;
  }
}
const PORT = await freePort();

// ── 환경 ── PATH 에서 node 가 있는 폴더를 모두 뺀다: 친구의 컴퓨터에는 Node 가 없다. 설치 단추를 볼 때는 codex·claude 도
const absent = INSTALL ? ['node', 'codex', 'claude'] : ['node'];
function appEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const drop = /^(NODE_.*|ELECTRON_.*|PLENUM_.*|OPENAI_API_KEY|CODEX_.*|ANTHROPIC_.*|no_proxy)$/i;
  for (const [k, v] of Object.entries(process.env)) if (!drop.test(k) && k.toUpperCase() !== 'PATH') env[k] = v;
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter((d) => d && !absent.some((n) => ['', '.exe', '.cmd'].some((x) => fs.existsSync(path.join(d, n + x)))));
  return { ...env, PATH: dirs.join(path.delimiter), PLENUM_CONFIG_DIR: cfgDir, PLENUM_PORT: String(PORT), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: codexHome, ...(INSTALL ? { CODEX_RELEASE, TEMP: plainTemp, TMP: plainTemp } : { CODEX_PATH: codex }), NO_BROWSER: '1', NO_PROXY: '127.0.0.1,localhost' };
}
const env = appEnv();

// ── 프로세스 ──
interface Proc { pid: number; cmd: string }
function powershell(script: string): string {
  // 한글이 깨지지 않게 출력을 UTF-8 바이트로 쓴다
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$s = @(& { ${script} }) -join [char]10; $b = [Text.Encoding]::UTF8.GetBytes($s); $o = [Console]::OpenStandardOutput(); $o.Write($b, 0, $b.Length)`], { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true });
}
function processes(): Proc[] {
  const text = WIN
    ? powershell("Get-CimInstance Win32_Process | ForEach-Object { '' + $_.ProcessId + ' ' + $_.ExecutablePath + ' ' + $_.CommandLine }")
    : execFileSync('ps', ['-eww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return text.split(/\r?\n/).flatMap((l) => { const m = /^\s*(\d+) (.*)$/.exec(l); return m ? [{ pid: Number(m[1]), cmd: m[2].trim() }] : []; });
}
const before = new Set(processes().map((p) => p.pid));
// 프로그램 폴더에서 뜬 것과 Codex 본체. 시작 전부터 있던 것과 껍데기(xvfb-run)는 뺀다
const left = () => processes().filter((p) => !before.has(p.pid) && [exe, ...codexAt].some((f) => p.cmd.startsWith(f) || p.cmd.startsWith(`"${f}"`)));
const plenums = () => left().filter((p) => p.cmd.includes(exe));
const servers = () => plenums().filter((p) => p.cmd.includes('node.mojom.NodeService'));
const adapters = () => plenums().filter((p) => p.cmd.includes('--plenum-chat='));
const codexes = () => left().filter((p) => codexAt.some((f) => p.cmd.includes(f)));
const listening = (port: number) => new Promise<boolean>((r) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });

// ── 켜기 ──
interface App { child: ChildProcess; page: Page; exited: Promise<number | null>; drop(): Promise<void> }
const now: { app: App | null } = { app: null };   // 지금 켜져 있는 것(끝낼 때 치운다)
const started: ChildProcess[] = [];
const rootArgs = !WIN && process.getuid!() === 0 ? ['--no-sandbox'] : [];   // Chromium 은 root 로는 샌드박스 없이만 뜬다
function launch(...args: string[]) {
  const child = spawn(exe, [...rootArgs, ...args], { env, stdio: 'ignore' });
  started.push(child);
  return { child, exited: new Promise<number | null>((r) => child.once('exit', (c) => r(c))) };
}
async function open(samePort = true): Promise<App> {
  const portFile = path.join(cfgDir, 'window', 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  const { child, exited } = launch('--remote-debugging-port=0');
  const port = await until(() => {
    if (child.exitCode !== null) throw new Error(`프로그램이 바로 끝났다 (코드 ${child.exitCode})`);
    try { return Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]); } catch { return 0; }
  }, '프로그램이 켜짐');
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = await until(() => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith('http://127.0.0.1:')), '창이 서버의 화면을 연다', 40000);
  if (samePort) check(base(page) === `http://127.0.0.1:${PORT}`, `정해진 포트로 켜진다 (${base(page)})`);
  return now.app = { child, page, exited, drop: () => browser.close().catch(() => {}) };
}
const base = (page: Page) => new URL(page.url()).origin;
const serverPid = () => JSON.parse(fs.readFileSync(path.join(cfgDir, 'server.json'), 'utf8')).pid as number;
// 창 안에서 부른다: 열쇠가 붙는지까지 같이 본다
const api = (page: Page, method: string, url: string, body?: unknown) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u!, { method: m!, headers: { 'X-Plenum': '1', 'Content-Type': 'application/json' }, body: b });
  return { status: r.status, body: await r.json() };
}, [method, url, body === undefined ? undefined : JSON.stringify(body)] as const);
const shot = async (page: Page, name: string) => { if (shots) { await page.evaluate(() => document.fonts.ready); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };
// 창 테두리와 제목 줄까지. 화면이 없는 컴퓨터면 못 찍는다(검사는 계속)
function deskShot(name: string) {
  if (!WIN || !shots) return;
  try { powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height; $g = [System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save('${path.join(shots, `${name}.png`).replace(/'/g, "''")}')`); } catch (e: any) { console.log(`  (화면을 못 찍었다: ${String(e.message).split('\n')[0]})`); }
}

// ── 장면 ──
async function install() {
  console.log('설치');
  if (!WIN) { skip('설치 파일로 조용히 깔기'); check(fs.existsSync(exe), `포장된 폴더가 있다: ${exe}`); return; }
  // /D= 는 맨 뒤, 따옴표 없이. NSIS 가 그 뒤를 통째로 경로로 읽는다
  const r = spawnSync(setup, ['/S', `/D=${progDir}`], { windowsVerbatimArguments: true, stdio: 'ignore', timeout: 300000 });
  check(r.status === 0 && fs.existsSync(exe), '한글 폴더에 조용히 깔린다');
  check(!left().length, '조용히 깔면 저절로 켜지지 않는다');
}

const csEnv = { ...process.env, ...(process.env.RUNNER_TEMP ? { TEMP: process.env.RUNNER_TEMP, TMP: process.env.RUNNER_TEMP } : {}) }; // Add-Type 의 C# 컴파일러가 한글 임시 폴더에서 틀릴 수 있다

// 보이는 콘솔 창을 계속 훑는다. 돌려주는 함수를 부르면 그동안 본 것을 준다
async function watchConsoles(): Promise<() => string[]> {
  if (!WIN) return () => [];
  const script = path.join(root, 'watch.ps1');
  fs.writeFileSync(script, `
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Wins {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetClassNameW(IntPtr h, [MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static List<string> Consoles() {
    var l = new List<string>();
    EnumWindows((h, p) => {
      var s = new StringBuilder(256); GetClassNameW(h, s, 256); var c = s.ToString();
      if (IsWindowVisible(h) && (c == "ConsoleWindowClass" || c == "CASCADIA_HOSTING_WINDOW_CLASS")) { uint pid; GetWindowThreadProcessId(h, out pid); l.Add(h + " " + c + " pid " + pid); }
      return true; }, IntPtr.Zero);
    return l;
  }
}
'@
$seen = @{}
foreach ($w in [Wins]::Consoles()) { $seen[$w] = 1 }
[Console]::Out.WriteLine('ready')
while ($true) { foreach ($w in [Wins]::Consoles()) { if (-not $seen[$w]) { $seen[$w] = 1; [Console]::Out.WriteLine($w) } }; Start-Sleep -Milliseconds 40 }
`);
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: csEnv,
  });
  started.push(child);
  let text = '';
  child.stdout.on('data', (d) => { text += d; });
  const lines = () => text.split(/\r?\n/).filter(Boolean).slice(1);
  await until(() => text.includes('ready'), '창 훑기 준비', 60000);
  // 훑기가 정말 잡는지: 일부러 콘솔 창을 하나 띄운다
  spawn('cmd.exe', ['/d', '/c', 'ping -n 4 127.0.0.1 >nul'], { detached: true, windowsHide: false, stdio: 'ignore' });
  await until(() => lines().length, '일부러 띄운 콘솔 창을 알아본다', 20000);
  pass('콘솔 창 훑기가 일부러 띄운 창을 잡는다');
  await sleep(5000);
  const known = lines().length;
  return () => { if (child.exitCode !== null) throw new Error('창 훑기가 끝나 버렸다'); return lines().slice(known); };
}

async function firstScreen({ page }: App) {
  console.log('첫 화면');
  await page.locator('#root > *').first().waitFor();
  check(await page.getByTestId('no-key').count() === 0, '열쇠를 묻지 않고 첫 화면이 뜬다');
  check((await api(page, 'GET', '/api/settings')).body.configDir === cfgDir, '설정 폴더가 한글 경로 그대로다');
  const seen = await page.evaluate(() => ({ storage: JSON.stringify({ ...localStorage, ...sessionStorage }), cookie: document.cookie, pick: typeof (window as any).plenumDesktop?.pickFolder, keys: Object.keys((window as any).plenumDesktop ?? {}), node: typeof (window as any).require + typeof (window as any).process }));
  check(!seen.storage.includes('plenum.page') && seen.cookie === '', '화면은 열쇠를 모른다(localStorage·쿠키)');
  check(seen.pick === 'function' && seen.keys.length === 1 && seen.node === 'undefinedundefined', '화면에 준 것은 pickFolder 하나뿐이고 node 가 없다');
  check((await fetch(`${base(page)}/api/settings`)).status === 401 && (await fetch(`${base(page)}/api/settings`, { headers: { 'X-Plenum': '1' } })).status === 401, '밖에서 열쇠 없이 부르면 401');
}

// 처음 쓰는 사람이 보는 것: 무엇이 없는지, 단추로 깔리는지. 로그인 창은 사람이 있어야 해서 여는 것까지만 단위 테스트가 본다(app/test/setup.test.ts)
async function startPage({ page }: App) {
  console.log('처음 할 일');
  const row = (ai: string) => page.locator(`[data-testid=ai-row][data-ai=${ai}]`);
  const problem = (ai: string) => row(ai).getAttribute('data-problem');
  await page.getByRole('heading', { name: '두 가지만 하면 시작할 수 있다' }).waitFor();
  await page.locator('.s-rows[data-checking=false]').waitFor({ timeout: 60000 });
  check(await page.getByRole('button', { name: '폴더 고르기' }).isEnabled(), 'AI 상태를 확인하고 폴더 고르기 단추가 있다');
  if (!INSTALL) {
    await shot(page, 'start');
    check(await problem('codex') === '', '깔려 있는 Codex 를 준비됨으로 본다');
    skip('설치 단추로 진짜 Codex·Claude Code 깔기(PLENUM_E2E_INSTALL=1)');
    return;
  }
  check(await problem('codex') === 'not-installed' && await problem('claude') === 'not-installed', '둘 다 안 깔렸다고 나온다');
  await shot(page, 'start');
  deskShot('desk-start');
  await pressInstall('codex', 'Codex', '');            // 가짜 모델은 로그인이 필요 없다
  check(fs.existsSync(codex) && execFileSync(codex, ['--version'], { encoding: 'utf8', windowsHide: true }).includes(CODEX_RELEASE), `공식 자리에 Codex ${CODEX_RELEASE} 가 있다`);
  await pressInstall('claude', 'Claude', 'login');
  check(await row('claude').getByRole('button', { name: 'Claude 로그인' }).isVisible(), '깔고 나면 로그인 단추로 바뀐다');
  await shot(page, 'installed');

  // 받는 곳이 잠깐 안 될 수 있다 → 사람처럼 "다시 하기"를 두 번까지
  async function pressInstall(ai: string, name: string, want: string) {
    for (let turn = 1; ; turn++) {
      const t0 = Date.now();
      await row(ai).getByRole('button', { name: new RegExp(`^${name} 설치( 다시 하기)?$`) }).click();
      await row(ai).getByTestId('installing').waitFor();
      if (turn === 1) await shot(page, `installing-${ai}`);
      const done = await until(async () => (await row(ai).getByTestId('installing').count() ? null : await problem(ai) === want ? 'ok' : await row(ai).getByTestId('install-failed').count() ? 'failed' : null), `${name} 설치가 끝남`, 15 * 60000);
      const sec = Math.round((Date.now() - t0) / 1000);
      if (done === 'ok') return pass(`"설치"를 누르면 ${name} 가 깔린다 (${sec}초)`);
      const why = (await api(page, 'GET', '/api/setup')).body.job;
      console.log(`  ${turn}번째 실패 (${sec}초): ${why?.message}\n${why?.output}`);
      if (turn === 3) throw new Error(`실패: ${name} 가 안 깔렸다`);
      await sleep(10000);
    }
  }
}

// 창에서 나간 요청에 붙은 두 값. 화면은 못 보지만 디버깅 포트는 본다
async function keysOf({ page }: App): Promise<string[]> {
  const [req] = await Promise.all([page.waitForRequest((r: Request) => r.url().endsWith('/api/settings')), api(page, 'GET', '/api/settings')]);
  const h = await req.allHeaders();
  const values = [/plenum_key_\d+=([\w-]{43})/.exec(h.cookie ?? '')?.[1], h['x-plenum-page']];
  if (!values.every((v) => v?.length === 43)) throw new Error(`요청에 붙은 열쇠를 못 읽었다: ${Object.keys(h)}`);
  return values as string[];
}

async function staysInside({ page }: App) {
  console.log('밖으로 안 나간다');
  const was = page.url(), pages = page.context().pages().length;
  await page.evaluate(() => { location.href = 'file:///etc/hostname'; });
  await page.evaluate((u) => { window.open(u); }, base(page));
  await page.evaluate(() => { const f = document.createElement('iframe'); f.src = 'data:text/html,x'; f.id = 'probe'; document.body.append(f); });
  await sleep(1000);
  check(page.url() === was && page.context().pages().length === pages, '다른 주소·새 창이 안 열린다');
  await page.evaluate(() => document.getElementById('probe')!.remove());

  // 이 컴퓨터의 다른 서버. 막은 주소는 기본 브라우저로 열리므로 우리 프로그램(Electron)이 보낸 요청만 센다
  const got: string[] = [];
  const other = http.createServer((req, res) => { if (/Electron\//.test(req.headers['user-agent'] ?? '')) got.push(req.url!); res.end('x'); });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  const there = `http://127.0.0.1:${(other.address() as net.AddressInfo).port}/`;
  await page.evaluate((u) => fetch(`${u}seen`, { mode: 'no-cors' }).then(() => {}), there);
  check(got.join() === '/seen', '다른 서버가 우리 프로그램의 요청을 알아본다');
  await page.evaluate((u) => { const f = document.createElement('iframe'); f.src = `${u}frame`; f.id = 'probe'; document.body.append(f); }, there);
  await sleep(1500);
  await page.evaluate(() => document.getElementById('probe')!.remove());
  await page.evaluate((u) => { location.href = `${u}page`; }, there);
  await sleep(1500);
  other.close(); other.closeAllConnections();
  check(got.join() === '/seen' && page.url() === was, `화면도 iframe 도 다른 서버로 안 간다 (온 요청 ${got}, 주소 ${page.url()})`);

  // 공유 워커는 어느 창의 것도 아니다. 거기서 우리 서버를 부르면 열쇠가 안 붙는다
  const worker = await page.evaluate((u) => new Promise<unknown>((ok) => {
    const code = `onconnect = (e) => fetch('${u}/api/settings', { headers: { 'X-Plenum': '1' } }).then((r) => e.ports[0].postMessage(r.status), (x) => e.ports[0].postMessage(String(x)))`;
    const w = new SharedWorker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    w.onerror = () => ok('워커가 안 떴다');
    w.port.onmessage = (e) => ok(e.data);
    setTimeout(() => ok('답이 없다'), 10000);
  }), base(page));
  check(worker === 401 && (await api(page, 'GET', '/api/settings')).status === 200, `우리 창이 보낸 요청에만 열쇠가 붙는다 (창 밖에서 부르면 ${worker})`);

  const asked = await page.evaluate(async () => [await Notification.requestPermission(), (await navigator.permissions.query({ name: 'geolocation' })).state]);
  check(asked.join() === 'denied,denied', `알림·위치 권한을 안 준다 (${asked})`);
}

async function addProject({ page }: App): Promise<string> {
  console.log('프로젝트');
  const r = await api(page, 'POST', '/api/projects', { kind: 'local', path: project });
  check(r.status === 201 && r.body.path === project, '한글 이름 폴더를 프로젝트로 넣는다');
  return r.body.id;
}

async function newCodexChat({ page }: App, projectId: string, text: string) {
  await page.evaluate((id) => { location.hash = `#/project/${id}/new`; }, encodeURIComponent(projectId));
  await page.reload();
  await page.locator('.ai-cards[data-checking=false]').waitFor({ timeout: 60000 });
  await page.getByRole('radio', { name: 'Codex', exact: true }).check();
  await page.getByLabel('메시지', { exact: true }).fill(text);
  await page.locator('.composer').getByRole('button', { name: '보내기' }).click();
}
const idle = async ({ page }: App, projectId: string) => { await until(async () => { const l = (await api(page, 'GET', `/api/projects/${projectId}/chats`)).body; return l.length && l.every((c: any) => c.state === 'idle'); }, '답이 끝남', 60000); };

async function editWithCodex(a: App, projectId: string) {
  console.log('Codex 로 파일 고치기');
  const { page } = a, file = path.join(project, '할 일.txt'), was = '우유 사기\n숙제 하기\n';
  fs.writeFileSync(file, was);
  const patch = ['*** Begin Patch', '*** Update File: 할 일.txt', '@@', ' 우유 사기', '-숙제 하기', '+숙제 다 했다', '*** End Patch', ''].join('\n');
  await newCodexChat(a, projectId, task('고쳐 줘', [{ patch }, { say: '고쳤다' }]));
  const card = page.locator('[data-testid=permission-card][data-open]');
  await card.waitFor({ timeout: 60000 });
  check(fs.readFileSync(file, 'utf8') === was && (await card.innerText()).includes('할 일.txt'), '고치기 전에 카드로 묻는다');
  await shot(page, 'card');
  await card.getByRole('button', { name: '허용', exact: true }).click();
  await idle(a, projectId);
  check(fs.readFileSync(file, 'utf8') === '우유 사기\n숙제 다 했다\n', '허용하면 그 줄만 바뀐다');
  await page.getByTestId('assistant-text').filter({ hasText: '고쳤다' }).first().waitFor();
  check(adapters().length > 0, '어댑터가 프로그램 자신으로 돈다(node 없이)');
  await shot(page, 'done');
}

async function noDebugger({ page }: App) {
  console.log('디버거');
  check(!(await listening(9229)), '9229 가 비어 있다');
  // 이 방법이 보통 node 에는 통하는지 먼저 본다
  const knock = (pid: number) => { try { if (WIN) (process as any)._debugProcess(pid); else process.kill(pid, 'SIGUSR1'); } catch { /* 받을 준비가 없는 프로세스 */ } };
  const plain = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: { ...process.env, NODE_OPTIONS: '' } });
  started.push(plain);
  await sleep(1500);
  knock(plain.pid!);
  await until(() => listening(9229), '보통 node 는 디버거가 열린다', 10000);
  plain.kill();
  await until(async () => !(await listening(9229)), '9229 가 다시 빔');
  // Linux 의 화면·GPU 프로세스는 node 가 아니라 이 신호에 죽는다 → node 가 도는 것(메인·서버·어댑터)만
  const targets = plenums().filter((p) => WIN || !p.cmd.includes('--type=') || p.cmd.includes('node.mojom.NodeService'));
  check(targets.length >= 3, `메인·서버·어댑터를 두드린다 (${targets.length}개)`);
  for (const p of targets) {
    knock(p.pid);
    await sleep(500);
    if (await listening(9229)) throw new Error(`실패: 디버거가 열렸다: ${p.cmd.slice(0, 200)}`);
  }
  const alive = new Set(plenums().map((p) => p.pid));
  check(targets.every((p) => alive.has(p.pid)) && (await api(page, 'GET', '/api/settings')).status === 200, '아무도 디버거를 안 열고 그대로 돈다');
}

async function secondLaunch({ page }: App) {
  console.log('두 번 켜기');
  const was = servers().map((p) => p.pid), pid = serverPid(), log = fs.statSync(path.join(cfgDir, 'plenum.log')).ino;
  const code = await Promise.race([launch().exited, sleep(20000).then(() => 'late')]);
  check(code === 0, '두 번째 것은 바로 끝난다');
  check(was.length === 1 && servers().map((p) => p.pid).join() === was.join() && serverPid() === pid, '새 서버가 안 뜬다');
  check(fs.statSync(path.join(cfgDir, 'plenum.log')).ino === log && (await api(page, 'GET', '/api/settings')).status === 200, '있던 창과 기록이 그대로다');
}

// 안내 창(OS 의 창)에서 첫 단추를 누른다. 본 것을 글로 돌려준다. 누를 방법이 없는 컴퓨터면 null
function pressFirst(pid: number): string | null {
  if (!WIN) {
    // 첫 단추가 기본 단추라 그 창에 Enter 를 보낸다. 창 관리자가 없어도 된다
    const script = `
import ctypes as C, sys, time
try: X, T = C.CDLL('libX11.so.6'), C.CDLL('libXtst.so.6')
except OSError as e: print(e); sys.exit(3)
W, P = C.c_ulong, C.c_void_p
X.XOpenDisplay.restype = P
d = X.XOpenDisplay(None)
if not d: print('no display'); sys.exit(3)
d = P(d)
X.XDefaultRootWindow.restype = W
X.XInternAtom.restype = W
ERR = C.CFUNCTYPE(C.c_int, P, P)
quiet = ERR(lambda d, e: 0)
X.XSetErrorHandler(quiet)
def prop(w, name):
    t, f, n, left, data = W(), C.c_int(), W(), W(), C.POINTER(W)()
    X.XGetWindowProperty(d, W(w), W(X.XInternAtom(d, name, 0)), C.c_long(0), C.c_long(1), 0, W(0), C.byref(t), C.byref(f), C.byref(n), C.byref(left), C.byref(data))
    return data[0] if data and n.value and f.value == 32 else None
def kids(w):
    r, p, l, n = W(), W(), C.POINTER(W)(), C.c_uint()
    X.XQueryTree(d, W(w), C.byref(r), C.byref(p), C.byref(l), C.byref(n))
    return [l[i] for i in range(n.value)]
def dialogs():
    out, todo = [], [X.XDefaultRootWindow(d)]
    while todo:
        w = todo.pop()
        todo += kids(w)
        if prop(w, b'_NET_WM_PID') == ${pid} and prop(w, b'WM_TRANSIENT_FOR'): out.append(w)
    return out
end, n = time.time() + 20, 0
while time.time() < end:
    found = dialogs()
    if n and not found: print('pressed', n); sys.exit(0)
    for w in found:
        time.sleep(0.5)
        X.XSetInputFocus(d, W(w), 2, W(0))
        for down in (1, 0): T.XTestFakeKeyEvent(d, X.XKeysymToKeycode(d, W(0xff0d)), down, W(0))
        X.XSync(d, 0)
        n += 1
    time.sleep(0.3)
print('dialog', 'did not close' if n else 'not found'); sys.exit(1)
`;
    const r = spawnSync('python3', ['-c', script], { encoding: 'utf8', timeout: 40000 });
    if (r.error || r.status === 3) return null;
    check(r.status === 0, `안내 창이 뜨고 단추가 눌린다 (${r.stdout.trim()}${r.stderr.trim()})`);
    return r.stdout.trim();
  }
  // Electron 의 안내 창은 TaskDialog(#32770)이고 단추 번호는 100 부터다. 글은 ASCII 로만 쓴다(파일에 BOM 이 없다)
  const script = path.join(root, 'press.ps1');
  fs.writeFileSync(script, `
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Ask {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Each f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetClassNameW(IntPtr h, [MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, [MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, uint flags, uint ms, out IntPtr r);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  static string Class(IntPtr h) { var s = new StringBuilder(256); GetClassNameW(h, s, 256); return s.ToString(); }
  static string Text(IntPtr h) { var s = new StringBuilder(512); IntPtr r; SendMessageTimeoutW(h, 0x0D, (IntPtr)512, s, 2, 1000, out r); return s.ToString(); }
  public static List<IntPtr> Of(uint want, bool dialogs) {
    var l = new List<IntPtr>();
    EnumWindows((h, p) => { uint pid; GetWindowThreadProcessId(h, out pid); if (pid == want && IsWindowVisible(h) && (!dialogs || Class(h) == "#32770")) l.Add(h); return true; }, IntPtr.Zero);
    return l;
  }
  public static string Tell(IntPtr h) {
    var s = new StringBuilder(h + " " + Class(h) + " [" + Text(h) + "]");
    EnumChildWindows(h, (c, p) => { var t = Text(c); if (t != "") s.Append(" | " + Class(c) + " [" + t + "]"); return true; }, IntPtr.Zero);
    return s.ToString();
  }
  public static string Click(IntPtr h, int id) { return PostMessageW(h, 0x466, (IntPtr)id, IntPtr.Zero) ? "posted" : "PostMessage error " + Marshal.GetLastWin32Error(); }
  public static void Write(string s) { var b = Encoding.UTF8.GetBytes(s + "\\n"); var o = Console.OpenStandardOutput(); o.Write(b, 0, b.Length); o.Flush(); }
}
'@
$end = (Get-Date).AddSeconds(30); $n = 0
while ((Get-Date) -lt $end) {
  $found = @([Ask]::Of(${pid}, $true))
  if ($n -and -not $found.Count) { [Ask]::Write('closed'); exit 0 }
  foreach ($h in $found) { Start-Sleep -Milliseconds 500; [Ask]::Write([Ask]::Tell($h)); [Ask]::Write([Ask]::Click($h, 100)); $n++ }
  Start-Sleep -Milliseconds 500
}
if ($n) { [Ask]::Write('dialog did not close') } else { [Ask]::Write('dialog not found') }
foreach ($h in [Ask]::Of(${pid}, $false)) { [Ask]::Write('window: ' + [Ask]::Tell($h)) }
exit 1
`);
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', env: csEnv, windowsHide: true, timeout: 90000 });
  check(r.status === 0, `안내 창이 뜨고 단추가 눌린다 (코드 ${r.status}${r.error ? ` ${r.error.message}` : ''})\n${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}

async function serverDies(a: App, projectId: string) {
  console.log('서버만 강제로 죽이기');
  const { page } = a, was = serverPid();
  const answer = (text: string) => page.getByText(text, { exact: true }).first().waitFor({ timeout: 60000 }); // 지난 세션의 글에는 testid 가 없다
  const say = async (text: string) => {
    await page.getByLabel('메시지', { exact: true }).fill(text);
    await page.locator('.composer').getByRole('button', { name: '보내기' }).click();
  };
  await newCodexChat(a, projectId, task('안녕', [{ say: '죽기 전의 답' }]));
  await answer('죽기 전의 답');
  await idle(a, projectId);
  await say(task('기다려 줘', [{ wait: 300000, say: '안 나온다' }]));
  await until(async () => (await api(page, 'GET', `/api/projects/${projectId}/chats`)).body.some((c: any) => c.state === 'running'), '두 번째 답을 하는 중', 60000);
  check(adapters().length > 0 && codexes().length > 0, '채팅이 도는 중이다');
  await page.getByLabel('메시지', { exact: true }).fill('아직 안 보낸 글');
  await page.evaluate(() => { (window as any).oldPage = true; });
  process.kill(was, 'SIGKILL');
  try { await until(() => !adapters().length && !codexes().length, '', 10000); } catch { throw new Error(`실패: 서버가 죽었는데 남았다\n${[...adapters(), ...codexes()].map((p) => p.cmd.slice(0, 200)).join('\n')}`); }
  pass('어댑터와 codex 가 따라 끝난다');
  deskShot('desk-server-gone');
  const pressed = pressFirst(a.child.pid!);
  if (pressed === null) {
    skip('안내 창의 "다시 켜기"', 'python3 과 libXtst 가 있어야 누른다');
    a.child.kill('SIGKILL');
    await a.exited;
    await a.drop();
    return now.app = await open();
  }
  console.log(`  안내 창: ${pressed.replace(/\n/g, ' / ')}`);
  await until(() => page.evaluate(() => (window as any).oldPage !== true && document.querySelector('#root > *') !== null).catch(() => false), '화면을 새로 읽는다', 40000);
  check(serverPid() !== was && base(page) === `http://127.0.0.1:${PORT}`, '같은 포트로 새 서버가 뜨고 화면을 새로 읽는다');
  await answer('죽기 전의 답');
  pass(`보던 대화가 다시 나온다 (${new URL(page.url()).hash.replace(/[^/]+$/, '…')})`);
  check(await page.getByLabel('메시지', { exact: true }).inputValue() === '아직 안 보낸 글', '쓰던 글이 입력칸에 남아 있다');
  await say(task('이어서 해 줘', [{ say: '다시 켠 뒤의 답' }]));
  await answer('다시 켠 뒤의 답');
  await answer('죽기 전의 답');
  await idle(a, projectId);
  pass('그 대화가 이어진다');
  await shot(page, 'after-restart');
  return a;
}

// 깔린 Plenum.exe 가 폴더 훅을 돌리는지: 채팅이 주는 것과 같은 환경에서, 셸이 이름만으로 찾는다
function folderHook() {
  console.log('폴더 훅');
  if (!WIN) { skip('plenum-hook.cmd 를 PowerShell 과 cmd 에서 부르기'); return; }
  const bin = path.join(progDir, 'resources', 'app', 'app', 'server', 'hook');
  check(fs.existsSync(path.join(bin, 'plenum-hook.cmd')) && fs.existsSync(path.join(bin, 'hook.cjs')), `훅 파일이 깔려 있다: ${bin}`);
  // withHookExe 는 이 레포의 폴더를 붙인다 → 깔린 폴더로 바꾼다
  const hookEnv = withHookExe(env, exe);
  hookEnv.PATH = `${hookEnv.PATH!.slice(0, -HOOK_BIN.length)}${bin}`;
  const input = JSON.stringify({ cwd: project, tool_name: 'PowerShell', tool_use_id: 'toolu_1' });
  for (const [name, file, args] of [['PowerShell', 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command']], ['cmd', 'cmd.exe', ['/d', '/s', '/c']]] as const) {
    const n = newHookNonce(), want = `PLENUM_CWD ${n} ${JSON.stringify({ c: project, i: 'toolu_1', t: 'PowerShell' })}`;
    const r = spawnSync(file, [...args, hookCommand(n, true)], { cwd: project, env: hookEnv, input, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    check(r.status === 0 && r.stdout.trim() === want, `${name} 가 이름으로 불러도 한글 경로가 그대로 온다${r.stdout?.trim() === want && r.status === 0 ? '' : `\n  코드 ${r.status} ${r.signal ?? ''} ${r.error?.message ?? ''}\n  와야 할 것: ${want}\n  온 것: ${r.stdout}\n  오류 출력: ${r.stderr}\n  PLENUM_HOOK_EXE: ${hookEnv.PLENUM_HOOK_EXE}\n  PATH 끝: ${hookEnv.PATH.slice(-300)}`}`);
  }
}

async function closeWindow(a: App) {
  console.log('창 닫기');
  if (WIN) check(/True/.test(powershell(`(Get-Process -Id ${a.child.pid}).CloseMainWindow()`)), '창에 닫기를 보낸다');
  else a.child.kill('SIGTERM');   // 창 관리자가 없는 화면이라 신호로. 창의 close 를 똑같이 지난다(화면의 window.close() 는 안 지난다)
  const code = await Promise.race([a.exited, sleep(20000).then(() => 'late')]);
  check(code === 0, '프로그램이 끝난다');
  await a.drop();
  now.app = null;
  try { await until(() => !left().length, '남는 프로세스 0', 10000); } catch { throw new Error(`실패: 남은 프로세스\n${left().map((p) => p.cmd.slice(0, 200)).join('\n')}`); }
  pass('Plenum·codex 프로세스가 하나도 안 남는다');
  check(!fs.existsSync(path.join(cfgDir, 'server.json')), '포트 파일을 지운다');
}

// 창을 닫은 뒤에 본다: 켜져 있는 동안은 Windows 가 몇 파일을 잠근다
function keyNotOnDisk(values: string[]) {
  console.log('열쇠');
  const files = fs.readdirSync(cfgDir, { recursive: true }).map((f) => path.join(cfgDir, String(f))).filter((f) => { try { return fs.lstatSync(f).isFile(); } catch { return false; } });
  const needles = values.flatMap((v) => [Buffer.from(v), Buffer.from(v, 'utf16le')]);
  const found = files.filter((f) => { const d = fs.readFileSync(f); return needles.some((n) => d.includes(n)); });
  check(files.length > 5 && !found.length, `열쇠 두 값이 설정 폴더의 파일 ${files.length}개 어디에도 없다 ${found}`);
  check(!files.some((f) => /keys\.json/.test(f)), 'keys.json 을 만들지 않는다');
}

async function killMain(projectId: string) {
  console.log('메인만 강제로 죽이기');
  const a = await open();
  await newCodexChat(a, projectId, '안녕');
  await idle(a, projectId);
  check(adapters().length > 0 && codexes().length > 0, '어댑터와 codex 가 돌고 있다');
  a.child.kill('SIGKILL');
  await a.exited;
  await a.drop();
  now.app = null;
  const all = await until(() => !left().length, '', 10000).catch(() => false);
  if (all) pass('서버·어댑터·codex 가 따라 끝난다');
  else {
    console.log(`  남음: ${left().map((p) => p.cmd.slice(0, 160)).join('\n        ')}`);
    const stale = new Set(left().map((p) => p.pid));
    await closeWindow(await open(false)); // 남은 서버가 포트를 쥐고 있을 수 있다
    check(!left().some((p) => stale.has(p.pid)), '다음에 켤 때 정리된다');
  }
}

async function uninstall() {
  console.log('지우기');
  if (!WIN) { skip('조용히 지우기'); return; }
  // 이 검사의 설정은 다른 폴더에 있다. 진짜 자리에도 표시를 하나 두어 지우개가 건드리는지 본다(이미 쓰던 사람의 폴더면 안 건드린다)
  const real = path.join(process.env.APPDATA!, 'plenum'), mark = path.join(real, '표시.txt'), mine = !fs.existsSync(real);
  if (mine) { fs.mkdirSync(real); fs.writeFileSync(mark, 'x'); }
  execFileSync(path.join(progDir, 'Uninstall Plenum.exe'), ['/S'], { stdio: 'ignore', timeout: 120000 });
  await until(() => !fs.existsSync(progDir), '프로그램 폴더가 없어짐', 60000);   // 지우개는 임시 폴더로 옮겨 가서 뒤에서 지운다
  pass('프로그램 폴더가 없어진다');
  check(fs.existsSync(path.join(cfgDir, 'config.json')) && (!mine || fs.existsSync(mark)), '설정은 남는다');
  if (mine) fs.rmSync(real, { recursive: true, force: true });
}

// ── 차례 ──
const model = await fakeModel();
fs.writeFileSync(path.join(codexHome, 'config.toml'), `model = "gpt-6.2-sol"
model_provider = "fake"
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${model.port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`);
let failed = false;
try {
  check(absent.every((n) => resolveCommand(n, env) === null), `PATH 에 ${absent.join('·')} 가 없다`);
  await install();
  const consoles = await watchConsoles();
  let a = await open();
  await firstScreen(a);
  const keys = await keysOf(a);
  await startPage(a);
  await staysInside(a);
  const id = await addProject(a);
  await editWithCodex(a, id);
  await noDebugger(a);
  await secondLaunch(a);
  folderHook();
  a = await serverDies(a, id);
  await closeWindow(a);
  keyNotOnDisk(keys);
  await killMain(id);
  if (WIN) { const seen = consoles(); check(!seen.length, `보이는 콘솔 창이 하나도 안 떴다 ${seen.join(', ')}`); } else skip('보이는 콘솔 창 0개');
  await uninstall();
} catch (e: any) {
  failed = true;
  console.error(e?.stack ?? e);
  if (now.app && shots) await now.app.page.screenshot({ path: path.join(shots, 'failed.png'), timeout: 5000 }).catch(() => {});
  for (const f of ['plenum.old.log', 'plenum.log']) try { console.error(`── ${f}\n${fs.readFileSync(path.join(cfgDir, f), 'utf8').slice(-4000)}`); } catch { /* 없다 */ }
} finally {
  await now.app?.drop();
  for (const c of started) c.kill('SIGKILL');   // 메인이 죽으면 나머지는 따라 끝난다(killMain)
  model.close();
}
await until(() => !left().length, '남는 프로세스 0', 10000).catch(() => { failed = true; console.error(`실패: 남은 프로세스\n${left().map((p) => p.cmd).join('\n')}`); });
for (const d of new Set([root, plain])) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows: 닫히는 중인 파일 */ }
console.log(failed ? '\n포장된 앱 검사 실패' : '\n포장된 앱 검사 모두 통과');
process.exit(failed ? 1 : 0);
