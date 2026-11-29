'use strict';

const INJECTED_CSS = `
  html.rotbot-reels-view,
  html.rotbot-reels-view body {
    margin: 0 !important;
    padding: 0 !important;
    width: 100vw !important;
    min-height: 100vh !important;
    background-color: #000 !important;
    overflow-x: hidden !important;
  }

  /* Subtle hover-revealed top drag handle & hide button for frameless window */
  #rotbot-topbar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    height: 30px;
    z-index: 2147483647;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 8px;
    background: linear-gradient(180deg, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0) 100%);
    -webkit-app-region: drag;
    opacity: 0;
    transition: opacity 150ms ease;
    pointer-events: auto;
    user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }

  #rotbot-topbar:hover {
    opacity: 1;
  }

  #rotbot-topbar-label {
    color: rgba(255, 255, 255, 0.85);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: lowercase;
    pointer-events: none;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
  }

  #rotbot-hide-btn {
    -webkit-app-region: no-drag;
    appearance: none;
    border: none;
    border-radius: 999px;
    width: 20px;
    height: 20px;
    line-height: 20px;
    text-align: center;
    padding: 0;
    background: rgba(0, 0, 0, 0.55);
    color: #fff;
    font-size: 13px;
    cursor: pointer;
  }

  #rotbot-hide-btn:hover {
    background: rgba(0, 0, 0, 0.8);
  }

  /* Hide standard nav/header/footer immediately while Reels loads */
  html.rotbot-reels-view nav,
  html.rotbot-reels-view header,
  html.rotbot-reels-view footer,
  html.rotbot-reels-view [role="navigation"],
  html.rotbot-reels-view [role="banner"],
  html.rotbot-reels-view [role="tablist"],
  html.rotbot-reels-view [role="complementary"] {
    display: none !important;
  }

  /* Keep page blacked out (with layout intact) until pure video mode activates */
  html.rotbot-reels-view:not(.rotbot-reels-pure) body > *:not(#rotbot-topbar) {
    visibility: hidden !important;
    opacity: 0 !important;
  }

  /* Once at least one <video> exists on /reels/, hide EVERYTHING except the video chain & #rotbot-topbar */
  html.rotbot-reels-pure body :not(#rotbot-topbar):not(#rotbot-topbar *):not(video):not(source):not(:has(video)):not(script):not(style):not(link) {
    display: none !important;
  }

  html.rotbot-reels-pure body :has(video) {
    color: transparent !important;
    font-size: 0 !important;
    background: #000 !important;
    border: none !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    margin: 0 !important;
    padding: 0 !important;
  }

  html.rotbot-reels-pure [data-rotbot-shell="1"] {
    width: 100vw !important;
    max-width: 100vw !important;
    min-height: 100vh !important;
    margin: 0 !important;
    padding: 0 !important;
    border: none !important;
    background: #000 !important;
  }

  html.rotbot-reels-pure [data-rotbot-card="1"] {
    width: 100vw !important;
    max-width: 100vw !important;
    height: 100vh !important;
    min-height: 100vh !important;
    margin: 0 !important;
    padding: 0 !important;
    border-radius: 0 !important;
    background: #000 !important;
  }

  html.rotbot-reels-pure video {
    display: block !important;
    width: 100vw !important;
    height: 100vh !important;
    min-width: 100vw !important;
    min-height: 100vh !important;
    max-width: 100vw !important;
    max-height: 100vh !important;
    object-fit: cover !important;
    object-position: center !important;
    border-radius: 0 !important;
    background: #000 !important;
  }

  html.rotbot-reels-view ::-webkit-scrollbar {
    display: none !important;
  }
`;

const COMMENTS_MODE_CSS = `
  html.rotbot-comments-open,
  html.rotbot-comments-open body {
    margin: 0 !important;
    padding: 0 !important;
    width: 100vw !important;
    height: 100vh !important;
    background-color: #000 !important;
    overflow: hidden !important;
  }

  /* Hide everything except the active Reel video chain, the Comments panel, and #rotbot-topbar */
  html.rotbot-comments-open body :not(#rotbot-topbar):not(#rotbot-topbar *):not(video):not(source):not(:has(video)):not([data-rotbot-comments="1"]):not([data-rotbot-comments="1"] *):not(:has([data-rotbot-comments="1"])):not(script):not(style):not(link) {
    display: none !important;
  }

  html.rotbot-comments-open [data-rotbot-shell="1"] {
    width: 100vw !important;
    max-width: 100vw !important;
    min-height: 100vh !important;
    margin: 0 !important;
    padding: 0 !important;
    border: none !important;
    background: #000 !important;
  }

  html.rotbot-comments-open [data-rotbot-card="1"] {
    color: transparent !important;
    font-size: 0 !important;
    width: 320px !important;
    min-width: 320px !important;
    max-width: 320px !important;
    height: 100vh !important;
    min-height: 100vh !important;
    margin: 0 !important;
    padding: 0 !important;
    border-radius: 0 !important;
    background: #000 !important;
  }

  html.rotbot-comments-open video {
    display: block !important;
    width: 320px !important;
    min-width: 320px !important;
    max-width: 320px !important;
    height: 100vh !important;
    min-height: 100vh !important;
    max-height: 100vh !important;
    object-fit: cover !important;
    object-position: center !important;
    border-radius: 0 !important;
    background: #000 !important;
  }

  /* Override FloatingUI/Popper referenceHidden (display:none) & transforms on dialog portal wrappers */
  html.rotbot-comments-open body :has([data-rotbot-comments="1"]):not(:has(video)) {
    display: block !important;
    transform: none !important;
    opacity: 1 !important;
    visibility: visible !important;
    pointer-events: auto !important;
  }

  html.rotbot-comments-open [data-rotbot-comments="1"] {
    position: fixed !important;
    top: 0 !important;
    left: 320px !important;
    right: 0 !important;
    bottom: 0 !important;
    width: 300px !important;
    min-width: 300px !important;
    max-width: 300px !important;
    height: 100vh !important;
    max-height: 100vh !important;
    transform: none !important;
    opacity: 1 !important;
    visibility: visible !important;
    pointer-events: auto !important;
    margin: 0 !important;
    border-radius: 0 !important;
    border-left: 1px solid rgba(255, 255, 255, 0.12) !important;
    background: #121212 !important;
    z-index: 2147483640 !important;
    overflow: hidden !important;
    box-sizing: border-box !important;
  }

  html.rotbot-comments-open [data-rotbot-comments="1"] > div,
  html.rotbot-comments-open [data-rotbot-comments="1"] > div > div,
  html.rotbot-comments-open [data-rotbot-comments="1"] > div > div > div {
    width: 100% !important;
    max-width: 100% !important;
    height: 100vh !important;
    min-height: 100vh !important;
    max-height: 100vh !important;
    margin: 0 !important;
    padding: 0 !important;
    flex: 1 1 auto !important;
    --x-maxHeight: 100vh !important;
    --x-width: 100% !important;
    border-radius: 0 !important;
    box-sizing: border-box !important;
  }

  html.rotbot-comments-open [data-rotbot-comments="1"] * {
    max-width: 100% !important;
    box-sizing: border-box !important;
  }
`;

function buildInstallGuardScript(initialAllowed, initialMuted = false) {
  return `(() => {
    window.__rotbotAllowed = ${Boolean(initialAllowed)};
    window.__rotbotMuted = ${Boolean(initialMuted)};

    function getActiveVideo() {
      const videos = Array.from(document.querySelectorAll('video'));
      if (videos.length === 0) {
        return null;
      }

      const vh = window.innerHeight || 568;
      let bestVideo = videos[0];
      let bestScore = -1;

      for (const video of videos) {
        const rect = video.getBoundingClientRect();
        const visibleHeight = Math.max(
          0,
          Math.min(rect.bottom, vh) - Math.max(rect.top, 0)
        );
        if (visibleHeight > bestScore) {
          bestScore = visibleHeight;
          bestVideo = video;
        }
      }

      return bestVideo;
    }

    function syncInstagramMuteButton() {
      const now = Date.now();
      if (now - (window.__rotbotLastUnmuteClickAt || 0) < 500) {
        return false;
      }

      const selectors = [
        'svg[aria-label*="Audio is muted" i]',
        'button[aria-label*="Audio is muted" i]',
        '[role="button"][aria-label*="Audio is muted" i]',
        'svg[aria-label*="Unmute" i]',
        'button[aria-label*="Unmute" i]',
        '[role="button"][aria-label*="Unmute" i]',
      ];

      for (const selector of selectors) {
        const match = document.querySelector(selector);
        if (!match) {
          continue;
        }
        const clickable = match.closest('button, [role="button"]') || match;
        if (clickable && typeof clickable.click === 'function') {
          window.__rotbotLastUnmuteClickAt = now;
          try {
            clickable.click();
          } catch {}
          return true;
        }
      }
      return false;
    }

    function unmuteVideo(video) {
      if (!video || video.__rotbotUnmuting) {
        return;
      }
      video.__rotbotUnmuting = true;
      try {
        video.defaultMuted = false;
        video.removeAttribute('muted');
        if (video.muted) {
          video.muted = false;
        }
        if (video.volume < 1) {
          video.volume = 1;
        }
      } catch {}
      video.__rotbotUnmuting = false;
    }

    function enforcePlaybackState() {
      const videos = Array.from(document.querySelectorAll('video'));
      if (videos.length === 0) {
        return;
      }

      if (!window.__rotbotAllowed) {
        for (const video of videos) {
          try {
            video.pause();
          } catch {}
        }
        return;
      }

      const active = getActiveVideo();
      if (!active) {
        return;
      }

      // Clear manual pause automatically when scrolling to a different Reel.
      if (
        window.__rotbotUserPaused &&
        window.__rotbotPausedVideo &&
        active !== window.__rotbotPausedVideo
      ) {
        window.__rotbotUserPaused = false;
        window.__rotbotPausedVideo = null;
      }

      for (const video of videos) {
        if (video !== active) {
          try {
            video.pause();
            video.muted = true;
          } catch {}
        }
      }

      if (window.__rotbotUserPaused && active === window.__rotbotPausedVideo) {
        if (!active.paused) {
          try {
            active.pause();
          } catch {}
        }
        return;
      }

      if (window.__rotbotMuted) {
        try {
          active.muted = true;
        } catch {}
      } else {
        if (active.muted) {
          syncInstagramMuteButton();
        }
        unmuteVideo(active);
      }

      if (active.paused) {
        try {
          const playPromise = active.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => {});
          }
        } catch {}
      }
    }

    window.__rotbotEnforcePlayback = enforcePlaybackState;

    function showToast(message) {
      const root = document.documentElement;
      if (!root || !message) {
        return;
      }

      let toast = document.getElementById('rotbot-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'rotbot-toast';
        toast.style.cssText = [
          'position: fixed',
          'left: 50%',
          'bottom: 22px',
          'transform: translateX(-50%)',
          'z-index: 2147483647',
          'padding: 6px 14px',
          'border-radius: 999px',
          'background: rgba(18, 18, 18, 0.86)',
          'color: #fff',
          'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
          'font-size: 12px',
          'font-weight: 600',
          'letter-spacing: 0.02em',
          'pointer-events: none',
          'box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4)',
          'opacity: 0',
          'transition: opacity 140ms ease',
        ].join(';');
        root.appendChild(toast);
      }

      toast.textContent = message;
      toast.style.opacity = '1';

      if (window.__rotbotToastTimer) {
        clearTimeout(window.__rotbotToastTimer);
      }
      window.__rotbotToastTimer = setTimeout(() => {
        if (toast) {
          toast.style.opacity = '0';
        }
      }, 1100);
    }

    function findActionButtonOnActiveReel(selectors) {
      const activeVideo = getActiveVideo();

      if (activeVideo) {
        let el = activeVideo.parentElement;
        while (el && el !== document.body && el !== document.documentElement) {
          if (el.querySelectorAll('video').length > 1) {
            break;
          }
          for (const selector of selectors) {
            const match = el.querySelector(selector);
            if (match) {
              const clickable = match.closest('button, [role="button"]') || match;
              return { match, clickable };
            }
          }
          el = el.parentElement;
        }
      }

      for (const selector of selectors) {
        const match = document.querySelector(selector);
        if (match) {
          const clickable = match.closest('button, [role="button"]') || match;
          return { match, clickable };
        }
      }

      return null;
    }

    window.__rotbotShowToast = showToast;

    window.__rotbotTogglePause = () => {
      if (!window.__rotbotAllowed) {
        return null;
      }
      const active = getActiveVideo();
      if (!active) {
        return null;
      }

      const isCurrentlyPaused = Boolean(
        (window.__rotbotUserPaused && window.__rotbotPausedVideo === active) ||
          active.paused
      );

      if (isCurrentlyPaused) {
        window.__rotbotUserPaused = false;
        window.__rotbotPausedVideo = null;
        if (window.__rotbotMuted) {
          try {
            active.muted = true;
          } catch {}
        } else {
          if (active.muted) {
            syncInstagramMuteButton();
          }
          unmuteVideo(active);
        }
        try {
          const playPromise = active.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => {});
          }
        } catch {}
        showToast('Playing');
        return 'playing';
      }

      window.__rotbotUserPaused = true;
      window.__rotbotPausedVideo = active;
      try {
        active.pause();
      } catch {}
      showToast('Paused');
      return 'paused';
    };

    window.__rotbotSetMuted = (muted, showMessage = true) => {
      window.__rotbotMuted = Boolean(muted);
      const active = getActiveVideo();
      if (active) {
        if (window.__rotbotMuted) {
          try {
            active.muted = true;
          } catch {}
        } else if (window.__rotbotAllowed) {
          if (active.muted) {
            syncInstagramMuteButton();
          }
          unmuteVideo(active);
        }
      }
      if (showMessage) {
        showToast(window.__rotbotMuted ? 'Muted' : 'Unmuted');
      }
      return window.__rotbotMuted;
    };

    window.__rotbotNavigateReel = (delta) => {
      const step = delta >= 0 ? 1 : -1;
      window.__rotbotUserPaused = false;
      window.__rotbotPausedVideo = null;

      const videos = Array.from(document.querySelectorAll('video')).sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top
      );
      const active = getActiveVideo();

      if (active && videos.length > 0) {
        const idx = videos.indexOf(active);
        const targetVideo = videos[idx + step];
        if (targetVideo && typeof targetVideo.scrollIntoView === 'function') {
          try {
            targetVideo.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return true;
          } catch {}
        }
      }

      let scroller = null;
      if (active) {
        let el = active.parentElement;
        while (el && el !== document.body && el !== document.documentElement) {
          const cs = window.getComputedStyle(el);
          if (
            (cs.overflowY === 'auto' || cs.overflowY === 'scroll') &&
            el.scrollHeight > el.clientHeight + 10
          ) {
            scroller = el;
            break;
          }
          el = el.parentElement;
        }
      }

      const targetScroller = scroller || document.scrollingElement || document.documentElement;
      const vh = window.innerHeight || 568;
      if (
        targetScroller &&
        targetScroller.scrollHeight > targetScroller.clientHeight + 10 &&
        typeof targetScroller.scrollBy === 'function'
      ) {
        targetScroller.scrollBy({ top: step * vh, behavior: 'smooth' });
        return true;
      }

      try {
        document.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: step > 0 ? 'ArrowDown' : 'ArrowUp',
            code: step > 0 ? 'ArrowDown' : 'ArrowUp',
            bubbles: true,
          })
        );
      } catch {}
      return false;
    };

    window.__rotbotTriggerLike = () => {
      const found = findActionButtonOnActiveReel([
        'svg[aria-label="Unlike" i]',
        'button[aria-label="Unlike" i]',
        '[role="button"][aria-label="Unlike" i]',
        'svg[aria-label="Like" i]',
        'button[aria-label="Like" i]',
        '[role="button"][aria-label="Like" i]',
      ]);
      if (!found || !found.clickable || typeof found.clickable.click !== 'function') {
        return null;
      }

      const label = (found.match.getAttribute('aria-label') || '').toLowerCase();
      const nextToast = label === 'unlike' ? 'Unliked' : 'Liked';
      try {
        found.clickable.click();
      } catch {
        return null;
      }
      showToast(nextToast);
      return nextToast;
    };

    window.__rotbotTriggerSave = () => {
      const found = findActionButtonOnActiveReel([
        'svg[aria-label="Remove" i]',
        'button[aria-label="Remove" i]',
        '[role="button"][aria-label="Remove" i]',
        'svg[aria-label="Save" i]',
        'button[aria-label="Save" i]',
        '[role="button"][aria-label="Save" i]',
      ]);
      if (!found || !found.clickable || typeof found.clickable.click !== 'function') {
        return null;
      }

      const label = (found.match.getAttribute('aria-label') || '').toLowerCase();
      const nextToast = label === 'remove' ? 'Removed' : 'Saved';
      try {
        found.clickable.click();
      } catch {
        return null;
      }
      showToast(nextToast);
      return nextToast;
    };

    function findCommentsPanel() {
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(
        (el) => !el.querySelector('video')
      );

      for (const dialog of dialogs) {
        if (
          dialog.querySelector(
            'input[placeholder*="comment" i], textarea[placeholder*="comment" i], [aria-label*="Add a comment" i], [contenteditable="true"]'
          ) ||
          /\bComments\b/i.test(dialog.textContent || '')
        ) {
          return dialog;
        }
      }

      if (dialogs.length > 0) {
        return dialogs[dialogs.length - 1];
      }

      const composer = document.querySelector(
        'input[placeholder*="comment" i], textarea[placeholder*="comment" i], [aria-label*="Add a comment" i], [contenteditable="true"][aria-label*="comment" i]'
      );

      let anchor = composer;
      if (!anchor) {
        const headings = document.querySelectorAll('span, h1, h2, h3, h4, div');
        for (const node of headings) {
          if (
            node.childElementCount === 0 &&
            (node.textContent || '').trim() === 'Comments' &&
            !node.closest('[data-rotbot-card="1"]')
          ) {
            anchor = node;
            break;
          }
        }
      }

      if (!anchor) {
        return null;
      }

      let panel = anchor;
      let parent = panel.parentElement;
      while (
        parent &&
        parent !== document.body &&
        parent !== document.documentElement &&
        parent.tagName !== 'MAIN' &&
        !parent.querySelector('video')
      ) {
        panel = parent;
        parent = panel.parentElement;
      }

      return panel;
    }

    function clearCommentsMarkers() {
      document.querySelectorAll('[data-rotbot-comments="1"]').forEach((el) => {
        delete el.dataset.rotbotComments;
      });
    }

    function clickActiveCommentButton() {
      const found = findActionButtonOnActiveReel([
        'svg[aria-label="Comment" i]',
        'button[aria-label="Comment" i]',
        '[role="button"][aria-label="Comment" i]',
      ]);
      if (found && found.clickable && typeof found.clickable.click === 'function') {
        try {
          found.clickable.click();
          return true;
        } catch {}
      }
      return false;
    }

    function closeOpenCommentsDialog() {
      const markedPanel = document.querySelector('[data-rotbot-comments="1"]');
      const closeMatch =
        (markedPanel &&
          markedPanel.querySelector(
            'svg[aria-label="Close" i], button[aria-label="Close" i], [role="button"][aria-label="Close" i]'
          )) ||
        document.querySelector(
          '[role="dialog"] svg[aria-label="Close" i], [role="dialog"] button[aria-label="Close" i], [role="dialog"] [role="button"][aria-label="Close" i]'
        );

      if (closeMatch) {
        const closeBtn = closeMatch.closest('button, [role="button"]') || closeMatch;
        if (closeBtn && typeof closeBtn.click === 'function') {
          try {
            closeBtn.click();
            return true;
          } catch {}
        }
      }
      return false;
    }

    function scheduleCommentsFollow() {
      if (!window.__rotbotCommentsOpen) {
        return;
      }

      const activeVideo = getActiveVideo();
      const currentPath = window.location.pathname;
      const panel = findCommentsPanel();
      const videoChanged = Boolean(
        activeVideo && activeVideo !== window.__rotbotCommentsVideo
      );
      const pathChanged = Boolean(
        currentPath.startsWith('/reels') &&
          window.__rotbotCommentsPath &&
          currentPath !== window.__rotbotCommentsPath
      );
      const dismissedAfterOpen = Boolean(
        window.__rotbotSawPanelForCurrentVideo && !panel
      );

      if (!videoChanged && !pathChanged && !dismissedAfterOpen) {
        return;
      }

      if (window.__rotbotCommentsFollowTimer) {
        clearTimeout(window.__rotbotCommentsFollowTimer);
      }

      window.__rotbotCommentsFollowTimer = setTimeout(() => {
        window.__rotbotCommentsFollowTimer = null;
        if (!window.__rotbotCommentsOpen) {
          return;
        }

        const latestVideo = getActiveVideo();
        const latestPath = window.location.pathname;
        const latestPanel = findCommentsPanel();
        const stillDifferent =
          (latestVideo && latestVideo !== window.__rotbotCommentsVideo) ||
          (latestPath.startsWith('/reels') &&
            window.__rotbotCommentsPath &&
            latestPath !== window.__rotbotCommentsPath);
        const stillDismissed = Boolean(
          window.__rotbotSawPanelForCurrentVideo && !latestPanel
        );

        if (!stillDifferent && !stillDismissed) {
          return;
        }

        const closedOld = Boolean(stillDifferent && latestPanel && closeOpenCommentsDialog());
        if (closedOld) {
          clearCommentsMarkers();
        }

        window.__rotbotCommentsVideo = latestVideo;
        window.__rotbotCommentsPath = latestPath;
        window.__rotbotSawPanelForCurrentVideo = false;

        const openNext = () => {
          if (!window.__rotbotCommentsOpen) {
            return;
          }
          clickActiveCommentButton();
          markVideoLayoutAncestors();
        };

        if (closedOld) {
          setTimeout(openNext, 60);
        } else {
          openNext();
        }
      }, 180);
    }

    window.__rotbotSetCommentsOpen = (open) => {
      window.__rotbotCommentsOpen = Boolean(open);

      if (window.__rotbotCommentsFollowTimer) {
        clearTimeout(window.__rotbotCommentsFollowTimer);
        window.__rotbotCommentsFollowTimer = null;
      }

      if (window.__rotbotCommentsOpen) {
        window.__rotbotCommentsVideo = getActiveVideo();
        window.__rotbotCommentsPath = window.location.pathname;
        window.__rotbotSawPanelForCurrentVideo = false;
        clickActiveCommentButton();
        markVideoLayoutAncestors();
        showToast('Comments');
        return true;
      }

      window.__rotbotCommentsVideo = null;
      window.__rotbotCommentsPath = null;
      window.__rotbotSawPanelForCurrentVideo = false;

      if (!closeOpenCommentsDialog()) {
        clickActiveCommentButton();
      }

      clearCommentsMarkers();
      markVideoLayoutAncestors();
      return false;
    };

    function markVideoLayoutAncestors() {
      const videos = Array.from(document.querySelectorAll('video'));
      const isReels = window.location.pathname.startsWith('/reels');
      const commentsOpen = Boolean(window.__rotbotCommentsOpen) && isReels;

      if (commentsOpen) {
        const panel = findCommentsPanel();
        clearCommentsMarkers();
        if (panel) {
          window.__rotbotSawPanelForCurrentVideo = true;
          panel.dataset.rotbotComments = '1';
          if (!panel.dataset.rotbotCloseBound) {
            panel.dataset.rotbotCloseBound = '1';
            panel.addEventListener('click', (event) => {
              const target = event.target;
              if (!target || typeof target.closest !== 'function') {
                return;
              }
              const closeTrigger = target.closest(
                'button[aria-label="Close" i], [role="button"][aria-label="Close" i]'
              );
              const closeIcon = target.closest('svg[aria-label="Close" i]');
              if ((closeTrigger || closeIcon) && window.__rotbotCommentsOpen) {
                if (window.rotbot && typeof window.rotbot.closeComments === 'function') {
                  window.rotbot.closeComments();
                }
              }
            });
          }
        }
        scheduleCommentsFollow();
      } else {
        clearCommentsMarkers();
      }

      document.documentElement.classList.toggle(
        'rotbot-reels-view',
        isReels && !commentsOpen
      );
      document.documentElement.classList.toggle(
        'rotbot-reels-pure',
        isReels && !commentsOpen && videos.length > 0
      );
      document.documentElement.classList.toggle(
        'rotbot-comments-open',
        commentsOpen
      );

      if (!isReels || videos.length === 0) {
        return;
      }

      for (const video of videos) {
        let el = video.parentElement;
        let inShell = false;

        while (el && el !== document.body && el !== document.documentElement) {
          if (!inShell) {
            const overflowY = window.getComputedStyle(el).overflowY;
            const isScrollable = overflowY === 'auto' || overflowY === 'scroll';
            const isMultiVideo = el.querySelectorAll('video').length > 1;
            const isMain = el.tagName === 'MAIN';

            if (isScrollable || isMultiVideo || isMain) {
              inShell = true;
            }
          }

          if (inShell) {
            if (el.dataset.rotbotCard) {
              delete el.dataset.rotbotCard;
            }
            if (el.dataset.rotbotShell !== '1') {
              el.dataset.rotbotShell = '1';
            }
          } else {
            if (el.dataset.rotbotShell) {
              delete el.dataset.rotbotShell;
            }
            if (el.dataset.rotbotCard !== '1') {
              el.dataset.rotbotCard = '1';
            }
          }

          el = el.parentElement;
        }
      }
    }

    function ensureTopbar() {
      if (!document.body || document.getElementById('rotbot-topbar')) {
        return;
      }
      const bar = document.createElement('div');
      bar.id = 'rotbot-topbar';

      const label = document.createElement('span');
      label.id = 'rotbot-topbar-label';
      label.textContent = 'rotbot';

      const btn = document.createElement('button');
      btn.id = 'rotbot-hide-btn';
      btn.type = 'button';
      btn.title = 'Hide rotbot';
      btn.textContent = '×';
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (window.rotbot && typeof window.rotbot.hide === 'function') {
          window.rotbot.hide();
        }
      });

      bar.appendChild(label);
      bar.appendChild(btn);
      document.body.appendChild(bar);
    }

    markVideoLayoutAncestors();
    ensureTopbar();
    enforcePlaybackState();

    if (!window.__rotbotInstalled) {
      window.__rotbotInstalled = true;

      const handleMediaEvent = (event) => {
        const target = event.target;
        if (!target || target.tagName !== 'VIDEO') {
          return;
        }
        if (
          !window.__rotbotAllowed ||
          (window.__rotbotUserPaused && target === window.__rotbotPausedVideo)
        ) {
          try {
            target.pause();
          } catch {}
          return;
        }
        if (target === getActiveVideo()) {
          if (window.__rotbotMuted) {
            try {
              target.muted = true;
            } catch {}
          } else {
            if (target.muted) {
              syncInstagramMuteButton();
            }
            unmuteVideo(target);
          }
        }
      };

      for (const eventName of ['play', 'playing', 'canplay', 'loadeddata', 'volumechange']) {
        document.addEventListener(eventName, handleMediaEvent, true);
      }

      document.addEventListener(
        'click',
        (event) => {
          if (!window.__rotbotAllowed) {
            return;
          }
          const target = event.target;
          if (!target || target.tagName !== 'VIDEO') {
            return;
          }
          if (
            target.closest('#rotbot-topbar') ||
            target.closest('[data-rotbot-comments="1"]')
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          if (typeof window.__rotbotTogglePause === 'function') {
            window.__rotbotTogglePause();
          }
        },
        true
      );

      let scheduled = false;
      const scheduleSync = () => {
        if (scheduled) {
          return;
        }
        scheduled = true;
        window.requestAnimationFrame(() => {
          scheduled = false;
          markVideoLayoutAncestors();
          ensureTopbar();
          enforcePlaybackState();
        });
      };

      const observer = new MutationObserver(scheduleSync);
      if (document.documentElement) {
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
        });
      }

      window.addEventListener('popstate', scheduleSync);
      document.addEventListener(
        'scroll',
        (event) => {
          const target = event.target;
          if (
            target &&
            typeof target.closest === 'function' &&
            target.closest('[data-rotbot-comments="1"]')
          ) {
            return;
          }
          scheduleSync();
        },
        true
      );
    }
  })();`;
}

const PLAY_ACTIVE_VIDEO_JS = `(() => {
  window.__rotbotAllowed = true;
  window.__rotbotUserPaused = false;
  window.__rotbotPausedVideo = null;
  if (typeof window.__rotbotEnforcePlayback === 'function') {
    window.__rotbotEnforcePlayback();
    return true;
  }

  const videos = Array.from(document.querySelectorAll('video'));
  if (videos.length === 0) {
    return false;
  }

  const vh = window.innerHeight || 568;
  let bestVideo = videos[0];
  let bestScore = -1;

  for (const video of videos) {
    const rect = video.getBoundingClientRect();
    const visibleHeight = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
    if (visibleHeight > bestScore) {
      bestScore = visibleHeight;
      bestVideo = video;
    }
  }

  for (const video of videos) {
    if (video !== bestVideo) {
      try {
        video.pause();
        video.muted = true;
      } catch {}
    }
  }

  try {
    bestVideo.defaultMuted = false;
    bestVideo.removeAttribute('muted');
    bestVideo.muted = false;
    bestVideo.volume = 1;
    const playPromise = bestVideo.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {});
    }
  } catch {}

  return true;
})();`;

const PAUSE_ALL_VIDEOS_JS = `(() => {
  window.__rotbotAllowed = false;
  window.__rotbotUserPaused = false;
  window.__rotbotPausedVideo = null;
  document.querySelectorAll('video').forEach((video) => {
    try {
      video.pause();
    } catch {}
  });
  return true;
})();`;

const TRIGGER_PAUSE_TOGGLE_JS = `(() => {
  if (typeof window.__rotbotTogglePause === 'function') {
    return window.__rotbotTogglePause();
  }
  return null;
})();`;

const NEXT_REEL_JS = `(() => {
  if (typeof window.__rotbotNavigateReel === 'function') {
    return window.__rotbotNavigateReel(1);
  }
  return false;
})();`;

const PREV_REEL_JS = `(() => {
  if (typeof window.__rotbotNavigateReel === 'function') {
    return window.__rotbotNavigateReel(-1);
  }
  return false;
})();`;

function buildSetMutedScript(muted, showMessage = true) {
  return `(() => {
    if (typeof window.__rotbotSetMuted === 'function') {
      return window.__rotbotSetMuted(${Boolean(muted)}, ${Boolean(showMessage)});
    }
    window.__rotbotMuted = ${Boolean(muted)};
    return window.__rotbotMuted;
  })();`;
}

const TRIGGER_LIKE_JS = `(() => {
  if (typeof window.__rotbotTriggerLike === 'function') {
    return window.__rotbotTriggerLike();
  }
  return null;
})();`;

const TRIGGER_SAVE_JS = `(() => {
  if (typeof window.__rotbotTriggerSave === 'function') {
    return window.__rotbotTriggerSave();
  }
  return null;
})();`;

function buildSetCommentsOpenScript(open) {
  return `(() => {
    if (typeof window.__rotbotSetCommentsOpen === 'function') {
      return window.__rotbotSetCommentsOpen(${Boolean(open)});
    }
    return false;
  })();`;
}

module.exports = {
  INJECTED_CSS,
  COMMENTS_MODE_CSS,
  buildInstallGuardScript,
  PLAY_ACTIVE_VIDEO_JS,
  PAUSE_ALL_VIDEOS_JS,
  TRIGGER_PAUSE_TOGGLE_JS,
  NEXT_REEL_JS,
  PREV_REEL_JS,
  buildSetMutedScript,
  TRIGGER_LIKE_JS,
  TRIGGER_SAVE_JS,
  buildSetCommentsOpenScript,
};
