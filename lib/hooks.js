'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  BASE_URL,
  ENSURE_RUNNING_COMMAND,
  getClaudeSettingsPath,
} = require('./constants');

function getRotbotHookDefinitions(baseUrl = BASE_URL) {
  return {
    SessionStart: {
      hooks: [
        {
          type: 'command',
          command: ENSURE_RUNNING_COMMAND,
          timeout: 10,
        },
      ],
    },
    UserPromptSubmit: {
      hooks: [
        {
          type: 'http',
          url: `${baseUrl}/show`,
          timeout: 5,
        },
      ],
    },
    PermissionRequest: {
      matcher: '.*',
      hooks: [
        {
          type: 'http',
          url: `${baseUrl}/hide`,
          timeout: 5,
        },
      ],
    },
    Stop: {
      hooks: [
        {
          type: 'http',
          url: `${baseUrl}/hide`,
          timeout: 5,
        },
      ],
    },
    StopFailure: {
      hooks: [
        {
          type: 'http',
          url: `${baseUrl}/hide`,
          timeout: 5,
        },
      ],
    },
    SessionEnd: {
      hooks: [
        {
          type: 'http',
          url: `${baseUrl}/shutdown`,
          timeout: 5,
        },
      ],
    },
  };
}

function isRotbotHook(hook, baseUrl = BASE_URL) {
  if (!hook || typeof hook !== 'object') {
    return false;
  }

  if (hook.type === 'command' && typeof hook.command === 'string') {
    const trimmed = hook.command.trim();
    return (
      trimmed === ENSURE_RUNNING_COMMAND ||
      trimmed.endsWith(`/${ENSURE_RUNNING_COMMAND}`)
    );
  }

  if (hook.type === 'http' && typeof hook.url === 'string') {
    return hook.url.startsWith(`${baseUrl}/`);
  }

  return false;
}

function groupContainsRotbotHook(group, baseUrl = BASE_URL) {
  return (
    group &&
    typeof group === 'object' &&
    Array.isArray(group.hooks) &&
    group.hooks.some((hook) => isRotbotHook(hook, baseUrl))
  );
}

function mergeHooks(existingSettings, baseUrl = BASE_URL) {
  const settings =
    existingSettings && typeof existingSettings === 'object'
      ? JSON.parse(JSON.stringify(existingSettings))
      : {};

  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) {
    settings.hooks = {};
  }

  const definitions = getRotbotHookDefinitions(baseUrl);
  let added = 0;

  for (const [eventName, entry] of Object.entries(definitions)) {
    const existingList = Array.isArray(settings.hooks[eventName])
      ? settings.hooks[eventName]
      : [];

    const alreadyPresent = existingList.some((group) =>
      groupContainsRotbotHook(group, baseUrl)
    );

    if (!alreadyPresent) {
      existingList.push(entry);
      added += 1;
    }

    settings.hooks[eventName] = existingList;
  }

  return { settings, added };
}

function removeHooks(existingSettings, baseUrl = BASE_URL) {
  const settings =
    existingSettings && typeof existingSettings === 'object'
      ? JSON.parse(JSON.stringify(existingSettings))
      : {};

  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) {
    return { settings, removed: 0 };
  }

  let removed = 0;
  const eventNames = Object.keys(settings.hooks);

  for (const eventName of eventNames) {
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

      const remainingHooks = group.hooks.filter((hook) => {
        if (isRotbotHook(hook, baseUrl)) {
          removed += 1;
          return false;
        }
        return true;
      });

      if (remainingHooks.length > 0) {
        cleanedGroups.push({
          ...group,
          hooks: remainingHooks,
        });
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

function readSettingsFile(settingsPath = getClaudeSettingsPath()) {
  if (!fs.existsSync(settingsPath)) {
    return { exists: false, data: {} };
  }

  const raw = fs.readFileSync(settingsPath, 'utf8');
  if (raw.trim() === '') {
    return { exists: true, data: {} };
  }

  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Root JSON value must be an object');
    }
    return { exists: true, data: parsed };
  } catch (err) {
    throw new Error(
      `Failed to parse ${settingsPath}: ${err.message}. Fix the JSON syntax and try again.`
    );
  }
}

function writeSettingsFile(settings, settingsPath = getClaudeSettingsPath()) {
  const dir = path.dirname(settingsPath);
  fs.mkdirSync(dir, { recursive: true });

  const content = `${JSON.stringify(settings, null, 2)}\n`;
  const tempPath = `${settingsPath}.rotbot.tmp.${process.pid}.${crypto
    .randomBytes(4)
    .toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, content, 'utf8');
    fs.renameSync(tempPath, settingsPath);
  } catch (err) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

function installHooks(settingsPath = getClaudeSettingsPath(), baseUrl = BASE_URL) {
  const { data } = readSettingsFile(settingsPath);
  const { settings, added } = mergeHooks(data, baseUrl);
  writeSettingsFile(settings, settingsPath);
  return { settingsPath, added };
}

function uninstallHooks(settingsPath = getClaudeSettingsPath(), baseUrl = BASE_URL) {
  const { exists, data } = readSettingsFile(settingsPath);
  if (!exists) {
    return { settingsPath, removed: 0, existed: false };
  }
  const { settings, removed } = removeHooks(data, baseUrl);
  if (removed > 0) {
    writeSettingsFile(settings, settingsPath);
  }
  return { settingsPath, removed, existed: true };
}

module.exports = {
  getRotbotHookDefinitions,
  isRotbotHook,
  mergeHooks,
  removeHooks,
  readSettingsFile,
  writeSettingsFile,
  installHooks,
  uninstallHooks,
};
