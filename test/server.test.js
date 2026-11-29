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

test('GET /health returns 200 OK with session count', async () => {
  const { control, port } = await startTestServer();
  try {
    const res = await requestJson({ method: 'GET', pathname: '/health', port });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, sessions: 0 });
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
