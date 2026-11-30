'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { PORT, getRotbotStatePath } = require('./constants');
const {
  checkHealth,
  postJson,
  waitForHealth,
  waitForShutdown,
} = require('./client');

const APP_ENTRY = path.resolve(__dirname, '..', 'app', 'main.js');
const SPAWN_LOCK_STALE_MS = 10000;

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

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function tryAcquireSpawnLock(lockPath) {
  const dir = path.dirname(lockPath);
  fs.mkdirSync(dir, { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, `${process.pid}\n`);
      return fd;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        return null;
      }

      try {
        const stat = fs.statSync(lockPath);
        const ageMs = Date.now() - stat.mtimeMs;
        let ownerAlive = true;
        try {
          const raw = fs.readFileSync(lockPath, 'utf8').trim();
          const pid = Number(raw);
          if (Number.isInteger(pid) && pid > 0) {
            ownerAlive = isPidAlive(pid);
          }
        } catch {
          ownerAlive = false;
        }
        if (ageMs > SPAWN_LOCK_STALE_MS || !ownerAlive) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      return null;
    }
  }
  return null;
}

function releaseSpawnLock(fd, lockPath) {
  if (fd === null) {
    return;
  }
  try {
    fs.closeSync(fd);
  } catch {
    // Ignore close error.
  }
  try {
    fs.unlinkSync(lockPath);
  } catch {
    // Ignore already-unlinked lock.
  }
}

async function ensureRunning({
  sessionId = null,
  show = false,
  login = false,
  host,
  port,
  maxWaitMs = 6000,
  intervalMs = 150,
  spawnFn = spawnElectron,
  spawnLockPath = null,
} = {}) {
  const clientOpts = {};
  if (host !== undefined) {
    clientOpts.host = host;
  }
  if (port !== undefined) {
    clientOpts.port = port;
  }

  let running = await checkHealth(clientOpts);
  let spawned = false;
  let showDelivered = false;

  if (running && show) {
    try {
      const res = await postJson('/show', { focus: true, login }, clientOpts);
      if (res && res.statusCode >= 200 && res.statusCode < 300) {
        showDelivered = true;
      } else {
        // Daemon was draining/shutting down (e.g. 503); fall through to respawn.
        running = false;
      }
    } catch {
      running = false;
    }
  }

  if (!running) {
    const resolvedPort = port !== undefined ? port : PORT;
    const lockPath =
      spawnLockPath ||
      path.join(path.dirname(getRotbotStatePath()), `spawn-${resolvedPort}.lock`);
    const lockFd = tryAcquireSpawnLock(lockPath);

    if (lockFd !== null) {
      try {
        // Re-check health after acquiring lock in case another process just started it.
        running = await checkHealth(clientOpts);
        if (!running) {
          spawnFn({ show });
          spawned = true;
          running = await waitForHealth({
            maxWaitMs,
            intervalMs,
            ...clientOpts,
          });
        }
      } finally {
        releaseSpawnLock(lockFd, lockPath);
      }
    } else {
      // Another parallel session/subagent is already spawning the daemon;
      // wait for that single instance instead of launching a second window.
      running = await waitForHealth({
        maxWaitMs,
        intervalMs,
        ...clientOpts,
      });
    }
  }

  // Always deliver /show when show:true and not yet delivered (covers cold-start
  // race where a headless Electron was already booting and won the single-instance lock).
  if (running && show && !showDelivered) {
    try {
      await postJson('/show', { focus: true, login }, clientOpts);
    } catch {
      // Ignore transient errors when showing.
    }
  }

  if (running && sessionId) {
    try {
      await postJson('/register', { session_id: sessionId }, clientOpts);
    } catch {
      // Ignore registration failures; subsequent hooks also record session_id.
    }
  }

  return { running, spawned };
}

async function stopDaemon({ host, port, maxWaitMs = 3000 } = {}) {
  const clientOpts = {};
  if (host !== undefined) {
    clientOpts.host = host;
  }
  if (port !== undefined) {
    clientOpts.port = port;
  }

  const running = await checkHealth(clientOpts);
  if (!running) {
    return { stopped: false, wasRunning: false };
  }

  try {
    await postJson('/shutdown', { force: true }, { ...clientOpts, timeoutMs: 2000 });
  } catch {
    // Connection may close immediately as Electron quits.
  }

  await waitForShutdown({ maxWaitMs, intervalMs: 50, ...clientOpts });
  return { stopped: true, wasRunning: true };
}

function runElectronLogoutHelper() {
  return new Promise((resolve, reject) => {
    const electronBinary = resolveElectronBinary();
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;

    const child = spawn(electronBinary, [APP_ENTRY, '--logout'], {
      stdio: 'ignore',
      env,
    });

    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Electron logout exited with code ${code}`));
      }
    });
  });
}

async function logoutDaemon({
  host,
  port,
  maxWaitMs = 3000,
  runLogoutHelper = runElectronLogoutHelper,
} = {}) {
  const clientOpts = {};
  if (host !== undefined) {
    clientOpts.host = host;
  }
  if (port !== undefined) {
    clientOpts.port = port;
  }

  const running = await checkHealth(clientOpts);
  if (running) {
    let daemonCleared = false;
    try {
      const res = await postJson('/logout', {}, { ...clientOpts, timeoutMs: 5000 });
      daemonCleared = Boolean(
        res && res.statusCode === 200 && res.body && res.body.loggedOut === true
      );
    } catch {
      daemonCleared = false;
    }

    await waitForShutdown({ maxWaitMs, intervalMs: 50, ...clientOpts });

    if (daemonCleared) {
      return { cleared: true, wasRunning: true };
    }

    // Daemon was already shutting down (503) or exited before completing logout;
    // run the standalone logout helper so storage clearing is never skipped.
    await runLogoutHelper();
    return { cleared: true, wasRunning: true };
  }

  await runLogoutHelper();
  return { cleared: true, wasRunning: false };
}

module.exports = {
  APP_ENTRY,
  resolveElectronBinary,
  spawnElectron,
  ensureRunning,
  stopDaemon,
  logoutDaemon,
};
