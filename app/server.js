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

function sendJson(res, statusCode, data, afterFinish) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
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
  onLogout = () => {},
  onModeChange = () => {},
  onMuteChange = () => {},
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
  let idleTimer = null;

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function scheduleIdleTimer() {
    clearIdleTimer();
    if (idleTimeoutMs <= 0 || isVisible) {
      return;
    }
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!isVisible) {
        try {
          onShutdown();
        } catch {
          // Ignore idle shutdown errors.
        }
      }
    }, idleTimeoutMs);
    if (typeof idleTimer.unref === 'function') {
      idleTimer.unref();
    }
  }

  function markVisible(visible) {
    isVisible = Boolean(visible);
    if (isVisible) {
      clearIdleTimer();
    } else {
      scheduleIdleTimer();
    }
  }

  function setMutedState(nextMuted) {
    muted = Boolean(nextMuted);
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const pathname = (req.url || '/').split('?')[0];

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        enabled,
        muted,
        sessions: activeSessions.size,
      });
      return;
    }

    if (method === 'POST' && pathname === '/mode') {
      const body = await readJsonBody(req);
      if (typeof body.enabled !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'enabled must be a boolean' });
        return;
      }

      enabled = body.enabled;
      try {
        await onModeChange(enabled);
      } catch {
        // Ignore persistence callback errors.
      }

      if (!enabled) {
        markVisible(false);
        try {
          await onHide({ sessionId: null });
        } catch {
          // Never fail the mode response.
        }
      } else {
        scheduleIdleTimer();
      }

      sendJson(res, 200, { ok: true, enabled });
      return;
    }

    if (method === 'POST' && pathname === '/mute') {
      const body = await readJsonBody(req);
      if (typeof body.muted !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'muted must be a boolean' });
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
      return;
    }

    if (method === 'POST' && pathname === '/register') {
      const body = await readJsonBody(req);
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
      if (sessionId) {
        activeSessions.add(sessionId);
      }

      const focus = Boolean(body.focus);
      if (enabled || focus) {
        markVisible(true);
        try {
          await onShow({
            focus,
            login: Boolean(body.login),
            sessionId,
          });
        } catch {
          // Never fail the hook response.
        }
      } else {
        scheduleIdleTimer();
      }
      sendJson(res, 200, {});
      return;
    }

    if (method === 'POST' && pathname === '/hide') {
      const body = await readJsonBody(req);
      const sessionId = extractSessionId(body);
      if (sessionId) {
        activeSessions.add(sessionId);
      }
      markVisible(false);
      try {
        await onHide({ sessionId });
      } catch {
        // Never fail the hook response.
      }
      sendJson(res, 200, {});
      return;
    }

    if (method === 'POST' && pathname === '/logout') {
      activeSessions.clear();
      clearIdleTimer();
      sendJson(res, 200, { ok: true, loggedOut: true }, () => {
        setImmediate(() => {
          try {
            onLogout();
          } catch {
            // Ignore logout callback errors.
          }
        });
      });
      return;
    }

    if (method === 'POST' && pathname === '/shutdown') {
      const body = await readJsonBody(req);
      const force = Boolean(body.force);
      const sessionId = extractSessionId(body);

      let shouldQuit = false;
      if (force) {
        activeSessions.clear();
        shouldQuit = true;
      } else {
        if (sessionId) {
          activeSessions.delete(sessionId);
        }
        shouldQuit = activeSessions.size === 0;
      }

      if (shouldQuit) {
        clearIdleTimer();
      } else {
        scheduleIdleTimer();
      }

      sendJson(
        res,
        200,
        { ok: true, quitting: shouldQuit, remainingSessions: activeSessions.size },
        shouldQuit
          ? () => {
              setImmediate(() => {
                try {
                  onShutdown();
                } catch {
                  // Ignore shutdown callback errors.
                }
              });
            }
          : null
      );
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        scheduleIdleTimer();
        resolve(server.address());
      });
    });
  }

  function close() {
    clearIdleTimer();
    return new Promise((resolve) => {
      server.close(() => resolve());
    });
  }

  return {
    server,
    activeSessions,
    isEnabled: () => enabled,
    isMuted: () => muted,
    setMutedState,
    markVisible,
    start,
    close,
  };
}

module.exports = {
  createControlServer,
};
