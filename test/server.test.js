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

test('draining state returns 503 on /health and rejects new mutations after quitting /shutdown', async () => {
  let shutdownCalls = 0;
  let showCalls = 0;
  const { control, port } = await startTestServer({
    onShow: () => {
      showCalls += 1;
    },
    onShutdown: () => {
      shutdownCalls += 1;
    },
  });

  try {
    await requestJson({
      method: 'POST',
      pathname: '/register',
      body: { session_id: 's1' },
      port,
    });

    const shutdownRes = await requestJson({
      method: 'POST',
      pathname: '/shutdown',
      body: { session_id: 's1' },
      port,
    });
    assert.equal(shutdownRes.statusCode, 200);
    assert.equal(shutdownRes.body.quitting, true);
    assert.equal(control.getState(), 'shutting_down');

    // Immediately after accepting shutdown, /health must NOT return 200
    const healthRes = await requestJson({ method: 'GET', pathname: '/health', port });
    assert.equal(healthRes.statusCode, 503);
    assert.equal(healthRes.body.ok, false);
    assert.equal(healthRes.body.shuttingDown, true);

    // New sessions and mutations must be rejected with 503
    const regRes = await requestJson({
      method: 'POST',
      pathname: '/register',
      body: { session_id: 's2' },
      port,
    });
    assert.equal(regRes.statusCode, 503);
    assert.equal(control.activeSessions.has('s2'), false);

    const showRes = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 's2' },
      port,
    });
    assert.equal(showRes.statusCode, 503);
    assert.equal(showCalls, 0);

    // Concurrent /second shutdown or /logout must be rejected and not double-fire
    const secondShutdown = await requestJson({
      method: 'POST',
      pathname: '/shutdown',
      body: { force: true },
      port,
    });
    assert.equal(secondShutdown.statusCode, 503);

    const lateLogout = await requestJson({
      method: 'POST',
      pathname: '/logout',
      body: {},
      port,
    });
    assert.equal(lateLogout.statusCode, 503);

    await new Promise((r) => setTimeout(r, 25));
    assert.equal(shutdownCalls, 1);
  } finally {
    await control.close();
  }
});

test('POST /logout awaits onBeforeLogout before 200 and rejects concurrent traffic with 503', async () => {
  const order = [];
  let releaseClear;
  const clearGate = new Promise((resolve) => {
    releaseClear = resolve;
  });

  const { control, port } = await startTestServer({
    onBeforeLogout: async () => {
      order.push('before-logout-start');
      await clearGate;
      order.push('before-logout-end');
    },
    onLogout: () => {
      order.push('on-logout');
    },
  });

  try {
    const logoutPromise = requestJson({
      method: 'POST',
      pathname: '/logout',
      body: {},
      port,
    });

    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(order, ['before-logout-start']);

    // While clearing storage, /health and /show must get 503
    const healthDuringLogout = await requestJson({
      method: 'GET',
      pathname: '/health',
      port,
    });
    assert.equal(healthDuringLogout.statusCode, 503);

    releaseClear();
    const logoutRes = await logoutPromise;
    assert.equal(logoutRes.statusCode, 200);
    assert.equal(logoutRes.body.loggedOut, true);

    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, [
      'before-logout-start',
      'before-logout-end',
      'on-logout',
    ]);
  } finally {
    await control.close();
  }
});

test('out-of-order POST /hide after POST /shutdown does not resurrect ended session', async () => {
  let shutdownCalls = 0;
  const { control, port } = await startTestServer({
    onShutdown: () => {
      shutdownCalls += 1;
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
      pathname: '/register',
      body: { session_id: 'sess-b' },
      port,
    });

    // Session A ends while Session B is still active
    const endA = await requestJson({
      method: 'POST',
      pathname: '/shutdown',
      body: { session_id: 'sess-a' },
      port,
    });
    assert.equal(endA.body.quitting, false);
    assert.equal(control.activeSessions.has('sess-a'), false);

    // Delayed Stop hook (/hide) for Session A arrives after SessionEnd
    const lateHideA = await requestJson({
      method: 'POST',
      pathname: '/hide',
      body: { session_id: 'sess-a' },
      port,
    });
    assert.equal(lateHideA.statusCode, 200);
    assert.equal(control.activeSessions.has('sess-a'), false);

    // When Session B ends, daemon cleanly quits (not stuck on zombie sess-a)
    const endB = await requestJson({
      method: 'POST',
      pathname: '/shutdown',
      body: { session_id: 'sess-b' },
      port,
    });
    assert.equal(endB.body.quitting, true);
    assert.equal(endB.body.remainingSessions, 0);

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shutdownCalls, 1);
  } finally {
    await control.close();
  }
});

test('concurrent POST /show and POST /hide are serialized without inverting visibility', async () => {
  const events = [];
  let releaseShow;
  const showGate = new Promise((resolve) => {
    releaseShow = resolve;
  });

  const { control, port } = await startTestServer({
    onShow: async () => {
      events.push('show-start');
      await showGate;
      events.push('show-end');
    },
    onHide: async () => {
      events.push('hide');
    },
  });

  try {
    const showPromise = requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 's1' },
      port,
    });
    await new Promise((r) => setTimeout(r, 15));

    const hidePromise = requestJson({
      method: 'POST',
      pathname: '/hide',
      body: { session_id: 's1' },
      port,
    });
    await new Promise((r) => setTimeout(r, 15));

    // onHide must NOT overtake in-flight onShow
    assert.deepEqual(events, ['show-start']);

    releaseShow();
    await Promise.all([showPromise, hidePromise]);

    assert.deepEqual(events, ['show-start', 'show-end', 'hide']);
    assert.equal(control.isVisible(), false);
  } finally {
    await control.close();
  }
});

test('control.close() prevents idle timer from re-arming or firing', async () => {
  let shutdownCalls = 0;
  let releaseHide;
  const hideGate = new Promise((resolve) => {
    releaseHide = resolve;
  });

  const { control, port } = await startTestServer({
    idleTimeoutMs: 30,
    onHide: async () => {
      await hideGate;
    },
    onShutdown: () => {
      shutdownCalls += 1;
    },
  });

  const hidePromise = requestJson({
    method: 'POST',
    pathname: '/hide',
    body: {},
    port,
  }).catch(() => null);

  await new Promise((r) => setTimeout(r, 10));
  const closePromise = control.close();
  releaseHide();
  await Promise.all([hidePromise, closePromise]);

  await new Promise((r) => setTimeout(r, 70));
  assert.equal(shutdownCalls, 0);
});

test('exclusive session ownership prevents subagents and parallel sessions from altering or hiding active overlay', async () => {
  const events = [];
  let shutdownCalls = 0;
  const { control, port } = await startTestServer({
    onShow: (opts) => events.push({ type: 'show', ...opts }),
    onHide: (opts) => events.push({ type: 'hide', ...opts }),
    onShutdown: () => {
      shutdownCalls += 1;
    },
  });

  try {
    // Main agent opens overlay and claims ownership
    const showMain = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'main-agent' },
      port,
    });
    assert.equal(showMain.statusCode, 200);
    assert.equal(control.getOwnerSessionId(), 'main-agent');
    assert.equal(events.length, 1);

    // Repeated /show from main-agent (e.g. PreInvocation tool calls) is a no-op
    const repeatMain = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'main-agent' },
      port,
    });
    assert.equal(repeatMain.statusCode, 200);
    assert.equal(repeatMain.body.alreadyVisible, true);
    assert.equal(events.length, 1);

    // Parallel subagent /show, /hide, and /shutdown cannot alter or hide main-agent's overlay
    const showSub = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'subagent-1' },
      port,
    });
    assert.equal(showSub.statusCode, 200);
    assert.equal(showSub.body.ignored, true);
    assert.equal(control.activeSessions.has('subagent-1'), true);
    assert.equal(control.getOwnerSessionId(), 'main-agent');
    assert.equal(events.length, 1);

    const hideSub = await requestJson({
      method: 'POST',
      pathname: '/hide',
      body: { session_id: 'subagent-1' },
      port,
    });
    assert.equal(hideSub.statusCode, 200);
    assert.equal(hideSub.body.ignored, true);
    assert.equal(control.isVisible(), true);
    assert.equal(events.length, 1);

    // Anonymous /hide also cannot close main-agent's overlay
    const hideAnon = await requestJson({
      method: 'POST',
      pathname: '/hide',
      body: {},
      port,
    });
    assert.equal(hideAnon.body.ignored, true);
    assert.equal(control.isVisible(), true);
    assert.equal(events.length, 1);

    const endSub = await requestJson({
      method: 'POST',
      pathname: '/shutdown',
      body: { session_id: 'subagent-1' },
      port,
    });
    assert.equal(endSub.body.quitting, false);
    assert.equal(control.isVisible(), true);
    assert.equal(control.getOwnerSessionId(), 'main-agent');
    assert.equal(shutdownCalls, 0);

    // Main agent finishes -> releases ownership and hides overlay
    const hideMain = await requestJson({
      method: 'POST',
      pathname: '/hide',
      body: { session_id: 'main-agent' },
      port,
    });
    assert.equal(hideMain.statusCode, 200);
    assert.equal(control.isVisible(), false);
    assert.equal(control.getOwnerSessionId(), null);
    assert.equal(events.length, 2);

    // Now a second parallel session can acquire ownership cleanly
    await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'parallel-2' },
      port,
    });
    assert.equal(control.getOwnerSessionId(), 'parallel-2');
    assert.equal(events.length, 3);

    // If the owning session exits via /shutdown while another session remains active,
    // ownership is released and overlay hides rather than staying stuck on a dead owner
    const endParallel = await requestJson({
      method: 'POST',
      pathname: '/shutdown',
      body: { session_id: 'parallel-2' },
      port,
    });
    assert.equal(endParallel.body.quitting, false);
    assert.equal(control.getOwnerSessionId(), null);
    assert.equal(control.isVisible(), false);
    assert.equal(events.length, 4);
    assert.equal(events[3].type, 'hide');
  } finally {
    await control.close();
  }
});

test('user X-out dismiss suppresses repeated /show tool calls and subagents until agent turn ends (/hide)', async () => {
  const events = [];
  const { control, port } = await startTestServer({
    onShow: (opts) => events.push({ type: 'show', ...opts }),
    onHide: (opts) => events.push({ type: 'hide', ...opts }),
  });

  try {
    // 1. Agent turn starts -> overlay opens
    await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'agy-1' },
      port,
    });
    assert.equal(events.length, 1);
    assert.equal(control.isVisible(), true);

    // 2. User clicks X on topbar (manual dismiss)
    control.markVisible(false, { userDismissed: true });
    assert.equal(control.isVisible(), false);
    assert.equal(control.isDismissed(), true);
    assert.equal(control.getDismissedSessionId(), 'agy-1');

    // 3. Subsequent PreInvocation tool calls from agy-1 and subagent /show stay suppressed
    const toolShow = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'agy-1' },
      port,
    });
    assert.equal(toolShow.body.dismissed, true);
    assert.equal(control.isVisible(), false);
    assert.equal(events.length, 1);

    const subShow = await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'sub-1' },
      port,
    });
    assert.equal(subShow.body.dismissed, true);
    assert.equal(control.isVisible(), false);
    assert.equal(events.length, 1);

    // Subagent /hide does NOT clear agy-1's dismissal
    await requestJson({
      method: 'POST',
      pathname: '/hide',
      body: { session_id: 'sub-1' },
      port,
    });
    assert.equal(control.isDismissed(), true);

    // 4. Main agent finishes turn (Stop -> POST /hide) -> clears dismissal
    await requestJson({
      method: 'POST',
      pathname: '/hide',
      body: { session_id: 'agy-1' },
      port,
    });
    assert.equal(control.isDismissed(), false);

    // 5. Next prompt opens overlay normally again
    await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'agy-1' },
      port,
    });
    assert.equal(control.isVisible(), true);
    assert.equal(events.filter((e) => e.type === 'show').length, 2);

    // 6. Clicking X after a manual rotbot start (focus:true, no session) must NOT block next agent turn
    await requestJson({
      method: 'POST',
      pathname: '/hide',
      body: { session_id: 'agy-1' },
      port,
    });
    await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { focus: true, login: true },
      port,
    });
    control.markVisible(false, { userDismissed: true });
    assert.equal(control.isDismissed(), false);

    await requestJson({
      method: 'POST',
      pathname: '/show',
      body: { session_id: 'agy-1' },
      port,
    });
    assert.equal(control.isVisible(), true);
    assert.equal(events.filter((e) => e.type === 'show').length, 4);
  } finally {
    await control.close();
  }
});
