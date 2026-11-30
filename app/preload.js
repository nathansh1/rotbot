'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rotbot', {
  hide: () => ipcRenderer.send('rotbot:hide'),
  closeComments: () => ipcRenderer.send('rotbot:close-comments'),
  reportStatEvent: (payload) => ipcRenderer.send('rotbot:stats-event', payload),
});

const EARLY_BOOT_CSS = `
  html.rotbot-reels-view,
  html.rotbot-reels-view body {
    background-color: #000 !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow-x: hidden !important;
  }

  /* Keep page blacked out (with layout intact for React/IntersectionObserver) until video-only mode is active */
  html.rotbot-reels-view:not(.rotbot-reels-pure) body > *:not(#rotbot-topbar) {
    visibility: hidden !important;
    opacity: 0 !important;
  }
`;

function applyEarlyReelsMask() {
  const root = document.documentElement;
  if (!root) {
    return false;
  }

  if (window.location.pathname.startsWith('/reels')) {
    root.classList.add('rotbot-reels-view');
  }

  if (!document.getElementById('rotbot-boot-mask')) {
    const style = document.createElement('style');
    style.id = 'rotbot-boot-mask';
    style.textContent = EARLY_BOOT_CSS;
    root.appendChild(style);
  }

  return true;
}

if (!applyEarlyReelsMask()) {
  const bootObserver = new MutationObserver(() => {
    if (applyEarlyReelsMask()) {
      bootObserver.disconnect();
    }
  });
  bootObserver.observe(document, { childList: true, subtree: true });
}
