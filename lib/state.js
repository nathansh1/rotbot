'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getRotbotStatePath } = require('./constants');

const DEFAULT_STATE = { enabled: true, muted: false };
const LOCK_RETRY_MS = 5;
const LOCK_TIMEOUT_MS = 1000;
const STALE_LOCK_AGE_MS = 5000;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

function withStateLock(statePath, fn) {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });
  const lockPath = `${statePath}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let lockFd = null;

  while (lockFd === null) {
    try {
      lockFd = fs.openSync(lockPath, 'wx');
      fs.writeSync(lockFd, `${process.pid}\n`);
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        throw err;
      }
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > STALE_LOCK_AGE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock was released concurrently; retry immediately.
        continue;
      }
      if (Date.now() >= deadline) {
        // Fallback: remove stalled lock after timeout to avoid permanent deadlock.
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // Ignore race.
        }
        continue;
      }
      sleepSync(LOCK_RETRY_MS);
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.closeSync(lockFd);
    } catch {
      // Ignore close error.
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // Ignore already-unlinked lock.
    }
  }
}

function readState(statePath = getRotbotStatePath()) {
  if (!fs.existsSync(statePath)) {
    return { ...DEFAULT_STATE };
  }

  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    if (!raw.trim()) {
      return { ...DEFAULT_STATE };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_STATE };
    }
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      muted: typeof parsed.muted === 'boolean' ? parsed.muted : false,
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function writeState(state, statePath = getRotbotStatePath()) {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });

  const normalized = {
    enabled: typeof state.enabled === 'boolean' ? state.enabled : true,
    muted: typeof state.muted === 'boolean' ? state.muted : false,
  };
  const content = `${JSON.stringify(normalized, null, 2)}\n`;
  const tempPath = `${statePath}.rotbot.tmp.${process.pid}.${crypto
    .randomBytes(4)
    .toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, content, 'utf8');
    fs.renameSync(tempPath, statePath);
  } catch (err) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }

  return normalized;
}

function updateState(mutator, statePath = getRotbotStatePath()) {
  return withStateLock(statePath, () => {
    const current = readState(statePath);
    const next = mutator(current);
    return writeState(next, statePath);
  });
}

function setEnabled(enabled, statePath = getRotbotStatePath()) {
  return updateState(
    (current) => ({ ...current, enabled: Boolean(enabled) }),
    statePath
  );
}

function setMuted(muted, statePath = getRotbotStatePath()) {
  return updateState(
    (current) => ({ ...current, muted: Boolean(muted) }),
    statePath
  );
}

module.exports = {
  DEFAULT_STATE,
  readState,
  writeState,
  updateState,
  setEnabled,
  setMuted,
};
