'use strict';

const fs = require('fs');
const path = require('path');
const { getGeminiSettingsPath } = require('../constants');
const { readSettingsFile, writeSettingsFile } = require('../hooks');

function getGeminiHookDefinitions() {
  return {
    SessionStart: {
      matcher: '*',
      hooks: [
        {
          name: 'rotbot-session-start',
          type: 'command',
          command: 'rotbot hook start --format json',
          timeout: 10000,
        },
      ],
    },
    BeforeAgent: {
      matcher: '*',
      hooks: [
        {
          name: 'rotbot-show',
          type: 'command',
          command: 'rotbot hook show --format json',
          timeout: 5000,
        },
      ],
    },
    AfterAgent: {
      matcher: '*',
      hooks: [
        {
          name: 'rotbot-hide',
          type: 'command',
          command: 'rotbot hook hide --format json',
          timeout: 5000,
        },
      ],
    },
    Notification: {
      matcher: '*',
      hooks: [
        {
          name: 'rotbot-notify-hide',
          type: 'command',
          command: 'rotbot hook hide --format json',
          timeout: 5000,
        },
      ],
    },
    SessionEnd: {
      matcher: '*',
      hooks: [
        {
          name: 'rotbot-session-end',
          type: 'command',
          command: 'rotbot hook shutdown --format json',
          timeout: 5000,
        },
      ],
    },
  };
}

function isGeminiRotbotHook(hook) {
  if (!hook || typeof hook !== 'object') {
    return false;
  }
  if (typeof hook.name === 'string' && hook.name.startsWith('rotbot-')) {
    return true;
  }
  if (hook.type === 'command' && typeof hook.command === 'string') {
    const trimmed = hook.command.trim();
    return trimmed.startsWith('rotbot ') || trimmed.includes('/rotbot ');
  }
  return false;
}

function mergeGeminiHooks(existingSettings) {
  const settings =
    existingSettings && typeof existingSettings === 'object'
      ? JSON.parse(JSON.stringify(existingSettings))
      : {};

  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) {
    settings.hooks = {};
  }

  const definitions = getGeminiHookDefinitions();
  let added = 0;

  for (const [eventName, entry] of Object.entries(definitions)) {
    const existingList = Array.isArray(settings.hooks[eventName])
      ? settings.hooks[eventName]
      : [];

    const alreadyPresent = existingList.some(
      (group) =>
        group &&
        Array.isArray(group.hooks) &&
        group.hooks.some((hook) => isGeminiRotbotHook(hook))
    );

    if (!alreadyPresent) {
      existingList.push(entry);
      added += 1;
    }

    settings.hooks[eventName] = existingList;
  }

  return { settings, added };
}

function removeGeminiHooks(existingSettings) {
  const settings =
    existingSettings && typeof existingSettings === 'object'
      ? JSON.parse(JSON.stringify(existingSettings))
      : {};

  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) {
    return { settings, removed: 0 };
  }

  let removed = 0;

  for (const eventName of Object.keys(settings.hooks)) {
    const groups = settings.hooks[eventName];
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
        if (isGeminiRotbotHook(hook)) {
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
      settings.hooks[eventName] = cleanedGroups;
    } else {
      delete settings.hooks[eventName];
    }
  }

  if (Object.keys(settings.hooks).length === 0) {
    delete settings.hooks;
  }

  return { settings, removed };
}

function isDetected(settingsPath = getGeminiSettingsPath()) {
  return fs.existsSync(settingsPath) || fs.existsSync(path.dirname(settingsPath));
}

function isInstalled(settingsPath = getGeminiSettingsPath()) {
  try {
    const { exists, data } = readSettingsFile(settingsPath);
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
          group.hooks.some((hook) => isGeminiRotbotHook(hook))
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
  id: 'gemini',
  label: 'Gemini CLI',
  getConfigPath: getGeminiSettingsPath,
  isDetected,
  isInstalled,
  isGeminiRotbotHook,
  mergeGeminiHooks,
  removeGeminiHooks,
  install(settingsPath = getGeminiSettingsPath()) {
    const { data } = readSettingsFile(settingsPath);
    const { settings, added } = mergeGeminiHooks(data);
    writeSettingsFile(settings, settingsPath);
    return {
      id: 'gemini',
      label: 'Gemini CLI',
      configPath: settingsPath,
      added,
    };
  },
  uninstall(settingsPath = getGeminiSettingsPath()) {
    const { exists, data } = readSettingsFile(settingsPath);
    if (!exists) {
      return {
        id: 'gemini',
        label: 'Gemini CLI',
        configPath: settingsPath,
        removed: 0,
        existed: false,
      };
    }
    const { settings, removed } = removeGeminiHooks(data);
    if (removed > 0) {
      writeSettingsFile(settings, settingsPath);
    }
    return {
      id: 'gemini',
      label: 'Gemini CLI',
      configPath: settingsPath,
      removed,
      existed: true,
    };
  },
};
