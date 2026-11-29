#!/usr/bin/env node
'use strict';

const { installHooks, uninstallHooks } = require('../lib/hooks');
const { ensureRunning, stopDaemon } = require('../lib/daemon');
const { checkHealth, postJson } = require('../lib/client');
const { readState, setEnabled } = require('../lib/state');
const { BASE_URL } = require('../lib/constants');

function readSessionIdFromStdin(timeoutMs = 150) {
  if (process.stdin.isTTY) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let raw = '';
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', finish);
      process.stdin.removeListener('error', finish);
      process.stdin.pause();

      if (!raw.trim()) {
        resolve(null);
        return;
      }

      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.session_id === 'string' && parsed.session_id.trim()) {
          resolve(parsed.session_id.trim());
          return;
        }
      } catch {
        // Ignore non-JSON stdin.
      }
      resolve(null);
    };

    const onData = (chunk) => {
      raw += chunk;
      if (raw.length > 65536) {
        finish();
      }
    };

    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    process.stdin.resume();
  });
}

function printHelp() {
  process.stdout.write(
    [
      'rotbot - Floating 9:16 Instagram Reels player synced to Claude Code hooks',
      '',
      'Usage:',
      '  rotbot init             Install Claude Code hooks and open Reels window to log in',
      '  rotbot start            Launch the floating Reels window (after initial setup)',
      '  rotbot on               Enable Reels popup while Claude is thinking',
      '  rotbot off              Disable Reels popup (and immediately pause/hide if active)',
      '  rotbot status           Show whether rotmode is ON/OFF and if the daemon is running',
      '  rotbot ensure-running   Silently start the background Reels daemon (used by SessionStart hook)',
      '  rotbot stop             Shut down the background Reels daemon',
      '  rotbot uninstall        Remove rotbot hooks from ~/.claude/settings.json and stop daemon',
      '  rotbot help             Show this help message',
      '',
    ].join('\n')
  );
}

async function cmdInit() {
  const { settingsPath, added } = installHooks();
  if (added > 0) {
    console.log(`Added ${added} rotbot hook(s) to ${settingsPath}.`);
  } else {
    console.log(`rotbot hooks are already configured in ${settingsPath}.`);
  }

  console.log('Opening rotbot window so you can log into Instagram once...');
  const { running } = await ensureRunning({ show: true, login: true });

  if (running) {
    console.log(`rotbot daemon is running at ${BASE_URL}.`);
    console.log('Log into Instagram, then hover the top edge to hide (or run `rotbot stop`).');
  } else {
    console.log('Launched rotbot window. Once ready, log into Instagram to save your session.');
  }
}

async function cmdStart() {
  const { running } = await ensureRunning({ show: true, login: false });
  if (running) {
    console.log(`rotbot is running at ${BASE_URL}.`);
  } else {
    console.log('Launched rotbot.');
  }
}

async function cmdEnsureRunning() {
  // MUST produce zero stdout/stderr and always exit 0 so Claude Code context stays clean.
  process.stdout.write = () => true;
  process.stderr.write = () => true;
  try {
    const sessionId = await readSessionIdFromStdin();
    await ensureRunning({ sessionId, show: false });
  } catch {
    // Intentionally swallow all errors.
  }
  process.exit(0);
}

async function cmdSetMode(enabled) {
  setEnabled(enabled);

  if (await checkHealth()) {
    try {
      await postJson('/mode', { enabled });
    } catch {
      // State is already persisted; daemon will pick it up on next start.
    }
  }

  console.log(`rotbot: ${enabled ? 'ON' : 'OFF'}`);
}

async function cmdStatus() {
  const { enabled } = readState();
  const running = await checkHealth();
  console.log(
    `rotbot: ${enabled ? 'ON' : 'OFF'} (daemon ${running ? 'running' : 'stopped'})`
  );
}

async function cmdStop() {
  const { wasRunning } = await stopDaemon();
  if (wasRunning) {
    console.log('Stopped rotbot background daemon.');
  } else {
    console.log('rotbot is not running.');
  }
}

async function cmdUninstall() {
  const { settingsPath, removed, existed } = uninstallHooks();
  if (!existed) {
    console.log(`No Claude settings file found at ${settingsPath}.`);
  } else if (removed > 0) {
    console.log(`Removed ${removed} rotbot hook(s) from ${settingsPath}.`);
  } else {
    console.log(`No rotbot hooks found in ${settingsPath}.`);
  }

  const { wasRunning } = await stopDaemon();
  if (wasRunning) {
    console.log('Stopped rotbot background daemon.');
  }
}

async function main() {
  const command = process.argv[2];

  switch (command) {
    case 'init':
      await cmdInit();
      break;
    case 'start':
      await cmdStart();
      break;
    case 'on':
      await cmdSetMode(true);
      break;
    case 'off':
      await cmdSetMode(false);
      break;
    case 'status':
      await cmdStatus();
      break;
    case 'ensure-running':
      await cmdEnsureRunning();
      break;
    case 'stop':
      await cmdStop();
      break;
    case 'uninstall':
      await cmdUninstall();
      break;
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      printHelp();
      break;
    default:
      console.error(`Unknown command: ${command}\n`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  if (process.argv[2] === 'ensure-running') {
    process.exit(0);
  }
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
