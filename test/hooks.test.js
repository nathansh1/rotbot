'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  installHooks,
  uninstallHooks,
  mergeHooks,
  removeHooks,
} = require('../lib/hooks');

function makeTempSettingsPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-test-'));
  return {
    dir,
    settingsPath: path.join(dir, '.claude', 'settings.json'),
  };
}

test('installHooks creates missing ~/.claude/settings.json with all 6 hooks', () => {
  const { dir, settingsPath } = makeTempSettingsPath();
  try {
    const result = installHooks(settingsPath);
    assert.equal(result.added, 6);
    assert.equal(fs.existsSync(settingsPath), true);

    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.deepEqual(Object.keys(parsed.hooks).sort(), [
      'PermissionRequest',
      'SessionEnd',
      'SessionStart',
      'Stop',
      'StopFailure',
      'UserPromptSubmit',
    ]);
    assert.equal(
      parsed.hooks.SessionStart[0].hooks[0].command,
      'rotbot ensure-running'
    );
    assert.equal(
      parsed.hooks.UserPromptSubmit[0].hooks[0].url,
      'http://127.0.0.1:42069/show'
    );
    assert.equal(
      parsed.hooks.PermissionRequest[0].hooks[0].url,
      'http://127.0.0.1:42069/hide'
    );
    assert.equal(
      parsed.hooks.Stop[0].hooks[0].url,
      'http://127.0.0.1:42069/hide'
    );
    assert.equal(
      parsed.hooks.StopFailure[0].hooks[0].url,
      'http://127.0.0.1:42069/hide'
    );
    assert.equal(
      parsed.hooks.SessionEnd[0].hooks[0].url,
      'http://127.0.0.1:42069/shutdown'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installHooks preserves existing settings and user hooks and is idempotent', () => {
  const { dir, settingsPath } = makeTempSettingsPath();
  try {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    const initial = {
      model: 'claude-sonnet-4-6',
      permissions: { allow: ['Read'] },
      hooks: {
        SessionStart: [
          {
            hooks: [{ type: 'command', command: 'echo custom-start' }],
          },
        ],
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [{ type: 'command', command: 'echo audit' }],
          },
        ],
      },
    };
    fs.writeFileSync(settingsPath, JSON.stringify(initial, null, 2));

    const first = installHooks(settingsPath);
    assert.equal(first.added, 6);

    const second = installHooks(settingsPath);
    assert.equal(second.added, 0);

    const merged = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(merged.model, 'claude-sonnet-4-6');
    assert.deepEqual(merged.permissions, { allow: ['Read'] });
    assert.equal(merged.hooks.SessionStart.length, 2);
    assert.equal(
      merged.hooks.SessionStart[0].hooks[0].command,
      'echo custom-start'
    );
    assert.equal(merged.hooks.PreToolUse.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uninstallHooks surgically removes only rotbot hooks and preserves user hooks', () => {
  const { dir, settingsPath } = makeTempSettingsPath();
  try {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    const initial = {
      theme: 'dark',
      hooks: {
        SessionStart: [
          {
            hooks: [
              { type: 'command', command: 'echo user-hook' },
              { type: 'command', command: 'rotbot ensure-running' },
            ],
          },
        ],
        Stop: [
          {
            hooks: [{ type: 'command', command: 'echo user-stop' }],
          },
        ],
      },
    };
    fs.writeFileSync(settingsPath, JSON.stringify(initial, null, 2));

    installHooks(settingsPath);
    const result = uninstallHooks(settingsPath);
    assert.equal(result.removed, 6);

    const after = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(after.theme, 'dark');
    assert.deepEqual(Object.keys(after.hooks).sort(), ['SessionStart', 'Stop']);
    assert.equal(after.hooks.SessionStart.length, 1);
    assert.equal(after.hooks.SessionStart[0].hooks.length, 1);
    assert.equal(
      after.hooks.SessionStart[0].hooks[0].command,
      'echo user-hook'
    );
    assert.equal(after.hooks.Stop.length, 1);
    assert.equal(after.hooks.Stop[0].hooks[0].command, 'echo user-stop');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installHooks refuses to clobber malformed settings.json', () => {
  const { dir, settingsPath } = makeTempSettingsPath();
  try {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, '{ broken json');

    assert.throws(() => installHooks(settingsPath), /Failed to parse/);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), '{ broken json');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removeHooks removes empty hooks object when no user hooks remain', () => {
  const { settings: merged } = mergeHooks({ foo: 'bar' });
  const { settings: cleaned, removed } = removeHooks(merged);
  assert.equal(removed, 6);
  assert.deepEqual(cleaned, { foo: 'bar' });
});
