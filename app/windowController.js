'use strict';

const {
  REELS_URL,
  LOGIN_URL,
  WINDOW_WIDTH,
  WINDOW_HEIGHT,
  COMMENTS_WINDOW_WIDTH,
  LOGIN_WINDOW_WIDTH,
  LOGIN_WINDOW_HEIGHT,
  WINDOW_MARGIN,
} = require('../lib/constants');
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

function createWindowController({
  getWindow = () => null,
  hasInstagramSession = async () => false,
  getPrimaryWorkArea = () => ({ x: 0, y: 0, width: 1440, height: 900 }),
  registerShortcut = () => false,
  unregisterShortcut = () => {},
  getUserAgent = () => '',
  onVisibilityChange = () => {},
  onMuteStateSync = () => {},
  persistMute = () => {},
  onRecordTurn = () => {},
  onRecordReelView = () => {},
  onRecordInteraction = () => {},
  now = () => Date.now(),
  clearSessionStorage = async () => {},
  closeControlServer = async () => {},
  releaseSingleInstanceLock = () => {},
  quitApp = () => {},
  initialMuted = false,
  showOnStart = false,
} = {}) {
  let isWindowVisible = false;
  let isUserMuted = Boolean(initialMuted);
  let isCommentsOpen = false;
  let isQuitting = false;
  let storageCleared = false;
  let hasExplicitVisibilityAction = false;
  let pendingSecondInstanceShow = false;
  let visibilityEpoch = 0;
  let cssInjectedForCurrentDoc = false;
  let lastRedirectUrl = null;
  let lastRedirectAt = 0;
  let actionChain = Promise.resolve();
  let activeSessionId = null;
  let activeTurn = null;
  const registeredShortcuts = new Set();

  function startTurnIfNeeded(sessionId = activeSessionId) {
    if (!isWindowVisible || isQuitting || activeTurn) {
      return;
    }
    const cleanId =
      typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
    activeTurn = {
      sessionId: cleanId,
      startedAt: now(),
      pausedAt: null,
      accumulatedPausedMs: 0,
      reelKeys: new Set(),
    };
  }

  function finalizeTurnIfActive() {
    if (!activeTurn) {
      return;
    }
    const turn = activeTurn;
    activeTurn = null;

    const endedAt = now();
    const durationMs = Math.max(0, endedAt - turn.startedAt);
    const extraPaused =
      turn.pausedAt !== null ? Math.max(0, endedAt - turn.pausedAt) : 0;
    const activeMs = Math.max(0, durationMs - (turn.accumulatedPausedMs + extraPaused));

    try {
      onRecordTurn({
        startedAt: turn.startedAt,
        endedAt,
        durationMs,
        activeMs,
        reels: turn.reelKeys.size,
        sessionId: turn.sessionId,
      });
    } catch {
      // Never break overlay transitions on stats persistence errors.
    }
  }

  function getLiveTurnSnapshot() {
    if (!activeTurn || !isWindowVisible || isQuitting) {
      return null;
    }
    const currentNow = now();
    const durationMs = Math.max(0, currentNow - activeTurn.startedAt);
    const extraPaused =
      activeTurn.pausedAt !== null
        ? Math.max(0, currentNow - activeTurn.pausedAt)
        : 0;
    const activeMs = Math.max(
      0,
      durationMs - (activeTurn.accumulatedPausedMs + extraPaused)
    );
    return {
      startedAt: activeTurn.startedAt,
      durationMs,
      activeMs,
      reels: activeTurn.reelKeys.size,
      sessionId: activeTurn.sessionId,
    };
  }

  function handleStatsEvent(payload) {
    if (!payload || typeof payload !== 'object' || isQuitting) {
      return;
    }

    if (payload.type === 'pause_state') {
      if (!activeTurn) {
        return;
      }
      if (payload.paused) {
        if (activeTurn.pausedAt === null) {
          activeTurn.pausedAt = now();
        }
      } else if (activeTurn.pausedAt !== null) {
        activeTurn.accumulatedPausedMs += Math.max(0, now() - activeTurn.pausedAt);
        activeTurn.pausedAt = null;
      }
      return;
    }

    if (!isWindowVisible) {
      return;
    }

    const win = getLiveWindow();
    const onReels = Boolean(
      win && parsePathname(win.webContents.getURL()).startsWith('/reels')
    );

    if (payload.type === 'reel_view') {
      if (!onReels) {
        return;
      }
      startTurnIfNeeded(activeSessionId);
      if (activeTurn && typeof payload.reelKey === 'string' && payload.reelKey) {
        activeTurn.reelKeys.add(payload.reelKey);
      }
      try {
        onRecordReelView({
          timestamp: now(),
          sessionId: activeTurn ? activeTurn.sessionId : activeSessionId,
          reelKey: payload.reelKey || null,
        });
      } catch {
        // Ignore stats errors.
      }
      return;
    }

    if (payload.type === 'like' || payload.type === 'save') {
      if (!onReels) {
        return;
      }
      try {
        onRecordInteraction({
          kind: payload.type,
          delta: payload.delta >= 0 ? 1 : -1,
          timestamp: now(),
        });
      } catch {
        // Ignore stats errors.
      }
    }
  }

  function enqueue(task) {
    const next = actionChain.then(task, task);
    actionChain = next.catch(() => {});
    return next;
  }

  function getLiveWindow() {
    const win = getWindow();
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
      return null;
    }
    return win;
  }

  function getBottomRightPosition(width = WINDOW_WIDTH, height = WINDOW_HEIGHT) {
    const workArea = getPrimaryWorkArea();
    return {
      x: Math.round(workArea.x + workArea.width - width - WINDOW_MARGIN),
      y: Math.round(workArea.y + workArea.height - height - WINDOW_MARGIN),
    };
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
    const workArea = getPrimaryWorkArea();
    const rightEdge = current.x + current.width;
    const nextX = Math.max(workArea.x, Math.round(rightEdge - width));
    win.setResizable(true);
    win.setBounds({ x: nextX, y: current.y, width, height }, false);
    win.setResizable(false);
  }

  function loadUrlIfNeeded(win, targetUrl) {
    if (!win || win.isDestroyed()) {
      return false;
    }
    const now = Date.now();
    if (lastRedirectUrl === targetUrl && now - lastRedirectAt < 500) {
      return false;
    }
    lastRedirectUrl = targetUrl;
    lastRedirectAt = now;
    cssInjectedForCurrentDoc = false;
    win.loadURL(targetUrl, { userAgent: getUserAgent() });
    return true;
  }

  async function triggerActiveReelAction(script) {
    const win = getLiveWindow();
    if (!win || !isWindowVisible || isQuitting) {
      return;
    }
    try {
      await win.webContents.executeJavaScript(script, true);
    } catch {
      // Ignore if page is not ready.
    }
  }

  function registerActiveShortcuts() {
    if (registeredShortcuts.size > 0 || !isWindowVisible || isQuitting) {
      return;
    }

    const bindings = [
      [SHORTCUT_PAUSE, () => triggerActiveReelAction(TRIGGER_PAUSE_TOGGLE_JS)],
      [
        SHORTCUT_MUTE,
        () => applyMuteState(!isUserMuted, { persist: true, showToast: true }),
      ],
      [SHORTCUT_NEXT, () => triggerActiveReelAction(NEXT_REEL_JS)],
      [SHORTCUT_PREV, () => triggerActiveReelAction(PREV_REEL_JS)],
      [SHORTCUT_LIKE, () => triggerActiveReelAction(TRIGGER_LIKE_JS)],
      [SHORTCUT_SAVE, () => triggerActiveReelAction(TRIGGER_SAVE_JS)],
      [SHORTCUT_COMMENTS, () => toggleComments()],
    ];

    for (const [accelerator, handler] of bindings) {
      try {
        const ok = registerShortcut(accelerator, handler);
        if (ok !== false) {
          registeredShortcuts.add(accelerator);
        }
      } catch {
        // Ignore if accelerator is unavailable.
      }
    }
  }

  function unregisterActiveShortcuts() {
    if (registeredShortcuts.size === 0) {
      return;
    }
    for (const accelerator of Array.from(registeredShortcuts)) {
      try {
        unregisterShortcut(accelerator);
      } catch {
        // Ignore unregister errors during shutdown.
      }
      registeredShortcuts.delete(accelerator);
    }
  }

  async function closeCommentsInternal({ restoreWidth = true } = {}) {
    if (!isCommentsOpen) {
      return;
    }
    isCommentsOpen = false;
    const win = getLiveWindow();
    if (win) {
      try {
        await win.webContents.executeJavaScript(
          buildSetCommentsOpenScript(false),
          true
        );
      } catch {
        // Ignore if page is not ready.
      }
      if (restoreWidth && !win.isDestroyed()) {
        const pathname = parsePathname(win.webContents.getURL());
        if (pathname.startsWith('/reels')) {
          setWindowWidthAnchoredRight(win, WINDOW_WIDTH, WINDOW_HEIGHT);
        }
      }
    }
  }

  async function syncAuthRouteAndSizeInternal(win) {
    if (!win || win.isDestroyed() || isQuitting) {
      return;
    }

    const currentUrl = win.webContents.getURL();
    const pathname = parsePathname(currentUrl);
    const loggedIn = await hasInstagramSession(win);

    if (win.isDestroyed() || isQuitting) {
      return;
    }

    if (!loggedIn) {
      finalizeTurnIfActive();
      if (isCommentsOpen) {
        await closeCommentsInternal({ restoreWidth: false });
      }
      unregisterActiveShortcuts();
      applyWindowSize(win, LOGIN_WINDOW_WIDTH, LOGIN_WINDOW_HEIGHT);
      if (pathname.startsWith('/reels')) {
        loadUrlIfNeeded(win, LOGIN_URL);
      }
      return;
    }

    if (isAuthPathname(pathname)) {
      finalizeTurnIfActive();
      if (isCommentsOpen) {
        await closeCommentsInternal({ restoreWidth: false });
      }
      unregisterActiveShortcuts();
      applyWindowSize(win, LOGIN_WINDOW_WIDTH, LOGIN_WINDOW_HEIGHT);
      return;
    }

    if (!pathname.startsWith('/reels')) {
      finalizeTurnIfActive();
      if (isCommentsOpen) {
        await closeCommentsInternal({ restoreWidth: false });
      }
      unregisterActiveShortcuts();
      applyWindowSize(win, WINDOW_WIDTH, WINDOW_HEIGHT);
      loadUrlIfNeeded(win, REELS_URL);
      return;
    }

    if (isCommentsOpen) {
      setWindowWidthAnchoredRight(win, COMMENTS_WINDOW_WIDTH, WINDOW_HEIGHT);
    } else {
      applyWindowSize(win, WINDOW_WIDTH, WINDOW_HEIGHT);
    }
    if (isWindowVisible) {
      registerActiveShortcuts();
      startTurnIfNeeded(activeSessionId);
    }
  }

  async function injectPageEnhancementsInternal(win) {
    if (!win || win.isDestroyed() || isQuitting) {
      return;
    }
    try {
      if (!cssInjectedForCurrentDoc) {
        await win.webContents.insertCSS(INJECTED_CSS);
        await win.webContents.insertCSS(COMMENTS_MODE_CSS);
        cssInjectedForCurrentDoc = true;
      }
      if (win.isDestroyed() || isQuitting) {
        return;
      }
      await win.webContents.executeJavaScript(
        buildInstallGuardScript(isWindowVisible, isUserMuted, isCommentsOpen),
        true
      );
    } catch {
      // Page may still be transitioning or destroyed.
    }
  }

  async function showWindowInternal({ focus = false, sessionId = null } = {}, epoch) {
    const win = getLiveWindow();
    if (!win || isQuitting || epoch !== visibilityEpoch) {
      return;
    }

    const wasAlreadyVisible = isWindowVisible && win.isVisible();
    if (!wasAlreadyVisible || !activeSessionId) {
      activeSessionId =
        typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : activeSessionId;
    }

    isWindowVisible = true;
    onVisibilityChange(true);

    // If the overlay is already visible, do NOT re-run PLAY_ACTIVE_VIDEO_JS
    // or alter playback/pause state (e.g. on repeated PreInvocation tool calls
    // or focus requests). Only focus if explicitly requested.
    if (wasAlreadyVisible) {
      const loggedIn = await hasInstagramSession(win);
      if (win.isDestroyed() || isQuitting || epoch !== visibilityEpoch) {
        return;
      }
      const pathname = parsePathname(win.webContents.getURL());
      if (focus) {
        win.show();
        win.focus();
      }
      if (loggedIn && pathname.startsWith('/reels')) {
        registerActiveShortcuts();
        startTurnIfNeeded(activeSessionId);
      }
      return;
    }

    activeSessionId =
      typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
    win.webContents.setAudioMuted(isUserMuted);

    const loggedIn = await hasInstagramSession(win);
    if (win.isDestroyed() || isQuitting || epoch !== visibilityEpoch) {
      return;
    }

    const pathname = parsePathname(win.webContents.getURL());
    const onAuthRoute = !loggedIn || isAuthPathname(pathname);
    const onReelsRoute = loggedIn && pathname.startsWith('/reels');

    if (onAuthRoute) {
      if (isCommentsOpen) {
        await closeCommentsInternal({ restoreWidth: false });
      }
      unregisterActiveShortcuts();
      applyWindowSize(win, LOGIN_WINDOW_WIDTH, LOGIN_WINDOW_HEIGHT);
      if (!loggedIn && !isAuthPathname(pathname)) {
        loadUrlIfNeeded(win, LOGIN_URL);
      }
    } else if (!onReelsRoute) {
      if (isCommentsOpen) {
        await closeCommentsInternal({ restoreWidth: false });
      }
      unregisterActiveShortcuts();
      applyWindowSize(win, WINDOW_WIDTH, WINDOW_HEIGHT);
      loadUrlIfNeeded(win, REELS_URL);
    } else {
      if (isCommentsOpen) {
        setWindowWidthAnchoredRight(win, COMMENTS_WINDOW_WIDTH, WINDOW_HEIGHT);
      } else {
        applyWindowSize(win, WINDOW_WIDTH, WINDOW_HEIGHT);
      }
    }

    if (win.isDestroyed() || isQuitting || epoch !== visibilityEpoch) {
      return;
    }

    if (focus) {
      win.show();
      win.focus();
    } else {
      win.showInactive();
    }

    if (onReelsRoute) {
      registerActiveShortcuts();
      startTurnIfNeeded(activeSessionId);
      try {
        await win.webContents.executeJavaScript(PLAY_ACTIVE_VIDEO_JS, true);
      } catch {
        // Ignore if page is still loading.
      }
    }
  }

  async function hideWindowInternal(epoch) {
    const win = getLiveWindow();
    finalizeTurnIfActive();
    activeSessionId = null;
    isWindowVisible = false;
    onVisibilityChange(false);
    unregisterActiveShortcuts();

    if (!win) {
      isCommentsOpen = false;
      return;
    }

    await closeCommentsInternal({ restoreWidth: true });

    if (win.isDestroyed() || epoch !== visibilityEpoch) {
      return;
    }

    win.webContents.setAudioMuted(true);
    try {
      await win.webContents.executeJavaScript(PAUSE_ALL_VIDEOS_JS, true);
    } catch {
      // Ignore if page is not ready.
    }

    if (!win.isDestroyed() && epoch === visibilityEpoch && win.isVisible()) {
      win.hide();
    }
  }

  function showWindow({ focus = false, login = false, sessionId = null } = {}) {
    if (isQuitting) {
      return Promise.resolve();
    }
    hasExplicitVisibilityAction = true;
    visibilityEpoch += 1;
    const epoch = visibilityEpoch;
    return enqueue(() => showWindowInternal({ focus, login, sessionId }, epoch));
  }

  function hideWindow({ userDismissed = false } = {}) {
    hasExplicitVisibilityAction = true;
    visibilityEpoch += 1;
    const epoch = visibilityEpoch;
    finalizeTurnIfActive();
    activeSessionId = null;
    isWindowVisible = false;
    onVisibilityChange(false, { userDismissed: Boolean(userDismissed) });
    unregisterActiveShortcuts();
    return enqueue(() => hideWindowInternal(epoch));
  }

  function toggleComments() {
    return enqueue(async () => {
      const win = getLiveWindow();
      if (!win || !isWindowVisible || isQuitting) {
        return;
      }

      const pathname = parsePathname(win.webContents.getURL());
      const loggedIn = await hasInstagramSession(win);
      if (win.isDestroyed() || !isWindowVisible || isQuitting) {
        return;
      }

      if (!loggedIn || !pathname.startsWith('/reels')) {
        if (isCommentsOpen) {
          await closeCommentsInternal({ restoreWidth: false });
        }
        return;
      }

      isCommentsOpen = !isCommentsOpen;
      if (isCommentsOpen) {
        setWindowWidthAnchoredRight(win, COMMENTS_WINDOW_WIDTH, WINDOW_HEIGHT);
        await triggerActiveReelAction(buildSetCommentsOpenScript(true));
      } else {
        await triggerActiveReelAction(buildSetCommentsOpenScript(false));
        if (!win.isDestroyed() && !isCommentsOpen) {
          setWindowWidthAnchoredRight(win, WINDOW_WIDTH, WINDOW_HEIGHT);
        }
      }
    });
  }

  function closeCommentsIfOpen() {
    return enqueue(() => closeCommentsInternal({ restoreWidth: true }));
  }

  function applyMuteState(nextMuted, { persist = true, showToast = true } = {}) {
    return enqueue(async () => {
      isUserMuted = Boolean(nextMuted);
      onMuteStateSync(isUserMuted);

      if (persist) {
        try {
          persistMute(isUserMuted);
        } catch {
          // Ignore state persistence failures inside daemon.
        }
      }

      const win = getLiveWindow();
      if (win) {
        win.webContents.setAudioMuted(!isWindowVisible || isUserMuted);
        try {
          await win.webContents.executeJavaScript(
            buildSetMutedScript(isUserMuted, showToast),
            true
          );
        } catch {
          // Ignore if page is not ready.
        }
      }
    });
  }

  function syncInitialMuted(nextMuted) {
    isUserMuted = Boolean(nextMuted);
    const win = getLiveWindow();
    if (win) {
      win.webContents.setAudioMuted(!isWindowVisible || isUserMuted);
    }
  }

  function markDocumentNavigated() {
    cssInjectedForCurrentDoc = false;
    lastRedirectUrl = null;
  }

  function handleNavigation(eventType = 'dom-ready') {
    if (eventType === 'did-navigate') {
      markDocumentNavigated();
    }
    return enqueue(async () => {
      const win = getLiveWindow();
      if (!win || isQuitting) {
        return;
      }
      await syncAuthRouteAndSizeInternal(win);
      await injectPageEnhancementsInternal(win);
    });
  }

  function handleReadyToShow({ login = false } = {}) {
    if (
      !showOnStart ||
      hasExplicitVisibilityAction ||
      isQuitting ||
      isWindowVisible
    ) {
      return Promise.resolve();
    }
    return showWindow({ focus: true, login });
  }

  function handleSecondInstance(argv = []) {
    if (isQuitting || !Array.isArray(argv) || !argv.includes('--show')) {
      return Promise.resolve();
    }
    if (!getLiveWindow()) {
      pendingSecondInstanceShow = true;
      return Promise.resolve();
    }
    return showWindow({ focus: true, login: true });
  }

  function onWindowCreated() {
    if (pendingSecondInstanceShow && !isQuitting) {
      pendingSecondInstanceShow = false;
      return showWindow({ focus: true, login: true });
    }
    return Promise.resolve();
  }

  async function ensureStorageCleared() {
    if (storageCleared) {
      return;
    }
    storageCleared = true;
    try {
      await clearSessionStorage();
    } catch {
      // Best-effort clear.
    }
  }

  function prepareLogout() {
    finalizeTurnIfActive();
    activeSessionId = null;
    isQuitting = true;
    hasExplicitVisibilityAction = true;
    visibilityEpoch += 1;
    const epoch = visibilityEpoch;
    isWindowVisible = false;
    onVisibilityChange(false);
    unregisterActiveShortcuts();

    return enqueue(async () => {
      try {
        await hideWindowInternal(epoch);
      } catch {
        // Ignore cleanup errors.
      }
      await ensureStorageCleared();
    });
  }

  let quitFinalized = false;

  async function finalizeQuit() {
    if (quitFinalized) {
      return;
    }
    quitFinalized = true;
    unregisterActiveShortcuts();
    try {
      releaseSingleInstanceLock();
    } catch {
      // Ignore lock release errors.
    }
    try {
      await closeControlServer();
    } catch {
      // Ignore close errors.
    }
    quitApp();
  }

  function shutdownApp() {
    finalizeTurnIfActive();
    activeSessionId = null;
    if (isQuitting) {
      return enqueue(() => finalizeQuit());
    }
    isQuitting = true;
    hasExplicitVisibilityAction = true;
    visibilityEpoch += 1;
    const epoch = visibilityEpoch;
    isWindowVisible = false;
    onVisibilityChange(false);
    unregisterActiveShortcuts();

    return enqueue(async () => {
      try {
        await hideWindowInternal(epoch);
      } catch {
        // Ignore cleanup errors.
      }
      await finalizeQuit();
    });
  }

  function logoutAndQuit() {
    finalizeTurnIfActive();
    activeSessionId = null;
    isQuitting = true;
    hasExplicitVisibilityAction = true;
    visibilityEpoch += 1;
    const epoch = visibilityEpoch;
    isWindowVisible = false;
    onVisibilityChange(false);
    unregisterActiveShortcuts();

    return enqueue(async () => {
      try {
        await hideWindowInternal(epoch);
      } catch {
        // Ignore cleanup errors.
      }
      await ensureStorageCleared();
      await finalizeQuit();
    });
  }

  function markQuitting() {
    finalizeTurnIfActive();
    activeSessionId = null;
    isQuitting = true;
    hasExplicitVisibilityAction = true;
    visibilityEpoch += 1;
  }

  return {
    getState: () => ({
      isWindowVisible,
      isUserMuted,
      isCommentsOpen,
      isQuitting,
      shortcutsRegistered: registeredShortcuts.size > 0,
      registeredShortcuts: Array.from(registeredShortcuts),
      pendingSecondInstanceShow,
      cssInjectedForCurrentDoc,
      hasActiveTurn: Boolean(activeTurn),
    }),
    getBottomRightPosition,
    applyWindowSize,
    setWindowWidthAnchoredRight,
    showWindow,
    hideWindow,
    toggleComments,
    closeCommentsIfOpen,
    applyMuteState,
    syncInitialMuted,
    handleNavigation,
    markDocumentNavigated,
    handleReadyToShow,
    handleSecondInstance,
    onWindowCreated,
    handleStatsEvent,
    getLiveTurnSnapshot,
    prepareLogout,
    shutdownApp,
    logoutAndQuit,
    unregisterActiveShortcuts,
    markQuitting,
  };
}

module.exports = {
  SHORTCUT_PAUSE,
  SHORTCUT_MUTE,
  SHORTCUT_NEXT,
  SHORTCUT_PREV,
  SHORTCUT_LIKE,
  SHORTCUT_SAVE,
  SHORTCUT_COMMENTS,
  ACTIVE_SHORTCUTS,
  parsePathname,
  isAuthPathname,
  createWindowController,
};
