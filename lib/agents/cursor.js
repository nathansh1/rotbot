'use strict';

const fs = require('fs');
const path = require('path');
const { getCursorHooksPath } = require('../constants');
const { readSettingsFile, writeSettingsFile } = require('../hooks');

function getCursorHookDefinitions() {
  return {
    sessionStart: {
      command: 'rotbot hook start --format cursor',
      timeout: 10,
    },
    beforeSubmitPrompt: {
      command: 'rotbot hook show --format cursor',
      timeout: 5,
    },
    stop: {
      command: 'rotbot hook hide --format cursor',
      timeout: 5,
    },
    sessionEnd: {
      command: 'rotbot hook shutdown --format cursor',
      timeout: 5,
    },
  };
}

function isCursorRotbotHook(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.command !== 'string') {
    return false;
  }
  const trimmed = entry.command.trim();
  return trimmed.startsWith('rotbot ') || trimmed.includes('/rotbot ');
}

function mergeCursorHooks(existingConfig) {
  const config =
    existingConfig && typeof existingConfig === 'object'
      ? JSON.parse(JSON.stringify(existingConfig))
      : {};

  if (typeof config.version !== 'number') {
    config.version = 1;
  }

  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) {
    config.hooks = {};
  }

  const definitions = getCursorHookDefinitions();
  let added = 0;

  for (const [eventName, entry] of Object.entries(definitions)) {
    const existingList = Array.isArray(config.hooks[eventName])
      ? config.hooks[eventName]
      : [];

    const alreadyPresent = existingList.some((item) => isCursorRotbotHook(item));
    if (!alreadyPresent) {
      existingList.push(entry);
      added += 1;
    }

    config.hooks[eventName] = existingList;
  }

  return { config, added };
}

function removeCursorHooks(existingConfig) {
  const config =
    existingConfig && typeof existingConfig === 'object'
      ? JSON.parse(JSON.stringify(existingConfig))
      : {};

  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) {
    return { config, removed: 0 };
  }

  let removed = 0;

  for (const eventName of Object.keys(config.hooks)) {
    const list = config.hooks[eventName];
    if (!Array.isArray(list)) {
      continue;
    }

    const remaining = list.filter((item) => {
      if (isCursorRotbotHook(item)) {
        removed += 1;
        return false;
      }
      return true;
    });

    if (remaining.length > 0) {
      config.hooks[eventName] = remaining;
    } else {
      delete config.hooks[eventName];
    }
  }

  return { config, removed };
}

function isDetected(hooksPath = getCursorHooksPath()) {
  return fs.existsSync(hooksPath) || fs.existsSync(path.dirname(hooksPath));
}

function isInstalled(hooksPath = getCursorHooksPath()) {
  try {
    const { exists, data } = readSettingsFile(hooksPath);
    if (!exists || !data.hooks || typeof data.hooks !== 'object') {
      return false;
    }
    for (const list of Object.values(data.hooks)) {
      if (Array.isArray(list) && list.some((item) => isCursorRotbotHook(item))) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

module.exports = {
  id: 'cursor',
  label: 'Cursor',
  getConfigPath: getCursorHooksPath,
  isDetected,
  isInstalled,
  isCursorRotbotHook,
  mergeCursorHooks,
  removeCursorHooks,
  install(hooksPath = getCursorHooksPath()) {
    const { data } = readSettingsFile(hooksPath);
    const { config, added } = mergeCursorHooks(data);
    writeSettingsFile(config, hooksPath);
    return {
      id: 'cursor',
      label: 'Cursor',
      configPath: hooksPath,
      added,
    };
  },
  uninstall(hooksPath = getCursorHooksPath()) {
    const { exists, data } = readSettingsFile(hooksPath);
    if (!exists) {
      return {
        id: 'cursor',
        label: 'Cursor',
        configPath: hooksPath,
        removed: 0,
        existed: false,
      };
    }
    const { config, removed } = removeCursorHooks(data);
    if (removed > 0) {
      writeSettingsFile(config, hooksPath);
    }
    return {
      id: 'cursor',
      label: 'Cursor',
      configPath: hooksPath,
      removed,
      existed: true,
    };
  },
};
