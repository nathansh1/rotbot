'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getRotbotStatsPath } = require('./constants');

const STATS_VERSION = 1;
const LOCK_RETRY_MS = 5;
const LOCK_TIMEOUT_MS = 1000;
const STALE_LOCK_AGE_MS = 5000;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

function withStatsLock(statsPath, fn) {
  const dir = path.dirname(statsPath);
  fs.mkdirSync(dir, { recursive: true });
  const lockPath = `${statsPath}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let lockFd = null;

  while (lockFd === null) {
    try {
      lockFd = fs.openSync(lockPath, 'wx');
      fs.writeSync(lockFd, `${process.pid}\n`);
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        throw err;
      }
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > STALE_LOCK_AGE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // Ignore race.
        }
        continue;
      }
      sleepSync(LOCK_RETRY_MS);
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.closeSync(lockFd);
    } catch {
      // Ignore close error.
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // Ignore already-unlinked lock.
    }
  }
}

function toLocalDayKey(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDays(dayKey, delta) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const next = new Date(y, m - 1, d + delta);
  return toLocalDayKey(next);
}

function createEmptyDay() {
  return {
    reelsWatched: 0,
    rotTimeMs: 0,
    turns: 0,
    sessionIds: [],
    anonymousSessions: 0,
    likes: 0,
    saves: 0,
    longestCook: null,
  };
}

function createEmptyStats() {
  return {
    version: STATS_VERSION,
    firstEventAt: null,
    updatedAt: null,
    lifetime: {
      reelsWatched: 0,
      rotTimeMs: 0,
      turns: 0,
      sessions: 0,
      likes: 0,
      saves: 0,
      longestCook: null,
    },
    days: {},
  };
}

function normalizeCook(cook) {
  if (!cook || typeof cook !== 'object') {
    return null;
  }
  const durationMs = Math.max(0, Math.round(Number(cook.durationMs) || 0));
  if (durationMs <= 0) {
    return null;
  }
  return {
    durationMs,
    reels: Math.max(0, Math.round(Number(cook.reels) || 0)),
    startedAt: typeof cook.startedAt === 'string' ? cook.startedAt : null,
    endedAt: typeof cook.endedAt === 'string' ? cook.endedAt : null,
    sessionId: typeof cook.sessionId === 'string' ? cook.sessionId : null,
    day: typeof cook.day === 'string' ? cook.day : null,
  };
}

function pickLongerCook(current, candidate) {
  const a = normalizeCook(current);
  const b = normalizeCook(candidate);
  if (!a) return b;
  if (!b) return a;
  if (b.durationMs > a.durationMs) return b;
  if (b.durationMs === a.durationMs && b.reels > a.reels) return b;
  return a;
}

function normalizeDay(raw) {
  if (!raw || typeof raw !== 'object') {
    return createEmptyDay();
  }
  const sessionIds = Array.isArray(raw.sessionIds)
    ? Array.from(
        new Set(
          raw.sessionIds.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim())
        )
      )
    : [];
  return {
    reelsWatched: Math.max(0, Math.round(Number(raw.reelsWatched) || 0)),
    rotTimeMs: Math.max(0, Math.round(Number(raw.rotTimeMs) || 0)),
    turns: Math.max(0, Math.round(Number(raw.turns) || 0)),
    sessionIds,
    anonymousSessions: Math.max(0, Math.round(Number(raw.anonymousSessions) || 0)),
    likes: Math.max(0, Math.round(Number(raw.likes) || 0)),
    saves: Math.max(0, Math.round(Number(raw.saves) || 0)),
    longestCook: normalizeCook(raw.longestCook),
  };
}

function normalizeStats(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return createEmptyStats();
  }
  const days = {};
  if (parsed.days && typeof parsed.days === 'object' && !Array.isArray(parsed.days)) {
    for (const [key, value] of Object.entries(parsed.days)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
        days[key] = normalizeDay(value);
      }
    }
  }

  const rawLife = parsed.lifetime && typeof parsed.lifetime === 'object' ? parsed.lifetime : {};
  return {
    version: STATS_VERSION,
    firstEventAt: typeof parsed.firstEventAt === 'string' ? parsed.firstEventAt : null,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    lifetime: {
      reelsWatched: Math.max(0, Math.round(Number(rawLife.reelsWatched) || 0)),
      rotTimeMs: Math.max(0, Math.round(Number(rawLife.rotTimeMs) || 0)),
      turns: Math.max(0, Math.round(Number(rawLife.turns) || 0)),
      sessions: Math.max(0, Math.round(Number(rawLife.sessions) || 0)),
      likes: Math.max(0, Math.round(Number(rawLife.likes) || 0)),
      saves: Math.max(0, Math.round(Number(rawLife.saves) || 0)),
      longestCook: normalizeCook(rawLife.longestCook),
    },
    days,
  };
}

function recomputeLifetimeSessions(stats) {
  const uniqueIds = new Set();
  let anon = 0;
  for (const day of Object.values(stats.days)) {
    for (const id of day.sessionIds) {
      uniqueIds.add(id);
    }
    anon += day.anonymousSessions || 0;
  }
  stats.lifetime.sessions = uniqueIds.size + anon;
}

function readStats(statsPath = getRotbotStatsPath()) {
  if (!fs.existsSync(statsPath)) {
    return createEmptyStats();
  }
  try {
    const raw = fs.readFileSync(statsPath, 'utf8');
    if (!raw.trim()) {
      return createEmptyStats();
    }
    return normalizeStats(JSON.parse(raw));
  } catch {
    return createEmptyStats();
  }
}

function writeStats(stats, statsPath = getRotbotStatsPath()) {
  const dir = path.dirname(statsPath);
  fs.mkdirSync(dir, { recursive: true });
  const normalized = normalizeStats(stats);
  const content = `${JSON.stringify(normalized, null, 2)}\n`;
  const tempPath = `${statsPath}.rotbot.tmp.${process.pid}.${crypto
    .randomBytes(4)
    .toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, content, 'utf8');
    fs.renameSync(tempPath, statsPath);
  } catch (err) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
  return normalized;
}

function updateStats(mutator, statsPath = getRotbotStatsPath()) {
  return withStatsLock(statsPath, () => {
    const current = readStats(statsPath);
    const next = mutator(current) || current;
    return writeStats(next, statsPath);
  });
}

function resetStats(statsPath = getRotbotStatsPath()) {
  return withStatsLock(statsPath, () => writeStats(createEmptyStats(), statsPath));
}

function ensureDay(stats, dayKey) {
  if (!stats.days[dayKey]) {
    stats.days[dayKey] = createEmptyDay();
  }
  return stats.days[dayKey];
}

function touchTimestamps(stats, timestamp) {
  const iso = new Date(timestamp).toISOString();
  if (!stats.firstEventAt) {
    stats.firstEventAt = iso;
  }
  stats.updatedAt = iso;
  return iso;
}

function recordReelView(
  { timestamp = Date.now(), dayKey = null, sessionId = null } = {},
  statsPath = getRotbotStatsPath()
) {
  return updateStats((stats) => {
    const key = dayKey || toLocalDayKey(timestamp);
    const day = ensureDay(stats, key);
    day.reelsWatched += 1;
    stats.lifetime.reelsWatched += 1;

    if (typeof sessionId === 'string' && sessionId.trim()) {
      const cleanId = sessionId.trim();
      if (!day.sessionIds.includes(cleanId)) {
        day.sessionIds.push(cleanId);
        recomputeLifetimeSessions(stats);
      }
    }

    touchTimestamps(stats, timestamp);
    return stats;
  }, statsPath);
}

function recordInteraction(
  { kind, delta = 1, timestamp = Date.now(), dayKey = null } = {},
  statsPath = getRotbotStatsPath()
) {
  if (kind !== 'like' && kind !== 'save') {
    return readStats(statsPath);
  }
  const field = kind === 'like' ? 'likes' : 'saves';
  const step = delta >= 0 ? 1 : -1;

  return updateStats((stats) => {
    const key = dayKey || toLocalDayKey(timestamp);
    const day = ensureDay(stats, key);
    day[field] = Math.max(0, day[field] + step);
    stats.lifetime[field] = Math.max(0, stats.lifetime[field] + step);
    touchTimestamps(stats, timestamp);
    return stats;
  }, statsPath);
}

function recordTurn(
  {
    startedAt = Date.now(),
    endedAt = Date.now(),
    activeMs = null,
    durationMs = null,
    reels = 0,
    sessionId = null,
    dayKey = null,
  } = {},
  statsPath = getRotbotStatsPath()
) {
  const startMs = typeof startedAt === 'number' ? startedAt : Date.parse(startedAt);
  const endMs = typeof endedAt === 'number' ? endedAt : Date.parse(endedAt);
  const safeStart = Number.isFinite(startMs) ? startMs : Date.now();
  const safeEnd = Number.isFinite(endMs) ? Math.max(safeStart, endMs) : safeStart;
  const computedDuration =
    durationMs !== null && durationMs !== undefined
      ? Math.max(0, Math.round(Number(durationMs) || 0))
      : Math.max(0, Math.round(safeEnd - safeStart));
  const computedActive =
    activeMs !== null && activeMs !== undefined
      ? Math.max(0, Math.round(Number(activeMs) || 0))
      : computedDuration;
  const safeReels = Math.max(0, Math.round(Number(reels) || 0));

  if (computedDuration <= 0 && computedActive <= 0 && safeReels <= 0) {
    return readStats(statsPath);
  }

  return updateStats((stats) => {
    const key = dayKey || toLocalDayKey(safeEnd);
    const day = ensureDay(stats, key);
    const cleanSessionId =
      typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;

    day.turns += 1;
    day.rotTimeMs += computedActive;
    stats.lifetime.turns += 1;
    stats.lifetime.rotTimeMs += computedActive;

    if (cleanSessionId) {
      if (!day.sessionIds.includes(cleanSessionId)) {
        day.sessionIds.push(cleanSessionId);
      }
    } else {
      day.anonymousSessions += 1;
    }
    recomputeLifetimeSessions(stats);

    const cookCandidate = {
      durationMs: computedDuration,
      reels: safeReels,
      startedAt: new Date(safeStart).toISOString(),
      endedAt: new Date(safeEnd).toISOString(),
      sessionId: cleanSessionId,
      day: key,
    };
    day.longestCook = pickLongerCook(day.longestCook, cookCandidate);
    stats.lifetime.longestCook = pickLongerCook(
      stats.lifetime.longestCook,
      cookCandidate
    );

    touchTimestamps(stats, safeEnd);
    return stats;
  }, statsPath);
}

function isDayActive(day) {
  return Boolean(day && (day.reelsWatched > 0 || day.rotTimeMs > 0 || day.turns > 0));
}

function computeStreaks(days = {}, now = new Date(), liveActiveToday = false) {
  const activeSet = new Set();
  for (const [key, day] of Object.entries(days)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(key) && isDayActive(day)) {
      activeSet.add(key);
    }
  }

  const todayKey = toLocalDayKey(now);
  if (liveActiveToday) {
    activeSet.add(todayKey);
  }

  const sorted = Array.from(activeSet).sort();
  if (sorted.length === 0) {
    return { currentStreak: 0, longestStreak: 0, activeDays: 0 };
  }

  let longestStreak = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] === addDays(sorted[i - 1], 1)) {
      run += 1;
      if (run > longestStreak) {
        longestStreak = run;
      }
    } else {
      run = 1;
    }
  }

  const yesterdayKey = addDays(todayKey, -1);
  let anchor = null;
  if (activeSet.has(todayKey)) {
    anchor = todayKey;
  } else if (activeSet.has(yesterdayKey)) {
    anchor = yesterdayKey;
  }

  let currentStreak = 0;
  while (anchor && activeSet.has(anchor)) {
    currentStreak += 1;
    anchor = addDays(anchor, -1);
  }

  return {
    currentStreak,
    longestStreak,
    activeDays: sorted.length,
  };
}

const PERIOD_LABELS = {
  today: 'today',
  '7d': 'last 7 days',
  '30d': 'last 30 days',
  all: 'lifetime',
};

function normalizePeriod(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return 'all';
  }
  const value = String(raw).trim().toLowerCase();
  if (value === 'today' || value === 'day' || value === '1d') {
    return 'today';
  }
  if (value === '7d' || value === 'week' || value === '7') {
    return '7d';
  }
  if (value === '30d' || value === 'month' || value === '30') {
    return '30d';
  }
  if (value === 'all' || value === 'lifetime' || value === 'total') {
    return 'all';
  }
  throw new Error(
    `Unknown stats period "${raw}". Supported periods: today, 7d (week), 30d (month), all (lifetime).`
  );
}

function getPeriodDayFilter(period, now) {
  const todayKey = toLocalDayKey(now);
  if (period === 'all') {
    return () => true;
  }
  if (period === 'today') {
    return (key) => key === todayKey;
  }
  const spanDays = period === '7d' ? 7 : 30;
  const startKey = addDays(todayKey, -(spanDays - 1));
  return (key) => key >= startKey && key <= todayKey;
}

function summarizeStats(statsData, { period = 'all', now = new Date(), liveTurn = null } = {}) {
  const normalizedPeriod = normalizePeriod(period);
  const stats = normalizeStats(statsData);
  const todayKey = toLocalDayKey(now);
  const matchesPeriod = getPeriodDayFilter(normalizedPeriod, now);

  let reelsWatched = 0;
  let rotTimeMs = 0;
  let turns = 0;
  let likes = 0;
  let saves = 0;
  let longestCook = null;
  const uniqueSessionIds = new Set();
  let anonymousSessions = 0;

  if (normalizedPeriod === 'all' && Object.keys(stats.days).length === 0) {
    reelsWatched = stats.lifetime.reelsWatched;
    rotTimeMs = stats.lifetime.rotTimeMs;
    turns = stats.lifetime.turns;
    likes = stats.lifetime.likes;
    saves = stats.lifetime.saves;
    longestCook = stats.lifetime.longestCook;
    anonymousSessions = stats.lifetime.sessions;
  } else {
    for (const [dayKey, day] of Object.entries(stats.days)) {
      if (!matchesPeriod(dayKey)) {
        continue;
      }
      reelsWatched += day.reelsWatched;
      rotTimeMs += day.rotTimeMs;
      turns += day.turns;
      likes += day.likes;
      saves += day.saves;
      longestCook = pickLongerCook(longestCook, day.longestCook);
      for (const id of day.sessionIds) {
        uniqueSessionIds.add(id);
      }
      anonymousSessions += day.anonymousSessions || 0;
    }
    if (normalizedPeriod === 'all') {
      longestCook = pickLongerCook(longestCook, stats.lifetime.longestCook);
    }
  }

  let liveActiveToday = false;
  if (liveTurn && typeof liveTurn === 'object') {
    const liveDuration = Math.max(0, Math.round(Number(liveTurn.durationMs) || 0));
    const liveActive = Math.max(0, Math.round(Number(liveTurn.activeMs) || 0));
    const liveReels = Math.max(0, Math.round(Number(liveTurn.reels) || 0));
    const liveSessionId =
      typeof liveTurn.sessionId === 'string' && liveTurn.sessionId.trim()
        ? liveTurn.sessionId.trim()
        : null;

    if (liveDuration > 0 || liveActive > 0 || liveReels > 0) {
      liveActiveToday = true;
      if (matchesPeriod(todayKey)) {
        rotTimeMs += liveActive;
        turns += 1;
        if (liveSessionId) {
          uniqueSessionIds.add(liveSessionId);
        } else {
          anonymousSessions += 1;
        }
        longestCook = pickLongerCook(longestCook, {
          durationMs: liveDuration,
          reels: liveReels,
          startedAt:
            typeof liveTurn.startedAt === 'number'
              ? new Date(liveTurn.startedAt).toISOString()
              : liveTurn.startedAt || null,
          endedAt: new Date(now).toISOString(),
          sessionId: liveSessionId,
          day: todayKey,
        });
      }
    }
  }

  const sessions = uniqueSessionIds.size + anonymousSessions;
  const reelsPerSession = sessions > 0 ? reelsWatched / sessions : 0;
  const reelsPerTurn = turns > 0 ? reelsWatched / turns : 0;
  const avgCookMs = turns > 0 ? Math.round(rotTimeMs / turns) : 0;
  const likeRatio = reelsWatched > 0 ? likes / reelsWatched : 0;
  const { currentStreak, longestStreak, activeDays } = computeStreaks(
    stats.days,
    now,
    liveActiveToday
  );

  return {
    period: normalizedPeriod,
    label: PERIOD_LABELS[normalizedPeriod],
    reelsWatched,
    rotTimeMs,
    turns,
    sessions,
    reelsPerSession,
    reelsPerTurn,
    avgCookMs,
    longestCook,
    likes,
    saves,
    likeRatio,
    currentStreak,
    longestStreak,
    activeDays,
    firstEventAt: stats.firstEventAt,
    updatedAt: stats.updatedAt,
  };
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

module.exports = {
  STATS_VERSION,
  PERIOD_LABELS,
  toLocalDayKey,
  addDays,
  createEmptyStats,
  readStats,
  writeStats,
  updateStats,
  resetStats,
  recordReelView,
  recordInteraction,
  recordTurn,
  computeStreaks,
  normalizePeriod,
  summarizeStats,
  formatDuration,
};
