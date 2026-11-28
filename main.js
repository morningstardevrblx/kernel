const { app, BrowserWindow, Tray, Menu, shell, session, desktopCapturer, ipcMain, nativeImage, net } = require('electron');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

// Own profile folder. The name "Kernel" was shared with another Kernel app on this PC (same %APPDATA%\Kernel),
// two apps fighting over one profile = logins/storage lost.
const OLD_USER_DATA = app.getPath('userData');
app.setPath('userData', path.join(app.getPath('appData'), 'KernelDiscord'));
try { // one-time migration of Kernelord settings/themes/plugins
  const from = path.join(OLD_USER_DATA, 'kernelord'), to = path.join(app.getPath('userData'), 'kernelord');
  if (fs.existsSync(from) && !fs.existsSync(to)) fs.cpSync(from, to, { recursive: true });
} catch {}

// ---------- Settings store (userData/kernelord/settings.json) ----------
const DATA_DIR = path.join(app.getPath('userData'), 'kernelord');
const PLUGINS_DIR = path.join(DATA_DIR, 'plugins');
const THEMES_DIR = path.join(DATA_DIR, 'themes');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
for (const d of [DATA_DIR, PLUGINS_DIR, THEMES_DIR]) fs.mkdirSync(d, { recursive: true });

const DEFAULTS = {
  minimizeToTray: true, startMinimized: false, hardwareAcceleration: true,
  splash: true, openAtLogin: false,
  autoUpdate: true, updateRepo: 'morningstardevrblx/kernel', updateBranch: 'main', // GitHub "owner/name"
  plugins: {}, themes: {}, onlineThemes: ''
};
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }; } catch {}
const saveSettings = () => fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));

if (!settings.hardwareAcceleration) app.disableHardwareAcceleration();

const DISCORD_URL = 'https://discord.com/app';
const ICON = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
app.setName('Kernel');
// Discord web hides screen share ("get the desktop app") when the UA says Electron/custom app. Look like plain Chrome.
const CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
app.userAgentFallback = CHROME_UA;
// Lightweight: no background services Chromium doesn't need for a single-site client
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-features', 'MediaRouter,OptimizationHints,AutofillServerCommunication,TranslateUI');
app.commandLine.appendSwitch('disable-component-update');
let win, splash, tray, quitting = false;
let pendingPick = null;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });

// ---------- Splash ----------
function createSplash() {
  splash = new BrowserWindow({
    width: 380, height: 460, frame: false, resizable: false, movable: true,
    alwaysOnTop: true, center: true, show: false, backgroundColor: '#0b0b12',
    skipTaskbar: true, title: 'Kernel', icon: ICON,
    webPreferences: { contextIsolation: true, sandbox: true }
  });
  splash.loadFile(path.join(__dirname, 'splash.html'));
  splash.once('ready-to-show', () => splash.show());
}

// ---------- Main window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 940, minHeight: 500, show: false,
    backgroundColor: '#313338', title: 'Kernel', icon: ICON, autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: true
    }
  });
  win.webContents.setUserAgent(CHROME_UA);
  win.loadURL(DISCORD_URL, { userAgent: CHROME_UA });

  const started = Date.now();
  win.webContents.on('dom-ready', injectKernelord);
  win.webContents.once('did-finish-load', () => {
    const wait = Math.max(0, 2200 - (Date.now() - started)); // keep splash visible briefly
    setTimeout(() => {
      if (splash && !splash.isDestroyed()) splash.destroy();
      if (!settings.startMinimized) { win.show(); win.focus(); }
    }, settings.splash ? wait : 0);
  });

  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('close', (e) => {
    if (!quitting && settings.minimizeToTray) { e.preventDefault(); win.hide(); }
  });
}

// ---------- GitHub sync: renderer.js + plugins/ are pulled from the repo on every launch ----------
const REMOTE_DIR = path.join(DATA_DIR, 'remote');
const REMOTE_PLUGINS = path.join(REMOTE_DIR, 'plugins');
const RENDERER_CACHE = path.join(REMOTE_DIR, 'renderer.js');
fs.mkdirSync(REMOTE_PLUGINS, { recursive: true });
const syncStatus = { repo: '', updated: [], error: null, checkedAt: 0, appUpdate: null };

// raw.githubusercontent.com is edge-cached for minutes (we saw stale files), so use the contents API with
// ETag revalidation: always fresh, and 304 answers don't count against GitHub's rate limit.
const etags = new Map();
async function ghGet(file) {
  const url = `https://api.github.com/repos/${settings.updateRepo}/contents/${file}?ref=${encodeURIComponent(settings.updateBranch || 'main')}`;
  const headers = { Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' };
  const prev = etags.get(file);
  if (prev) headers['If-None-Match'] = prev.etag;
  const r = await net.fetch(url, { signal: AbortSignal.timeout(6000), headers, cache: 'no-store' });
  if (r.status === 304 && prev) return prev.text;
  if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
  const text = await r.text();
  const etag = r.headers.get('etag');
  if (etag) etags.set(file, { etag, text });
  return text;
}
function writeIfChanged(file, code, label) {
  new vm.Script(code); // syntax check: never cache broken code
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (old !== code) { fs.writeFileSync(file, code); syncStatus.updated.push(label); }
}
async function checkRemote() {
  syncStatus.updated = []; syncStatus.error = null; syncStatus.repo = settings.updateRepo;
  if (!settings.autoUpdate || !/^[\w.-]+\/[\w.-]+$/.test(settings.updateRepo || '')) return syncStatus;
  try {
    writeIfChanged(RENDERER_CACHE, await ghGet('renderer.js'), 'renderer.js');
    let index = null;
    try { index = JSON.parse(await ghGet('plugins/index.json')); } catch {}
    if (Array.isArray(index)) {
      const keep = new Set();
      for (const n of index.filter((n) => /^[\w.-]+\.js$/.test(n))) {
        writeIfChanged(path.join(REMOTE_PLUGINS, n), await ghGet('plugins/' + n), 'plugins/' + n);
        keep.add(n);
      }
      for (const f of fs.readdirSync(REMOTE_PLUGINS)) if (!keep.has(f)) fs.rmSync(path.join(REMOTE_PLUGINS, f), { force: true });
    }
  } catch (e) { syncStatus.error = String(e.message || e); }
  syncStatus.checkedAt = Date.now();
  return syncStatus;
}
let remoteReady = Promise.resolve();

// Live updates: poll GitHub while the app is open and hot-swap Kernelord without reloading Discord (keeps calls alive).
async function hotReload() {
  const wc = win?.webContents;
  if (!wc || wc.isLoading()) return;
  const disposed = await wc.executeJavaScript('!!(window.Kernelord && Kernelord.dispose && (Kernelord.dispose(), true))').catch(() => false);
  if (disposed) await injectKernelord();
  else wc.executeJavaScript(`window.Kernelord && Kernelord.toast('Atualização do Kernelord descarregada — reinicia o Kernel para aplicar.')`).catch(() => {});
}
function startLivePolling() {
  setInterval(async () => {
    if (!settings.autoUpdate || !settings.updateRepo || !win?.isVisible()) return; // idle in tray = no network work
    const s = await checkRemote();
    if (s.updated.length) hotReload();
  }, 60 * 1000);
}

function setupAppUpdater() {
  if (!app.isPackaged || !settings.autoUpdate || !/^[\w.-]+\/[\w.-]+$/.test(settings.updateRepo || '')) return;
  try {
    const { autoUpdater } = require('electron-updater');
    const [owner, repo] = settings.updateRepo.split('/');
    autoUpdater.setFeedURL({ provider: 'github', owner, repo });
    autoUpdater.on('update-downloaded', (info) => {
      syncStatus.appUpdate = info.version;
      win?.webContents.executeJavaScript(`window.Kernelord && Kernelord.appUpdateReady(${JSON.stringify(info.version)})`).catch(() => {});
    });
    autoUpdater.on('error', (e) => console.error('[Kernelord] app updater', e.message));
    autoUpdater.checkForUpdates().catch(() => {});
    ipcMain.handle('kn:install-update', () => { quitting = true; autoUpdater.quitAndInstall(); });
  } catch (e) { console.error('[Kernelord] updater unavailable', e.message); }
}

// Inject the Kernelord runtime (our "Vencord") + plugins. executeJavaScript bypasses page CSP.
async function injectKernelord() {
  const wc = win.webContents;
  try {
    if (await wc.executeJavaScript('!!window.Kernelord')) return;
    await remoteReady;
    const bundled = fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8');
    let ok = false;
    if (fs.existsSync(RENDERER_CACHE)) {
      try { await wc.executeJavaScript(fs.readFileSync(RENDERER_CACHE, 'utf8')); ok = !!(await wc.executeJavaScript('!!window.Kernelord')); }
      catch (e) { console.error('[Kernelord] remote renderer failed, using bundled', e); }
    }
    if (!ok) await wc.executeJavaScript(bundled);
    for (const dir of [PLUGINS_DIR, REMOTE_PLUGINS]) {
      for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
        try { await wc.executeJavaScript(fs.readFileSync(path.join(dir, f), 'utf8')); }
        catch (e) { console.error('[Kernelord] plugin failed', f, e); }
      }
    }
    await wc.executeJavaScript('window.Kernelord.ready()');
  } catch (e) { console.error('[Kernelord] inject failed', e); }
}

// ---------- IPC for Kernelord ----------
ipcMain.handle('kn:get', () => settings);
ipcMain.handle('kn:set', (_e, patch) => {
  settings = { ...settings, ...patch };
  saveSettings();
  if ('openAtLogin' in patch) app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin });
  return settings;
});
ipcMain.handle('kn:themes', () =>
  fs.readdirSync(THEMES_DIR).filter((f) => f.endsWith('.css'))
    .map((f) => ({ file: f, css: fs.readFileSync(path.join(THEMES_DIR, f), 'utf8') })));
ipcMain.handle('kn:open', (_e, what) => shell.openPath(what === 'themes' ? THEMES_DIR : PLUGINS_DIR));
ipcMain.handle('kn:relaunch', () => { quitting = true; app.relaunch(); app.quit(); });
ipcMain.handle('kn:version', () => app.getVersion());
ipcMain.handle('kn:status', () => syncStatus);
ipcMain.handle('kn:check-updates', async () => { await checkRemote(); return syncStatus; });

// ---------- Session / screen share ----------
function setupSession() {
  const ses = session.defaultSession;
  ses.setUserAgent(CHROME_UA);
  // Themes load fonts/images/@imports from other hosts; Discord's CSP blocks them (Vesktop strips it too).
  ses.webRequest.onHeadersReceived((details, cb) => {
    const h = { ...details.responseHeaders };
    for (const k of Object.keys(h)) if (/^content-security-policy(-report-only)?$/i.test(k)) delete h[k];
    cb({ responseHeaders: h });
  });
  // live theme reload: edit a .css in the themes folder and it applies instantly
  let tt;
  try {
    fs.watch(THEMES_DIR, () => { clearTimeout(tt); tt = setTimeout(() =>
      win?.webContents.executeJavaScript('window.Kernelord && Kernelord.applyThemes && Kernelord.applyThemes()').catch(() => {}), 300); });
  } catch {}
  const allowed = new Set(['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen', 'display-capture']);
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)));
  ses.setPermissionCheckHandler((_wc, perm) => allowed.has(perm));
  ses.setDisplayMediaRequestHandler((_req, callback) => openPicker(callback), { useSystemPicker: false });
}

async function listSources() {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'], thumbnailSize: { width: 480, height: 270 }, fetchWindowIcons: true
  });
  return sources.map((s) => ({
    id: s.id, name: s.name, type: s.id.startsWith('screen:') ? 'screen' : 'window',
    thumb: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL(),
    icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : ''
  }));
}

function finishPick(result) {
  if (!pendingPick) return;
  const { callback, picker, timer } = pendingPick;
  pendingPick = null;
  clearInterval(timer);
  if (picker && !picker.isDestroyed()) picker.destroy();
  if (!result) return deny(callback);
  const done = () => { try { callback({ video: result.source, audio: result.audio ? 'loopback' : undefined }); } catch (e) { console.error(e); } };
  // hand the chosen resolution/fps to the page; the getDisplayMedia patch applies them as constraints
  win.webContents.executeJavaScript(`window.__knStream = ${JSON.stringify(result.stream)}`).then(done, done);
}

// Streaming limits per plan (approximate Discord tiers). Enforced here, not only in the UI.
const TIERS = { free: { res: 720, fps: 30 }, classic: { res: 1080, fps: 60 }, nitro: { res: 2160, fps: 60 } };
const WIDTH = { 480: 854, 720: 1280, 1080: 1920, 1440: 2560, 2160: 3840 };
// Cancelling a share: Electron may throw from callback() when video was requested; the request is still denied.
function deny(callback) { try { callback({}); } catch {} }
async function detectTier() {
  const t = await win.webContents.executeJavaScript('window.Kernelord && Kernelord.getPremiumType ? Kernelord.getPremiumType() : null').catch(() => null);
  if (t === 2) return { tier: 'nitro', detected: true };
  if (t === 1) return { tier: 'classic', detected: true };
  if (t === 0 || t === 3) return { tier: 'free', detected: true };
  // could not read the plan -> use the choice saved from the picker (default: free)
  return { tier: TIERS[settings.streamTier] ? settings.streamTier : 'free', detected: false };
}
ipcMain.on('picker:tier', (_e, tier) => {
  if (!TIERS[tier] || !pendingPick) return;
  pendingPick.tier = tier; settings.streamTier = tier; saveSettings();
  pendingPick.picker?.webContents.send('init', { tier, limits: TIERS[tier], detected: false });
});

async function openPicker(callback) {
  if (pendingPick) return deny(callback);
  const picker = new BrowserWindow({
    parent: win, modal: true, width: 900, height: 620, resizable: false,
    minimizable: false, maximizable: false, autoHideMenuBar: true, backgroundColor: '#313338',
    title: 'Share your screen', icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, sandbox: true }
  });
  picker.setMenu(null);
  const { tier, detected } = await detectTier();
  pendingPick = { callback, picker, timer: null, sources: [], tier };
  picker.on('closed', () => {
    if (pendingPick && pendingPick.picker === picker) { pendingPick.picker = null; finishPick(null); }
  });
  await picker.loadFile(path.join(__dirname, 'picker.html'));
  picker.webContents.send('init', { tier, limits: TIERS[tier], detected });
  const push = async () => {
    if (!pendingPick || picker.isDestroyed()) return;
    const list = await listSources();
    if (!pendingPick || picker.isDestroyed()) return;
    pendingPick.sources = list;
    picker.webContents.send('sources', list);
  };
  await push();
  if (pendingPick) pendingPick.timer = setInterval(push, 4000);
}

ipcMain.on('picker:choose', async (_e, { id, audio, res, fps }) => {
  if (!pendingPick) return;
  const lim = TIERS[pendingPick.tier];
  const height = Math.min(Number(res) || 720, lim.res);
  const rate = Math.min(Number(fps) || 30, lim.fps);
  const all = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
  const real = all.find((s) => s.id === id);
  finishPick(real ? { source: real, audio, stream: { width: WIDTH[height] || 1280, height, fps: rate, source: height >= 2160 } } : null);
});
ipcMain.on('picker:cancel', () => finishPick(null));

// ---------- Tray ----------
function createTray() {
  tray = new Tray(ICON.resize({ width: 16, height: 16 }));
  tray.setToolTip('Kernel');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Kernel', click: () => { win.show(); win.focus(); } },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', () => { win.isVisible() ? win.hide() : win.show(); });
}

app.whenReady().then(() => {
  if (settings.splash) createSplash();
  remoteReady = checkRemote(); // runs while the splash is showing
  setupSession();
  createWindow();
  createTray();
  setupAppUpdater();
  startLivePolling();
  // keep the login safe on disk even if the app is killed (storage is otherwise flushed lazily)
  const flush = () => { session.defaultSession.flushStorageData(); session.defaultSession.cookies.flushStore().catch(() => {}); };
  setInterval(flush, 20000);
  app.on('before-quit', flush);
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (!settings.minimizeToTray) app.quit(); });
