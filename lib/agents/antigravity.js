'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { getAntigravityHooksPath } = require('../constants');
const { readSettingsFile, writeSettingsFile } = require('../hooks');

const HOOK_KEY = 'rotbot';

function getAntigravityHookEntry() {
  return {
    SessionStart: [
      {
        type: 'command',
        command: 'rotbot hook start --format json',
        timeout: 10,
      },
    ],
    PreInvocation: [
      {
        type: 'command',
        command: 'rotbot hook show --format json',
        timeout: 5,
      },
    ],
    Stop: [
      {
        type: 'command',
        command: 'rotbot hook hide --format json',
        timeout: 5,
      },
    ],
  };
}

function isDetected(hooksPath = getAntigravityHooksPath()) {
  if (fs.existsSync(hooksPath) || fs.existsSync(path.dirname(hooksPath))) {
    return true;
  }

  if (process.env.ROTBOT_ANTIGRAVITY_HOOKS_PATH) {
    return false;
  }

  const geminiDir = path.join(os.homedir(), '.gemini');
  return (
    fs.existsSync(path.join(geminiDir, 'antigravity-cli')) ||
    fs.existsSync(path.join(geminiDir, 'antigravity')) ||
    fs.existsSync(path.join(geminiDir, 'antigravity-ide'))
  );
}

function isInstalled(hooksPath = getAntigravityHooksPath()) {
  try {
    const { exists, data } = readSettingsFile(hooksPath);
    if (!exists || !data || typeof data !== 'object') {
      return false;
    }
    const entry = data[HOOK_KEY];
    return Boolean(
      entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        Object.keys(entry).length > 0
    );
  } catch {
    return false;
  }
}

function mergeAntigravityHooks(existingConfig) {
  const config =
    existingConfig && typeof existingConfig === 'object'
      ? JSON.parse(JSON.stringify(existingConfig))
      : {};

  const desired = getAntigravityHookEntry();
  const current = config[HOOK_KEY];
  if (current && JSON.stringify(current) === JSON.stringify(desired)) {
    return { config, added: 0 };
  }

  config[HOOK_KEY] = desired;
  return { config, added: Object.keys(desired).length };
}

function removeAntigravityHooks(existingConfig) {
  const config =
    existingConfig && typeof existingConfig === 'object'
      ? JSON.parse(JSON.stringify(existingConfig))
      : {};

  const existing = config[HOOK_KEY];
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
    return { config, removed: 0 };
  }

  const removed = Object.keys(existing).length || 1;
  delete config[HOOK_KEY];
  return { config, removed };
}

module.exports = {
  id: 'antigravity',
  label: 'Antigravity',
  HOOK_KEY,
  getConfigPath: getAntigravityHooksPath,
  getAntigravityHookEntry,
  mergeAntigravityHooks,
  removeAntigravityHooks,
  isDetected,
  isInstalled,
  install(hooksPath = getAntigravityHooksPath()) {
    const { data } = readSettingsFile(hooksPath);
    const { config, added } = mergeAntigravityHooks(data);
    writeSettingsFile(config, hooksPath);
    return {
      id: 'antigravity',
      label: 'Antigravity',
      configPath: hooksPath,
      added,
    };
  },
  uninstall(hooksPath = getAntigravityHooksPath()) {
    const { exists, data } = readSettingsFile(hooksPath);
    if (!exists) {
      return {
        id: 'antigravity',
        label: 'Antigravity',
        configPath: hooksPath,
        removed: 0,
        existed: false,
      };
    }
    const { config, removed } = removeAntigravityHooks(data);
    if (removed > 0) {
      writeSettingsFile(config, hooksPath);
    }
    return {
      id: 'antigravity',
      label: 'Antigravity',
      configPath: hooksPath,
      removed,
      existed: true,
    };
  },
};
