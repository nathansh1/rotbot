'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const {
  HOST,
  PORT,
  REELS_URL,
  PARTITION,
  WINDOW_WIDTH,
  WINDOW_HEIGHT,
  WINDOW_MARGIN,
} = require('../lib/constants');
const { createControlServer } = require('./server');
const {
  INJECTED_CSS,
  buildInstallGuardScript,
  PLAY_ACTIVE_VIDEO_JS,
  PAUSE_ALL_VIDEOS_JS,
} = require('./pageScripts');

// Allow unmuted programmatic video.play() when Claude triggers POST /show.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const showOnStart = process.argv.includes('--show');

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let controlServer = null;
let isWindowVisible = false;
let isQuitting = false;

function getBottomRightPosition() {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: Math.round(workArea.x + workArea.width - WINDOW_WIDTH - WINDOW_MARGIN),
    y: Math.round(workArea.y + workArea.height - WINDOW_HEIGHT - WINDOW_MARGIN),
  };
}

function getCleanUserAgent(win) {
  const defaultUa = win.webContents.getUserAgent();
  return defaultUa
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\srotbot\/[^\s]+/gi, '');
}

async function injectPageEnhancements(win) {
  if (!win || win.isDestroyed()) {
    return;
  }
  try {
    await win.webContents.insertCSS(INJECTED_CSS);
    await win.webContents.executeJavaScript(
      buildInstallGuardScript(isWindowVisible),
      true
    );
  } catch {
    // Page may still be transitioning or destroyed.
  }
}

async function showWindow({ focus = false } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  isWindowVisible = true;

  if (focus) {
    mainWindow.show();
    mainWindow.focus();
  } else {
    mainWindow.showInactive();
  }

  try {
    await mainWindow.webContents.executeJavaScript(PLAY_ACTIVE_VIDEO_JS, true);
  } catch {
    // Ignore if page is still loading.
  }
}

async function hideWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  isWindowVisible = false;
  try {
    await mainWindow.webContents.executeJavaScript(PAUSE_ALL_VIDEOS_JS, true);
  } catch {
    // Ignore if page is not ready.
  }

  if (mainWindow.isVisible()) {
    mainWindow.hide();
  }
}

function createWindow() {
  const { x, y } = getBottomRightPosition();

  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    x,
    y,
    frame: false,
    resizable: false,
    show: false,
    alwaysOnTop: true,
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

  const userAgent = getCleanUserAgent(win);
  win.webContents.setUserAgent(userAgent);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://www.instagram.com/')) {
      win.loadURL(url, { userAgent });
    }
    return { action: 'deny' };
  });

  win.webContents.on('did-finish-load', () => {
    injectPageEnhancements(win);
  });

  win.webContents.on('did-navigate-in-page', () => {
    injectPageEnhancements(win);
  });

  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideWindow();
    }
  });

  win.loadURL(REELS_URL, { userAgent });

  if (showOnStart) {
    win.once('ready-to-show', () => {
      showWindow({ focus: true });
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

app.on('second-instance', (_event, argv) => {
  if (argv.includes('--show')) {
    showWindow({ focus: true });
  }
});

app.on('before-quit', () => {
  isQuitting = true;
});

ipcMain.on('rotbot:hide', () => {
  hideWindow();
});

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !showOnStart && app.dock) {
    app.dock.hide();
  }

  mainWindow = createWindow();

  controlServer = createControlServer({
    host: HOST,
    port: PORT,
    onShow: showWindow,
    onHide: hideWindow,
    onShutdown: shutdownApp,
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

app.on('window-all-closed', () => {
  if (isQuitting) {
    app.quit();
  }
});
