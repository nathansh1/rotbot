'use strict';

const path = require('path');
const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  screen,
  session,
} = require('electron');
const {
  HOST,
  PORT,
  REELS_URL,
  LOGIN_URL,
  PARTITION,
  WINDOW_WIDTH,
  WINDOW_HEIGHT,
  COMMENTS_WINDOW_WIDTH,
  LOGIN_WINDOW_WIDTH,
  LOGIN_WINDOW_HEIGHT,
  WINDOW_MARGIN,
  IDLE_TIMEOUT_MS,
} = require('../lib/constants');
const { createControlServer } = require('./server');
const { readState, setEnabled, setMuted } = require('../lib/state');
const {
  INJECTED_CSS,
  COMMENTS_MODE_CSS,
  buildInstallGuardScript,
  PLAY_ACTIVE_VIDEO_JS,
  PAUSE_ALL_VIDEOS_JS,
  TRIGGER_PAUSE_TOGGLE_JS,
  NEXT_REEL_JS,
  PREV_REEL_JS,
  buildSetMutedScript,
  TRIGGER_LIKE_JS,
  TRIGGER_SAVE_JS,
  buildSetCommentsOpenScript,
} = require('./pageScripts');

// Allow unmuted programmatic video.play() when an agent triggers POST /show.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const isLogoutOnly = process.argv.includes('--logout');
const showOnStart = process.argv.includes('--show');

if (isLogoutOnly) {
  app.whenReady().then(async () => {
    if (process.platform === 'darwin' && app.dock) {
      app.dock.hide();
    }
    try {
      const ses = session.fromPartition(PARTITION);
      await ses.clearStorageData();
      await ses.clearCache();
    } catch {
      // Best-effort clear.
    }
    app.quit();
  });
} else {
  const gotSingleInstanceLock = app.requestSingleInstanceLock();
  if (!gotSingleInstanceLock) {
    app.quit();
    process.exit(0);
  }
}

let mainWindow = null;
let mainUserAgent = '';
let controlServer = null;
let isWindowVisible = false;
let isUserMuted = false;
let isCommentsOpen = false;
let shortcutsRegistered = false;
let isQuitting = false;

const SHORTCUT_PAUSE = 'Control+Alt+P';
const SHORTCUT_MUTE = 'Control+Alt+M';
const SHORTCUT_NEXT = 'Control+Alt+Down';
const SHORTCUT_PREV = 'Control+Alt+Up';
const SHORTCUT_LIKE = 'Control+Alt+L';
const SHORTCUT_SAVE = 'Control+Alt+S';
const SHORTCUT_COMMENTS = 'Control+Alt+C';
const ACTIVE_SHORTCUTS = [
  SHORTCUT_PAUSE,
  SHORTCUT_MUTE,
  SHORTCUT_NEXT,
  SHORTCUT_PREV,
  SHORTCUT_LIKE,
  SHORTCUT_SAVE,
  SHORTCUT_COMMENTS,
];

function getBottomRightPosition(width = WINDOW_WIDTH, height = WINDOW_HEIGHT) {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: Math.round(workArea.x + workArea.width - width - WINDOW_MARGIN),
    y: Math.round(workArea.y + workArea.height - height - WINDOW_MARGIN),
  };
}

function getCleanUserAgent(win) {
  const defaultUa = win.webContents.getUserAgent();
  return defaultUa
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\srotbot\/[^\s]+/gi, '');
}

async function hasInstagramSession(win) {
  if (!win || win.isDestroyed()) {
    return false;
  }
  try {
    const cookies = await win.webContents.session.cookies.get({
      url: 'https://www.instagram.com',
      name: 'sessionid',
    });
    return cookies.some((cookie) => Boolean(cookie && cookie.value));
  } catch {
    return false;
  }
}

function parsePathname(urlStr) {
  try {
    return new URL(urlStr).pathname;
  } catch {
    return '';
  }
}

function isAuthPathname(pathname) {
  return (
    pathname.startsWith('/accounts/') ||
    pathname.startsWith('/challenge/') ||
    pathname.startsWith('/consent/') ||
    pathname.startsWith('/oauth/')
  );
}

function applyWindowSize(win, width, height) {
  if (!win || win.isDestroyed()) {
    return;
  }
  const current = win.getBounds();
  if (current.width === width && current.height === height) {
    return;
  }
  const { x, y } = getBottomRightPosition(width, height);
  win.setResizable(true);
  win.setBounds({ x, y, width, height }, false);
  win.setResizable(false);
}

function setWindowWidthAnchoredRight(win, width, height = WINDOW_HEIGHT) {
  if (!win || win.isDestroyed()) {
    return;
  }
  const current = win.getBounds();
  if (current.width === width && current.height === height) {
    return;
  }
  const { workArea } = screen.getPrimaryDisplay();
  const rightEdge = current.x + current.width;
  const nextX = Math.max(workArea.x, Math.round(rightEdge - width));
  win.setResizable(true);
  win.setBounds({ x: nextX, y: current.y, width, height }, false);
  win.setResizable(false);
}

async function triggerActiveReelAction(script) {
  if (!mainWindow || mainWindow.isDestroyed() || !isWindowVisible) {
    return;
  }
  try {
    await mainWindow.webContents.executeJavaScript(script, true);
  } catch {
    // Ignore if page is not ready.
  }
}

async function toggleComments() {
  if (!mainWindow || mainWindow.isDestroyed() || !isWindowVisible) {
    return;
  }

  isCommentsOpen = !isCommentsOpen;
  if (isCommentsOpen) {
    setWindowWidthAnchoredRight(mainWindow, COMMENTS_WINDOW_WIDTH, WINDOW_HEIGHT);
    await triggerActiveReelAction(buildSetCommentsOpenScript(true));
  } else {
    await triggerActiveReelAction(buildSetCommentsOpenScript(false));
    setWindowWidthAnchoredRight(mainWindow, WINDOW_WIDTH, WINDOW_HEIGHT);
  }
}

async function closeCommentsIfOpen() {
  if (!isCommentsOpen) {
    return;
  }
  isCommentsOpen = false;
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      await mainWindow.webContents.executeJavaScript(
        buildSetCommentsOpenScript(false),
        true
      );
    } catch {
      // Ignore if page is not ready.
    }
    setWindowWidthAnchoredRight(mainWindow, WINDOW_WIDTH, WINDOW_HEIGHT);
  }
}

async function applyMuteState(nextMuted, { persist = true, showToast = true } = {}) {
  isUserMuted = Boolean(nextMuted);

  if (controlServer) {
    controlServer.setMutedState(isUserMuted);
  }

  if (persist) {
    try {
      setMuted(isUserMuted);
    } catch {
      // Ignore state persistence failures inside daemon.
    }
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.setAudioMuted(!isWindowVisible || isUserMuted);
    try {
      await mainWindow.webContents.executeJavaScript(
        buildSetMutedScript(isUserMuted, showToast),
        true
      );
    } catch {
      // Ignore if page is not ready.
    }
  }
}

function registerActiveShortcuts() {
  if (shortcutsRegistered || !isWindowVisible) {
    return;
  }

  try {
    globalShortcut.register(SHORTCUT_PAUSE, () => {
      triggerActiveReelAction(TRIGGER_PAUSE_TOGGLE_JS);
    });
  } catch {
    // Ignore if accelerator is unavailable.
  }

  try {
    globalShortcut.register(SHORTCUT_MUTE, () => {
      applyMuteState(!isUserMuted, { persist: true, showToast: true });
    });
  } catch {
    // Ignore if accelerator is unavailable.
  }

  try {
    globalShortcut.register(SHORTCUT_NEXT, () => {
      triggerActiveReelAction(NEXT_REEL_JS);
    });
  } catch {
    // Ignore if accelerator is unavailable.
  }

  try {
    globalShortcut.register(SHORTCUT_PREV, () => {
      triggerActiveReelAction(PREV_REEL_JS);
    });
  } catch {
    // Ignore if accelerator is unavailable.
  }

  try {
    globalShortcut.register(SHORTCUT_LIKE, () => {
      triggerActiveReelAction(TRIGGER_LIKE_JS);
    });
  } catch {
    // Ignore if accelerator is unavailable.
  }

  try {
    globalShortcut.register(SHORTCUT_SAVE, () => {
      triggerActiveReelAction(TRIGGER_SAVE_JS);
    });
  } catch {
    // Ignore if accelerator is unavailable.
  }

  try {
    globalShortcut.register(SHORTCUT_COMMENTS, () => {
      toggleComments();
    });
  } catch {
    // Ignore if accelerator is unavailable.
  }

  shortcutsRegistered = true;
}

function unregisterActiveShortcuts() {
  if (!shortcutsRegistered) {
    return;
  }
  for (const accelerator of ACTIVE_SHORTCUTS) {
    try {
      globalShortcut.unregister(accelerator);
    } catch {
      // Ignore unregister errors during shutdown.
    }
  }
  shortcutsRegistered = false;
}

async function syncAuthRouteAndSize(win) {
  if (!win || win.isDestroyed()) {
    return;
  }

  const currentUrl = win.webContents.getURL();
  const pathname = parsePathname(currentUrl);
  const loggedIn = await hasInstagramSession(win);

  if (!loggedIn) {
    applyWindowSize(win, LOGIN_WINDOW_WIDTH, LOGIN_WINDOW_HEIGHT);
    if (pathname.startsWith('/reels')) {
      win.loadURL(LOGIN_URL, { userAgent: mainUserAgent });
    }
    return;
  }

  if (!pathname.startsWith('/reels') && !isAuthPathname(pathname)) {
    applyWindowSize(win, WINDOW_WIDTH, WINDOW_HEIGHT);
    win.loadURL(REELS_URL, { userAgent: mainUserAgent });
    return;
  }

  if (pathname.startsWith('/reels')) {
    if (isCommentsOpen) {
      setWindowWidthAnchoredRight(win, COMMENTS_WINDOW_WIDTH, WINDOW_HEIGHT);
    } else {
      applyWindowSize(win, WINDOW_WIDTH, WINDOW_HEIGHT);
    }
    if (isWindowVisible) {
      registerActiveShortcuts();
    }
  }
}

async function injectPageEnhancements(win) {
  if (!win || win.isDestroyed()) {
    return;
  }
  try {
    await win.webContents.insertCSS(INJECTED_CSS);
    await win.webContents.insertCSS(COMMENTS_MODE_CSS);
    await win.webContents.executeJavaScript(
      buildInstallGuardScript(isWindowVisible, isUserMuted),
      true
    );
  } catch {
    // Page may still be transitioning or destroyed.
  }
}

async function showWindow({ focus = false, login = false } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  isWindowVisible = true;
  if (controlServer) {
    controlServer.markVisible(true);
  }
  mainWindow.webContents.setAudioMuted(isUserMuted);

  const loggedIn = await hasInstagramSession(mainWindow);
  const pathname = parsePathname(mainWindow.webContents.getURL());

  if (!loggedIn) {
    isCommentsOpen = false;
    unregisterActiveShortcuts();
    applyWindowSize(mainWindow, LOGIN_WINDOW_WIDTH, LOGIN_WINDOW_HEIGHT);
    if (!isAuthPathname(pathname)) {
      mainWindow.loadURL(LOGIN_URL, { userAgent: mainUserAgent });
    }
  } else {
    if (isCommentsOpen) {
      setWindowWidthAnchoredRight(mainWindow, COMMENTS_WINDOW_WIDTH, WINDOW_HEIGHT);
    } else {
      applyWindowSize(mainWindow, WINDOW_WIDTH, WINDOW_HEIGHT);
    }
    if (!pathname.startsWith('/reels')) {
      mainWindow.loadURL(REELS_URL, { userAgent: mainUserAgent });
    }
  }

  if (focus) {
    mainWindow.show();
    mainWindow.focus();
  } else {
    mainWindow.showInactive();
  }

  if (loggedIn) {
    registerActiveShortcuts();
    try {
      await mainWindow.webContents.executeJavaScript(PLAY_ACTIVE_VIDEO_JS, true);
    } catch {
      // Ignore if page is still loading.
    }
  }
}

async function hideWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  isWindowVisible = false;
  if (controlServer) {
    controlServer.markVisible(false);
  }
  unregisterActiveShortcuts();
  await closeCommentsIfOpen();
  mainWindow.webContents.setAudioMuted(true);
  try {
    await mainWindow.webContents.executeJavaScript(PAUSE_ALL_VIDEOS_JS, true);
  } catch {
    // Ignore if page is not ready.
  }

  if (mainWindow.isVisible()) {
    mainWindow.hide();
  }
}

async function createWindow() {
  const { x, y } = getBottomRightPosition(WINDOW_WIDTH, WINDOW_HEIGHT);

  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    x,
    y,
    frame: false,
    resizable: false,
    show: false,
    alwaysOnTop: true,
    acceptFirstMouse: true,
    skipTaskbar: true,
    hasShadow: true,
    backgroundColor: '#000000',
    webPreferences: {
      partition: PARTITION,
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  mainUserAgent = getCleanUserAgent(win);
  win.webContents.setUserAgent(mainUserAgent);
  win.webContents.setAudioMuted(!showOnStart || isUserMuted);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://www.instagram.com/')) {
      win.loadURL(url, { userAgent: mainUserAgent });
    }
    return { action: 'deny' };
  });

  const handleNavigation = async () => {
    await syncAuthRouteAndSize(win);
    await injectPageEnhancements(win);
  };

  win.webContents.on('dom-ready', handleNavigation);
  win.webContents.on('did-navigate', handleNavigation);
  win.webContents.on('did-finish-load', handleNavigation);
  win.webContents.on('did-navigate-in-page', handleNavigation);

  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideWindow();
    }
  });

  const loggedIn = await hasInstagramSession(win);
  if (loggedIn) {
    applyWindowSize(win, WINDOW_WIDTH, WINDOW_HEIGHT);
    win.loadURL(REELS_URL, { userAgent: mainUserAgent });
  } else {
    applyWindowSize(win, LOGIN_WINDOW_WIDTH, LOGIN_WINDOW_HEIGHT);
    win.loadURL(LOGIN_URL, { userAgent: mainUserAgent });
  }

  if (showOnStart) {
    win.once('ready-to-show', () => {
      showWindow({ focus: true, login: !loggedIn });
    });
  }

  return win;
}

async function shutdownApp() {
  if (isQuitting) {
    return;
  }
  isQuitting = true;

  try {
    await hideWindow();
  } catch {
    // Ignore cleanup errors.
  }

  if (controlServer) {
    try {
      await controlServer.close();
    } catch {
      // Ignore close errors.
    }
  }

  app.quit();
}

async function logoutAndQuit() {
  if (isQuitting) {
    return;
  }
  isQuitting = true;
  unregisterActiveShortcuts();

  try {
    const ses =
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents.session
        : session.fromPartition(PARTITION);
    await ses.clearStorageData();
    await ses.clearCache();
  } catch {
    // Best-effort clear.
  }

  if (controlServer) {
    try {
      await controlServer.close();
    } catch {
      // Ignore close errors.
    }
  }

  app.quit();
}

app.on('second-instance', (_event, argv) => {
  if (argv.includes('--show')) {
    showWindow({ focus: true, login: true });
  }
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('will-quit', () => {
  unregisterActiveShortcuts();
});

ipcMain.on('rotbot:hide', () => {
  hideWindow();
});

ipcMain.on('rotbot:close-comments', () => {
  closeCommentsIfOpen();
});

if (!isLogoutOnly) {
  app.whenReady().then(async () => {
    if (process.platform === 'darwin' && !showOnStart && app.dock) {
      app.dock.hide();
    }

    const { enabled: initialEnabled, muted: initialMuted } = readState();
    isUserMuted = initialMuted;

    mainWindow = await createWindow();

    controlServer = createControlServer({
      host: HOST,
      port: PORT,
      initialEnabled,
      initialMuted,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      onShow: showWindow,
      onHide: hideWindow,
      onShutdown: shutdownApp,
      onLogout: logoutAndQuit,
      onModeChange: (nextEnabled) => {
        try {
          setEnabled(nextEnabled);
        } catch {
          // Ignore state persistence failures inside daemon.
        }
      },
      onMuteChange: (nextMuted) => {
        applyMuteState(nextMuted, { persist: true, showToast: true });
      },
    });

    try {
      await controlServer.start();
    } catch (err) {
      // Another instance is already bound to HOST:PORT; exit quietly.
      if (err && err.code === 'EADDRINUSE') {
        isQuitting = true;
        app.quit();
        return;
      }
      throw err;
    }
  });
}

app.on('window-all-closed', () => {
  if (isQuitting) {
    app.quit();
  }
});
