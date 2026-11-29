'use strict';

const path = require('path');
const { spawn } = require('child_process');
const { checkHealth, postJson, waitForHealth } = require('./client');

const APP_ENTRY = path.resolve(__dirname, '..', 'app', 'main.js');

function resolveElectronBinary() {
  const electronPath = require('electron');
  if (typeof electronPath !== 'string' || !electronPath) {
    throw new Error('Unable to resolve Electron binary path.');
  }
  return electronPath;
}

function spawnElectron({ show = false } = {}) {
  const electronBinary = resolveElectronBinary();
  const args = [APP_ENTRY];
  if (show) {
    args.push('--show');
  }

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(electronBinary, args, {
    detached: true,
    stdio: 'ignore',
    env,
  });

  child.unref();
  return child;
}

async function ensureRunning({ sessionId = null, show = false, login = false } = {}) {
  let running = await checkHealth();
  let spawned = false;

  if (!running) {
    spawnElectron({ show });
    spawned = true;
    running = await waitForHealth({ maxWaitMs: 6000, intervalMs: 150 });
  } else if (show) {
    try {
      await postJson('/show', { focus: true, login });
    } catch {
      // Ignore transient errors when showing an already-running instance.
    }
  }

  if (running && sessionId) {
    try {
      await postJson('/register', { session_id: sessionId });
    } catch {
      // Ignore registration failures; subsequent hooks also record session_id.
    }
  }

  return { running, spawned };
}

async function stopDaemon() {
  const running = await checkHealth();
  if (!running) {
    return { stopped: false, wasRunning: false };
  }

  try {
    await postJson('/shutdown', { force: true }, { timeoutMs: 2000 });
  } catch {
    // Connection may close immediately as Electron quits.
  }

  return { stopped: true, wasRunning: true };
}

module.exports = {
  APP_ENTRY,
  resolveElectronBinary,
  spawnElectron,
  ensureRunning,
  stopDaemon,
};
