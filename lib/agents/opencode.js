'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { BASE_URL, getOpenCodePluginPath } = require('../constants');

const MANAGED_MARKER = '// Managed by rotbot';

function buildOpenCodePluginSource(baseUrl = BASE_URL) {
  return `${MANAGED_MARKER} — do not edit manually.
import { spawn } from 'node:child_process';

const BASE_URL = ${JSON.stringify(baseUrl)};

function ensureDaemon(sessionId) {
  try {
    const child = spawn('rotbot', ['ensure-running'], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    if (sessionId && child.stdin) {
      child.stdin.end(JSON.stringify({ session_id: sessionId }));
    } else if (child.stdin) {
      child.stdin.end();
    }
    child.unref();
  } catch {
    // Never interrupt OpenCode if rotbot is unavailable.
  }
}

function spawnHookFallback(eventName, sessionId) {
  try {
    const child = spawn('rotbot', ['hook', eventName], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    if (sessionId && child.stdin) {
      child.stdin.end(JSON.stringify({ session_id: sessionId }));
    } else if (child.stdin) {
      child.stdin.end();
    }
    child.unref();
  } catch {
    // Never interrupt OpenCode if rotbot is unavailable.
  }
}

async function postHook(pathname, sessionId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(\`\${BASE_URL}\${pathname}\`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sessionId ? { session_id: sessionId } : {}),
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    // Ignore when daemon is not running.
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function extractSessionId(input) {
  return (
    input?.sessionID ||
    input?.sessionId ||
    input?.session_id ||
    input?.properties?.sessionID ||
    input?.properties?.info?.id ||
    null
  );
}

export const RotbotPlugin = async () => {
  ensureDaemon(null);

  return {
    'chat.message': async (input) => {
      const sessionId = extractSessionId(input);
      const delivered = await postHook('/show', sessionId);
      if (!delivered) {
        // Recover if daemon exited (e.g., idle timeout or rotbot stop).
        spawnHookFallback('show', sessionId);
      }
    },
    event: async ({ event }) => {
      const type = event?.type;
      const sessionId = extractSessionId(event);

      if (
        type === 'session.idle' ||
        type === 'session.execution.succeeded' ||
        type === 'session.error' ||
        type === 'permission.asked'
      ) {
        await postHook('/hide', sessionId);
      } else if (type === 'session.deleted') {
        await postHook('/shutdown', sessionId);
      }
    },
  };
};

export default RotbotPlugin;
`;
}

function getOpenCodeRootDir(pluginPath = getOpenCodePluginPath()) {
  // ~/.config/opencode/plugins/rotbot.js -> ~/.config/opencode
  const pluginsDir = path.dirname(pluginPath);
  return path.basename(pluginsDir) === 'plugins'
    ? path.dirname(pluginsDir)
    : pluginsDir;
}

function isDetected(pluginPath = getOpenCodePluginPath()) {
  return (
    fs.existsSync(pluginPath) || fs.existsSync(getOpenCodeRootDir(pluginPath))
  );
}

function isManagedPlugin(pluginPath = getOpenCodePluginPath()) {
  if (!fs.existsSync(pluginPath)) {
    return false;
  }
  try {
    const raw = fs.readFileSync(pluginPath, 'utf8');
    return raw.includes(MANAGED_MARKER);
  } catch {
    return false;
  }
}

function isInstalled(pluginPath = getOpenCodePluginPath()) {
  return isManagedPlugin(pluginPath);
}

module.exports = {
  id: 'opencode',
  label: 'OpenCode',
  MANAGED_MARKER,
  getConfigPath: getOpenCodePluginPath,
  buildOpenCodePluginSource,
  isDetected,
  isInstalled,
  install(pluginPath = getOpenCodePluginPath(), baseUrl = BASE_URL) {
    const existed = fs.existsSync(pluginPath);
    if (existed && !isManagedPlugin(pluginPath)) {
      throw new Error(
        `Refusing to overwrite unmanaged file at ${pluginPath}. Remove or rename it first.`
      );
    }

    const source = buildOpenCodePluginSource(baseUrl);
    if (existed) {
      const current = fs.readFileSync(pluginPath, 'utf8');
      if (current === source) {
        return {
          id: 'opencode',
          label: 'OpenCode',
          configPath: pluginPath,
          added: 0,
        };
      }
    }

    fs.mkdirSync(path.dirname(pluginPath), { recursive: true });
    const tempPath = `${pluginPath}.rotbot.tmp.${process.pid}.${crypto
      .randomBytes(4)
      .toString('hex')}`;
    try {
      fs.writeFileSync(tempPath, source, 'utf8');
      fs.renameSync(tempPath, pluginPath);
    } catch (err) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignore cleanup failure.
      }
      throw err;
    }

    return {
      id: 'opencode',
      label: 'OpenCode',
      configPath: pluginPath,
      added: 1,
    };
  },
  uninstall(pluginPath = getOpenCodePluginPath()) {
    if (!fs.existsSync(pluginPath)) {
      return {
        id: 'opencode',
        label: 'OpenCode',
        configPath: pluginPath,
        removed: 0,
        existed: false,
      };
    }

    if (!isManagedPlugin(pluginPath)) {
      return {
        id: 'opencode',
        label: 'OpenCode',
        configPath: pluginPath,
        removed: 0,
        existed: true,
      };
    }

    fs.unlinkSync(pluginPath);
    return {
      id: 'opencode',
      label: 'OpenCode',
      configPath: pluginPath,
      removed: 1,
      existed: true,
    };
  },
};
