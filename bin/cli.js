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
const { checkHealth, getHealth, getLiveStats, postJson } = require('../lib/client');
const { readState, setEnabled, setMuted } = require('../lib/state');
const {
  readStats,
  resetStats,
  normalizePeriod,
  summarizeStats,
  formatDuration,
} = require('../lib/stats');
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
        // Fallback regex extraction when large prompts truncate JSON mid-stream.
        const match = raw.match(
          /"(?:session_id|conversation_id|conversationId|sessionId)"\s*:\s*"([^"]+)"/
        );
        if (match && match[1] && match[1].trim()) {
          resolve(match[1].trim());
          return;
        }
      }
      resolve(null);
    };

    const onData = (chunk) => {
      raw += chunk;
      if (raw.length > 524288) {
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
      '  rotbot stats [today|7d|30d|all]            Show lifetime & period watch stats (--json, --reset)',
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
        let delivered = false;
        if (await checkHealth()) {
          try {
            const res = await postJson('/show', payload);
            delivered = Boolean(res && res.statusCode >= 200 && res.statusCode < 300);
          } catch {
            delivered = false;
          }
        }
        if (!delivered) {
          const { running } = await ensureRunning({ sessionId, show: false });
          if (running) {
            await postJson('/show', payload);
          }
        }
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
  const diskState = readState();
  const health = await getHealth();
  const running = Boolean(health && health.ok !== false);
  const enabled =
    running && typeof health.enabled === 'boolean'
      ? health.enabled
      : diskState.enabled;
  const muted =
    running && typeof health.muted === 'boolean' ? health.muted : diskState.muted;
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

function parseStatsFlags(args) {
  let period = 'all';
  let explicitPeriod = false;
  let json = false;
  let reset = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--reset') {
      reset = true;
      continue;
    }
    if (arg === '--today') {
      period = 'today';
      explicitPeriod = true;
      continue;
    }
    if (arg === '--week' || arg === '--7d') {
      period = '7d';
      explicitPeriod = true;
      continue;
    }
    if (arg === '--month' || arg === '--30d') {
      period = '30d';
      explicitPeriod = true;
      continue;
    }
    if (arg === '--all' || arg === '--lifetime') {
      period = 'all';
      explicitPeriod = true;
      continue;
    }
    if (arg === '--period' || arg === '-p') {
      const value = args[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error(
          `Missing value after ${arg}. Supported periods: today, 7d (week), 30d (month), all (lifetime).`
        );
      }
      i += 1;
      period = normalizePeriod(value);
      explicitPeriod = true;
      continue;
    }
    if (arg.startsWith('--period=')) {
      period = normalizePeriod(arg.slice('--period='.length));
      explicitPeriod = true;
      continue;
    }
    if (!arg.startsWith('-')) {
      period = normalizePeriod(arg);
      explicitPeriod = true;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { period, explicitPeriod, json, reset };
}

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatRatioPercent(ratio) {
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatLongestCook(cook) {
  if (!cook) {
    return 'none yet';
  }
  const datePart = cook.day ? ` (${cook.day})` : '';
  return `${formatDuration(cook.durationMs)} · ${pluralize(cook.reels, 'reel')}${datePart}`;
}

async function cmdStats(args) {
  const { period, explicitPeriod, json, reset } = parseStatsFlags(args);

  if (reset) {
    resetStats();
    if (json) {
      console.log(JSON.stringify({ ok: true, reset: true }, null, 2));
    } else {
      console.log('Cleared rotbot stats.');
    }
    return;
  }

  const now = new Date();
  const data = readStats();
  const liveTurn = await getLiveStats();
  const summary = summarizeStats(data, { period, now, liveTurn });

  const periods = {
    today: summarizeStats(data, { period: 'today', now, liveTurn }),
    '7d': summarizeStats(data, { period: '7d', now, liveTurn }),
    '30d': summarizeStats(data, { period: '30d', now, liveTurn }),
    all: summarizeStats(data, { period: 'all', now, liveTurn }),
  };

  if (json) {
    console.log(JSON.stringify({ ...summary, periods }, null, 2));
    return;
  }

  const lines = [
    `rotbot stats (${summary.label})`,
    `  Reels watched:   ${summary.reelsWatched}`,
    `  Total rot time:  ${formatDuration(summary.rotTimeMs)}`,
    `  Sessions:        ${summary.sessions} (${summary.reelsPerSession.toFixed(1)} reels/session · ${pluralize(summary.turns, 'turn')} · avg cook ${formatDuration(summary.avgCookMs)})`,
    `  Longest cook:    ${formatLongestCook(summary.longestCook)}`,
    `  Daily streak:    ${pluralize(summary.currentStreak, 'day')} (best: ${pluralize(summary.longestStreak, 'day')})`,
    `  Likes / Saves:   ${pluralize(summary.likes, 'like')} (${formatRatioPercent(summary.likeRatio)} ratio) · ${pluralize(summary.saves, 'save')}`,
  ];

  if (!explicitPeriod) {
    const rows = [
      ['Today', periods.today],
      ['Last 7d', periods['7d']],
      ['Last 30d', periods['30d']],
      ['Lifetime', periods.all],
    ];
    lines.push('');
    lines.push('Periods:');
    for (const [label, s] of rows) {
      lines.push(
        `  ${label.padEnd(9)} ${pluralize(s.reelsWatched, 'reel').padEnd(10)} · ${formatDuration(s.rotTimeMs).padEnd(10)} · ${pluralize(s.sessions, 'session').padEnd(11)} · ${pluralize(s.likes, 'like')} · ${pluralize(s.saves, 'save')}`
      );
    }
  }

  console.log(lines.join('\n'));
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
    case 'stats':
      await cmdStats(restArgs);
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
