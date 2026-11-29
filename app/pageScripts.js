'use strict';

const INJECTED_CSS = `
  html.rotbot-reels-view,
  html.rotbot-reels-view body {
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

  /* Hide extra desktop Instagram chrome when viewing Reels */
  html.rotbot-reels-view nav,
  html.rotbot-reels-view header,
  html.rotbot-reels-view footer,
  html.rotbot-reels-view div[role="tablist"] {
    display: none !important;
  }

  html.rotbot-reels-view main {
    margin: 0 !important;
    padding: 0 !important;
    width: 100vw !important;
    max-width: 100vw !important;
  }

  html.rotbot-reels-view ::-webkit-scrollbar {
    display: none !important;
  }
`;

function buildInstallGuardScript(initialAllowed) {
  return `(() => {
    window.__rotbotAllowed = ${Boolean(initialAllowed)};

    function syncReelsClass() {
      const isReels = window.location.pathname.startsWith('/reels');
      document.documentElement.classList.toggle('rotbot-reels-view', isReels);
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

    syncReelsClass();
    ensureTopbar();

    if (!window.__rotbotInstalled) {
      window.__rotbotInstalled = true;

      document.addEventListener(
        'play',
        (event) => {
          const target = event.target;
          if (!window.__rotbotAllowed && target && target.tagName === 'VIDEO') {
            target.pause();
          }
        },
        true
      );

      const observer = new MutationObserver(() => {
        syncReelsClass();
        ensureTopbar();
      });

      if (document.documentElement) {
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
        });
      }

      window.addEventListener('popstate', syncReelsClass);
    }

    if (!window.__rotbotAllowed) {
      document.querySelectorAll('video').forEach((video) => {
        try {
          video.pause();
        } catch {}
      });
    }
  })();`;
}

const PLAY_ACTIVE_VIDEO_JS = `(() => {
  window.__rotbotAllowed = true;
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
      } catch {}
    }
  }

  try {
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
  document.querySelectorAll('video').forEach((video) => {
    try {
      video.pause();
    } catch {}
  });
  return true;
})();`;

module.exports = {
  INJECTED_CSS,
  buildInstallGuardScript,
  PLAY_ACTIVE_VIDEO_JS,
  PAUSE_ALL_VIDEOS_JS,
};
