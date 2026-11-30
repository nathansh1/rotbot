'use strict';

const http = require('http');
const { HOST, PORT } = require('../lib/constants');

const MAX_BODY_BYTES = 1024 * 1024;

function readJsonBody(req) {
  return new Promise((resolve) => {
    let bytes = 0;
    let raw = '';

    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes <= MAX_BODY_BYTES) {
        raw += chunk;
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function sendJson(res, statusCode, data, afterFinish, { closeConnection = false } = {}) {
  const payload = JSON.stringify(data);
  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  };
  if (closeConnection) {
    headers.Connection = 'close';
  }
  res.writeHead(statusCode, headers);
  if (typeof afterFinish === 'function') {
    res.once('finish', afterFinish);
  }
  res.end(payload);
}

function extractSessionId(body) {
  if (body && typeof body.session_id === 'string' && body.session_id.trim()) {
    return body.session_id.trim();
  }
  return null;
}

function createControlServer({
  onShow = () => {},
  onHide = () => {},
  onShutdown = () => {},
  onBeforeLogout = null,
  onLogout = () => {},
  onModeChange = () => {},
  onMuteChange = () => {},
  getLiveStats = () => null,
  initialEnabled = true,
  initialMuted = false,
  idleTimeoutMs = 0,
  host = HOST,
  port = PORT,
} = {}) {
  const activeSessions = new Set();
  let enabled = Boolean(initialEnabled);
  let muted = Boolean(initialMuted);
  let isVisible = false;
  let ownerSessionId = null;
  let manualFocusOpen = false;
  let dismissedSessionId = null;
  let dismissedAnonymous = false;
  let idleTimer = null;
  // Explicit lifecycle state: 'created' -> 'listening' -> 'shutting_down' -> 'closed'
  let lifecycleState = 'created';
  let terminalCallbackFired = false;
  let mutationChain = Promise.resolve();

  function isAcceptingRequests() {
    return lifecycleState === 'listening';
  }

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function triggerTerminalCallback(callback) {
    if (terminalCallbackFired) {
      return;
    }
    terminalCallbackFired = true;
    try {
      callback();
    } catch {
      // Ignore terminal callback errors.
    }
  }

  function scheduleIdleTimer() {
    clearIdleTimer();
    if (!isAcceptingRequests() || idleTimeoutMs <= 0 || isVisible) {
      return;
    }
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (isAcceptingRequests() && !isVisible) {
        lifecycleState = 'shutting_down';
        clearIdleTimer();
        triggerTerminalCallback(onShutdown);
      }
    }, idleTimeoutMs);
    if (typeof idleTimer.unref === 'function') {
      idleTimer.unref();
    }
  }

  function markVisible(visible, { userDismissed = false } = {}) {
    const nextVisible = Boolean(visible);
    if (nextVisible) {
      dismissedSessionId = null;
      dismissedAnonymous = false;
    } else {
      if (userDismissed && !manualFocusOpen) {
        if (ownerSessionId !== null) {
          dismissedSessionId = ownerSessionId;
          dismissedAnonymous = false;
        } else if (isVisible) {
          dismissedAnonymous = true;
        }
      }
      ownerSessionId = null;
      manualFocusOpen = false;
    }
    isVisible = nextVisible;
    if (isVisible || !isAcceptingRequests()) {
      clearIdleTimer();
    } else {
      scheduleIdleTimer();
    }
  }

  function setMutedState(nextMuted) {
    muted = Boolean(nextMuted);
  }

  function enqueueMutation(task) {
    const next = mutationChain.then(task, task);
    mutationChain = next.catch(() => {});
    return next;
  }

  function sendShuttingDown(res) {
    sendJson(
      res,
      503,
      {
        ok: false,
        shuttingDown: true,
        error: 'Server is shutting down',
      },
      null,
      { closeConnection: true }
    );
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const pathname = (req.url || '/').split('?')[0];

    if (method === 'GET' && pathname === '/health') {
      if (!isAcceptingRequests()) {
        sendJson(
          res,
          503,
          {
            ok: false,
            shuttingDown: true,
            enabled,
            muted,
            sessions: activeSessions.size,
          },
          null,
          { closeConnection: true }
        );
        return;
      }
      sendJson(res, 200, {
        ok: true,
        enabled,
        muted,
        sessions: activeSessions.size,
      });
      return;
    }

    if (!isAcceptingRequests()) {
      sendShuttingDown(res);
      return;
    }

    if (method === 'GET' && pathname === '/stats') {
      let liveTurn = null;
      try {
        liveTurn = getLiveStats();
      } catch {
        liveTurn = null;
      }
      sendJson(res, 200, { ok: true, liveTurn });
      return;
    }

    if (method === 'POST' && pathname === '/mode') {
      const body = await readJsonBody(req);
      if (typeof body.enabled !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'enabled must be a boolean' });
        return;
      }

      await enqueueMutation(async () => {
        if (!isAcceptingRequests()) {
          sendShuttingDown(res);
          return;
        }

        enabled = body.enabled;
        try {
          await onModeChange(enabled);
        } catch {
          // Ignore persistence callback errors.
        }

        if (!isAcceptingRequests()) {
          sendShuttingDown(res);
          return;
        }

        if (!enabled) {
          dismissedSessionId = null;
          dismissedAnonymous = false;
          markVisible(false);
          try {
            await onHide({ sessionId: null });
          } catch {
            // Never fail the mode response.
          }
        } else {
          dismissedSessionId = null;
          dismissedAnonymous = false;
          scheduleIdleTimer();
        }

        sendJson(res, 200, { ok: true, enabled });
      });
      return;
    }

    if (method === 'POST' && pathname === '/mute') {
      const body = await readJsonBody(req);
      if (typeof body.muted !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'muted must be a boolean' });
        return;
      }

      await enqueueMutation(async () => {
        if (!isAcceptingRequests()) {
          sendShuttingDown(res);
          return;
        }

        muted = body.muted;
        try {
          await onMuteChange(muted);
        } catch {
          // Ignore mute callback errors.
        }
        scheduleIdleTimer();

        sendJson(res, 200, { ok: true, muted });
      });
      return;
    }

    if (method === 'POST' && pathname === '/register') {
      const body = await readJsonBody(req);
      if (!isAcceptingRequests()) {
        sendShuttingDown(res);
        return;
      }
      const sessionId = extractSessionId(body);
      if (sessionId) {
        activeSessions.add(sessionId);
      }
      scheduleIdleTimer();
      sendJson(res, 200, { ok: true, sessions: activeSessions.size });
      return;
    }

    if (method === 'POST' && pathname === '/show') {
      const body = await readJsonBody(req);
      const sessionId = extractSessionId(body);
      const focus = Boolean(body.focus);
      const login = Boolean(body.login);

      await enqueueMutation(async () => {
        if (!isAcceptingRequests()) {
          sendShuttingDown(res);
          return;
        }

        if (sessionId) {
          activeSessions.add(sessionId);
        }

        if (enabled || focus) {
          // If the user explicitly X'd out of the window during an active agent
          // turn, suppress further non-focus /show calls (e.g. repeated
          // PreInvocation tool calls or subagents) until the turn ends (/hide or
          // /shutdown) or the user explicitly re-opens with focus:true / rotbot on.
          if (!focus && (dismissedSessionId !== null || dismissedAnonymous)) {
            scheduleIdleTimer();
            sendJson(res, 200, {
              ok: true,
              dismissed: true,
              dismissedSessionId,
            });
            return;
          }

          // If the overlay is already visible:
          // - Owned by a session: another session cannot alter/unpause it, and
          //   repeated /show from the owning session is a no-op.
          // - Open anonymously (no sessionId, !focus): repeated anonymous /show is
          //   also a no-op so pause state stays intact.
          // - Explicit focus:true (rotbot start/init) focuses the existing single
          //   window without stealing session ownership.
          if (isVisible && !focus) {
            if (ownerSessionId !== null) {
              sendJson(res, 200, {
                ok: true,
                ignored: sessionId !== ownerSessionId,
                alreadyVisible: sessionId === ownerSessionId,
                ownerSessionId,
              });
              return;
            }
            if (!sessionId && !manualFocusOpen) {
              sendJson(res, 200, { ok: true, alreadyVisible: true });
              return;
            }
          }

          if (!isVisible || ownerSessionId === null) {
            if (sessionId) {
              ownerSessionId = sessionId;
              manualFocusOpen = false;
            } else if (focus && !isVisible) {
              manualFocusOpen = true;
            }
          }

          markVisible(true);
          try {
            await onShow({
              focus,
              login,
              sessionId,
            });
          } catch {
            // Never fail the hook response.
          }
        } else {
          scheduleIdleTimer();
        }
        sendJson(res, 200, {});
      });
      return;
    }

    if (method === 'POST' && pathname === '/hide') {
      const body = await readJsonBody(req);
      const sessionId = extractSessionId(body);
      const force = Boolean(body.force);

      await enqueueMutation(async () => {
        if (!isAcceptingRequests()) {
          sendShuttingDown(res);
          return;
        }

        // If the user already X'd out of this turn, clear the turn-dismissal
        // suppression once the dismissed owner finishes its turn (/hide).
        if (dismissedSessionId !== null) {
          if (force || sessionId === dismissedSessionId) {
            dismissedSessionId = null;
            dismissedAnonymous = false;
          } else {
            sendJson(res, 200, {
              ok: true,
              ignored: true,
              dismissedSessionId,
            });
            return;
          }
        } else if (dismissedAnonymous && (force || !sessionId)) {
          dismissedAnonymous = false;
        }

        // Do NOT add sessionId to activeSessions on /hide: a delayed /hide
        // arriving after /shutdown must never resurrect an ended session.
        // Also enforce exclusive display ownership: another session (or an
        // anonymous hook) cannot hide an overlay currently running for ownerSessionId,
        // and a background session cannot hide a manually focused window.
        if (isVisible && !force) {
          if (ownerSessionId !== null && sessionId !== ownerSessionId) {
            sendJson(res, 200, { ok: true, ignored: true, ownerSessionId });
            return;
          }
          if (manualFocusOpen && sessionId !== null) {
            sendJson(res, 200, { ok: true, ignored: true });
            return;
          }
        }

        markVisible(false);
        try {
          await onHide({ sessionId });
        } catch {
          // Never fail the hook response.
        }
        sendJson(res, 200, {}, null, {
          closeConnection: !isAcceptingRequests(),
        });
      });
      return;
    }

    if (method === 'POST' && pathname === '/logout') {
      await readJsonBody(req);
      if (!isAcceptingRequests()) {
        sendShuttingDown(res);
        return;
      }

      // Transition immediately so /health returns 503 and no concurrent
      // requests or idle timers can race with logout storage cleanup.
      lifecycleState = 'shutting_down';
      clearIdleTimer();
      activeSessions.clear();
      isVisible = false;

      // Wait for any already-running mutation to finish before clearing storage.
      await mutationChain;

      if (typeof onBeforeLogout === 'function') {
        try {
          await onBeforeLogout();
        } catch {
          // Best-effort cleanup before sending logout response.
        }
      }

      sendJson(
        res,
        200,
        { ok: true, loggedOut: true },
        () => {
          setImmediate(() => {
            triggerTerminalCallback(onLogout);
          });
        },
        { closeConnection: true }
      );
      return;
    }

    if (method === 'POST' && pathname === '/shutdown') {
      const body = await readJsonBody(req);
      if (!isAcceptingRequests()) {
        sendShuttingDown(res);
        return;
      }

      const force = Boolean(body.force);
      const sessionId = extractSessionId(body);

      if (force) {
        lifecycleState = 'shutting_down';
        clearIdleTimer();
        activeSessions.clear();
        sendJson(
          res,
          200,
          { ok: true, quitting: true, remainingSessions: 0 },
          () => {
            setImmediate(() => {
              triggerTerminalCallback(onShutdown);
            });
          },
          { closeConnection: true }
        );
        return;
      }

      await enqueueMutation(async () => {
        if (!isAcceptingRequests()) {
          sendShuttingDown(res);
          return;
        }

        if (sessionId) {
          activeSessions.delete(sessionId);
        }
        const shouldQuit = activeSessions.size === 0;

        if (shouldQuit) {
          ownerSessionId = null;
          manualFocusOpen = false;
          dismissedSessionId = null;
          dismissedAnonymous = false;
          lifecycleState = 'shutting_down';
          clearIdleTimer();
        } else {
          if (sessionId && dismissedSessionId === sessionId) {
            dismissedSessionId = null;
            dismissedAnonymous = false;
          }
          // If the session that owned the visible overlay exited without sending
          // /hide while other sessions remain alive, release ownership and hide.
          if (sessionId && ownerSessionId === sessionId) {
            markVisible(false);
            try {
              await onHide({ sessionId });
            } catch {
              // Never fail shutdown response.
            }
          } else {
            scheduleIdleTimer();
          }
        }

        sendJson(
          res,
          200,
          { ok: true, quitting: shouldQuit, remainingSessions: activeSessions.size },
          shouldQuit
            ? () => {
                setImmediate(() => {
                  triggerTerminalCallback(onShutdown);
                });
              }
            : null,
          { closeConnection: shouldQuit }
        );
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        if (lifecycleState === 'created') {
          lifecycleState = 'listening';
        }
        scheduleIdleTimer();
        resolve(server.address());
      });
    });
  }

  function close() {
    lifecycleState = 'closed';
    clearIdleTimer();
    if (!server.listening) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
    });
  }

  return {
    server,
    activeSessions,
    getState: () => lifecycleState,
    getOwnerSessionId: () => ownerSessionId,
    getDismissedSessionId: () => dismissedSessionId,
    isDismissed: () => dismissedSessionId !== null || dismissedAnonymous,
    isEnabled: () => enabled,
    isMuted: () => muted,
    isVisible: () => isVisible,
    setMutedState,
    markVisible,
    start,
    close,
  };
}

module.exports = {
  createControlServer,
};
