'use strict';

const fs = require('fs');
const path = require('path');
const { getRotbotStatePath } = require('./constants');

const DEFAULT_STATE = { enabled: true };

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
  };
  const content = `${JSON.stringify(normalized, null, 2)}\n`;
  const tempPath = `${statePath}.rotbot.tmp.${process.pid}`;
  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, statePath);

  return normalized;
}

function setEnabled(enabled, statePath = getRotbotStatePath()) {
  return writeState({ enabled: Boolean(enabled) }, statePath);
}

module.exports = {
  DEFAULT_STATE,
  readState,
  writeState,
  setEnabled,
};
