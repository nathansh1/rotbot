#!/usr/bin/env node
'use strict';

const pkg = require('../package.json');
const {
  AGENT_IDS,
  resolveTargetAgents,
  installAgents,
  uninstallAgents,
  getConfiguredAgents,
  getUnconfiguredDetectedAgents,
} = require('../lib/agents');
const { ensureRunning, stopDaemon, logoutDaemon } = require('../lib/daemon');
const { checkHealth, postJson } = require('../lib/client');
const { readState, setEnabled, setMuted } = require('../lib/state');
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
        if (parsed && typeof parsed === 'object') {
          const candidate =
            parsed.session_id ||
            parsed.conversation_id ||
            parsed.conversationId ||
            parsed.sessionId;
          if (typeof candidate === 'string' && candidate.trim()) {
            resolve(candidate.trim());
            return;
          }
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

function parseAgentFlags(args, { allowPositionalAgents = false } = {}) {
  const agents = [];
  let all = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--all') {
      all = true;
      continue;
    }
    if (arg === '--agent' || arg === '-a') {
      const value = args[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error(`Missing value after ${arg}. Supported agents: ${AGENT_IDS.join(', ')}.`);
      }
      i += 1;
      for (const part of value.split(',')) {
        if (part.trim()) {
          agents.push(part.trim());
        }
      }
      continue;
    }
    if (arg.startsWith('--agent=')) {
      const value = arg.slice('--agent='.length);
      for (const part of value.split(',')) {
        if (part.trim()) {
          agents.push(part.trim());
        }
      }
      continue;
    }
    if (allowPositionalAgents && !arg.startsWith('-')) {
      for (const part of arg.split(',')) {
        if (part.trim()) {
          agents.push(part.trim());
        }
      }
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { agents, all };
}

function parseHookFlags(args) {
  let format = 'silent';

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--format') {
      format = args[i + 1] || 'silent';
      i += 1;
    } else if (arg.startsWith('--format=')) {
      format = arg.slice('--format='.length) || 'silent';
    }
  }

  return { format };
}

function printInstallResults(results) {
  for (const res of results) {
    if (res.added > 0) {
      const noun = res.id === 'opencode' ? 'plugin' : 'hook(s)';
      console.log(`Added ${res.added} rotbot ${noun} for ${res.label} (${res.configPath}).`);
    } else {
      console.log(`rotbot is already configured for ${res.label} (${res.configPath}).`);
    }
  }
}

function printHelp() {
  process.stdout.write(
    [
      'rotbot - Floating 9:16 Instagram Reels player synced to CLI coding agents',
      '',
      'Usage:',
      '  rotbot init [--agent <name>] [--all]       Install hooks for detected (or selected) agents and open Instagram login',
      '  rotbot sync [--agent <name>] [--all]       Connect newly installed CLI agents without opening the login window',
      '  rotbot add <agent...>                      Install rotbot hooks/plugin for specific agent(s)',
      '  rotbot start                               Launch the floating Reels window (after initial setup)',
      '  rotbot on                                  Enable Reels popup while an agent is thinking',
      '  rotbot off                                 Disable Reels popup (and immediately pause/hide if active)',
      '  rotbot mute                                Mute Reel audio (persisted in ~/.rotbot/state.json)',
      '  rotbot unmute                              Unmute Reel audio (persisted in ~/.rotbot/state.json)',
      '  rotbot status                              Show rotmode ON/OFF, daemon status, and configured/detected agents',
      '  rotbot logout                              Clear saved Instagram login session (persist:rotbot)',
      '  rotbot ensure-running                      Silently start the background Reels daemon (SessionStart hook)',
      '  rotbot hook <start|show|hide|shutdown>     Internal hook bridge (--format silent|json|cursor)',
      '  rotbot stop                                Shut down the background Reels daemon',
      '  rotbot uninstall [--agent <name>] [--all]  Remove rotbot hooks/plugins and stop daemon',
      '  rotbot --version, -v                       Show installed version',
      '  rotbot help                                Show this help message',
      '',
      'Overlay Controls (active only while visible):',
      '  Click video / Ctrl+Alt+P                   Pause / Unpause current Reel',
      '  Ctrl+Alt+M                                 Mute / Unmute Reel audio',
      '  Ctrl+Alt+Down / Ctrl+Alt+Up                Next / Previous Reel',
      '  Ctrl+Alt+L                                 Like / Unlike active Reel',
      '  Ctrl+Alt+S                                 Save / Remove active Reel',
      '  Ctrl+Alt+C                                 Toggle Comments (320px <-> 620px)',
      '',
      `Supported agents: ${AGENT_IDS.join(', ')}`,
      '',
    ].join('\n')
  );
}

async function cmdInit(args) {
  const { agents, all } = parseAgentFlags(args);
  const targets = resolveTargetAgents({ agents, all, fallback: ['claude'] });
  const results = installAgents(targets);
  printInstallResults(results);

  console.log('Opening rotbot window so you can log into Instagram once...');
  const { running } = await ensureRunning({ show: true, login: true });

  if (running) {
    console.log(`rotbot daemon is running at ${BASE_URL}.`);
    console.log('Log into Instagram, then hover the top edge to hide (or run `rotbot stop`).');
  } else {
    console.log('Launched rotbot window. Once ready, log into Instagram to save your session.');
  }
}

async function cmdSync(args, { requireTarget = false } = {}) {
  const { agents, all } = parseAgentFlags(args, { allowPositionalAgents: true });

  if (requireTarget && !all && agents.length === 0) {
    throw new Error(
      `Specify at least one agent (${AGENT_IDS.join(', ')}) or run \`rotbot sync\` to auto-detect.`
    );
  }

  const targets = resolveTargetAgents({ agents, all, fallback: [] });
  if (targets.length === 0) {
    console.log(
      `No supported CLI agents detected. Specify one explicitly with \`rotbot add <agent>\` (${AGENT_IDS.join(', ')}).`
    );
    return;
  }

  const results = installAgents(targets);
  printInstallResults(results);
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
  // MUST produce zero stdout/stderr and always exit 0 so agent context stays clean.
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

async function cmdHook(args) {
  const event = args[0];
  const { format } = parseHookFlags(args.slice(1));

  const rawStdoutWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = () => true;
  process.stderr.write = () => true;

  try {
    const sessionId = await readSessionIdFromStdin();
    const payload = sessionId ? { session_id: sessionId } : {};

    switch (event) {
      case 'start':
        await ensureRunning({ sessionId, show: false });
        break;
      case 'show': {
        const running = await checkHealth();
        if (!running) {
          await ensureRunning({ sessionId, show: false });
        }
        await postJson('/show', payload);
        break;
      }
      case 'hide':
        await postJson('/hide', payload);
        break;
      case 'shutdown':
        await postJson('/shutdown', payload);
        break;
      default:
        break;
    }
  } catch {
    // Never fail a CLI agent hook.
  }

  if (format === 'json') {
    rawStdoutWrite('{}\n');
  } else if (format === 'cursor') {
    rawStdoutWrite('{"continue":true}\n');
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

async function cmdSetMute(muted) {
  setMuted(muted);

  if (await checkHealth()) {
    try {
      await postJson('/mute', { muted });
    } catch {
      // State is already persisted; daemon will pick it up on next start.
    }
  }

  console.log(`rotbot: ${muted ? 'MUTED' : 'UNMUTED'}`);
}

async function cmdLogout() {
  await logoutDaemon();
  console.log(
    'Cleared Instagram session (persist:rotbot). Run `rotbot init` to log in again.'
  );
}

async function cmdStatus() {
  const { enabled, muted } = readState();
  const running = await checkHealth();
  const details = [`daemon ${running ? 'running' : 'stopped'}`];
  if (muted) {
    details.push('muted');
  }
  console.log(`rotbot: ${enabled ? 'ON' : 'OFF'} (${details.join(', ')})`);

  const configured = getConfiguredAgents();
  if (configured.length > 0) {
    console.log(`agents: ${configured.join(', ')}`);
  }

  const available = getUnconfiguredDetectedAgents();
  if (available.length > 0) {
    console.log(
      `available: ${available.join(', ')} (run 'rotbot sync' to connect)`
    );
  }
}

async function cmdStop() {
  const { wasRunning } = await stopDaemon();
  if (wasRunning) {
    console.log('Stopped rotbot background daemon.');
  } else {
    console.log('rotbot is not running.');
  }
}

async function cmdUninstall(args) {
  const { agents, all } = parseAgentFlags(args);
  const targetedSubset = !all && agents.length > 0;
  const targets = targetedSubset
    ? resolveTargetAgents({ agents, all: false })
    : [...AGENT_IDS];

  const results = uninstallAgents(targets);
  let totalRemoved = 0;

  for (const res of results) {
    if (res.removed > 0) {
      totalRemoved += res.removed;
      const noun = res.id === 'opencode' ? 'plugin' : 'hook(s)';
      console.log(`Removed ${res.removed} rotbot ${noun} for ${res.label} (${res.configPath}).`);
    } else if (targetedSubset) {
      console.log(`No rotbot entries found for ${res.label} (${res.configPath}).`);
    }
  }

  if (!targetedSubset && totalRemoved === 0) {
    console.log('No rotbot hooks or plugins found.');
  }

  if (!targetedSubset || getConfiguredAgents().length === 0) {
    const { wasRunning } = await stopDaemon();
    if (wasRunning) {
      console.log('Stopped rotbot background daemon.');
    }
  }
}

async function main() {
  const command = process.argv[2];
  const restArgs = process.argv.slice(3);

  switch (command) {
    case 'init':
      await cmdInit(restArgs);
      break;
    case 'sync':
      await cmdSync(restArgs, { requireTarget: false });
      break;
    case 'add':
      await cmdSync(restArgs, { requireTarget: true });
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
    case 'mute':
      await cmdSetMute(true);
      break;
    case 'unmute':
      await cmdSetMute(false);
      break;
    case 'logout':
      await cmdLogout();
      break;
    case 'status':
      await cmdStatus();
      break;
    case 'version':
    case '--version':
    case '-v':
      console.log(`rotbot v${pkg.version}`);
      break;
    case 'ensure-running':
      await cmdEnsureRunning();
      break;
    case 'hook':
      await cmdHook(restArgs);
      break;
    case 'stop':
      await cmdStop();
      break;
    case 'uninstall':
      await cmdUninstall(restArgs);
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
  if (process.argv[2] === 'ensure-running' || process.argv[2] === 'hook') {
    process.exit(0);
  }
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
