'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const claude = require('../lib/agents/claude');
const gemini = require('../lib/agents/gemini');
const antigravity = require('../lib/agents/antigravity');
const codex = require('../lib/agents/codex');
const cursor = require('../lib/agents/cursor');
const opencode = require('../lib/agents/opencode');
const {
  AGENT_IDS,
  getAgent,
  resolveTargetAgents,
} = require('../lib/agents');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-agents-test-'));
}

test('gemini adapter installs, preserves user hooks, is idempotent, and uninstalls cleanly', () => {
  const dir = makeTempDir();
  const settingsPath = path.join(dir, '.gemini', 'settings.json');
  try {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(
        {
          theme: 'dark',
          hooks: {
            BeforeAgent: [
              {
                matcher: '*',
                hooks: [{ name: 'user-hook', type: 'command', command: 'echo hi' }],
              },
            ],
          },
        },
        null,
        2
      )
    );

    const first = gemini.install(settingsPath);
    assert.equal(first.added, 5);
    assert.equal(gemini.isInstalled(settingsPath), true);

    const second = gemini.install(settingsPath);
    assert.equal(second.added, 0);

    const installed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(installed.theme, 'dark');
    assert.equal(installed.hooks.BeforeAgent.length, 2);
    assert.equal(
      installed.hooks.SessionStart[0].hooks[0].command,
      'rotbot hook start --format json'
    );

    const removed = gemini.uninstall(settingsPath);
    assert.equal(removed.removed, 5);
    assert.equal(gemini.isInstalled(settingsPath), false);

    const after = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(after.theme, 'dark');
    assert.deepEqual(Object.keys(after.hooks), ['BeforeAgent']);
    assert.equal(after.hooks.BeforeAgent[0].hooks[0].command, 'echo hi');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('codex adapter installs, preserves user hooks, is idempotent, and uninstalls cleanly', () => {
  const dir = makeTempDir();
  const hooksPath = path.join(dir, '.codex', 'hooks.json');
  try {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
    fs.writeFileSync(
      hooksPath,
      JSON.stringify(
        {
          hooks: {
            Stop: [
              {
                hooks: [{ type: 'command', command: 'echo custom-stop' }],
              },
            ],
          },
        },
        null,
        2
      )
    );

    const first = codex.install(hooksPath);
    assert.equal(first.added, 3);
    assert.equal(codex.isInstalled(hooksPath), true);

    const second = codex.install(hooksPath);
    assert.equal(second.added, 0);

    const installed = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.deepEqual(Object.keys(installed.hooks).sort(), [
      'SessionStart',
      'Stop',
      'UserPromptSubmit',
    ]);
    assert.equal(installed.hooks.Stop.length, 2);

    const removed = codex.uninstall(hooksPath);
    assert.equal(removed.removed, 3);
    assert.equal(codex.isInstalled(hooksPath), false);

    const after = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.deepEqual(Object.keys(after.hooks), ['Stop']);
    assert.equal(after.hooks.Stop[0].hooks[0].command, 'echo custom-stop');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cursor adapter installs with version 1, preserves user hooks, and uninstalls cleanly', () => {
  const dir = makeTempDir();
  const hooksPath = path.join(dir, '.cursor', 'hooks.json');
  try {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
    fs.writeFileSync(
      hooksPath,
      JSON.stringify(
        {
          version: 1,
          hooks: {
            beforeSubmitPrompt: [{ command: 'echo audit-prompt' }],
          },
        },
        null,
        2
      )
    );

    const first = cursor.install(hooksPath);
    assert.equal(first.added, 4);
    assert.equal(cursor.isInstalled(hooksPath), true);

    const second = cursor.install(hooksPath);
    assert.equal(second.added, 0);

    const installed = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.equal(installed.version, 1);
    assert.equal(installed.hooks.beforeSubmitPrompt.length, 2);
    assert.equal(
      installed.hooks.beforeSubmitPrompt[1].command,
      'rotbot hook show --format cursor'
    );

    const removed = cursor.uninstall(hooksPath);
    assert.equal(removed.removed, 4);
    assert.equal(cursor.isInstalled(hooksPath), false);

    const after = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.equal(after.version, 1);
    assert.deepEqual(Object.keys(after.hooks), ['beforeSubmitPrompt']);
    assert.equal(after.hooks.beforeSubmitPrompt[0].command, 'echo audit-prompt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('opencode adapter writes managed plugin, refuses unmanaged files, and uninstalls cleanly', () => {
  const dir = makeTempDir();
  const pluginPath = path.join(dir, '.config', 'opencode', 'plugins', 'rotbot.js');
  try {
    const first = opencode.install(pluginPath);
    assert.equal(first.added, 1);
    assert.equal(opencode.isInstalled(pluginPath), true);

    const second = opencode.install(pluginPath);
    assert.equal(second.added, 0);

    const removed = opencode.uninstall(pluginPath);
    assert.equal(removed.removed, 1);
    assert.equal(fs.existsSync(pluginPath), false);

    // Unmanaged file must not be overwritten or deleted
    fs.mkdirSync(path.dirname(pluginPath), { recursive: true });
    fs.writeFileSync(pluginPath, '// custom user plugin\n');
    assert.equal(opencode.isInstalled(pluginPath), false);
    assert.throws(() => opencode.install(pluginPath), /Refusing to overwrite/);

    const skippedRemove = opencode.uninstall(pluginPath);
    assert.equal(skippedRemove.removed, 0);
    assert.equal(fs.existsSync(pluginPath), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('claude adapter detects installed hooks accurately', () => {
  const dir = makeTempDir();
  const settingsPath = path.join(dir, '.claude', 'settings.json');
  try {
    assert.equal(claude.isInstalled(settingsPath), false);
    claude.install(settingsPath);
    assert.equal(claude.isInstalled(settingsPath), true);
    claude.uninstall(settingsPath);
    assert.equal(claude.isInstalled(settingsPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('antigravity adapter installs, preserves sibling named hooks, and uninstalls cleanly', () => {
  const dir = makeTempDir();
  const hooksPath = path.join(dir, '.gemini', 'config', 'hooks.json');
  try {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
    fs.writeFileSync(
      hooksPath,
      JSON.stringify(
        {
          'lint-checker': {
            Stop: [{ type: 'command', command: 'echo lint' }],
          },
        },
        null,
        2
      )
    );

    const first = antigravity.install(hooksPath);
    assert.equal(first.added, 3);
    assert.equal(antigravity.isInstalled(hooksPath), true);

    const second = antigravity.install(hooksPath);
    assert.equal(second.added, 0);

    const installed = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.deepEqual(Object.keys(installed).sort(), ['lint-checker', 'rotbot']);
    assert.equal(
      installed.rotbot.PreInvocation[0].command,
      'rotbot hook show --format json'
    );

    const removed = antigravity.uninstall(hooksPath);
    assert.equal(removed.removed, 3);
    assert.equal(antigravity.isInstalled(hooksPath), false);

    const after = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.deepEqual(Object.keys(after), ['lint-checker']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registry resolves explicit agents, agy alias, --all, and rejects unknown agent IDs', () => {
  assert.deepEqual(resolveTargetAgents({ all: true }), AGENT_IDS);
  assert.deepEqual(
    resolveTargetAgents({ agents: ['gemini', 'agy', 'antigravity', 'codex'] }),
    ['gemini', 'antigravity', 'codex']
  );
  assert.equal(getAgent('agy').id, 'antigravity');
  assert.throws(() => getAgent('nonexistent'), /Unknown agent/);
});
