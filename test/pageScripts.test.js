'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  INJECTED_CSS,
  COMMENTS_MODE_CSS,
  buildInstallGuardScript,
  PLAY_ACTIVE_VIDEO_JS,
  PAUSE_ALL_VIDEOS_JS,
  buildSetMutedScript,
  buildSetCommentsOpenScript,
  NEXT_REEL_JS,
  PREV_REEL_JS,
  TRIGGER_PAUSE_TOGGLE_JS,
  TRIGGER_LIKE_JS,
  TRIGGER_SAVE_JS,
} = require('../app/pageScripts');

function createFakeDom({
  pathname = '/reels/abc/',
  videoCount = 2,
  withCommentsPanel = false,
  withCloseButton = true,
} = {}) {
  const listeners = new Map();
  const classes = new Set();
  const timers = [];
  let nextTimerId = 1;
  let commentButtonClicks = 0;
  let closeButtonClicks = 0;
  let likeState = 'Like';
  let saveState = 'Save';
  const statEvents = [];
  let panelOpen = withCommentsPanel;
  let closeBtnExists = withCloseButton;
  const scrollIntoViewCalls = [];

  const videos = [];
  for (let i = 0; i < videoCount; i += 1) {
    const video = {
      tagName: 'VIDEO',
      isConnected: true,
      currentSrc: `https://cdn.example.com/reel-${i}.mp4`,
      paused: false,
      muted: false,
      defaultMuted: false,
      volume: 1,
      parentElement: null,
      pause() {
        this.paused = true;
      },
      play() {
        this.paused = false;
        return Promise.resolve();
      },
      removeAttribute() {},
      getBoundingClientRect() {
        // Video 0 is visible in viewport [0, 568]; others are below viewport
        return i === 0
          ? { top: 0, bottom: 568, height: 568 }
          : { top: i * 568, bottom: (i + 1) * 568, height: 568 };
      },
      scrollIntoView(opts) {
        scrollIntoViewCalls.push({ index: i, opts });
      },
      closest() {
        return null;
      },
    };
    videos.push(video);
  }

  const commentButton = {
    click() {
      commentButtonClicks += 1;
      panelOpen = !panelOpen;
    },
    closest() {
      return commentButton;
    },
    getAttribute() {
      return 'Comment';
    },
  };

  const closeButton = {
    click() {
      closeButtonClicks += 1;
      panelOpen = false;
    },
    closest() {
      return closeButton;
    },
    getAttribute() {
      return 'Close';
    },
  };

  const likeButton = {
    click() {
      likeState = likeState === 'Like' ? 'Unlike' : 'Like';
    },
    closest() {
      return likeButton;
    },
    getAttribute() {
      return likeState;
    },
  };

  const saveButton = {
    click() {
      saveState = saveState === 'Save' ? 'Remove' : 'Save';
    },
    closest() {
      return saveButton;
    },
    getAttribute() {
      return saveState;
    },
  };

  const panelElement = {
    dataset: {},
    textContent: 'Comments',
    querySelector(sel) {
      if (sel.includes('video')) return null;
      if (sel.includes('Close') && closeBtnExists) return closeButton;
      if (sel.includes('comment')) return {};
      return null;
    },
    addEventListener() {},
  };

  const documentElement = {
    classList: {
      toggle(name, force) {
        if (force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) {
        return classes.has(name);
      },
    },
    scrollHeight: 568,
    clientHeight: 568,
    scrollTop: 0,
    appendChild() {},
  };

  const document = {
    documentElement,
    scrollingElement: documentElement,
    body: {
      appendChild() {},
    },
    getElementById() {
      return null;
    },
    createElement() {
      return {
        style: {},
        appendChild() {},
        addEventListener() {},
      };
    },
    querySelectorAll(sel) {
      if (sel === 'video') return videos;
      if (sel === '[role="dialog"]') return panelOpen ? [panelElement] : [];
      if (sel === '[data-rotbot-comments="1"]') {
        return panelOpen && panelElement.dataset.rotbotComments === '1'
          ? [panelElement]
          : [];
      }
      return [];
    },
    querySelector(sel) {
      if (sel.includes('aria-label="Comment"')) return commentButton;
      if (sel.includes('aria-label="Unlike"') && likeState === 'Unlike') return likeButton;
      if (sel.includes('aria-label="Like"') && likeState === 'Like') return likeButton;
      if (sel.includes('aria-label="Remove"') && saveState === 'Remove') return saveButton;
      if (sel.includes('aria-label="Save"') && saveState === 'Save') return saveButton;
      if (sel === '[data-rotbot-comments="1"]') {
        return panelOpen && panelElement.dataset.rotbotComments === '1'
          ? panelElement
          : null;
      }
      if (sel.includes('Close') && panelOpen && closeBtnExists) {
        return closeButton;
      }
      return null;
    },
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    dispatchEvent() {},
  };

  const windowObj = {
    innerHeight: 568,
    location: { pathname },
    document,
    rotbot: {
      reportStatEvent(payload) {
        statEvents.push({ ...payload });
      },
    },
    getComputedStyle: () => ({ overflowY: 'visible' }),
    requestAnimationFrame: (cb) => cb(),
    addEventListener() {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    KeyboardEvent: class {
      constructor(type, init) {
        this.type = type;
        this.init = init;
      }
    },
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.push({ id, fn, delay, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const entry = timers.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    },
  };

  const context = vm.createContext({
    window: windowObj,
    document,
    MutationObserver: windowObj.MutationObserver,
    KeyboardEvent: windowObj.KeyboardEvent,
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    Date,
    Array,
    Boolean,
    Math,
    Number,
  });

  return {
    window: windowObj,
    document,
    videos,
    timers,
    statEvents,
    scrollIntoViewCalls,
    getCommentButtonClicks: () => commentButtonClicks,
    getCloseButtonClicks: () => closeButtonClicks,
    isPanelOpen: () => panelOpen,
    setPanelOpen: (v) => {
      panelOpen = v;
    },
    setCloseButtonExists: (v) => {
      closeBtnExists = v;
    },
    run(script) {
      return vm.runInContext(script, context);
    },
    dispatchMediaEvent(name, target) {
      const fns = listeners.get(name) || [];
      for (const fn of fns) {
        fn({ target });
      }
    },
    flushTimers() {
      const pending = timers.splice(0, timers.length);
      for (const t of pending) {
        if (!t.cleared) {
          t.fn();
        }
      }
    },
  };
}

test('__rotbotSetCommentsOpen(false) does NOT click Comment button when dialog is already closed', () => {
  const dom = createFakeDom({ withCommentsPanel: false });
  dom.run(buildInstallGuardScript(true, false, false));

  // Open comments -> clicks Comment button once, panel opens
  dom.run(buildSetCommentsOpenScript(true));
  assert.equal(dom.getCommentButtonClicks(), 1);
  assert.equal(dom.isPanelOpen(), true);

  // User clicks Instagram's X button directly -> Instagram closes dialog BEFORE our IPC runs
  dom.setPanelOpen(false);

  // Our IPC triggers __rotbotSetCommentsOpen(false)
  dom.run(buildSetCommentsOpenScript(false));

  // Must NOT click Comment button (which would re-open comments!)
  assert.equal(dom.getCommentButtonClicks(), 1);
  assert.equal(dom.isPanelOpen(), false);
});

test('__rotbotSetCommentsOpen(false) closes open dialog via Close button or fallback when panel exists', () => {
  const dom = createFakeDom({ withCommentsPanel: true, withCloseButton: false });
  dom.run(buildInstallGuardScript(true, false, true));

  // Panel is open but has no Close button -> fallback clicks Comment toggle to close it
  dom.run(buildSetCommentsOpenScript(false));
  assert.equal(dom.getCommentButtonClicks(), 1);
  assert.equal(dom.isPanelOpen(), false);
});

test('stale 60ms openNext timer in scheduleCommentsFollow is cancelled on close/re-open', () => {
  const dom = createFakeDom({ withCommentsPanel: false, videoCount: 2 });
  dom.run(buildInstallGuardScript(true, false, false));

  // Open comments on video 0
  dom.run(buildSetCommentsOpenScript(true));
  assert.equal(dom.getCommentButtonClicks(), 1);
  assert.equal(dom.isPanelOpen(), true);

  // Simulate path change to trigger scheduleCommentsFollow (180ms timer)
  dom.window.location.pathname = '/reels/def/';
  dom.run(buildInstallGuardScript(true, false, true));

  // Fire the 180ms timer -> closes old dialog and schedules 60ms openNext timer
  dom.flushTimers();
  assert.equal(dom.getCloseButtonClicks(), 1);
  assert.equal(dom.timers.length, 1);

  // Before the 60ms timer fires, user closes and re-opens comments
  dom.run(buildSetCommentsOpenScript(false));
  dom.run(buildSetCommentsOpenScript(true));
  const clicksBeforeStaleTimer = dom.getCommentButtonClicks();

  // Flush remaining timers -> stale 60ms openNext must be cancelled/ignored!
  dom.flushTimers();
  assert.equal(dom.getCommentButtonClicks(), clicksBeforeStaleTimer);
  assert.equal(dom.isPanelOpen(), true);
});

test('PLAY_ACTIVE_VIDEO_JS fallback respects window.__rotbotMuted === true', () => {
  const dom = createFakeDom({ videoCount: 2 });
  // Do NOT install guard yet; set muted before guard installation
  dom.run(buildSetMutedScript(true, false));
  assert.equal(dom.window.__rotbotMuted, true);

  dom.run(PLAY_ACTIVE_VIDEO_JS);
  assert.equal(dom.videos[0].muted, true);
  assert.equal(dom.videos[0].paused, false);
  assert.equal(dom.videos[1].paused, true);
  assert.equal(dom.videos[1].muted, true);
});

test('handleMediaEvent pauses and mutes off-screen videos that start playing', () => {
  const dom = createFakeDom({ videoCount: 2 });
  dom.run(buildInstallGuardScript(true, false, false));

  // Off-screen video (index 1) unexpectedly starts playing
  dom.videos[1].paused = false;
  dom.videos[1].muted = false;
  dom.dispatchMediaEvent('play', dom.videos[1]);

  assert.equal(dom.videos[1].paused, true);
  assert.equal(dom.videos[1].muted, true);
});

test('__rotbotNavigateReel preserves user pause on failed Prev and unpauses when navigating to Next Reel', () => {
  const dom = createFakeDom({ videoCount: 2 });
  dom.run(buildInstallGuardScript(true, false, false));

  // User pauses Reel 0
  const pauseState = dom.run(TRIGGER_PAUSE_TOGGLE_JS);
  assert.equal(pauseState, 'paused');
  assert.equal(dom.window.__rotbotUserPaused, true);

  // Pressing Prev on Reel 0 cannot move -> keeps paused state intact
  const movedPrev = dom.run(PREV_REEL_JS);
  assert.equal(movedPrev, false);
  assert.equal(dom.window.__rotbotUserPaused, true);
  assert.equal(dom.videos[0].paused, true);

  // Pressing Next moves to Reel 1 -> unpauses and scrolls Reel 1 into view
  const movedNext = dom.run(NEXT_REEL_JS);
  assert.equal(movedNext, true);
  assert.equal(dom.window.__rotbotUserPaused, false);
  assert.equal(dom.scrollIntoViewCalls.length, 1);
  assert.equal(dom.scrollIntoViewCalls[0].index, 1);
});

test('user pause stays sticky on same Reel (media events, React DOM swap, guard re-inject) and unpauses on scrolling to another Reel or hide/restart', () => {
  const dom = createFakeDom({ videoCount: 2 });
  dom.run(buildInstallGuardScript(true, false, false));

  // User pauses Reel 0
  assert.equal(dom.run(TRIGGER_PAUSE_TOGGLE_JS), 'paused');
  assert.equal(dom.window.__rotbotUserPaused, true);
  assert.equal(dom.videos[0].paused, true);

  // Instagram tries to resume playback via media event
  dom.videos[0].paused = false;
  dom.dispatchMediaEvent('play', dom.videos[0]);
  assert.equal(dom.videos[0].paused, true);
  assert.equal(dom.window.__rotbotUserPaused, true);

  // Simulated React re-render replacing the SAME Reel's <video> node (old node disconnected,
  // even with a brand-new MSE blob: currentSrc on the same /reels/abc/ pathname) -> stays paused!
  dom.videos[0].isConnected = false;
  const replacementVideo = {
    ...dom.videos[0],
    isConnected: true,
    currentSrc: 'blob:https://www.instagram.com/new-mse-uuid',
    paused: false,
    pause() {
      this.paused = true;
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    },
  };
  dom.videos[0] = replacementVideo;
  dom.run(buildInstallGuardScript(true, false, false));
  assert.equal(replacementVideo.paused, true);
  assert.equal(dom.window.__rotbotUserPaused, true);

  // Scrolling to a DIFFERENT video (Reel 1 moves into viewport while Reel 0 stays connected off-screen) unpauses!
  replacementVideo.getBoundingClientRect = () => ({ top: -568, bottom: 0, height: 568 });
  dom.videos[1].getBoundingClientRect = () => ({ top: 0, bottom: 568, height: 568 });
  dom.videos[1].paused = true;
  dom.window.__rotbotEnforcePlayback();
  assert.equal(dom.window.__rotbotUserPaused, false);
  assert.equal(dom.videos[1].paused, false);

  // Pause Reel 1, then explicit user unpause resumes playback
  assert.equal(dom.run(TRIGGER_PAUSE_TOGGLE_JS), 'paused');
  assert.equal(dom.window.__rotbotUserPaused, true);
  assert.equal(dom.run(TRIGGER_PAUSE_TOGGLE_JS), 'playing');
  assert.equal(dom.window.__rotbotUserPaused, false);
  assert.equal(dom.videos[1].paused, false);

  // Pause again, then hide and re-show (restart) -> unpaused is default on return
  assert.equal(dom.run(TRIGGER_PAUSE_TOGGLE_JS), 'paused');
  assert.equal(dom.window.__rotbotUserPaused, true);
  dom.run(PAUSE_ALL_VIDEOS_JS);
  assert.equal(dom.window.__rotbotUserPaused, false);
  dom.run(PLAY_ACTIVE_VIDEO_JS);
  assert.equal(dom.window.__rotbotUserPaused, false);
  assert.equal(dom.videos[1].paused, false);
});

test('injected video CSS preserves original Reel aspect ratio using object-fit: contain', () => {
  assert.match(INJECTED_CSS, /html\.rotbot-reels-pure video\s*\{[^}]*object-fit:\s*contain\s*!important/s);
  assert.doesNotMatch(INJECTED_CSS, /object-fit:\s*cover/);
  assert.match(COMMENTS_MODE_CSS, /html\.rotbot-comments-open video\s*\{[^}]*object-fit:\s*contain\s*!important/s);
  assert.doesNotMatch(COMMENTS_MODE_CSS, /object-fit:\s*cover/);
});

test('renderer emits deduplicated reel_view after 500ms dwell, cancels on pause, and emits like/save/pause events', () => {
  const dom = createFakeDom({ pathname: '/reels/REEL_A/', videoCount: 2 });
  dom.run(buildInstallGuardScript(true, false, false));

  // Dwell timer (500ms) is pending; nothing reported yet
  assert.equal(dom.statEvents.length, 0);

  // Flushing dwell timer reports REEL_A once
  dom.flushTimers();
  assert.deepEqual(dom.statEvents, [{ type: 'reel_view', reelKey: 'reel:REEL_A' }]);

  // Re-running enforcePlaybackState on the same Reel must not double-count
  dom.window.__rotbotEnforcePlayback();
  dom.flushTimers();
  assert.equal(dom.statEvents.length, 1);

  // Scroll to REEL_B, then pause BEFORE 500ms dwell finishes -> dwell timer cancelled!
  dom.window.location.pathname = '/reels/REEL_B/';
  dom.window.__rotbotEnforcePlayback();
  dom.run(TRIGGER_PAUSE_TOGGLE_JS);
  dom.flushTimers();
  assert.deepEqual(dom.statEvents, [
    { type: 'reel_view', reelKey: 'reel:REEL_A' },
    { type: 'pause_state', paused: true },
  ]);

  // Unpause -> emits pause_state:false and starts dwell timer for REEL_B
  dom.run(TRIGGER_PAUSE_TOGGLE_JS);
  dom.flushTimers();
  assert.deepEqual(dom.statEvents.slice(-2), [
    { type: 'pause_state', paused: false },
    { type: 'reel_view', reelKey: 'reel:REEL_B' },
  ]);

  // Like/Unlike and Save/Remove emit +/-1 deltas
  assert.equal(dom.run(TRIGGER_LIKE_JS), 'Liked');
  assert.equal(dom.run(TRIGGER_LIKE_JS), 'Unliked');
  assert.equal(dom.run(TRIGGER_SAVE_JS), 'Saved');
  assert.equal(dom.run(TRIGGER_SAVE_JS), 'Removed');
  assert.deepEqual(dom.statEvents.slice(-4), [
    { type: 'like', delta: 1 },
    { type: 'like', delta: -1 },
    { type: 'save', delta: 1 },
    { type: 'save', delta: -1 },
  ]);
});
