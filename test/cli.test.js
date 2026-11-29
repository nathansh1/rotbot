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

function makeIsolatedEnv(dir, extra = {}) {
  return {
    ROTBOT_SETTINGS_PATH: path.join(dir, '.claude', 'settings.json'),
    ROTBOT_GEMINI_SETTINGS_PATH: path.join(dir, '.gemini', 'settings.json'),
    ROTBOT_ANTIGRAVITY_HOOKS_PATH: path.join(dir, '.gemini', 'config', 'hooks.json'),
    ROTBOT_CODEX_HOOKS_PATH: path.join(dir, '.codex', 'hooks.json'),
    ROTBOT_CURSOR_HOOKS_PATH: path.join(dir, '.cursor', 'hooks.json'),
    ROTBOT_OPENCODE_PLUGIN_PATH: path.join(
      dir,
      '.config',
      'opencode',
      'plugins',
      'rotbot.js'
    ),
    ROTBOT_STATE_PATH: path.join(dir, '.rotbot', 'state.json'),
    ...extra,
  };
}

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
  assert.match(res.stdout, /rotbot sync/);
  assert.match(res.stdout, /rotbot add/);
  assert.match(res.stdout, /rotbot start/);
  assert.match(res.stdout, /rotbot on/);
  assert.match(res.stdout, /rotbot off/);
  assert.match(res.stdout, /rotbot status/);
  assert.match(res.stdout, /rotbot ensure-running/);
  assert.match(res.stdout, /rotbot hook/);
  assert.match(res.stdout, /rotbot stop/);
  assert.match(res.stdout, /rotbot uninstall/);
  assert.match(res.stdout, /Ctrl\+Alt\+P/);
  assert.match(res.stdout, /Ctrl\+Alt\+M/);
  assert.match(res.stdout, /Ctrl\+Alt\+Down/);
  assert.match(res.stdout, /Ctrl\+Alt\+L/);
  assert.match(res.stdout, /Ctrl\+Alt\+S/);
  assert.match(res.stdout, /Ctrl\+Alt\+C/);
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

test('rotbot hook handles show/hide/shutdown formats and normalizes conversation_id', async () => {
  const events = [];
  let shutdownCalled = false;
  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
    onShow: (opts) => events.push({ type: 'show', ...opts }),
    onHide: (opts) => events.push({ type: 'hide', ...opts }),
    onShutdown: () => {
      shutdownCalled = true;
    },
  });
  const address = await control.start();
  const env = { ROTBOT_PORT: String(address.port) };

  try {
    const showCursor = await runCli(['hook', 'show', '--format', 'cursor'], {
      env,
      stdin: JSON.stringify({ conversation_id: 'cursor-conv-1' }),
    });
    assert.equal(showCursor.code, 0);
    assert.equal(showCursor.stdout, '{"continue":true}\n');
    assert.equal(showCursor.stderr, '');

    const hideJson = await runCli(['hook', 'hide', '--format', 'json'], {
      env,
      stdin: JSON.stringify({ conversationId: 'cursor-conv-1' }),
    });
    assert.equal(hideJson.code, 0);
    assert.equal(hideJson.stdout, '{}\n');
    assert.equal(hideJson.stderr, '');

    const shutdownSilent = await runCli(['hook', 'shutdown'], {
      env,
      stdin: JSON.stringify({ conversation_id: 'cursor-conv-1' }),
    });
    assert.equal(shutdownSilent.code, 0);
    assert.equal(shutdownSilent.stdout, '');
    assert.equal(shutdownSilent.stderr, '');

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shutdownCalled, true);
    assert.deepEqual(events, [
      { type: 'show', focus: false, login: false, sessionId: 'cursor-conv-1' },
      { type: 'hide', sessionId: 'cursor-conv-1' },
    ]);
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
      env: makeIsolatedEnv(dir, { ROTBOT_PORT: String(address.port) }),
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

test('rotbot sync, add, status, and targeted uninstall handle newly installed agents', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-sync-test-'));
  const env = makeIsolatedEnv(dir, { ROTBOT_PORT: '1' });

  try {
    // Initially only Claude is detected
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    const firstSync = await runCli(['sync'], { env });
    assert.equal(firstSync.code, 0);
    assert.match(firstSync.stdout, /Claude Code/);

    // Later, user installs Gemini CLI
    fs.mkdirSync(path.join(dir, '.gemini'), { recursive: true });

    const statusBeforeSync = await runCli(['status'], { env });
    assert.equal(statusBeforeSync.code, 0);
    assert.match(statusBeforeSync.stdout, /agents: claude/);
    assert.match(statusBeforeSync.stdout, /available: gemini/);

    // rotbot sync wires Gemini automatically without touching Electron
    const secondSync = await runCli(['sync'], { env });
    assert.equal(secondSync.code, 0);
    assert.match(secondSync.stdout, /Added 5 rotbot hook\(s\) for Gemini CLI/);

    // rotbot add connects explicit agents directly
    const addRes = await runCli(['add', 'codex', 'opencode'], { env });
    assert.equal(addRes.code, 0);
    assert.match(addRes.stdout, /Added 3 rotbot hook\(s\) for Codex CLI/);
    assert.match(addRes.stdout, /Added 1 rotbot plugin for OpenCode/);

    const statusAfterAdd = await runCli(['status'], { env });
    assert.match(statusAfterAdd.stdout, /agents: claude, gemini, codex, opencode/);

    // Targeted uninstall removes only Gemini
    const removeGemini = await runCli(['uninstall', '--agent', 'gemini'], { env });
    assert.equal(removeGemini.code, 0);
    assert.match(removeGemini.stdout, /Removed 5 rotbot hook\(s\) for Gemini CLI/);

    const statusAfterRemove = await runCli(['status'], { env });
    assert.match(statusAfterRemove.stdout, /agents: claude, codex, opencode/);
    assert.match(statusAfterRemove.stdout, /available: gemini/);
  } finally {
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
  const env = makeIsolatedEnv(dir, {
    ROTBOT_STATE_PATH: statePath,
    ROTBOT_PORT: String(address.port),
  });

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
      muted: false,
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
      muted: false,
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
      env: makeIsolatedEnv(dir, {
        ROTBOT_PORT: String(address.port),
        ROTBOT_SETTINGS_PATH: settingsPath,
      }),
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

test('rotbot --version and -v print package version', async () => {
  const pkg = require('../package.json');
  const longFlag = await runCli(['--version']);
  assert.equal(longFlag.code, 0);
  assert.equal(longFlag.stdout.trim(), `rotbot v${pkg.version}`);

  const shortFlag = await runCli(['-v']);
  assert.equal(shortFlag.code, 0);
  assert.equal(shortFlag.stdout.trim(), `rotbot v${pkg.version}`);
});

test('rotbot mute, unmute, and logout interact with daemon and state file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-mute-logout-test-'));
  const statePath = path.join(dir, '.rotbot', 'state.json');
  let logoutCalled = false;

  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
    onLogout: () => {
      logoutCalled = true;
    },
  });
  const address = await control.start();
  const env = makeIsolatedEnv(dir, {
    ROTBOT_STATE_PATH: statePath,
    ROTBOT_PORT: String(address.port),
  });

  try {
    const muteRes = await runCli(['mute'], { env });
    assert.equal(muteRes.code, 0);
    assert.equal(muteRes.stdout.trim(), 'rotbot: MUTED');
    assert.equal(control.isMuted(), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(statePath, 'utf8')), {
      enabled: true,
      muted: true,
    });

    const mutedStatus = await runCli(['status'], { env });
    assert.equal(mutedStatus.stdout.trim(), 'rotbot: ON (daemon running, muted)');

    const unmuteRes = await runCli(['unmute'], { env });
    assert.equal(unmuteRes.code, 0);
    assert.equal(unmuteRes.stdout.trim(), 'rotbot: UNMUTED');
    assert.equal(control.isMuted(), false);

    const logoutRes = await runCli(['logout'], { env });
    assert.equal(logoutRes.code, 0);
    assert.match(logoutRes.stdout, /Cleared Instagram session/);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(logoutCalled, true);
  } finally {
    await control.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
