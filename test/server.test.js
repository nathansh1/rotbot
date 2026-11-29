'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createControlServer } = require('../app/server');
const { requestJson } = require('../lib/client');

async function startTestServer(callbacks = {}) {
  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
    ...callbacks,
  });
  const address = await control.start();
  return { control, port: address.port };
}

test('GET /health returns 200 OK with enabled, muted, and session count', async () => {
  const { control, port } = await startTestServer();
  try {
    const res = await requestJson({ method: 'GET', pathname: '/health', port });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      ok: true,
      enabled: true,
      muted: false,
      sessions: 0,
    });
  } finally {
    await control.close();
  }
});

test('POST /show and POST /hide invoke callbacks and track sessions', async () => {
  const events = [];
  const { control, port } = await startTestServer({
    onShow: (opts) => events.push({ type: 'show', ...opts }),
    onHide: (opts) => events.push({ type: 'hide', ...opts }),
  });

  try {
    const showRes = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'sess-1' },
      port,
    });
    assert.equal(showRes.statusCode, 200);

    const hideRes = await requestJson({
      method: 'POST',
      pathname: '/hide',
      body: { session_id: 'sess-1' },
      port,
    });
    assert.equal(hideRes.statusCode, 200);

    assert.deepEqual(events, [
      { type: 'show', focus: false, login: false, sessionId: 'sess-1' },
      { type: 'hide', sessionId: 'sess-1' },
    ]);
    assert.equal(control.activeSessions.has('sess-1'), true);
  } finally {
    await control.close();
  }
});

test('POST /shutdown waits until all active session_ids have ended', async () => {
  let shutdownCount = 0;
  const { control, port } = await startTestServer({
    onShutdown: () => {
      shutdownCount += 1;
    },
  });

  try {
    await requestJson({
      method: 'POST',
      pathname: '/register',
      body: { session_id: 'sess-a' },
      port,
    });
    await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'sess-b' },
      port,
    });

    const firstEnd = await requestJson({
      method: 'POST',
      pathname: '/shutdown',
      body: { session_id: 'sess-a' },
      port,
    });
    assert.equal(firstEnd.statusCode, 200);
    assert.equal(firstEnd.body.quitting, false);
    assert.equal(firstEnd.body.remainingSessions, 1);

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shutdownCount, 0);

    const secondEnd = await requestJson({
      method: 'POST',
      pathname: '/shutdown',
      body: { session_id: 'sess-b' },
      port,
    });
    assert.equal(secondEnd.statusCode, 200);
    assert.equal(secondEnd.body.quitting, true);
    assert.equal(secondEnd.body.remainingSessions, 0);

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shutdownCount, 1);
  } finally {
    await control.close();
  }
});

test('POST /shutdown with force: true quits even with active sessions', async () => {
  let shutdownCount = 0;
  const { control, port } = await startTestServer({
    onShutdown: () => {
      shutdownCount += 1;
    },
  });

  try {
    await requestJson({
      method: 'POST',
      pathname: '/register',
      body: { session_id: 'sess-open' },
      port,
    });

    const res = await requestJson({
      method: 'POST',
      pathname: '/shutdown',
      body: { force: true },
      port,
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.quitting, true);

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shutdownCount, 1);
  } finally {
    await control.close();
  }
});

test('POST /mode toggles enabled state, hides immediately on false, and gates POST /show', async () => {
  const events = [];
  const { control, port } = await startTestServer({
    onShow: (opts) => events.push({ type: 'show', ...opts }),
    onHide: (opts) => events.push({ type: 'hide', ...opts }),
  });

  try {
    const disableRes = await requestJson({
      method: 'POST',
      pathname: '/mode',
      body: { enabled: false },
      port,
    });
    assert.equal(disableRes.statusCode, 200);
    assert.deepEqual(disableRes.body, { ok: true, enabled: false });
    assert.deepEqual(events, [{ type: 'hide', sessionId: null }]);

    const healthOff = await requestJson({ method: 'GET', pathname: '/health', port });
    assert.equal(healthOff.body.enabled, false);

    // Normal hook POST /show should be a no-op while disabled, but still track session_id.
    const blockedShow = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'sess-muted' },
      port,
    });
    assert.equal(blockedShow.statusCode, 200);
    assert.equal(events.length, 1);
    assert.equal(control.activeSessions.has('sess-muted'), true);

    // Explicit focus: true (e.g. from rotbot init) should still show while disabled.
    const focusedShow = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { focus: true, login: true },
      port,
    });
    assert.equal(focusedShow.statusCode, 200);
    assert.equal(events.length, 2);
    assert.deepEqual(events[1], {
      type: 'show',
      focus: true,
      login: true,
      sessionId: null,
    });

    // Re-enabling allows normal POST /show again.
    const enableRes = await requestJson({
      method: 'POST',
      pathname: '/mode',
      body: { enabled: true },
      port,
    });
    assert.equal(enableRes.statusCode, 200);
    assert.deepEqual(enableRes.body, { ok: true, enabled: true });

    const allowedShow = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'sess-active' },
      port,
    });
    assert.equal(allowedShow.statusCode, 200);
    assert.equal(events.length, 3);
    assert.deepEqual(events[2], {
      type: 'show',
      focus: false,
      login: false,
      sessionId: 'sess-active',
    });
  } finally {
    await control.close();
  }
});

test('POST /mode rejects non-boolean enabled values with 400 and respects initialEnabled', async () => {
  const { control, port } = await startTestServer({ initialEnabled: false });
  try {
    const health = await requestJson({ method: 'GET', pathname: '/health', port });
    assert.equal(health.body.enabled, false);

    const badRes = await requestJson({
      method: 'POST',
      pathname: '/mode',
      body: { enabled: 'nope' },
      port,
    });
    assert.equal(badRes.statusCode, 400);
    assert.equal(control.isEnabled(), false);
  } finally {
    await control.close();
  }
});

test('POST /mute updates muted state, notifies callback, and validates input', async () => {
  const muteEvents = [];
  const { control, port } = await startTestServer({
    onMuteChange: (muted) => muteEvents.push(muted),
  });

  try {
    const muteRes = await requestJson({
      method: 'POST',
      pathname: '/mute',
      body: { muted: true },
      port,
    });
    assert.equal(muteRes.statusCode, 200);
    assert.deepEqual(muteRes.body, { ok: true, muted: true });
    assert.equal(control.isMuted(), true);

    const health = await requestJson({ method: 'GET', pathname: '/health', port });
    assert.equal(health.body.muted, true);

    const badRes = await requestJson({
      method: 'POST',
      pathname: '/mute',
      body: { muted: 'yes' },
      port,
    });
    assert.equal(badRes.statusCode, 400);
    assert.deepEqual(muteEvents, [true]);
  } finally {
    await control.close();
  }
});

test('POST /logout invokes onLogout and clears active sessions', async () => {
  let logoutCalls = 0;
  const { control, port } = await startTestServer({
    onLogout: () => {
      logoutCalls += 1;
    },
  });

  try {
    await requestJson({
      method: 'POST',
      pathname: '/register',
      body: { session_id: 'sess-logout' },
      port,
    });
    assert.equal(control.activeSessions.size, 1);

    const res = await requestJson({
      method: 'POST',
      pathname: '/logout',
      body: {},
      port,
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.loggedOut, true);
    assert.equal(control.activeSessions.size, 0);

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(logoutCalls, 1);
  } finally {
    await control.close();
  }
});

test('idleTimeoutMs triggers shutdown while hidden and pauses while visible', async () => {
  let shutdownCalls = 0;
  const { control, port } = await startTestServer({
    idleTimeoutMs: 60,
    onShutdown: () => {
      shutdownCalls += 1;
    },
  });

  try {
    // Showing pauses the idle timer
    await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'codex-1' },
      port,
    });
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(shutdownCalls, 0);

    // Hiding restarts the idle timer -> auto-shutdown fires after 60ms
    await requestJson({
      method: 'POST',
      pathname: '/hide',
      body: { session_id: 'codex-1' },
      port,
    });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(shutdownCalls, 1);
  } finally {
    await control.close();
  }
});
