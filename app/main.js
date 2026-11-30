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
  LOGIN_WINDOW_WIDTH,
  LOGIN_WINDOW_HEIGHT,
  IDLE_TIMEOUT_MS,
} = require('../lib/constants');
const { createControlServer } = require('./server');
const { createWindowController } = require('./windowController');
const { readState, setEnabled, setMuted } = require('../lib/state');
const {
  recordTurn,
  recordReelView,
  recordInteraction,
} = require('../lib/stats');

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

const controller = createWindowController({
  getWindow: () => mainWindow,
  hasInstagramSession,
  getPrimaryWorkArea: () => screen.getPrimaryDisplay().workArea,
  registerShortcut: (accelerator, handler) =>
    globalShortcut.register(accelerator, handler),
  unregisterShortcut: (accelerator) => globalShortcut.unregister(accelerator),
  getUserAgent: () => mainUserAgent,
  onVisibilityChange: (visible, opts) => {
    if (controlServer) {
      controlServer.markVisible(visible, opts);
    }
  },
  onMuteStateSync: (muted) => {
    if (controlServer) {
      controlServer.setMutedState(muted);
    }
  },
  persistMute: (muted) => {
    setMuted(muted);
  },
  onRecordTurn: (turn) => {
    recordTurn(turn);
  },
  onRecordReelView: (evt) => {
    recordReelView(evt);
  },
  onRecordInteraction: (evt) => {
    recordInteraction(evt);
  },
  clearSessionStorage: async () => {
    const ses =
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents.session
        : session.fromPartition(PARTITION);
    await ses.clearStorageData();
    await ses.clearCache();
  },
  closeControlServer: async () => {
    if (controlServer) {
      await controlServer.close();
    }
  },
  releaseSingleInstanceLock: () => {
    if (typeof app.releaseSingleInstanceLock === 'function') {
      app.releaseSingleInstanceLock();
    }
  },
  quitApp: () => {
    app.quit();
  },
  initialMuted: false,
  showOnStart,
});

async function createWindow() {
  const { x, y } = controller.getBottomRightPosition(WINDOW_WIDTH, WINDOW_HEIGHT);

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
  // Always start muted while window is hidden; showWindow() unmutes if !isUserMuted.
  win.webContents.setAudioMuted(true);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://www.instagram.com/')) {
      controller.markDocumentNavigated();
      win.loadURL(url, { userAgent: mainUserAgent });
    }
    return { action: 'deny' };
  });

  win.webContents.on('dom-ready', () => controller.handleNavigation('dom-ready'));
  win.webContents.on('did-navigate', () => controller.handleNavigation('did-navigate'));
  win.webContents.on('did-finish-load', () =>
    controller.handleNavigation('did-finish-load')
  );
  win.webContents.on('did-navigate-in-page', () =>
    controller.handleNavigation('did-navigate-in-page')
  );

  win.on('close', (event) => {
    if (!controller.getState().isQuitting) {
      event.preventDefault();
      controller.hideWindow({ userDismissed: true });
    }
  });

  const loggedIn = await hasInstagramSession(win);
  if (loggedIn) {
    controller.applyWindowSize(win, WINDOW_WIDTH, WINDOW_HEIGHT);
    win.loadURL(REELS_URL, { userAgent: mainUserAgent });
  } else {
    controller.applyWindowSize(win, LOGIN_WINDOW_WIDTH, LOGIN_WINDOW_HEIGHT);
    win.loadURL(LOGIN_URL, { userAgent: mainUserAgent });
  }

  if (showOnStart) {
    win.once('ready-to-show', () => {
      controller.handleReadyToShow({ login: !loggedIn });
    });
  }

  return win;
}

app.on('second-instance', (_event, argv) => {
  controller.handleSecondInstance(argv);
});

app.on('before-quit', () => {
  controller.markQuitting();
});

app.on('will-quit', () => {
  controller.unregisterActiveShortcuts();
});

ipcMain.on('rotbot:hide', () => {
  controller.hideWindow({ userDismissed: true });
});

ipcMain.on('rotbot:close-comments', () => {
  controller.closeCommentsIfOpen();
});

ipcMain.on('rotbot:stats-event', (_event, payload) => {
  controller.handleStatsEvent(payload);
});

if (!isLogoutOnly) {
  app.whenReady().then(async () => {
    if (process.platform === 'darwin' && !showOnStart && app.dock) {
      app.dock.hide();
    }

    const initialState = readState();
    controller.syncInitialMuted(initialState.muted);

    mainWindow = await createWindow();
    await controller.onWindowCreated();

    // Re-read persisted state right before binding the HTTP server so any
    // `rotbot off` / `rotbot mute` run during Electron startup is not lost.
    const latestState = readState();
    controller.syncInitialMuted(latestState.muted);

    controlServer = createControlServer({
      host: HOST,
      port: PORT,
      initialEnabled: latestState.enabled,
      initialMuted: latestState.muted,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      onShow: (opts) => controller.showWindow(opts),
      onHide: () => controller.hideWindow(),
      onShutdown: () => controller.shutdownApp(),
      onBeforeLogout: () => controller.prepareLogout(),
      onLogout: () => controller.logoutAndQuit(),
      onModeChange: (nextEnabled) => {
        try {
          setEnabled(nextEnabled);
        } catch {
          // Ignore state persistence failures inside daemon.
        }
      },
      onMuteChange: (nextMuted) =>
        controller.applyMuteState(nextMuted, { persist: true, showToast: true }),
      getLiveStats: () => controller.getLiveTurnSnapshot(),
    });

    try {
      await controlServer.start();
    } catch (err) {
      // Another instance is already bound to HOST:PORT; exit quietly.
      if (err && err.code === 'EADDRINUSE') {
        controller.markQuitting();
        app.quit();
        return;
      }
      throw err;
    }
  });
}

app.on('window-all-closed', () => {
  if (controller.getState().isQuitting) {
    app.quit();
  }
});
