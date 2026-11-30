'use strict';

const os = require('os');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = Number(process.env.ROTBOT_PORT) || 42069;
const BASE_URL = `http://${HOST}:${PORT}`;

const REELS_URL = 'https://www.instagram.com/reels/';
const LOGIN_URL = 'https://www.instagram.com/accounts/login/?next=%2Freels%2F';
const PARTITION = 'persist:rotbot';

const WINDOW_WIDTH = 320;
const WINDOW_HEIGHT = 568;
const COMMENTS_WINDOW_WIDTH = 620;
const LOGIN_WINDOW_WIDTH = 400;
const LOGIN_WINDOW_HEIGHT = 680;
const WINDOW_MARGIN = 16;

const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const IDLE_TIMEOUT_MS = (() => {
  if (process.env.ROTBOT_IDLE_TIMEOUT_MS !== undefined) {
    const parsed = Number(process.env.ROTBOT_IDLE_TIMEOUT_MS);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return DEFAULT_IDLE_TIMEOUT_MS;
})();

const ENSURE_RUNNING_COMMAND = 'rotbot ensure-running';

function getClaudeSettingsPath() {
  if (process.env.ROTBOT_SETTINGS_PATH) {
    return path.resolve(process.env.ROTBOT_SETTINGS_PATH);
  }
  return path.join(os.homedir(), '.claude', 'settings.json');
}

function getGeminiSettingsPath() {
  if (process.env.ROTBOT_GEMINI_SETTINGS_PATH) {
    return path.resolve(process.env.ROTBOT_GEMINI_SETTINGS_PATH);
  }
  return path.join(os.homedir(), '.gemini', 'settings.json');
}

function getAntigravityHooksPath() {
  if (process.env.ROTBOT_ANTIGRAVITY_HOOKS_PATH) {
    return path.resolve(process.env.ROTBOT_ANTIGRAVITY_HOOKS_PATH);
  }
  return path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
}

function getCodexHooksPath() {
  if (process.env.ROTBOT_CODEX_HOOKS_PATH) {
    return path.resolve(process.env.ROTBOT_CODEX_HOOKS_PATH);
  }
  if (process.env.CODEX_HOME) {
    return path.join(path.resolve(process.env.CODEX_HOME), 'hooks.json');
  }
  return path.join(os.homedir(), '.codex', 'hooks.json');
}

function getCursorHooksPath() {
  if (process.env.ROTBOT_CURSOR_HOOKS_PATH) {
    return path.resolve(process.env.ROTBOT_CURSOR_HOOKS_PATH);
  }
  return path.join(os.homedir(), '.cursor', 'hooks.json');
}

function getOpenCodePluginPath() {
  if (process.env.ROTBOT_OPENCODE_PLUGIN_PATH) {
    return path.resolve(process.env.ROTBOT_OPENCODE_PLUGIN_PATH);
  }
  return path.join(os.homedir(), '.config', 'opencode', 'plugins', 'rotbot.js');
}

function getRotbotStatePath() {
  if (process.env.ROTBOT_STATE_PATH) {
    return path.resolve(process.env.ROTBOT_STATE_PATH);
  }
  return path.join(os.homedir(), '.rotbot', 'state.json');
}

function getRotbotStatsPath() {
  if (process.env.ROTBOT_STATS_PATH) {
    return path.resolve(process.env.ROTBOT_STATS_PATH);
  }
  return path.join(os.homedir(), '.rotbot', 'stats.json');
}

module.exports = {
  HOST,
  PORT,
  BASE_URL,
  REELS_URL,
  LOGIN_URL,
  PARTITION,
  WINDOW_WIDTH,
  WINDOW_HEIGHT,
  COMMENTS_WINDOW_WIDTH,
  LOGIN_WINDOW_WIDTH,
  LOGIN_WINDOW_HEIGHT,
  WINDOW_MARGIN,
  DEFAULT_IDLE_TIMEOUT_MS,
  IDLE_TIMEOUT_MS,
  ENSURE_RUNNING_COMMAND,
  getClaudeSettingsPath,
  getGeminiSettingsPath,
  getAntigravityHooksPath,
  getCodexHooksPath,
  getCursorHooksPath,
  getOpenCodePluginPath,
  getRotbotStatePath,
  getRotbotStatsPath,
};
