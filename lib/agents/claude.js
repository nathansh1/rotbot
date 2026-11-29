'use strict';

const fs = require('fs');
const path = require('path');
const { getClaudeSettingsPath, BASE_URL } = require('../constants');
const {
  installHooks,
  uninstallHooks,
  readSettingsFile,
  isRotbotHook,
} = require('../hooks');

function isDetected(settingsPath = getClaudeSettingsPath()) {
  return fs.existsSync(settingsPath) || fs.existsSync(path.dirname(settingsPath));
}

function isInstalled(settingsPath = getClaudeSettingsPath(), baseUrl = BASE_URL) {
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
          group.hooks.some((hook) => isRotbotHook(hook, baseUrl))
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
  id: 'claude',
  label: 'Claude Code',
  getConfigPath: getClaudeSettingsPath,
  isDetected,
  isInstalled,
  install(settingsPath = getClaudeSettingsPath(), baseUrl = BASE_URL) {
    const res = installHooks(settingsPath, baseUrl);
    return {
      id: 'claude',
      label: 'Claude Code',
      configPath: res.settingsPath,
      added: res.added,
    };
  },
  uninstall(settingsPath = getClaudeSettingsPath(), baseUrl = BASE_URL) {
    const res = uninstallHooks(settingsPath, baseUrl);
    return {
      id: 'claude',
      label: 'Claude Code',
      configPath: res.settingsPath,
      removed: res.removed,
      existed: res.existed,
    };
  },
};
