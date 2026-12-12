'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const core = require('./core');

const SRC = __dirname;
let win = null;
let pendingOpenPath = core.pathFromArgv(process.argv);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const p = core.pathFromArgv(argv);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      if (p) win.webContents.send('open-path', p);
    }
  });
}

app.setAppUserModelId('com.better-claude.app');
nativeTheme.themeSource = 'dark';

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0e0e11',
    title: 'Better Claude',
    icon: path.join(SRC, '..', 'assets', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0e0e11', symbolColor: '#a8a29e', height: 44 },
    show: false,
    webPreferences: {
      offscreen: !!process.env.BC_SCREENSHOT, // test screenshots render without a visible window
      preload: path.join(SRC, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !process.env.BC_SCREENSHOT,
    },
  });
  if (!process.env.BC_SCREENSHOT) win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(SRC, 'renderer', 'index.html'));
  // Links open in the real browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (process.env.BC_SCREENSHOT) devScreenshot(process.env.BC_SCREENSHOT, process.env.BC_SCREENSHOT_JS || '');
}

// Development aid: BC_SCREENSHOT=out.png [BC_SCREENSHOT_JS="..."] electron .
// renders the window, runs the optional script, saves a screenshot and quits.
function devScreenshot(file, js) {
  win.webContents.on('console-message', (...args) => {
    const e = args[0] && args[0].message !== undefined ? args[0] : { level: args[1], message: args[2], lineNumber: args[3], sourceId: args[4] };
    console.log('[renderer]', e.level, e.message, (e.sourceId || '') + ':' + (e.lineNumber || ''));
  });
  win.webContents.once('did-finish-load', async () => {
    await new Promise((r) => setTimeout(r, 2500));
    if (js) {
      try { console.log('[dev] script result:', JSON.stringify(await win.webContents.executeJavaScript(js))); } catch (e) { console.error('BC_SCREENSHOT_JS failed:', e.message); }
      await new Promise((r) => setTimeout(r, 900));
    }
    win.webContents.invalidate();
    await new Promise((r) => setTimeout(r, 400));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(file, img.toPNG());
    app.quit();
  });
}

app.whenReady().then(() => {
  core.init(app.getPath('userData'));
  registerIpc();
  createWindow();
});
app.on('window-all-closed', () => app.quit());

function registerIpc() {
  ipcMain.handle('state:get', () => {
    const state = core.getState();
    state.openPath = pendingOpenPath;
    pendingOpenPath = null;
    return state;
  });
  ipcMain.handle('config:save', (_e, patch) => core.saveConfig(patch));
  ipcMain.handle('projects:list', () => core.listProjects());
  ipcMain.handle('projects:forget', (_e, p) => core.forgetProject(p));
  ipcMain.handle('projects:pin', (_e, p, pinned) => core.pinProject(p, pinned));
  ipcMain.handle('project:context', (_e, p) => core.projectContext(p));
  ipcMain.handle('project:create', (_e, opts) => core.createProject(opts));
  ipcMain.handle('launch', (_e, opts) => core.launch(opts));
  let assistCall = null; // one at a time
  ipcMain.handle('assist:start', (_e, input) => {
    if (assistCall) assistCall.cancel();
    const call = core.assist(input);
    assistCall = call;
    return call.done.finally(() => { if (assistCall === call) assistCall = null; });
  });
  ipcMain.handle('assist:cancel', () => { if (assistCall) assistCall.cancel(); });
  ipcMain.handle('audit:open', (_e, project) => core.openAudit(project));
  ipcMain.handle('project:graph', (_e, p) => core.buildGraph(p));
  ipcMain.handle('contextMenu:set', (_e, on) => core.setExplorerMenu(on, process.execPath, path.join(SRC, '..')));
  ipcMain.handle('dialog:pickFolder', async (_e, opts = {}) => {
    const r = await dialog.showOpenDialog(win, {
      title: opts.title || 'Choose a project folder',
      defaultPath: opts.defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('shell:openExternal', (_e, url) => {
    if (typeof url === 'string' && /^https:\/\//.test(url)) return shell.openExternal(url);
  });
  ipcMain.handle('shell:openPath', (_e, p) => {
    if (typeof p === 'string' && fs.existsSync(p)) return shell.openPath(p);
  });
}
