'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createWindowController,
  ACTIVE_SHORTCUTS,
} = require('../app/windowController');
const {
  REELS_URL,
  LOGIN_URL,
  WINDOW_WIDTH,
  WINDOW_HEIGHT,
  COMMENTS_WINDOW_WIDTH,
  LOGIN_WINDOW_WIDTH,
  LOGIN_WINDOW_HEIGHT,
} = require('../lib/constants');

function createMockWindow({
  url = REELS_URL,
  onExecuteJs = async () => {},
  onInsertCss = async () => {},
} = {}) {
  let currentUrl = url;
  let visible = false;
  let focused = false;
  let audioMuted = true;
  let destroyed = false;
  let bounds = { x: 1104, y: 316, width: WINDOW_WIDTH, height: WINDOW_HEIGHT };
  const calls = {
    show: 0,
    showInactive: 0,
    hide: 0,
    loadURL: [],
    insertCSS: [],
    executeJavaScript: [],
    setBounds: [],
  };

  return {
    calls,
    setUrl(nextUrl) {
      currentUrl = nextUrl;
    },
    isDestroyed: () => destroyed,
    destroy: () => {
      destroyed = true;
    },
    isVisible: () => visible,
    isFocused: () => focused,
    show() {
      visible = true;
      calls.show += 1;
    },
    focus() {
      focused = true;
    },
    showInactive() {
      visible = true;
      calls.showInactive += 1;
    },
    hide() {
      visible = false;
      focused = false;
      calls.hide += 1;
    },
    getBounds: () => ({ ...bounds }),
    setResizable: () => {},
    setBounds(next) {
      bounds = { ...next };
      calls.setBounds.push({ ...next });
    },
    loadURL(nextUrl) {
      calls.loadURL.push(nextUrl);
      currentUrl = nextUrl;
    },
    webContents: {
      getURL: () => currentUrl,
      setAudioMuted(muted) {
        audioMuted = Boolean(muted);
      },
      isAudioMuted: () => audioMuted,
      async insertCSS(css) {
        calls.insertCSS.push(css);
        return onInsertCss(css);
      },
      async executeJavaScript(script) {
        calls.executeJavaScript.push(script);
        return onExecuteJs(script);
      },
    },
  };
}

test('showWindow interrupted by hideWindow during async cookie check does not flash or play video', async () => {
  let resolveSession;
  const sessionPromise = new Promise((resolve) => {
    resolveSession = resolve;
  });
  const win = createMockWindow({ url: REELS_URL });
  const visibilityEvents = [];
  const registered = new Set();

  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: () => sessionPromise,
    registerShortcut: (acc) => {
      registered.add(acc);
      return true;
    },
    unregisterShortcut: (acc) => registered.delete(acc),
    onVisibilityChange: (v) => visibilityEvents.push(v),
  });

  const showTask = controller.showWindow({ focus: false });
  await new Promise((r) => setTimeout(r, 5));

  // hideWindow arrives while showWindow is suspended awaiting hasInstagramSession
  const hideTask = controller.hideWindow();
  resolveSession(true);
  await Promise.all([showTask, hideTask]);

  assert.equal(win.isVisible(), false);
  assert.equal(win.calls.show, 0);
  assert.equal(win.calls.showInactive, 0);
  assert.equal(win.webContents.isAudioMuted(), true);
  assert.equal(registered.size, 0);
  assert.equal(controller.getState().isWindowVisible, false);
  assert.equal(visibilityEvents[visibilityEvents.length - 1], false);
  // PLAY_ACTIVE_VIDEO_JS must never have been injected after hide superseded show
  assert.equal(
    win.calls.executeJavaScript.some((s) => s.includes('window.__rotbotAllowed = true')),
    false
  );
});

test('hideWindow interrupted by showWindow during async PAUSE_ALL_VIDEOS_JS does not hide the window', async () => {
  let releasePause;
  let pauseStarted;
  const pauseStartedPromise = new Promise((resolve) => {
    pauseStarted = resolve;
  });
  const pauseGate = new Promise((resolve) => {
    releasePause = resolve;
  });

  const win = createMockWindow({
    url: REELS_URL,
    onExecuteJs: async (script) => {
      if (script.includes('window.__rotbotAllowed = false')) {
        pauseStarted();
        await pauseGate;
      }
    },
  });
  const registered = new Set();

  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => true,
    registerShortcut: (acc) => {
      registered.add(acc);
      return true;
    },
    unregisterShortcut: (acc) => registered.delete(acc),
  });

  await controller.showWindow({ focus: false });
  assert.equal(win.isVisible(), true);
  assert.equal(registered.size, ACTIVE_SHORTCUTS.length);

  const hideTask = controller.hideWindow();
  await pauseStartedPromise;

  // showWindow arrives while hideWindow is still awaiting PAUSE_ALL_VIDEOS_JS
  const showTask = controller.showWindow({ focus: false });
  releasePause();
  await Promise.all([hideTask, showTask]);

  assert.equal(win.isVisible(), true);
  assert.equal(win.calls.hide, 0);
  assert.equal(controller.getState().isWindowVisible, true);
  assert.equal(registered.size, ACTIVE_SHORTCUTS.length);
  assert.equal(win.webContents.isAudioMuted(), false);
});

test('ready-to-show does not show window if hideWindow or shutdownApp already ran', async () => {
  const win = createMockWindow({ url: REELS_URL });
  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => true,
    showOnStart: true,
  });

  // Hide (e.g., rotbot off / POST /hide) arrives before ready-to-show fires
  await controller.hideWindow();
  await controller.handleReadyToShow({ login: false });

  assert.equal(win.isVisible(), false);
  assert.equal(win.calls.show, 0);
  assert.equal(controller.getState().isWindowVisible, false);
});

test('second-instance --show before mainWindow exists is queued and applied onWindowCreated', async () => {
  let win = null;
  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => true,
  });

  await controller.handleSecondInstance(['electron', 'main.js', '--show']);
  assert.equal(controller.getState().pendingSecondInstanceShow, true);

  win = createMockWindow({ url: REELS_URL });
  await controller.onWindowCreated();

  assert.equal(controller.getState().pendingSecondInstanceShow, false);
  assert.equal(win.isVisible(), true);
  assert.equal(win.calls.show, 1);
  assert.equal(controller.getState().isWindowVisible, true);
});

test('auth expiry during navigation closes comments, unregisters shortcuts, resizes to login, and redirects', async () => {
  let loggedIn = true;
  const win = createMockWindow({ url: REELS_URL });
  const registered = new Set();

  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => loggedIn,
    registerShortcut: (acc) => {
      registered.add(acc);
      return true;
    },
    unregisterShortcut: (acc) => registered.delete(acc),
  });

  await controller.showWindow({ focus: false });
  await controller.toggleComments();
  assert.equal(controller.getState().isCommentsOpen, true);
  assert.equal(win.getBounds().width, COMMENTS_WINDOW_WIDTH);
  assert.equal(registered.size, ACTIVE_SHORTCUTS.length);

  // Session cookie expires while user is on /reels/
  loggedIn = false;
  await controller.handleNavigation('did-navigate');

  assert.equal(controller.getState().isCommentsOpen, false);
  assert.equal(registered.size, 0);
  assert.equal(win.getBounds().width, LOGIN_WINDOW_WIDTH);
  assert.equal(win.getBounds().height, LOGIN_WINDOW_HEIGHT);
  assert.equal(win.calls.loadURL[win.calls.loadURL.length - 1], LOGIN_URL);
});

test('showWindow preserves /challenge/ auth checkpoint and does not register Reels shortcuts or allow comments', async () => {
  const challengeUrl = 'https://www.instagram.com/challenge/action/123/';
  const win = createMockWindow({ url: challengeUrl });
  const registered = new Set();

  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => true,
    registerShortcut: (acc) => {
      registered.add(acc);
      return true;
    },
    unregisterShortcut: (acc) => registered.delete(acc),
  });

  await controller.showWindow({ focus: false });
  assert.equal(win.isVisible(), true);
  assert.equal(win.calls.loadURL.length, 0);
  assert.equal(win.getBounds().width, LOGIN_WINDOW_WIDTH);
  assert.equal(win.getBounds().height, LOGIN_WINDOW_HEIGHT);
  assert.equal(registered.size, 0);

  // toggleComments must be ignored on auth checkpoint pages
  await controller.toggleComments();
  assert.equal(controller.getState().isCommentsOpen, false);
  assert.equal(win.getBounds().width, LOGIN_WINDOW_WIDTH);
});

test('repeated did-navigate-in-page Reel scrolls inject CSS only once per document load', async () => {
  const win = createMockWindow({ url: 'https://www.instagram.com/reels/AAA/' });
  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => true,
  });

  await controller.handleNavigation('dom-ready');
  assert.equal(win.calls.insertCSS.length, 2);

  // Simulate scrolling through 5 Reels (did-navigate-in-page)
  for (let i = 0; i < 5; i += 1) {
    win.setUrl(`https://www.instagram.com/reels/REEL_${i}/`);
    await controller.handleNavigation('did-navigate-in-page');
  }
  assert.equal(win.calls.insertCSS.length, 2);

  // Full document navigation resets CSS injection flag
  await controller.handleNavigation('did-navigate');
  assert.equal(win.calls.insertCSS.length, 4);
});

test('rapid toggleComments and closeCommentsIfOpen stay serialized with matching window width', async () => {
  let releaseClose;
  let closeStarted;
  const closeStartedPromise = new Promise((resolve) => {
    closeStarted = resolve;
  });
  const closeGate = new Promise((resolve) => {
    releaseClose = resolve;
  });

  const win = createMockWindow({
    url: REELS_URL,
    onExecuteJs: async (script) => {
      if (script.includes('__rotbotSetCommentsOpen(false)')) {
        closeStarted();
        await closeGate;
      }
    },
  });

  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => true,
  });

  await controller.showWindow({ focus: false });
  await controller.toggleComments();
  assert.equal(controller.getState().isCommentsOpen, true);
  assert.equal(win.getBounds().width, COMMENTS_WINDOW_WIDTH);

  // Close starts and suspends while another toggleComments re-opens comments
  const closeTask = controller.closeCommentsIfOpen();
  await closeStartedPromise;
  const reopenTask = controller.toggleComments();
  releaseClose();
  await Promise.all([closeTask, reopenTask]);

  assert.equal(controller.getState().isCommentsOpen, true);
  assert.equal(win.getBounds().width, COMMENTS_WINDOW_WIDTH);
});

test('prepareLogout still clears storage even if shutdownApp already started, and releases lock before quit', async () => {
  const events = [];
  const win = createMockWindow({ url: REELS_URL });
  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => true,
    clearSessionStorage: async () => {
      events.push('clear-storage');
    },
    releaseSingleInstanceLock: () => {
      events.push('release-lock');
    },
    closeControlServer: async () => {
      events.push('close-server');
    },
    quitApp: () => {
      events.push('quit');
    },
  });

  controller.markQuitting();
  await controller.prepareLogout();
  await controller.logoutAndQuit();

  assert.deepEqual(events, ['clear-storage', 'release-lock', 'close-server', 'quit']);
});

test('repeated showWindow while already visible does not re-run PLAY_ACTIVE_VIDEO_JS, but hide then show resets to unpaused', async () => {
  const win = createMockWindow({ url: REELS_URL });
  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => true,
  });

  const countPlayCalls = () =>
    win.calls.executeJavaScript.filter((s) =>
      s.includes('window.__rotbotAllowed = true')
    ).length;

  // Initial HIDDEN -> VISIBLE start runs PLAY_ACTIVE_VIDEO_JS once (unpaused default)
  await controller.showWindow({ focus: false });
  assert.equal(win.isVisible(), true);
  assert.equal(countPlayCalls(), 1);

  // Repeated showWindow while already visible (e.g. tool call or focus) must NOT unpause
  await controller.showWindow({ focus: false });
  await controller.showWindow({ focus: true });
  assert.equal(countPlayCalls(), 1);

  // After hide and fresh show (rotbot stopped/hidden and came back), PLAY_ACTIVE_VIDEO_JS runs again
  await controller.hideWindow();
  assert.equal(win.isVisible(), false);
  await controller.showWindow({ focus: false });
  assert.equal(win.isVisible(), true);
  assert.equal(countPlayCalls(), 2);
});

test('windowController tracks active Reels watch turns, excludes paused time from activeMs, ignores auth routes, and flushes once on hide', async () => {
  let fakeNow = 100000;
  const turns = [];
  const reelViews = [];
  const interactions = [];

  const win = createMockWindow({ url: LOGIN_URL });
  let loggedIn = false;

  const controller = createWindowController({
    getWindow: () => win,
    hasInstagramSession: async () => loggedIn,
    now: () => fakeNow,
    onRecordTurn: (t) => turns.push(t),
    onRecordReelView: (r) => reelViews.push(r),
    onRecordInteraction: (i) => interactions.push(i),
  });

  // Showing on /accounts/login must NOT start a watch turn or record events
  await controller.showWindow({ focus: true, sessionId: 'sess-auth' });
  assert.equal(controller.getLiveTurnSnapshot(), null);
  controller.handleStatsEvent({ type: 'reel_view', reelKey: 'reel:ignored' });
  assert.equal(reelViews.length, 0);

  // User logs in and lands on /reels/
  loggedIn = true;
  win.setUrl('https://www.instagram.com/reels/R1/');
  fakeNow = 110000;
  await controller.handleNavigation('did-navigate');
  assert.equal(controller.getState().hasActiveTurn, true);

  // Watch 2 reels, pause for 15s during a 45s turn, like & save
  fakeNow = 115000;
  controller.handleStatsEvent({ type: 'reel_view', reelKey: 'reel:R1' });
  controller.handleStatsEvent({ type: 'like', delta: 1 });
  controller.handleStatsEvent({ type: 'pause_state', paused: true });

  fakeNow = 130000; // 15s paused
  controller.handleStatsEvent({ type: 'pause_state', paused: false });
  controller.handleStatsEvent({ type: 'reel_view', reelKey: 'reel:R2' });
  controller.handleStatsEvent({ type: 'save', delta: 1 });

  fakeNow = 155000; // 45s total wall duration, 30s active unpaused
  const live = controller.getLiveTurnSnapshot();
  assert.deepEqual(live, {
    startedAt: 110000,
    durationMs: 45000,
    activeMs: 30000,
    reels: 2,
    sessionId: 'sess-auth',
  });

  // Hide + shutdown flushes the turn exactly once
  await controller.hideWindow();
  await controller.shutdownApp();

  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0], {
    startedAt: 110000,
    endedAt: 155000,
    durationMs: 45000,
    activeMs: 30000,
    reels: 2,
    sessionId: 'sess-auth',
  });
  assert.equal(reelViews.length, 2);
  assert.equal(interactions.length, 2);
  assert.equal(controller.getLiveTurnSnapshot(), null);
});
