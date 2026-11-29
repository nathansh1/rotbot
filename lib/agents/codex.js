'use strict';

const fs = require('fs');
const path = require('path');
const { getCodexHooksPath } = require('../constants');
const { readSettingsFile, writeSettingsFile } = require('../hooks');

function getCodexHookDefinitions() {
  return {
    SessionStart: {
      hooks: [
        {
          type: 'command',
          command: 'rotbot hook start --format json',
          timeout: 10,
        },
      ],
    },
    UserPromptSubmit: {
      hooks: [
        {
          type: 'command',
          command: 'rotbot hook show --format json',
          timeout: 5,
        },
      ],
    },
    Stop: {
      hooks: [
        {
          type: 'command',
          command: 'rotbot hook hide --format json',
          timeout: 5,
        },
      ],
    },
  };
}

function isCodexRotbotHook(hook) {
  if (!hook || typeof hook !== 'object') {
    return false;
  }
  if (hook.type === 'command' && typeof hook.command === 'string') {
    const trimmed = hook.command.trim();
    return trimmed.startsWith('rotbot ') || trimmed.includes('/rotbot ');
  }
  return false;
}

function mergeCodexHooks(existingConfig) {
  const config =
    existingConfig && typeof existingConfig === 'object'
      ? JSON.parse(JSON.stringify(existingConfig))
      : {};

  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) {
    config.hooks = {};
  }

  const definitions = getCodexHookDefinitions();
  let added = 0;

  for (const [eventName, entry] of Object.entries(definitions)) {
    const existingList = Array.isArray(config.hooks[eventName])
      ? config.hooks[eventName]
      : [];

    const alreadyPresent = existingList.some(
      (group) =>
        group &&
        Array.isArray(group.hooks) &&
        group.hooks.some((hook) => isCodexRotbotHook(hook))
    );

    if (!alreadyPresent) {
      existingList.push(entry);
      added += 1;
    }

    config.hooks[eventName] = existingList;
  }

  return { config, added };
}

function removeCodexHooks(existingConfig) {
  const config =
    existingConfig && typeof existingConfig === 'object'
      ? JSON.parse(JSON.stringify(existingConfig))
      : {};

  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) {
    return { config, removed: 0 };
  }

  let removed = 0;

  for (const eventName of Object.keys(config.hooks)) {
    const groups = config.hooks[eventName];
    if (!Array.isArray(groups)) {
      continue;
    }

    const cleanedGroups = [];
    for (const group of groups) {
      if (!group || typeof group !== 'object' || !Array.isArray(group.hooks)) {
        cleanedGroups.push(group);
        continue;
      }

      const remaining = group.hooks.filter((hook) => {
        if (isCodexRotbotHook(hook)) {
          removed += 1;
          return false;
        }
        return true;
      });

      if (remaining.length > 0) {
        cleanedGroups.push({ ...group, hooks: remaining });
      }
    }

    if (cleanedGroups.length > 0) {
      config.hooks[eventName] = cleanedGroups;
    } else {
      delete config.hooks[eventName];
    }
  }

  if (Object.keys(config.hooks).length === 0) {
    delete config.hooks;
  }

  return { config, removed };
}

function isDetected(hooksPath = getCodexHooksPath()) {
  return fs.existsSync(hooksPath) || fs.existsSync(path.dirname(hooksPath));
}

function isInstalled(hooksPath = getCodexHooksPath()) {
  try {
    const { exists, data } = readSettingsFile(hooksPath);
    if (!exists || !data.hooks || typeof data.hooks !== 'object') {
      return false;
    }
    for (const groups of Object.values(data.hooks)) {
      if (!Array.isArray(groups)) {
        continue;
      }
      for (const group of groups) {
        if (
          group &&
          Array.isArray(group.hooks) &&
          group.hooks.some((hook) => isCodexRotbotHook(hook))
        ) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

module.exports = {
  id: 'codex',
  label: 'Codex CLI',
  getConfigPath: getCodexHooksPath,
  isDetected,
  isInstalled,
  isCodexRotbotHook,
  mergeCodexHooks,
  removeCodexHooks,
  install(hooksPath = getCodexHooksPath()) {
    const { data } = readSettingsFile(hooksPath);
    const { config, added } = mergeCodexHooks(data);
    writeSettingsFile(config, hooksPath);
    return {
      id: 'codex',
      label: 'Codex CLI',
      configPath: hooksPath,
      added,
    };
  },
  uninstall(hooksPath = getCodexHooksPath()) {
    const { exists, data } = readSettingsFile(hooksPath);
    if (!exists) {
      return {
        id: 'codex',
        label: 'Codex CLI',
        configPath: hooksPath,
        removed: 0,
        existed: false,
      };
    }
    const { config, removed } = removeCodexHooks(data);
    if (removed > 0) {
      writeSettingsFile(config, hooksPath);
    }
    return {
      id: 'codex',
      label: 'Codex CLI',
      configPath: hooksPath,
      removed,
      existed: true,
    };
  },
};
