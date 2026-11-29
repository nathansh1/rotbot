'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createControlServer } = require('../app/server');
const { installHooks } = require('../lib/hooks');

const CLI_PATH = path.resolve(__dirname, '..', 'bin', 'cli.js');

function runCli(args, { env = {}, stdin = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });

    if (stdin !== null) {
      child.stdin.write(stdin);
    }
    child.stdin.end();
  });
}

test('rotbot --help prints usage and exits 0', async () => {
  const res = await runCli(['--help']);
  assert.equal(res.code, 0);
  assert.equal(res.stderr, '');
  assert.match(res.stdout, /rotbot init/);
  assert.match(res.stdout, /rotbot start/);
  assert.match(res.stdout, /rotbot on/);
  assert.match(res.stdout, /rotbot off/);
  assert.match(res.stdout, /rotbot status/);
  assert.match(res.stdout, /rotbot ensure-running/);
  assert.match(res.stdout, /rotbot stop/);
  assert.match(res.stdout, /rotbot uninstall/);
});

test('rotbot ensure-running produces zero stdout/stderr, exits 0, and registers session_id', async () => {
  const control = createControlServer({ host: '127.0.0.1', port: 0 });
  const address = await control.start();
  try {
    const res = await runCli(['ensure-running'], {
      env: { ROTBOT_PORT: String(address.port) },
      stdin: JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: 'cli-sess-42',
      }),
    });

    assert.equal(res.code, 0);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, '');
    assert.equal(control.activeSessions.has('cli-sess-42'), true);
  } finally {
    await control.close();
  }
});

test('rotbot stop shuts down a running daemon cleanly', async () => {
  let shutdownCalled = false;
  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
    onShutdown: () => {
      shutdownCalled = true;
    },
  });
  const address = await control.start();

  try {
    const res = await runCli(['stop'], {
      env: { ROTBOT_PORT: String(address.port) },
    });
    assert.equal(res.code, 0);
    assert.match(res.stdout, /Stopped rotbot/);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shutdownCalled, true);
  } finally {
    await control.close();
  }
});

test('rotbot uninstall removes hooks and stops daemon', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-cli-test-'));
  const settingsPath = path.join(dir, '.claude', 'settings.json');
  let shutdownCalled = false;
  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
    onShutdown: () => {
      shutdownCalled = true;
    },
  });
  const address = await control.start();

  try {
    const baseUrl = `http://127.0.0.1:${address.port}`;
    installHooks(settingsPath, baseUrl);

    const res = await runCli(['uninstall'], {
      env: {
        ROTBOT_SETTINGS_PATH: settingsPath,
        ROTBOT_PORT: String(address.port),
      },
    });
    assert.equal(res.code, 0);
    assert.match(res.stdout, /Removed 6 rotbot hook/);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shutdownCalled, true);
  } finally {
    await control.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rotbot on, off, and status persist state and notify running daemon', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-state-test-'));
  const statePath = path.join(dir, '.rotbot', 'state.json');
  let hideCalls = 0;

  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
    onHide: () => {
      hideCalls += 1;
    },
  });
  const address = await control.start();
  const env = {
    ROTBOT_STATE_PATH: statePath,
    ROTBOT_PORT: String(address.port),
  };

  try {
    // Default state (missing file) is ON
    const initialStatus = await runCli(['status'], { env });
    assert.equal(initialStatus.code, 0);
    assert.equal(initialStatus.stdout.trim(), 'rotbot: ON (daemon running)');

    // Turn OFF while daemon is running
    const offRes = await runCli(['off'], { env });
    assert.equal(offRes.code, 0);
    assert.equal(offRes.stdout.trim(), 'rotbot: OFF');
    assert.equal(control.isEnabled(), false);
    assert.equal(hideCalls, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(statePath, 'utf8')), {
      enabled: false,
    });

    const offStatus = await runCli(['status'], { env });
    assert.equal(offStatus.stdout.trim(), 'rotbot: OFF (daemon running)');

    // Stop daemon and verify state toggling works offline
    await control.close();

    const stoppedStatus = await runCli(['status'], { env });
    assert.equal(stoppedStatus.stdout.trim(), 'rotbot: OFF (daemon stopped)');

    const onRes = await runCli(['on'], { env });
    assert.equal(onRes.code, 0);
    assert.equal(onRes.stdout.trim(), 'rotbot: ON');
    assert.deepEqual(JSON.parse(fs.readFileSync(statePath, 'utf8')), {
      enabled: true,
    });

    const onStoppedStatus = await runCli(['status'], { env });
    assert.equal(onStoppedStatus.stdout.trim(), 'rotbot: ON (daemon stopped)');
  } finally {
    await control.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rotbot start focuses an already-running daemon without touching Claude settings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-start-test-'));
  const settingsPath = path.join(dir, '.claude', 'settings.json');
  const showCalls = [];

  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
    onShow: (opts) => showCalls.push(opts),
  });
  const address = await control.start();

  try {
    const res = await runCli(['start'], {
      env: {
        ROTBOT_PORT: String(address.port),
        ROTBOT_SETTINGS_PATH: settingsPath,
      },
    });
    assert.equal(res.code, 0);
    assert.match(res.stdout, /rotbot is running/);
    assert.equal(fs.existsSync(settingsPath), false);
    assert.deepEqual(showCalls, [{ focus: true, login: false, sessionId: null }]);
  } finally {
    await control.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
