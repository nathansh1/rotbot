'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createControlServer } = require('../app/server');
const { requestJson } = require('../lib/client');
const { ensureRunning, stopDaemon, logoutDaemon } = require('../lib/daemon');
const { readState, writeState } = require('../lib/state');
const antigravity = require('../lib/agents/antigravity');
const opencode = require('../lib/agents/opencode');

const CLI_PATH = path.resolve(__dirname, '..', 'bin', 'cli.js');

function runNodeScript(code, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

function runCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('concurrent cross-process setEnabled and setMuted do not lose updates or leak temp/lock files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-state-lock-'));
  const statePath = path.join(dir, 'state.json');
  const stateModulePath = path.resolve(__dirname, '..', 'lib', 'state.js');

  try {
    writeState({ enabled: true, muted: false }, statePath);

    // Run 6 concurrent processes toggling enabled=false and muted=true simultaneously
    const procs = [
      runNodeScript(
        `const { setEnabled } = require(${JSON.stringify(stateModulePath)});
         for (let i = 0; i < 10; i++) setEnabled(false, ${JSON.stringify(statePath)});`
      ),
      runNodeScript(
        `const { setMuted } = require(${JSON.stringify(stateModulePath)});
         for (let i = 0; i < 10; i++) setMuted(true, ${JSON.stringify(statePath)});`
      ),
      runNodeScript(
        `const { setEnabled } = require(${JSON.stringify(stateModulePath)});
         for (let i = 0; i < 10; i++) setEnabled(false, ${JSON.stringify(statePath)});`
      ),
      runNodeScript(
        `const { setMuted } = require(${JSON.stringify(stateModulePath)});
         for (let i = 0; i < 10; i++) setMuted(true, ${JSON.stringify(statePath)});`
      ),
    ];

    const results = await Promise.all(procs);
    for (const r of results) {
      assert.equal(r.code, 0, r.stderr);
    }

    assert.deepEqual(readState(statePath), { enabled: false, muted: true });

    // No leaked .tmp or .lock files left behind
    const files = fs.readdirSync(dir);
    assert.deepEqual(files, ['state.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rotbot status reflects live daemon state from GET /health when disk state diverges', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-status-live-'));
  const statePath = path.join(dir, 'state.json');
  writeState({ enabled: true, muted: false }, statePath);

  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
    initialEnabled: false,
    initialMuted: true,
  });
  const address = await control.start();

  try {
    const res = await runCli(['status'], {
      ROTBOT_STATE_PATH: statePath,
      ROTBOT_PORT: String(address.port),
      ROTBOT_SETTINGS_PATH: path.join(dir, '.claude', 'settings.json'),
      ROTBOT_GEMINI_SETTINGS_PATH: path.join(dir, '.gemini', 'settings.json'),
      ROTBOT_ANTIGRAVITY_HOOKS_PATH: path.join(dir, '.gemini', 'config', 'hooks.json'),
      ROTBOT_CODEX_HOOKS_PATH: path.join(dir, '.codex', 'hooks.json'),
      ROTBOT_CURSOR_HOOKS_PATH: path.join(dir, '.cursor', 'hooks.json'),
      ROTBOT_OPENCODE_PLUGIN_PATH: path.join(dir, '.config', 'opencode', 'plugins', 'rotbot.js'),
    });
    assert.equal(res.code, 0);
    assert.equal(res.stdout.trim(), 'rotbot: OFF (daemon running, muted)');
  } finally {
    await control.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureRunning({ show: true, login: true }) delivers /show even after spawning during cold-start race', async () => {
  const showEvents = [];
  // Pick a free ephemeral port, close it, then bind it inside spawnFn to simulate booting daemon
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const control = createControlServer({
    host: '127.0.0.1',
    port,
    onShow: (opts) => showEvents.push(opts),
  });

  let spawnCalls = 0;
  try {
    const result = await ensureRunning({
      show: true,
      login: true,
      sessionId: 'cold-sess',
      port,
      maxWaitMs: 2000,
      intervalMs: 25,
      spawnFn: () => {
        spawnCalls += 1;
        setTimeout(() => {
          control.start();
        }, 30);
      },
    });

    assert.equal(spawnCalls, 1);
    assert.equal(result.running, true);
    assert.equal(result.spawned, true);
    assert.deepEqual(showEvents, [{ focus: true, login: true, sessionId: null }]);
    assert.equal(control.activeSessions.has('cold-sess'), true);
  } finally {
    await control.close();
  }
});

test('ensureRunning({ show: true }) respawns when existing server returns 503 on /show', async () => {
  const showEvents = [];
  let port;
  let replacement = null;

  let drainingClosedResolve;
  const drainingClosed = new Promise((resolve) => {
    drainingClosedResolve = resolve;
  });

  // Simulate a daemon that just started draining between /health (200) and /show (503)
  const drainingServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/show') {
      res.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ ok: false, shuttingDown: true }), () => {
        drainingServer.close(() => drainingClosedResolve());
        if (typeof drainingServer.closeIdleConnections === 'function') {
          drainingServer.closeIdleConnections();
        }
      });
    }
  });
  await new Promise((resolve) => drainingServer.listen(0, '127.0.0.1', resolve));
  port = drainingServer.address().port;

  let spawnCalls = 0;
  try {
    const result = await ensureRunning({
      show: true,
      login: false,
      port,
      maxWaitMs: 2000,
      intervalMs: 25,
      spawnFn: () => {
        spawnCalls += 1;
        drainingClosed.then(async () => {
          replacement = createControlServer({
            host: '127.0.0.1',
            port,
            onShow: (opts) => showEvents.push(opts),
          });
          await replacement.start();
        });
      },
    });

    assert.equal(spawnCalls, 1);
    assert.equal(result.running, true);
    assert.equal(result.spawned, true);
    assert.deepEqual(showEvents, [{ focus: true, login: false, sessionId: null }]);
  } finally {
    if (replacement) {
      await replacement.close();
    }
  }
});

test('stopDaemon waits for daemon to become unhealthy and logoutDaemon falls back to helper on 503', async () => {
  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
  });
  const address = await control.start();

  try {
    const stopRes = await stopDaemon({ port: address.port, maxWaitMs: 1000 });
    assert.deepEqual(stopRes, { stopped: true, wasRunning: true });
    assert.equal(control.getState(), 'shutting_down');

    // Now test logoutDaemon when server responds 503 on /logout (racing shutdown)
    let helperCalls = 0;
    const drainingServer = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === '/logout') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, shuttingDown: true }));
        setImmediate(() => drainingServer.close());
      }
    });
    await new Promise((resolve) => drainingServer.listen(0, '127.0.0.1', resolve));
    const drainPort = drainingServer.address().port;

    const logoutRes = await logoutDaemon({
      port: drainPort,
      maxWaitMs: 1000,
      runLogoutHelper: async () => {
        helperCalls += 1;
      },
    });
    assert.deepEqual(logoutRes, { cleared: true, wasRunning: true });
    assert.equal(helperCalls, 1);
  } finally {
    await control.close();
  }
});

test('requestJson rejects promptly if server destroys connection mid-response', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': '500',
    });
    res.write('{"partial":');
    setTimeout(() => res.destroy(), 10);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    await assert.rejects(
      () => requestJson({ method: 'GET', pathname: '/health', port, timeoutMs: 2000 }),
      /aborted|hang up|ECONNRESET/i
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('antigravity.isInstalled returns false for empty rotbot object and opencode plugin includes daemon recovery', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-adapter-edge-'));
  const hooksPath = path.join(dir, 'hooks.json');
  try {
    fs.writeFileSync(hooksPath, JSON.stringify({ rotbot: {} }, null, 2));
    assert.equal(antigravity.isInstalled(hooksPath), false);

    const pluginSrc = opencode.buildOpenCodePluginSource();
    assert.match(pluginSrc, /spawnHookFallback\('show'/);
    assert.match(pluginSrc, /return res\.ok;/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parallel ensureRunning calls during cold-start spawn only a single daemon instance', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-spawn-lock-'));
  const spawnLockPath = path.join(dir, 'spawn.lock');

  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const control = createControlServer({ host: '127.0.0.1', port });
  let spawnCalls = 0;

  try {
    const calls = ['sess-1', 'sess-2', 'sess-3', 'sess-4', 'sess-5'].map((sessionId) =>
      ensureRunning({
        sessionId,
        show: false,
        port,
        maxWaitMs: 2000,
        intervalMs: 20,
        spawnLockPath,
        spawnFn: () => {
          spawnCalls += 1;
          setTimeout(() => {
            control.start();
          }, 40);
        },
      })
    );

    const results = await Promise.all(calls);
    assert.equal(spawnCalls, 1);
    assert.equal(results.filter((r) => r.spawned).length, 1);
    assert.equal(results.every((r) => r.running), true);
    assert.equal(control.activeSessions.size, 5);
    assert.equal(fs.existsSync(spawnLockPath), false);
  } finally {
    await control.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
