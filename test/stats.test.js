'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createControlServer } = require('../app/server');
const {
  toLocalDayKey,
  addDays,
  readStats,
  resetStats,
  recordReelView,
  recordInteraction,
  recordTurn,
  computeStreaks,
  normalizePeriod,
  summarizeStats,
  formatDuration,
} = require('../lib/stats');

const CLI_PATH = path.resolve(__dirname, '..', 'bin', 'cli.js');

function runNodeScript(code) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

function runCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('stats store records reels, likes/saves with clamping, turns, unique sessions, and longestCook', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-stats-unit-'));
  const statsPath = path.join(dir, 'stats.json');

  try {
    const day1 = '2026-11-27';
    const day2 = '2026-11-28';
    const day3 = '2026-11-29';

    // Day 1: sess-a watches 4 reels, 1 turn (90s), 2 likes, 1 save
    for (let i = 0; i < 4; i += 1) {
      recordReelView({ dayKey: day1, sessionId: 'sess-a' }, statsPath);
    }
    recordInteraction({ kind: 'like', delta: 1, dayKey: day1 }, statsPath);
    recordInteraction({ kind: 'like', delta: 1, dayKey: day1 }, statsPath);
    recordInteraction({ kind: 'save', delta: 1, dayKey: day1 }, statsPath);
    recordTurn(
      {
        dayKey: day1,
        startedAt: Date.parse('2026-11-27T12:00:00Z'),
        endedAt: Date.parse('2026-11-27T12:01:30Z'),
        durationMs: 90000,
        activeMs: 80000,
        reels: 4,
        sessionId: 'sess-a',
      },
      statsPath
    );

    // Day 2: same sess-a continues across midnight (must not double-count unique lifetime sessions!),
    // plus sess-b has a longer cook (5m 10s, 12 reels)
    for (let i = 0; i < 6; i += 1) {
      recordReelView({ dayKey: day2, sessionId: 'sess-a' }, statsPath);
    }
    recordTurn(
      {
        dayKey: day2,
        durationMs: 60000,
        activeMs: 60000,
        reels: 6,
        sessionId: 'sess-a',
      },
      statsPath
    );
    for (let i = 0; i < 12; i += 1) {
      recordReelView({ dayKey: day2, sessionId: 'sess-b' }, statsPath);
    }
    recordInteraction({ kind: 'like', delta: 1, dayKey: day2 }, statsPath);
    recordInteraction({ kind: 'like', delta: -1, dayKey: day2 }, statsPath);
    recordInteraction({ kind: 'like', delta: -1, dayKey: day2 }, statsPath); // clamped at 0 on day2
    recordTurn(
      {
        dayKey: day2,
        durationMs: 310000,
        activeMs: 280000,
        reels: 12,
        sessionId: 'sess-b',
      },
      statsPath
    );

    // Day 3: sess-c watches 2 reels, 1 like, 2 saves
    recordReelView({ dayKey: day3, sessionId: 'sess-c' }, statsPath);
    recordReelView({ dayKey: day3, sessionId: 'sess-c' }, statsPath);
    recordInteraction({ kind: 'like', delta: 1, dayKey: day3 }, statsPath);
    recordInteraction({ kind: 'save', delta: 1, dayKey: day3 }, statsPath);
    recordInteraction({ kind: 'save', delta: 1, dayKey: day3 }, statsPath);
    recordTurn(
      {
        dayKey: day3,
        durationMs: 45000,
        activeMs: 45000,
        reels: 2,
        sessionId: 'sess-c',
      },
      statsPath
    );

    const data = readStats(statsPath);
    const now = new Date(2026, 10, 29, 15, 0, 0); // 2026-11-29 local
    const life = summarizeStats(data, { period: 'all', now });

    assert.equal(life.reelsWatched, 24);
    assert.equal(life.sessions, 3); // sess-a, sess-b, sess-c (deduped!)
    assert.equal(life.turns, 4);
    assert.equal(life.reelsPerSession, 8);
    assert.equal(life.rotTimeMs, 465000);
    assert.equal(life.longestCook.durationMs, 310000);
    assert.equal(life.longestCook.reels, 12);
    assert.equal(life.longestCook.day, day2);
    assert.equal(life.likes, 3); // 2 + 0 + 1
    assert.equal(life.saves, 3); // 1 + 0 + 2
    assert.equal(life.likeRatio, 3 / 24);
    assert.equal(life.currentStreak, 3);
    assert.equal(life.longestStreak, 3);

    const today = summarizeStats(data, { period: 'today', now });
    assert.equal(today.reelsWatched, 2);
    assert.equal(today.sessions, 1);
    assert.equal(today.turns, 1);
    assert.equal(today.longestCook.durationMs, 45000);
    assert.equal(today.likes, 1);
    assert.equal(today.saves, 2);

    // Merging an in-progress liveTurn updates today & lifetime without mutating disk data
    const withLive = summarizeStats(data, {
      period: 'today',
      now,
      liveTurn: {
        startedAt: now.getTime() - 120000,
        durationMs: 120000,
        activeMs: 100000,
        reels: 5,
        sessionId: 'sess-live',
      },
    });
    assert.equal(withLive.turns, 2);
    assert.equal(withLive.sessions, 2);
    assert.equal(withLive.rotTimeMs, 145000);
    assert.equal(withLive.longestCook.durationMs, 120000);
    assert.equal(withLive.longestCook.reels, 5);

    resetStats(statsPath);
    const cleared = summarizeStats(readStats(statsPath), { period: 'all', now });
    assert.equal(cleared.reelsWatched, 0);
    assert.equal(cleared.longestCook, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('computeStreaks handles month boundaries, yesterday-preserved streak, and broken streaks', () => {
  // Active Oct 30, Oct 31, Nov 1, Nov 2 -> 4-day streak across month boundary
  const days = {
    '2026-10-30': { reelsWatched: 3, rotTimeMs: 10000, turns: 1 },
    '2026-10-31': { reelsWatched: 5, rotTimeMs: 20000, turns: 1 },
    '2026-11-01': { reelsWatched: 2, rotTimeMs: 8000, turns: 1 },
    '2026-11-02': { reelsWatched: 4, rotTimeMs: 12000, turns: 1 },
    '2026-11-10': { reelsWatched: 1, rotTimeMs: 5000, turns: 1 },
    '2026-11-11': { reelsWatched: 2, rotTimeMs: 7000, turns: 1 },
  };

  // On Nov 12 (yesterday was Nov 11, active!) -> currentStreak = 2, longestStreak = 4
  const onNov12 = computeStreaks(days, new Date(2026, 10, 12, 9, 0, 0));
  assert.deepEqual(onNov12, { currentStreak: 2, longestStreak: 4, activeDays: 6 });

  // On Nov 13 (missed Nov 12) -> currentStreak = 0, longestStreak still 4
  const onNov13 = computeStreaks(days, new Date(2026, 10, 13, 9, 0, 0));
  assert.deepEqual(onNov13, { currentStreak: 0, longestStreak: 4, activeDays: 6 });

  // Live activity on Nov 13 starts a fresh 1-day streak
  const onNov13Live = computeStreaks(days, new Date(2026, 10, 13, 9, 0, 0), true);
  assert.deepEqual(onNov13Live, { currentStreak: 1, longestStreak: 4, activeDays: 7 });
});

test('normalizePeriod and formatDuration handle aliases, validation, and human formatting', () => {
  assert.equal(normalizePeriod(undefined), 'all');
  assert.equal(normalizePeriod('lifetime'), 'all');
  assert.equal(normalizePeriod('week'), '7d');
  assert.equal(normalizePeriod('month'), '30d');
  assert.equal(normalizePeriod('today'), 'today');
  assert.throws(() => normalizePeriod('year'), /Unknown stats period/);

  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(45000), '45s');
  assert.equal(formatDuration(125000), '2m 5s');
  assert.equal(formatDuration(8078000), '2h 14m 38s');
});

test('concurrent cross-process stats updates do not lose events or leak temp/lock files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-stats-lock-'));
  const statsPath = path.join(dir, 'stats.json');
  const statsModule = path.resolve(__dirname, '..', 'lib', 'stats.js');

  try {
    const workers = [
      runNodeScript(
        `const s = require(${JSON.stringify(statsModule)});
         for (let i = 0; i < 8; i++) s.recordReelView({ dayKey: '2026-11-29', sessionId: 'w1' }, ${JSON.stringify(statsPath)});`
      ),
      runNodeScript(
        `const s = require(${JSON.stringify(statsModule)});
         for (let i = 0; i < 8; i++) s.recordReelView({ dayKey: '2026-11-29', sessionId: 'w2' }, ${JSON.stringify(statsPath)});`
      ),
      runNodeScript(
        `const s = require(${JSON.stringify(statsModule)});
         for (let i = 0; i < 5; i++) s.recordInteraction({ kind: 'like', delta: 1, dayKey: '2026-11-29' }, ${JSON.stringify(statsPath)});`
      ),
      runNodeScript(
        `const s = require(${JSON.stringify(statsModule)});
         for (let i = 0; i < 4; i++) s.recordTurn({ dayKey: '2026-11-29', durationMs: 10000, activeMs: 10000, reels: 2, sessionId: 'w1' }, ${JSON.stringify(statsPath)});`
      ),
    ];

    const results = await Promise.all(workers);
    for (const r of results) {
      assert.equal(r.code, 0, r.stderr);
    }

    const data = readStats(statsPath);
    assert.equal(data.lifetime.reelsWatched, 16);
    assert.equal(data.lifetime.likes, 5);
    assert.equal(data.lifetime.turns, 4);
    assert.equal(data.lifetime.rotTimeMs, 40000);
    assert.equal(data.lifetime.sessions, 2);

    assert.deepEqual(fs.readdirSync(dir), ['stats.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rotbot stats CLI renders lifetime, period filters, --json, live daemon merge, and --reset', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotbot-stats-cli-'));
  const statsPath = path.join(dir, '.rotbot', 'stats.json');
  const todayKey = toLocalDayKey(new Date());
  const oldKey = addDays(todayKey, -15);

  recordReelView({ dayKey: oldKey, sessionId: 'old-sess' }, statsPath);
  recordReelView({ dayKey: oldKey, sessionId: 'old-sess' }, statsPath);
  recordTurn(
    { dayKey: oldKey, durationMs: 180000, activeMs: 180000, reels: 2, sessionId: 'old-sess' },
    statsPath
  );

  recordReelView({ dayKey: todayKey, sessionId: 'today-sess' }, statsPath);
  recordInteraction({ kind: 'like', delta: 1, dayKey: todayKey }, statsPath);
  recordInteraction({ kind: 'save', delta: 1, dayKey: todayKey }, statsPath);

  const control = createControlServer({
    host: '127.0.0.1',
    port: 0,
    getLiveStats: () => ({
      startedAt: Date.now() - 65000,
      durationMs: 65000,
      activeMs: 60000,
      reels: 3,
      sessionId: 'today-sess',
    }),
  });
  const address = await control.start();

  const env = {
    ROTBOT_STATS_PATH: statsPath,
    ROTBOT_PORT: String(address.port),
  };

  try {
    const defaultRes = await runCli(['stats'], env);
    assert.equal(defaultRes.code, 0, defaultRes.stderr);
    assert.match(defaultRes.stdout, /rotbot stats \(lifetime\)/);
    assert.match(defaultRes.stdout, /Reels watched:\s+3/);
    assert.match(defaultRes.stdout, /Total rot time:\s+4m 0s/);
    assert.match(defaultRes.stdout, /Longest cook:\s+3m 0s · 2 reels/);
    assert.match(defaultRes.stdout, /Periods:/);
    assert.match(defaultRes.stdout, /Today\s+1 reel/);

    const todayRes = await runCli(['stats', 'today'], env);
    assert.equal(todayRes.code, 0);
    assert.match(todayRes.stdout, /rotbot stats \(today\)/);
    assert.match(todayRes.stdout, /Longest cook:\s+1m 5s · 3 reels/);
    assert.doesNotMatch(todayRes.stdout, /Periods:/);

    const jsonRes = await runCli(['stats', '7d', '--json'], env);
    assert.equal(jsonRes.code, 0);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.period, '7d');
    assert.equal(parsed.reelsWatched, 1);
    assert.equal(parsed.rotTimeMs, 60000);
    assert.equal(parsed.likes, 1);
    assert.equal(parsed.saves, 1);
    assert.equal(parsed.periods.all.reelsWatched, 3);

    const badRes = await runCli(['stats', 'decade'], env);
    assert.equal(badRes.code, 1);
    assert.match(badRes.stderr, /Unknown stats period/);

    const resetRes = await runCli(['stats', '--reset'], env);
    assert.equal(resetRes.code, 0);
    assert.match(resetRes.stdout, /Cleared rotbot stats/);
    assert.equal(readStats(statsPath).lifetime.reelsWatched, 0);
  } finally {
    await control.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
