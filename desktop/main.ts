// 데스크톱 프로그램의 메인: 창 하나와 서버 프로세스 하나. 창은 서버의 화면(http://127.0.0.1:<포트>/)을 그대로 연다.
// 열쇠는 이 프로세스의 메모리에만 있고, 창이 우리 서버로 보내는 요청에 여기서 붙인다. 화면·명령줄·환경 변수·기록·디스크에는 없다.
// 맨 위에서 await app.whenReady() 를 하면 영원히 멈춘다(ESM 을 다 읽어야 ready 가 온다) → then
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, screen, session, shell, utilityProcess, type MenuItemConstructorOptions, type UtilityProcess } from 'electron';
import { configDir } from '../app/server/config.ts';
import { cookieName } from '../app/server/key.ts';
import type { Busy } from '../app/server/start.ts';
import { busyCount, isOurs, MIN, openLog, opensOutside, originOf, placeWindow, readJson, withKey, type FromServer, type ToServer } from './lib.ts';

// 디버거는 포장할 때 껐다(build.mjs 의 fuse). 그러면 이 신호에 프로그램이 죽으므로 받아서 버린다. Windows 에는 이 신호가 없다
if (process.platform !== 'win32') process.on('SIGUSR1', () => {});

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_ID = 'io.github.kjhcode.plenum'; // build.mjs 의 appId 와 같아야 작업 표시줄에서 한 묶음이 된다
const BACKGROUND = '#17181A';              // theme.css --bg-base (app/test/desktop.test.ts 가 대조한다)
const READY_MS = 30000, STOP_MS = 10000, SESSION_END_MS = 3000;

const cfgDir = configDir();
// 기본 자리 %APPDATA%\Plenum 은 Windows 에서 우리 설정 폴더(%APPDATA%\plenum)와 같은 폴더다 → 창의 것은 따로 둔다
const userData = path.join(cfgDir, 'window');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.setAppUserModelId(APP_ID);

// 이미 떠 있으면 그 창을 앞으로 보내고 끝낸다(second-instance). 기록 파일도 건드리지 않는다
if (app.requestSingleInstanceLock()) run(); else app.exit(0);

function run() {
  const log = openLog(cfgDir);
  const note = (s: string) => log.write(`[${new Date().toISOString()}] ${s}\n`);
  note(`Plenum ${app.getVersion()} 켬`);

  let win: BrowserWindow | null = null;
  let child: UtilityProcess | null = null;
  let port: number | null = null;       // 지금 도는 서버. 없으면 null
  let asking = false;                   // "끌까?"를 묻는 중
  let leaving = false;                  // 끄기로 했다 → 다음 close 는 막지 않는다
  let ending = false;                   // 서버를 끄는 중
  let again = false;                    // 끄는 중에 다시 켰다

  // ── 서버 ──
  const send = (m: ToServer) => { try { child?.postMessage(m); } catch { /* 막 끝났다 */ } };
  const exited = (c: UtilityProcess, ms: number) => new Promise<boolean>((r) => { c.once('exit', () => r(true)); setTimeout(() => r(false), ms); });

  function boot(): Promise<Extract<FromServer, { type: 'ready' }>> {
    // cwd: 설치 폴더에 서 있으면 여기서 띄운 프로그램이 그 폴더를 잡아 업데이트·삭제를 막는다
    const c = child = utilityProcess.fork(path.join(here, 'server.js'), [], { stdio: 'pipe', serviceName: 'Plenum 서버', cwd: os.homedir() });
    c.stdout?.on('data', log.write);
    c.stderr?.on('data', log.write);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { c.kill(); reject(new Error(`${READY_MS / 1000}초 안에 켜지지 않았다`)); }, READY_MS);
      let ready = false;
      c.on('message', (m: FromServer) => {
        if (m.type === 'ready') { ready = true; clearTimeout(timer); resolve(m); }
        if (m.type === 'failed') { clearTimeout(timer); reject(new Error(m.message)); }
      });
      c.once('exit', (code) => {
        clearTimeout(timer);
        note(`서버 끝남 (코드 ${code})`);
        if (child === c) { child = null; port = null; }
        if (ready) void serverGone(); else reject(new Error(`켜지다가 멈췄다 (코드 ${code})`));
      });
    });
  }

  async function start() {
    try {
      const r = await boot();
      if (ending || !win) return;
      port = r.port;
      const { cookie, page } = r.pair, cookieLine = `${cookieName(r.port)}=${cookie}`;
      // 우리 서버로, 우리 창에서 가는 요청에만. 다시 켜면 이 함수가 앞의 것을 갈아 끼운다
      session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${originOf(r.port)}/*`] }, (d, done) => {
        done({ requestHeaders: win && d.webContentsId === win.webContents.id ? withKey(d.requestHeaders, cookieLine, page) : d.requestHeaders });
      });
      const was = win.webContents.getURL();
      // 다시 켰으면 보던 화면(#…)으로. 포트가 같을 때 loadURL 은 같은 문서 안에서 옮기기만 해서 옛 화면이 남는다 → 새로 읽는다
      if (isOurs(was, r.port)) win.webContents.reload();
      else await win.loadURL(`${originOf(r.port)}/${/#.*$/.exec(was)?.[0] ?? ''}`).catch((e) => { if (win) note(`화면을 못 열었다: ${e.message}`); });
    } catch (e: any) {
      if (ending) return;
      note(`켜지 못했다: ${e.message}`);
      await tell('error', 'Plenum 을 켜지 못했다', `${e.message}\n\n자세한 기록: ${log.file}`, ['끄기']);
      await finish(STOP_MS, 1);
    }
  }

  async function serverGone() {
    if (ending) return;
    const r = await tell('error', 'Plenum 이 갑자기 멈췄다', `하던 답은 끊겼다. 다시 켜면 이어서 쓸 수 있다.\n\n자세한 기록: ${log.file}`, ['다시 켜기', '끄기']);
    if (ending) return;
    if (r === 0) return start();
    leaving = true;
    win?.close();
  }

  // 서버에 정리를 맡기고 capMs 까지 기다린다. 그래도 남으면 강제로
  async function finish(capMs: number, code = 0) {
    if (ending) return;
    ending = true;
    const c = child;
    if (c) {
      send({ type: 'stop', capMs: Math.max(1000, capMs - 2000) }); // 서버 쪽 마무리(죽은 것 확인, 연결 닫기)에 2초
      if (!(await exited(c, capMs))) {
        note('시간 안에 안 끝나서 강제로 끈다');
        send({ type: 'kill' });
        if (!(await exited(c, 1000))) c.kill();
      }
    }
    note('끔');
    if (again) app.relaunch();
    app.exit(code);
  }

  // ── 묻기 ── 누른 단추의 번호. 창을 닫거나 Esc 면 마지막 단추
  async function tell(type: 'error' | 'warning', message: string, detail: string, buttons: string[], defaultId = 0): Promise<number> {
    const o = { type, title: 'Plenum', message, detail, buttons, defaultId, cancelId: buttons.length - 1, noLink: true };
    return (await (win ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o))).response;
  }

  // 서버가 2초 안에 답을 안 하면 모르는 채로 끈다(멈춘 서버 때문에 창을 못 닫으면 안 된다)
  const busy = () => new Promise<number>((resolve) => {
    const c = child;
    if (!c) { resolve(0); return; }
    const done = (n: number) => { clearTimeout(timer); c.off('message', on); resolve(n); };
    const on = (m: { type: string; busy?: Busy }) => { if (m.type === 'busy' && m.busy) done(busyCount(m.busy)); };
    const timer = setTimeout(() => done(0), 2000);
    c.on('message', on);
    send({ type: 'busy' });
  });

  async function askClose() {
    if (asking) return;
    asking = true;
    try {
      const n = await busy();
      if (n && (await tell('warning', `하던 일 ${n}개가 멈춘다. 끌까?`, '', ['끄기', '그대로 두기'], 1)) !== 0) return;
      leaving = true;
      win?.close();
      // 화면이 멈춰서 닫기에 답을 못 하면 그냥 없앤다. 사용자가 "그대로 두기"를 골랐으면 leaving 이 풀려 있다
      setTimeout(() => { if (leaving) win?.destroy(); }, 3000);
    } finally { asking = false; }
  }

  // ── 창 ──
  const stateFile = path.join(userData, 'window-state.json');
  function openWindow() {
    const { maximized, ...box } = placeWindow(readJson(stateFile), screen.getAllDisplays().map((d) => d.workArea));
    const w = win = new BrowserWindow({
      ...box, minWidth: MIN.width, minHeight: MIN.height, title: 'Plenum', backgroundColor: BACKGROUND,
      ...(process.platform === 'linux' ? { icon: path.join(here, 'icon.png') } : {}),
      // spellcheck: 켜면 맞춤법 사전을 인터넷에서 받고 한글에 빨간 줄이 그어진다
      webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false, devTools: !app.isPackaged },
    });
    w.setMenuBarVisibility(false); // 메뉴는 단축키 때문에 있다
    if (maximized) w.maximize();

    w.on('close', (e) => {
      try { fs.writeFileSync(stateFile, JSON.stringify({ ...w.getNormalBounds(), maximized: w.isMaximized() })); } catch { /* 다음에 기본 자리로 */ }
      if (leaving || ending || port === null) return; // 서버가 없으면 물을 것이 없다
      e.preventDefault();
      void askClose();
    });
    w.on('closed', () => { win = null; void finish(STOP_MS); });
    w.on('session-end', () => { void finish(SESSION_END_MS); }); // Windows 로그오프·종료
    // 저장 안 한 워커 초안이 있으면 화면이 닫기·새로고침을 막는다. Electron 은 묻지 않고 그대로 막아서 창이 안 닫히는 것처럼 보인다
    w.webContents.on('will-prevent-unload', (e) => {
      const r = dialog.showMessageBoxSync(w, { type: 'warning', title: 'Plenum', message: '저장하지 않은 변경이 있다. 나가면 사라진다', buttons: ['나가기', '그대로 두기'], defaultId: 1, cancelId: 1, noLink: true });
      if (r === 0) e.preventDefault(); else leaving = false;
    });
    w.webContents.on('render-process-gone', (_e, d) => {
      if (ending || d.reason === 'clean-exit') return;
      note(`화면이 멈췄다: ${d.reason}`);
      if (port !== null) void tell('error', '화면이 멈췄다', '하던 일은 그대로 돈다.', ['다시 열기']).then(() => { if (!ending) win?.webContents.reload(); });
    });
    w.webContents.on('context-menu', (_e, p) => {
      Menu.buildFromTemplate([
        { role: 'cut', label: '잘라내기', enabled: p.editFlags.canCut }, { role: 'copy', label: '복사', enabled: p.editFlags.canCopy },
        { role: 'paste', label: '붙여넣기', enabled: p.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll', label: '모두 선택', enabled: p.editFlags.canSelectAll },
      ]).popup({ window: w });
    });
  }

  // 어떤 화면도 우리 서버 밖으로 나가지 않는다. 링크는 기본 브라우저로
  const outside = (url: string) => { if (opensOutside(url, port)) void shell.openExternal(url).catch((e) => note(`링크를 못 열었다: ${e.message}`)); };
  app.on('web-contents-created', (_e, wc) => {
    wc.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
    wc.on('will-frame-navigate', (e) => {
      if (e.isMainFrame && isOurs(e.url, port)) return;
      e.preventDefault();
      if (e.isMainFrame) outside(e.url);
    });
    wc.on('will-redirect', (e) => { if (!isOurs(e.url, port)) e.preventDefault(); });
    wc.on('will-attach-webview', (e) => e.preventDefault());
  });

  app.on('second-instance', () => {
    if (!win) { again = ending; return; }  // 끄는 중이다. 다 끄고 다시 켠다
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.on('window-all-closed', () => { /* finish 가 서버를 정리하고 끝낸다 */ });
  app.on('before-quit', (e) => { if (!win) e.preventDefault(); });

  ipcMain.handle('pickFolder', async (e) => {
    if (!win || e.sender !== win.webContents || !e.senderFrame || e.senderFrame.parent !== null || !isOurs(e.senderFrame.url, port)) throw new Error('Plenum 화면이 아니다');
    const r = await dialog.showOpenDialog(win, { title: '폴더 고르기', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0] ?? null;
  });

  const menu: MenuItemConstructorOptions[] = [
    { role: 'undo' }, { role: 'redo' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    { role: 'zoomIn' }, { role: 'zoomIn', accelerator: 'CommandOrControl+=' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }, { role: 'reload' },
    ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as const]),
  ];

  app.whenReady().then(async () => {
    nativeTheme.themeSource = 'dark'; // 화면이 어두운 색 하나뿐이다. 제목 줄과 오른쪽 클릭 메뉴도 맞춘다
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Plenum', submenu: menu }]));
    // 화면이 쓰는 권한은 "복사" 단추뿐이다
    const allowed = (permission: string, from: string | undefined) => permission === 'clipboard-sanitized-write' && isOurs(from ?? '', port);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, done, d) => done(allowed(permission, d.requestingUrl)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed(permission, origin));
    openWindow();
    await start();
  }).catch((e) => { note(`켜지 못했다: ${e?.stack ?? e}`); app.exit(1); });
}
