# Rotbot State Machines & Reachability Audit

This document catalogs all explicit and implicit state machines in `rotbot`, specifies their states, invariants, and transition tables, documents the confirmed reachable invalid states and transitions discovered during the audit (including concurrency, async interleaving, and retry scenarios) with evidence, and tracks the prioritized fix issues and regression tests.

---

## Overview of State Machines

| ID | State Machine | Type | Primary Files |
| --- | --- | --- | --- |
| **SM-1** | Daemon & HTTP Control Server Lifecycle | Explicit (`lifecycleState`) + Implicit | `app/server.js`, `app/main.js`, `app/windowController.js`, `lib/daemon.js`, `lib/client.js` |
| **SM-2** | Overlay Window Visibility, Auth Routing, Layout & Global Shortcuts | Explicit controller (`createWindowController`) | `app/windowController.js`, `app/main.js` |
| **SM-3** | Multi-Session & Agent Hook Orchestration | Explicit (`activeSessions`) + Implicit | `app/server.js`, `bin/cli.js`, `lib/agents/opencode.js` |
| **SM-4** | Renderer Playback, Mute & Comments DOM | Implicit (`window.__rotbot*` & CSS classes) | `app/pageScripts.js`, `app/preload.js` |
| **SM-5** | Persistent User Preferences (`enabled`, `muted`) | Explicit (`~/.rotbot/state.json` + lockfile) | `lib/state.js`, `bin/cli.js`, `app/main.js`, `app/server.js` |
| **SM-6** | Agent Hook / Plugin Installation Lifecycle | Implicit (filesystem-backed) | `lib/hooks.js`, `lib/agents/*.js`, `bin/cli.js` |
| **SM-7** | Watch Turn & Lifetime Stats Lifecycle | Explicit (`activeTurn` + `~/.rotbot/stats.json`) | `lib/stats.js`, `app/windowController.js`, `app/pageScripts.js`, `app/server.js`, `bin/cli.js` |

---

## SM-1: Daemon & HTTP Control Server Lifecycle

### State Variables
- **HTTP server level** (`app/server.js`):
  - `lifecycleState: 'created' | 'listening' | 'shutting_down' | 'closed'`
  - `terminalCallbackFired: boolean` (single-shot guard for `onShutdown` / `onLogout`)
  - `mutationChain: Promise<void>` (serializes `/mode`, `/mute`, `/show`, `/hide`, and non-forced `/shutdown`)
  - `enabled: boolean`, `muted: boolean`, `isVisible: boolean`
  - `idleTimer: Timeout | null`
  - `activeSessions: Set<string>`
- **Process / controller level** (`app/windowController.js`, `app/main.js`, `lib/daemon.js`):
  - Electron single-instance lock (`app.requestSingleInstanceLock()` / `app.releaseSingleInstanceLock()`)
  - `isLogoutOnly` (`--logout` one-shot helper mode)
  - `isQuitting: boolean`, `storageCleared: boolean`, `quitFinalized: boolean`

### States
1. **`STOPPED`**: No Electron daemon running; `127.0.0.1:42069` refuses connections (`ECONNREFUSED`).
2. **`STARTING`**: Electron spawned (`spawnElectron`), creating `BrowserWindow`, refreshing `state.json`, and binding HTTP server; `/health` not yet answering.
3. **`RUNNING_HIDDEN`**: `lifecycleState === 'listening'`, `isVisible === false`, `idleTimer` armed (when `idleTimeoutMs > 0`).
4. **`RUNNING_VISIBLE`**: `lifecycleState === 'listening'`, `isVisible === true`, `idleTimer === null`.
5. **`DRAINING_SHUTDOWN`**: `lifecycleState === 'shutting_down'`; `/health` and all endpoints immediately return `503 Service Unavailable`; `idleTimer` cleared and cannot re-arm; `onShutdown()` runs once, releases single-instance lock, closes server (`closeIdleConnections()`), and calls `app.quit()`.
6. **`DRAINING_LOGOUT`**: `lifecycleState === 'shutting_down'`; awaits in-flight mutations, awaits `onBeforeLogout()` (hides window, clears `persist:rotbot` storage & cache) **before** sending `200 { ok: true, loggedOut: true }`, then invokes `onLogout()` once to release lock, close server, and quit.
7. **`CLOSED`**: `lifecycleState === 'closed'`; `idleTimer` permanently cleared, server closed.
8. **`LOGOUT_HELPER`** (standalone): Short-lived Electron process (`--logout`) spawned when daemon is `STOPPED` or returned `503` during logout.

### Invariants
- **I1.1 (Single Live Instance)**: At most one daemon owns the single-instance lock and listens on `HOST:PORT`; the lock is released before `app.quit()` so immediate restarts succeed.
- **I1.2 (Idle Timer Exclusivity)**: `idleTimer !== null` if and only if `lifecycleState === 'listening'`, `isVisible === false`, and `idleTimeoutMs > 0`. Never armed while visible, `shutting_down`, or `closed`.
- **I1.3 (Terminal Monotonicity)**: Once `shutting_down` or `closed`:
  - `GET /health` returns `503` (so `checkHealth()` returns `false`).
  - All other endpoints return `503` without mutating state or re-arming `idleTimer`.
  - `onShutdown` / `onLogout` fires at most once across HTTP requests and idle timers (`terminalCallbackFired`).
- **I1.4 (Logout Durability)**: `POST /logout` awaits `onBeforeLogout()` (storage/cache clear) before returning `200`, and `ensureStorageCleared()` runs even if `isQuitting` was already set. If `POST /logout` returns `503` or fails, `logoutDaemon()` waits for exit and runs the standalone `--logout` helper.
- **I1.5 (Stop/Logout Completion)**: `stopDaemon()` and `logoutDaemon()` await `waitForShutdown()` before returning, and `control.close()` invokes `server.closeIdleConnections()` to avoid keep-alive shutdown stalls.

### Transition Table

| From State | Event / Trigger | Guard | Action | To State |
| --- | --- | --- | --- | --- |
| `STOPPED` | `ensureRunning()` | `!checkHealth()` | `spawnElectron({ show })`, `waitForHealth()`, deliver `/show` if `show` | `STARTING` -> `RUNNING_*` |
| `STOPPED` | `logoutDaemon()` | `!checkHealth()` | `runElectronLogoutHelper()` (`--logout`) | `LOGOUT_HELPER` -> `STOPPED` |
| `STARTING` | `controlServer.start()` succeeds | — | Re-read `state.json`, set `lifecycleState = 'listening'`, arm idle timer if hidden | `RUNNING_HIDDEN` / `RUNNING_VISIBLE` |
| `STARTING` | `controlServer.start()` throws `EADDRINUSE` | — | `markQuitting()`, `app.quit()` | `STOPPED` |
| `RUNNING_HIDDEN` | `POST /show` (serialized) | `enabled \|\| focus` | Clear idle timer, `isVisible = true`, `await onShow(...)` | `RUNNING_VISIBLE` |
| `RUNNING_HIDDEN` | `POST /show` (serialized) | `!enabled && !focus` | Track `session_id`, reset idle timer | `RUNNING_HIDDEN` |
| `RUNNING_HIDDEN` | `idleTimer` fires | `listening && !isVisible` | `lifecycleState = 'shutting_down'`, `triggerTerminalCallback(onShutdown)` | `DRAINING_SHUTDOWN` |
| `RUNNING_VISIBLE` | `POST /hide` (serialized) / `ipc 'rotbot:hide'` / `win.close` | — | `isVisible = false`, `await onHide(...)`, arm idle timer | `RUNNING_HIDDEN` |
| `RUNNING_VISIBLE` | `POST /mode { enabled: false }` (serialized) | — | Persist `enabled = false`, `isVisible = false`, `await onHide()`, arm idle timer | `RUNNING_HIDDEN` |
| `RUNNING_*` | `POST /shutdown { force: true }` | `listening` | `lifecycleState = 'shutting_down'`, clear sessions & idle timer, `triggerTerminalCallback(onShutdown)` | `DRAINING_SHUTDOWN` |
| `RUNNING_*` | `POST /shutdown { session_id }` (serialized) | `activeSessions.size === 0` after delete | `lifecycleState = 'shutting_down'`, clear idle timer, `triggerTerminalCallback(onShutdown)` | `DRAINING_SHUTDOWN` |
| `RUNNING_*` | `POST /shutdown { session_id }` (serialized) | `activeSessions.size > 0` after delete | Delete session, re-arm idle timer if hidden | `RUNNING_*` |
| `RUNNING_*` | `POST /logout` | `listening` | `lifecycleState = 'shutting_down'`, clear sessions & idle timer, wait for `mutationChain`, `await onBeforeLogout()`, respond `200`, `triggerTerminalCallback(onLogout)` | `DRAINING_LOGOUT` |
| `DRAINING_*` | Any HTTP request | — | Respond `503 { ok: false, shuttingDown: true }` | `DRAINING_*` |
| `DRAINING_*` | `controlServer.close()` + `app.quit()` | — | `lifecycleState = 'closed'`, release single-instance lock, close idle connections & server, quit Electron | `CLOSED` -> `STOPPED` |

---

## SM-2: Overlay Window Visibility, Auth Routing, Layout & Global Shortcuts

### State Variables (`app/windowController.js`)
- `isWindowVisible: boolean`, `isUserMuted: boolean`, `isCommentsOpen: boolean`, `isQuitting: boolean`
- `hasExplicitVisibilityAction: boolean` (prevents stale `ready-to-show` auto-show after hide/off/quit)
- `pendingSecondInstanceShow: boolean` (buffers `--show` arriving before `mainWindow` exists)
- `visibilityEpoch: number` (monotonic cancellation token for superseded async `showWindow`/`hideWindow`)
- `registeredShortcuts: Set<string>` (exact set of accelerators registered with `globalShortcut`)
- `cssInjectedForCurrentDoc: boolean` (reset on `did-navigate`, preventing CSS duplication on `did-navigate-in-page`)
- `actionChain: Promise<void>` (serializes all async transitions)

### Composite States
1. **`UNINITIALIZED`**: `mainWindow === null`.
2. **`HIDDEN`**: `isWindowVisible === false`, `mainWindow.isVisible() === false`, `isCommentsOpen === false`, `registeredShortcuts.size === 0`, `webContents.audioMuted === true`, renderer `__rotbotAllowed === false`.
3. **`VISIBLE_AUTH`**: `isWindowVisible === true`, `!loggedIn || isAuthPathname(pathname)`, size `400×680`, `isCommentsOpen === false`, `registeredShortcuts.size === 0`.
4. **`VISIBLE_REELS_COMPACT`**: `isWindowVisible === true`, `loggedIn && pathname.startsWith('/reels')`, `isCommentsOpen === false`, size `320×568`, `registeredShortcuts.size > 0`, `audioMuted === isUserMuted`.
5. **`VISIBLE_REELS_COMMENTS`**: `isWindowVisible === true`, `loggedIn && pathname.startsWith('/reels')`, `isCommentsOpen === true`, size `620×568` (right-anchored), `registeredShortcuts.size > 0`, `audioMuted === isUserMuted`.
6. **`QUITTING`**: `isQuitting === true`, shortcuts unregistered, no further `show()`/`loadURL()`/bounds updates permitted.

### Invariants
- **I2.1 (Visibility Coherence)**: `isWindowVisible === mainWindow.isVisible() === controlServer.isVisible() === renderer.__rotbotAllowed` after any settled transition.
- **I2.2 (Audio Safety While Hidden)**: Whenever `isWindowVisible === false` (including at `BrowserWindow` creation even with `--show`), `webContents.isAudioMuted() === true`.
- **I2.3 (Shortcut Containment)**: Global shortcuts (`Ctrl+Alt+P/M/Down/Up/L/S/C`) are registered only in `VISIBLE_REELS_COMPACT` / `VISIBLE_REELS_COMMENTS` and unregistered immediately on hide, auth expiry, non-Reels route, or quit. Only successfully registered accelerators are tracked and unregistered.
- **I2.4 (Comments Geometry & Route Guard)**: `isCommentsOpen === true` is only valid in `VISIBLE_REELS_COMMENTS` (`loggedIn`, `/reels*`, width `620px`). Hiding, auth expiry, or leaving `/reels` resets `isCommentsOpen = false` and restores non-comments bounds.
- **I2.5 (Auth Checkpoint Preservation)**: When `loggedIn && isAuthPathname(pathname)` (`/challenge/`, `/consent/`, `/accounts/`, `/oauth/`), neither `syncAuthRouteAndSize()` nor `showWindow()` force-redirects to `/reels/`.
- **I2.6 (CSS Idempotency)**: `INJECTED_CSS` and `COMMENTS_MODE_CSS` are inserted once per full document navigation (`did-navigate`), not duplicated on `did-navigate-in-page` Reel scrolls.
- **I2.7 (Transition Serialization & Superseding)**: All async transitions run through `actionChain`, and `showWindow`/`hideWindow` check `visibilityEpoch` + `isQuitting` after every `await` so cancelled operations cannot flash or hide a superseded state.

### Transition Table

| From State | Event / Trigger | Guard | Action | To State |
| --- | --- | --- | --- | --- |
| `UNINITIALIZED` | `second-instance` with `--show` | `!isQuitting` | Set `pendingSecondInstanceShow = true` | `UNINITIALIZED` (pending) |
| `UNINITIALIZED` | `createWindow()` + `onWindowCreated()` | — | Create hidden muted window; if `pendingSecondInstanceShow`, invoke `showWindow({ focus: true })` | `HIDDEN` (or `VISIBLE_*`) |
| `HIDDEN` | `ready-to-show` | `showOnStart && !hasExplicitVisibilityAction && !isQuitting && !isWindowVisible` | `showWindow({ focus: true })` | `VISIBLE_*` |
| `HIDDEN` | `showWindow({ focus })` | `!isQuitting` | Increment `visibilityEpoch`, serialize: check auth + pathname; preserve auth checkpoints; size & load URL if needed; show/showInactive; register shortcuts & play only on `/reels` | `VISIBLE_AUTH` or `VISIBLE_REELS_COMPACT` |
| `VISIBLE_*` | `hideWindow()` / `win.close` / `ipc 'rotbot:hide'` | — | Increment `visibilityEpoch`, immediately mark hidden & unregister shortcuts, serialize: close comments, mute audio, `PAUSE_ALL_VIDEOS_JS`, `win.hide()` if epoch still current | `HIDDEN` |
| `VISIBLE_AUTH` | Navigation to `/reels*` | `loggedIn` | Resize `320×568`, register shortcuts, inject guard | `VISIBLE_REELS_COMPACT` |
| `VISIBLE_REELS_*` | Navigation / cookie expiry (`!loggedIn` or `isAuthPathname`) | — | Close comments, unregister shortcuts, resize `400×680`, redirect to `LOGIN_URL` if `!loggedIn && /reels*` | `VISIBLE_AUTH` |
| `VISIBLE_REELS_COMPACT` | `Ctrl+Alt+C` (`toggleComments`) | `isWindowVisible && loggedIn && /reels*` | Serialized: `isCommentsOpen = true`, resize `620×568` right-anchored, `setCommentsOpen(true)` | `VISIBLE_REELS_COMMENTS` |
| `VISIBLE_REELS_COMMENTS` | `Ctrl+Alt+C` or `ipc 'rotbot:close-comments'` | — | Serialized: `isCommentsOpen = false`, `setCommentsOpen(false)`, resize `320×568` right-anchored | `VISIBLE_REELS_COMPACT` |
| `ANY` | `prepareLogout()` / `shutdownApp()` / `logoutAndQuit()` | — | Set `isQuitting = true`, advance `visibilityEpoch`, hide window, clear storage (on logout, idempotent even if `isQuitting` already set), release single-instance lock, close server, quit | `QUITTING` |

---

## SM-3: Multi-Session & Agent Hook Orchestration

### State Variables
- `activeSessions: Set<string>` in `app/server.js`
- `ownerSessionId: string | null` & `manualFocusOpen: boolean` in `app/server.js` (exclusive display ownership lease)
- Spawn lockfile (`~/.rotbot/spawn-<port>.lock`) in `lib/daemon.js`
- Hook bridges: Claude (`lib/hooks.js`), Gemini/Codex/Antigravity/Cursor (`bin/cli.js`), OpenCode (`lib/agents/opencode.js`)

### States per Session ID
1. **`UNKNOWN`**: `sessionId` not in `activeSessions`.
2. **`ACTIVE`**: `sessionId` present in `activeSessions` (added by `/register` or `/show`).
3. **`ACTIVE_OWNER`**: `sessionId` is in `activeSessions` AND `ownerSessionId === sessionId` while `isVisible === true`.
4. **`ENDED`**: Removed from `activeSessions` via `/shutdown`.

### Invariants
- **I3.1 (No Zombie Resurrection)**: `POST /hide` does NOT add `session_id` to `activeSessions`, so an out-of-order `POST /hide` arriving after `POST /shutdown` never resurrects an ended session.
- **I3.2 (Multi-Session Preservation)**: Non-forced `POST /shutdown { session_id }` only quits the daemon when `activeSessions.size === 0` after removing `session_id` (serialized behind in-flight `/show` mutations).
- **I3.3 (Zero Hook Failure / Clean Output)**: `rotbot ensure-running` and `rotbot hook` always exit `0` and emit only their required stdout format (`silent`, `json`, `cursor`).
- **I3.4 (Daemon Recovery & Single-Spawn Fan-Out)**: `rotbot hook show` retries `ensureRunning` + `/show` on `503`/connection error; OpenCode's `chat.message` plugin falls back to detached `rotbot hook show`; `ensureRunning()` coordinates cold-start spawns via an atomic port-scoped lockfile (`spawn-<port>.lock`) so parallel agents/subagents spawn only one Electron instance.
- **I3.5 (Exclusive Display Ownership & Manual Turn Dismiss)**: While the overlay is visible for `ownerSessionId` (session `A`):
  - Another session (`B !== A`) or anonymous hook (`null`) CANNOT alter, refocus, unpause, or hide the overlay (`POST /show` and `POST /hide` return `200 { ignored: true }`).
  - Repeated `POST /show` from the same `ownerSessionId` (`A`, e.g., Antigravity `PreInvocation` tool calls) or repeated anonymous `/show` while visible is a no-op (`alreadyVisible: true`) and does NOT re-run `PLAY_ACTIVE_VIDEO_JS` or disturb user pause.
  - Clicking topbar `×` or closing the window during an agent turn calls `hideWindow({ userDismissed: true })` → `markVisible(false, { userDismissed: true })`, setting `dismissedSessionId = ownerSessionId` (or `dismissedAnonymous = true`). Subsequent non-focus `POST /show` calls (including repeated `PreInvocation` tool calls and subagents) are suppressed (`{ dismissed: true }`) until that turn ends (`POST /hide` or `POST /shutdown` from `dismissedSessionId`), or the user explicitly runs `rotbot start`/`init` (`focus: true`) or `rotbot on`. Clicking `×` on a manually-focused window (`manualFocusOpen`) does NOT suppress future agent turns.
  - If `ownerSessionId` exits via `POST /shutdown` while other sessions remain in `activeSessions`, ownership is released (`ownerSessionId = null`) and the overlay hides so it cannot remain stuck on a dead owner.
  - Explicit user actions (`rotbot off`, `rotbot stop`, topbar `×`, `POST /hide { force: true }`) always release ownership and hide.

### Transition Table

| Session State | Event | Action | Next State |
| --- | --- | --- | --- |
| `UNKNOWN` | `POST /register { session_id }` | `activeSessions.add(session_id)` | `ACTIVE` |
| `UNKNOWN` / `ACTIVE` | `POST /show { session_id }` when hidden (`!isVisible \|\| ownerSessionId === null`) | `activeSessions.add(session_id)`, `ownerSessionId = session_id`, `onShow()` | `ACTIVE_OWNER` |
| `UNKNOWN` / `ACTIVE` | `POST /show { session_id }` while another session owns overlay (`ownerSessionId !== session_id`, `!focus`) | `activeSessions.add(session_id)`; ignore show (`onShow` NOT called) | `ACTIVE` |
| `ACTIVE_OWNER` | `POST /show { session_id }` while already visible (`!focus`) | No-op (`alreadyVisible: true`; preserves pause & window state) | `ACTIVE_OWNER` |
| `UNKNOWN` / `ACTIVE` / `ENDED` | `POST /hide { session_id }` while another session owns overlay (`!force`) | Ignore hide (`onHide` NOT called; do NOT add to `activeSessions`) | unchanged |
| `ACTIVE_OWNER` | `POST /hide { session_id }` | `ownerSessionId = null`, `markVisible(false)`, `onHide()` | `ACTIVE` |
| `ACTIVE_OWNER` | `POST /shutdown { session_id }` (other sessions remain) | `activeSessions.delete(session_id)`, `ownerSessionId = null`, `markVisible(false)`, `onHide()` | `ENDED` |
| `ACTIVE` / `ACTIVE_OWNER` | `POST /shutdown { session_id }` (last session) | `activeSessions.delete(session_id)`, `ownerSessionId = null`, shutdown daemon | `ENDED` |
| `ANY` | `POST /shutdown { force: true }` or `POST /logout` | `activeSessions.clear()`, `ownerSessionId = null`, shutdown/logout daemon | `ENDED` (all) |

---

## SM-4: Renderer Playback, Mute & Comments DOM

### State Variables (`app/pageScripts.js`, `app/preload.js`)
- `window.__rotbotAllowed: boolean`, `window.__rotbotMuted: boolean`
- `window.__rotbotUserPaused: boolean`, `window.__rotbotPausedVideo: HTMLVideoElement | null`
- `window.__rotbotCommentsOpen: boolean`, `window.__rotbotCommentsGen: number`
- `window.__rotbotCommentsVideo: HTMLVideoElement | null`, `window.__rotbotCommentsPath: string | null`
- `window.__rotbotSawPanelForCurrentVideo: boolean`
- `window.__rotbotCommentsFollowTimer: number | null`, `window.__rotbotCommentsOpenNextTimer: number | null`
- `document.documentElement` classes: `rotbot-reels-view`, `rotbot-reels-pure`, `rotbot-comments-open`

### States
- **Playback sub-machine**: `DISALLOWED`, `PLAYING_UNMUTED`, `PLAYING_MUTED`, `USER_PAUSED`.
- **Comments DOM sub-machine**: `CLOSED`, `OPEN_WAITING_PANEL`, `OPEN_ATTACHED`.

### Invariants
- **I4.1 (Single Active Video)**: When `PLAYING_*`, at most one `<video>` (most visible) is playing; every non-active `<video>` is paused and muted — including in `handleMediaEvent` when an off-screen video fires `play`/`playing`.
- **I4.2 (Mute Fidelity)**: `PLAY_ACTIVE_VIDEO_JS` (including its pre-guard fallback) respects `window.__rotbotMuted`.
- **I4.3 (Idempotent Comments Open/Close)**: `__rotbotSetCommentsOpen(true)` does not click Comment if a panel is already open; `__rotbotSetCommentsOpen(false)` only clicks the Comment button as fallback if a comments panel is still present after `closeOpenCommentsDialog()` returns `false`.
- **I4.4 (Timer Cancellation)**: Both `__rotbotCommentsFollowTimer` and `__rotbotCommentsOpenNextTimer` are cleared and generation-checked (`__rotbotCommentsGen`) on every open/close/reschedule.
- **I4.5 (Sticky User Pause Per Reel)**: Once `window.__rotbotUserPaused === true`, all `<video>` elements stay paused across media events (`play`/`playing`), guard re-injection, same-Reel React `<video>` node replacement, failed navigation (e.g., Prev at first Reel), and repeated `POST /show` while already visible — until the user explicitly unpauses (`Click` / `Ctrl+Alt+P`), scrolls/navigates to a different Reel, or the overlay hides/stops (`PAUSE_ALL_VIDEOS_JS`) and returns via a fresh `HIDDEN -> VISIBLE` show (unpaused is the default on start).

### Transition Table (Playback & Comments)

| Sub-machine | From State | Event | Guard | Action | To State |
| --- | --- | --- | --- | --- | --- |
| Playback | `ANY` | `PAUSE_ALL_VIDEOS_JS` (on hide/stop) | — | `__rotbotAllowed = false`, reset `__rotbotUserPaused = false`, pause all videos | `DISALLOWED` |
| Playback | `DISALLOWED` | `PLAY_ACTIVE_VIDEO_JS` (fresh `HIDDEN -> VISIBLE`) | — | `__rotbotAllowed = true`, `__rotbotUserPaused = false`, enforce playback respecting `__rotbotMuted` | `PLAYING_UNMUTED` or `PLAYING_MUTED` |
| Playback | `PLAYING_*` | Click video / `Ctrl+Alt+P` | `__rotbotAllowed` | `__rotbotUserPaused = true`, record paused video/path/src, pause all videos | `USER_PAUSED` |
| Playback | `USER_PAUSED` | Click video / `Ctrl+Alt+P` | `__rotbotAllowed` | Clear `__rotbotUserPaused = false`, sync mute, `active.play()` | `PLAYING_*` |
| Playback | `USER_PAUSED` | Scroll / `Ctrl+Alt+Down/Up` to a different Reel | `pathChanged \|\| scrolledToDifferentVideo \|\| canMove` | Clear `__rotbotUserPaused = false`, play new active Reel | `PLAYING_*` |
| Playback | `USER_PAUSED` | Media `play`/`playing`, same-Reel DOM swap, guard re-inject, failed Prev at Reel #1, or repeated `/show` while visible | Same Reel (`__rotbotUserPaused`) | Re-bind paused video if replaced; keep all videos paused | `USER_PAUSED` |
| Playback | `PLAYING_*` | Off-screen video fires `play`/`playing` | `target !== getActiveVideo()` | `target.pause()`, `target.muted = true` | `PLAYING_*` |
| Comments | `CLOSED` | `__rotbotSetCommentsOpen(true)` | — | Increment `__rotbotCommentsGen`, cancel timers, click Comment button only if `!findCommentsPanel()` | `OPEN_WAITING_PANEL` |
| Comments | `OPEN_WAITING_PANEL` | `markVideoLayoutAncestors()` finds panel | `panel !== null` | Mark `data-rotbot-comments="1"`, bind close listener, `__rotbotSawPanelForCurrentVideo = true` | `OPEN_ATTACHED` |
| Comments | `OPEN_ATTACHED` | User scrolls to new Reel or panel dismissed | `__rotbotCommentsOpen` | Debounce 180ms (`__rotbotCommentsFollowTimer`), close old dialog, schedule tracked 60ms `__rotbotCommentsOpenNextTimer` guarded by `__rotbotCommentsGen` | `OPEN_WAITING_PANEL` |
| Comments | `OPEN_*` | User clicks dialog `×` -> IPC `close-comments` -> `__rotbotSetCommentsOpen(false)` | — | Increment `__rotbotCommentsGen`, cancel timers, close dialog only if `findCommentsPanel()` still exists, clear markers | `CLOSED` |

---

## SM-5: Persistent User Preferences (`~/.rotbot/state.json`)

### State Variables
- Disk file `~/.rotbot/state.json`: `{ enabled: boolean, muted: boolean }` (default `{ enabled: true, muted: false }`)
- Lockfile `~/.rotbot/state.json.lock` (`fs.openSync(..., 'wx')` with stale-lock recovery)
- Daemon live state: `controlServer` (`enabled`, `muted`) + `windowController` (`isUserMuted`)

### Invariants
- **I5.1 (Atomic, Serializable Updates)**: `setEnabled()` and `setMuted()` execute through `updateState()` under `withStateLock()`, preventing cross-process lost updates between sibling fields.
- **I5.2 (Disk-Daemon Consistency)**: `app/main.js` re-reads `state.json` right before creating and starting `controlServer` (after `await createWindow()`), and `onMuteChange` returns the `applyMuteState` promise so `POST /mute` awaits completion.
- **I5.3 (Accurate Status Reporting)**: `rotbot status` queries `getHealth()` and uses the live daemon's `enabled`/`muted` state when running (falling back to disk when stopped).
- **I5.4 (No Temp-File Leaks)**: Atomic writes in `lib/state.js`, `lib/hooks.js`, and `lib/agents/opencode.js` use unique random temp suffixes and unlink temp files on error.

---

## SM-6: Agent Hook / Plugin Installation Lifecycle

### States per Agent (`claude`, `gemini`, `antigravity`, `codex`, `cursor`, `opencode`)
1. **`UNDETECTED`**: Neither config file nor parent agent directory exists.
2. **`DETECTED_UNCONFIGURED`**: Agent directory/config detected (`isDetected() === true`), no valid rotbot hooks/plugin installed (`isInstalled() === false`).
3. **`CONFIGURED`**: Valid rotbot hooks/plugin present (`isInstalled() === true`).
4. **`UNMANAGED_CONFLICT`** (OpenCode only): `~/.config/opencode/plugins/rotbot.js` exists without `// Managed by rotbot` marker; `install()` throws and `uninstall()` refuses to delete.
5. **`MALFORMED_CONFIG`** (JSON agents): Config file contains invalid JSON or non-object root; `readSettingsFile()` throws to prevent clobbering user config.

### Invariants
- **I6.1 (Idempotency)**: Running `install()` twice produces `added === 0` on the second call and preserves all non-rotbot user settings/hooks.
- **I6.2 (Surgical Removal)**: `uninstall()` removes only rotbot-managed hooks/plugins and preserves sibling user hooks.
- **I6.3 (Non-Empty Config Detection)**: `antigravity.isInstalled()` requires `rotbot` to be a non-empty object (`Object.keys(entry).length > 0`).

---

## SM-7: Watch Turn & Lifetime Stats Lifecycle

### State Variables
- Main process (`app/windowController.js`): `activeTurn: { sessionId, startedAt, pausedAt, accumulatedPausedMs, reelKeys: Set<string> } | null`
- Renderer (`app/pageScripts.js`): `__rotbotReelDwellTimer`, `__rotbotPendingReelKey`, `__rotbotLastCountedReelKey`
- Persisted store (`lib/stats.js`): `~/.rotbot/stats.json` (lockfile-protected atomic writes, daily buckets + lifetime rollups)

### States
1. **`IDLE`** (`activeTurn === null`): Hidden or on auth/login/challenge routes. No rot time accrues.
2. **`WATCHING_ACTIVE`** (`activeTurn !== null && pausedAt === null`): Overlay visible on `/reels`, active rot time accruing, 500ms Reel dwell timer enabled.
3. **`WATCHING_PAUSED`** (`activeTurn !== null && pausedAt !== null`): Overlay visible on `/reels`, user paused; turn wall-clock duration continues for `longestCook`, while `activeMs` pauses until unpause.

### Invariants
- **I7.1 (Auth Exclusion)**: Viewing `/accounts/login`, `/challenge/`, or `/consent/` never starts a watch turn or records Reels/likes/saves.
- **I7.2 (Single-Finalize Guarantee)**: `finalizeTurnIfActive()` clears `activeTurn = null` before persisting, so overlapping hide/auth-loss/shutdown/quit calls never double-record a turn.
- **I7.3 (Dwell Deduplication)**: A Reel increments `reelsWatched` only after staying active and unpaused for ≥ 500ms and differing from `__rotbotLastCountedReelKey`.
- **I7.4 (Atomic Cross-Process Persistence)**: Concurrent writes to `~/.rotbot/stats.json` are serialized via `${statsPath}.lock` + unique atomic temp files, and `GET /stats` exposes the in-progress turn delta for live `rotbot stats` merging.

---

## Confirmed Reachable Invalid States & Transitions (Audit Evidence)

Every bug below was confirmed reachable in the pre-fix codebase via concrete execution, concurrency, or retry traces, and is now fixed with regression tests.

### Bug 1.1 — Daemon Answered `200 /health` & Accepted Requests While Shutting Down or Logging Out
- **Severity:** P0 (Critical)
- **Pre-Fix Evidence:** `app/server.js:118-126, 229-283`; `app/main.js:523-573`; `lib/daemon.js:37-62`
- **Reachability Trace:** Session 1 sent `POST /shutdown { session_id: 's1' }` -> `shutdownApp()` awaited `hideWindow()` before `controlServer.close()`. During that window, Session 2's `rotbot ensure-running` got `200` from `/health` and `200` from `/register`, then the daemon quit out from under Session 2.

### Bug 1.2 — Concurrent Shutdown/Logout Invoked Terminal Callbacks Twice & Silently Skipped Session Clearing
- **Severity:** P0 (Critical)
- **Pre-Fix Evidence:** `app/server.js:86-95, 229-283`; `app/main.js:523-573`
- **Reachability Trace:** Idle timer or `POST /shutdown` set `isQuitting = true` in `shutdownApp()`. A concurrent `POST /logout` returned `200 { ok: true, loggedOut: true }`, while `logoutAndQuit()` hit `if (isQuitting) return;` and silently skipped `clearStorageData()`/`clearCache()`. Concurrent `/shutdown` requests also fired `onShutdown()` more than once.

### Bug 1.3 — Idle Timer Re-Armed After `shutdown`, `logout`, or `control.close()` (Plus Keep-Alive Close Stall)
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `app/server.js:81-99, 150, 170, 182, 207, 263, 299-304`
- **Reachability Trace:** An in-flight `/register`, `/hide`, `/mode`, or `/mute` finishing after `shutdown`/`logout`/`close()` called `scheduleIdleTimer()` without checking lifecycle state, re-arming a zombie timer. Additionally, `server.close()` waited up to 5s on idle HTTP/1.1 keep-alive connections without calling `server.closeIdleConnections()`.

### Bug 1.4 — `POST /logout` Responded Before Clearing Storage; `stopDaemon()` / `logoutDaemon()` Returned Before Exit
- **Severity:** P0 (Critical)
- **Pre-Fix Evidence:** `app/server.js:229-242`; `lib/daemon.js:64-114`; `app/main.js:546-573`
- **Reachability Trace:** `rotbot logout && rotbot init` (or `rotbot stop && rotbot start`) returned before storage cleared or Electron exited; the next command attached to the dying daemon or lost `requestSingleInstanceLock()` and exited.

### Bug 1.5 — Out-of-Order `POST /hide` Resurrected Ended Session in `activeSessions`
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `app/server.js:213-227, 244-258`
- **Reachability Trace:** With sessions `A` and `B` active, `POST /shutdown { session_id: 'A' }` arrived ahead of a delayed `POST /hide { session_id: 'A' }`. `/hide` executed `activeSessions.add('A')`, leaving a permanent zombie session that prevented shutdown when `B` exited.

### Bug 2.1 — `showWindow()` / `hideWindow()` Async Interleaving Produced Visibility & Shortcut Split-Brain
- **Severity:** P0 (Critical)
- **Pre-Fix Evidence:** `app/main.js:375-445`; `app/server.js:128-155, 187-227`
- **Reachability Trace A:** `showWindow()` suspended at `await hasInstagramSession()`; `hideWindow()` (or `rotbot off`) ran and hid the window; `showWindow()` resumed and called `showInactive()` + `PLAY_ACTIVE_VIDEO_JS`, leaving visible playing video while `isWindowVisible === false`, shortcuts unregistered, audio muted, and idle timer armed.
- **Reachability Trace B:** `hideWindow()` suspended at `await PAUSE_ALL_VIDEOS_JS`; `showWindow()` ran and showed the window; `hideWindow()` resumed and called `win.hide()`, leaving a hidden window with `isWindowVisible === true`, global shortcuts stuck registered, and idle timer permanently disabled.

### Bug 2.2 — `showOnStart` Unmuted Audio While Hidden and `ready-to-show` Ignored Prior Hide / Off / Shutdown
- **Severity:** P0 (Critical)
- **Pre-Fix Evidence:** `app/main.js:479, 514-518`
- **Reachability Trace:** Electron spawned with `--show` set `setAudioMuted(false)` while `show: false`; if `POST /hide`, `rotbot off`, or `POST /shutdown` arrived before `ready-to-show`, `ready-to-show` still unconditionally called `showWindow()`.

### Bug 2.3 — `second-instance` Dropped `--show` Before Window Creation & `ensureRunning` Skipped `/show` on Race
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `app/main.js:575-579`; `lib/daemon.js:37-62`
- **Reachability Trace:** `rotbot start`/`init` racing a booting headless daemon spawned a second Electron whose `second-instance` hit `mainWindow === null` (dropped) while `ensureRunning` skipped `POST /show` on the `spawned` branch, leaving no visible window.

### Bug 2.4 — Auth Expiry & Checkpoint Routing Broke Shortcuts, Comments & Checkpoint Flows
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `app/main.js:333-356, 389-421`
- **Reachability Trace:** Session expiry in `syncAuthRouteAndSize()` left `isCommentsOpen === true` and `shortcutsRegistered === true` on the login screen; `showWindow()` omitted `!isAuthPathname(pathname)`, force-redirecting `/challenge/` and `/consent/` checkpoints to `/reels/`.

### Bug 2.5 — Unserialized Navigation Handlers Issued Duplicate `loadURL` Calls & Leaked CSS on Every Scroll
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `app/main.js:359-373, 488-496`
- **Reachability Trace:** Every Reel scroll fired `did-navigate-in-page`, re-inserting duplicate `INJECTED_CSS` and `COMMENTS_MODE_CSS` sheets without bound, while concurrent `dom-ready`/`did-navigate`/`did-finish-load` handlers issued competing `loadURL()` calls.

### Bug 3.1 — Closing Comments After Clicking Instagram's `×` Re-Opened the Comments Dialog
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `app/pageScripts.js:856-858, 878-892`
- **Reachability Trace:** Clicking `×` closed Instagram's dialog first; our IPC ran `__rotbotSetCommentsOpen(false)`, saw `closeOpenCommentsDialog() === false`, and ran `clickActiveCommentButton()`, immediately re-opening the comments dialog while shrinking the window to `320px`.

### Bug 3.2 — Re-Entrant `toggleComments()` / `closeCommentsIfOpen()` Shrank Window While Comments Were Open
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `app/main.js:185-216`
- **Reachability Trace:** A closing call suspended on `executeJavaScript` while an opening call set `isCommentsOpen = true` and widened to `620px`; when the closing call resumed, it shrank the window back to `320px` while `isCommentsOpen === true`.

### Bug 3.3 — Uncancelled 60ms `openNext` Timer in `scheduleCommentsFollow()`
- **Severity:** P2 (Medium)
- **Pre-Fix Evidence:** `app/pageScripts.js:818-840`
- **Reachability Trace:** Rapid close + re-open within 60ms let the untracked `setTimeout(openNext, 60)` fire and click the Comment toggle a second time, closing the freshly opened panel.

### Bug 4.1 — Cross-Process Lost-Update Race on `~/.rotbot/state.json` & Unawaited `onMuteChange`
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `lib/state.js:32-56`; `app/main.js:618-627`
- **Reachability Trace:** Unlocked read-modify-write in `setEnabled()`/`setMuted()` lost sibling updates when `rotbot off` and `rotbot mute` (or daemon shortcut) ran concurrently. `onMuteChange` omitted `return`, so `POST /mute` responded before renderer sync finished.

### Bug 4.2 — Daemon Startup Read Stale `state.json` Before `createWindow()`, Diverging From CLI & `rotbot status`
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `app/main.js:603-640`; `bin/cli.js:294-336`
- **Reachability Trace:** `rotbot off` run during Electron boot wrote disk while `/health` was unreachable; daemon then bound `:42069` with stale `initialEnabled: true`, and `rotbot status` ignored `GET /health` and reported disk `OFF`.

### Bug 5.1 — `PLAY_ACTIVE_VIDEO_JS` Fallback Unmuted Video When `__rotbotMuted === true`
- **Severity:** P2 (Medium)
- **Pre-Fix Evidence:** `app/pageScripts.js:1088-1136`
- **Reachability Trace:** Running `PLAY_ACTIVE_VIDEO_JS` before guard installation unconditionally set `bestVideo.muted = false` even when `window.__rotbotMuted === true`.

### Bug 5.2 — Off-Screen `<video>` Media Events Bypassed Pause/Mute Enforcement
- **Severity:** P2 (Medium)
- **Pre-Fix Evidence:** `app/pageScripts.js:989-1015`
- **Reachability Trace:** Off-screen preloaded videos firing `play`/`playing` without DOM mutation or scroll were ignored by `handleMediaEvent`.

### Bug 5.3 — `__rotbotNavigateReel` Cleared User Pause When Navigation Could Not Move or Playback Was Disallowed
- **Severity:** P2 (Medium)
- **Pre-Fix Evidence:** `app/pageScripts.js:548-606`
- **Reachability Trace:** Pressing `Ctrl+Alt+Up` while paused on Reel #1 cleared `__rotbotUserPaused` before checking whether a previous Reel or scroll room existed.

### Bug 6.1 — `rotbot hook show` & OpenCode Plugin Failed to Recover After Daemon Exit / Idle Shutdown
- **Severity:** P2 (Medium)
- **Pre-Fix Evidence:** `bin/cli.js:264-271`; `lib/agents/opencode.js:32-47, 60-84`; `lib/client.js:31-48`; `lib/agents/antigravity.js:60-61`
- **Reachability Trace:** `rotbot hook show` did not retry spawning on `503`/connection error; OpenCode's `chat.message` never restarted the daemon after idle shutdown; `requestJson` ignored premature response `close`/`error`; `antigravity.isInstalled()` treated empty `rotbot: {}` as installed.

### Bug 7.1 — User-Paused Reel Unexpectedly Unpaused on Repeated Agent Tool Calls (`POST /show`) & DOM `<video>` Swaps
- **Severity:** P1 (High)
- **Pre-Fix Evidence:** `app/windowController.js:showWindowInternal`, `app/pageScripts.js:353-360, 989-1002`
- **Reachability Trace:** While the overlay was already visible and paused by the user, agent tool invocations (e.g., Antigravity `PreInvocation` -> `POST /show`) or parallel subagent `/show` hooks re-executed `PLAY_ACTIVE_VIDEO_JS`, unconditionally resetting `window.__rotbotUserPaused = false` and calling `active.play()`. Independently, if Instagram's virtualizer swapped the `<video>` DOM node, `active !== window.__rotbotPausedVideo` auto-cleared `__rotbotUserPaused`.

### Bug 7.2 — Subagents & Parallel Sessions Could Alter, Hide, or Duplicate-Spawn an Active Session's Overlay
- **Severity:** P0 (Critical)
- **Pre-Fix Evidence:** `app/server.js` (`/show`, `/hide`, `/shutdown`), `lib/daemon.js` (`ensureRunning`), `bin/cli.js` (`readSessionIdFromStdin`)
- **Reachability Trace:** While Session `A` was running with the overlay open, a subagent or parallel Session `B` finishing a turn sent `POST /hide { session_id: 'B' }`, immediately hiding Session `A`'s overlay (or `POST /show { session_id: 'B' }` re-ran `onShow` and unpaused it). During cold-start fan-out, parallel sessions also spawned concurrent Electron processes without spawn-lock coordination, and >64KB hook stdin payloads truncated JSON and lost `session_id`.

---

## Prioritized Fix Issues & Regression Test Coverage

| Issue | Priority | Grouped Bugs | Fix Summary | Regression Tests | Status |
| --- | --- | --- | --- | --- | --- |
| **Issue 1: Control Server & Daemon Shutdown/Logout Lifecycle** | **P0** | 1.1, 1.2, 1.3, 1.4, 1.5 | Explicit `lifecycleState` returning `503` once draining; single-shot terminal callbacks; `onBeforeLogout` awaited before `200`; `closeIdleConnections()` on `close()`; serialized mutations; `/hide` no longer adds to `activeSessions`; single-instance lock released before quit; `stopDaemon()`/`logoutDaemon()` wait for shutdown and fall back to `--logout` helper on `503`. | `test/server.test.js` (draining 503, `onBeforeLogout` ordering, out-of-order `/hide`, serialized `/show`+`/hide`, `close()` idle-timer guard); `test/windowController.test.js` (`prepareLogout` + lock release); `test/stateAndDaemon.test.js` (`stopDaemon` + `logoutDaemon` 503 fallback) | **Fixed** |
| **Issue 2: Overlay Window, Auth Routing, Shortcuts & Startup Serialization** | **P0** | 2.1, 2.2, 2.3, 2.4, 2.5 | Extracted `app/windowController.js` with serialized `actionChain` + `visibilityEpoch` superseding; always mute on window creation; guard `ready-to-show` against prior hide/off/quit; queue `second-instance --show` until window creation and deliver `/show` in `ensureRunning`; close comments & unregister shortcuts on auth loss; preserve `/challenge/` & `/consent/`; track registered shortcuts; deduplicate CSS per document load. | `test/windowController.test.js` (show/hide & hide/show interleavings, `ready-to-show` cancellation, `second-instance` queueing, auth expiry, `/challenge/` preservation, CSS deduplication); `test/stateAndDaemon.test.js` (`ensureRunning` cold-start `/show` delivery & 503 respawn) | **Fixed** |
| **Issue 3: Comments Toggle, Close & Follow Timer Synchronization** | **P1** | 3.1, 3.2, 3.3 | Serialized `toggleComments()`/`closeCommentsIfOpen()` with `/reels` + `loggedIn` guard; sync renderer `__rotbotCommentsOpen`; only fall back to Comment button in `__rotbotSetCommentsOpen(false)` when a panel still exists; track and generation-guard the 60ms `openNext` timer. | `test/windowController.test.js` (overlapping close + toggle serialization, auth-route guard); `test/pageScripts.test.js` (no re-open on closed dialog, fallback when no Close button, stale 60ms timer cancellation) | **Fixed** |
| **Issue 4: Persisted State Locking, Startup Freshness & Live Status** | **P1** | 4.1, 4.2 | Added `withStateLock()` / `updateState()` atomic lockfile protection and unique cleaned-up temp files in `lib/state.js` (and unique cleaned-up temp files in `lib/hooks.js` / `lib/agents/opencode.js`); returned `applyMuteState` promise from `onMuteChange`; re-read `state.json` right before `controlServer.start()`; updated `rotbot status` to read live `/health` `enabled`/`muted`. | `test/stateAndDaemon.test.js` (4-process concurrent `setEnabled` + `setMuted` stress test with zero temp/lock leaks; `rotbot status` live `/health` precedence) | **Fixed** |
| **Issue 5: Renderer Playback, Mute & Navigation Guard Fixes** | **P2** | 5.1, 5.2, 5.3 | Respected `window.__rotbotMuted` in `PLAY_ACTIVE_VIDEO_JS` fallback; paused & muted off-screen `<video>` elements in `handleMediaEvent`; guarded `__rotbotNavigateReel` on `__rotbotAllowed` and preserved `__rotbotUserPaused` when navigation cannot move. | `test/pageScripts.test.js` (muted fallback, off-screen `play` event enforcement, Prev on first Reel pause preservation) | **Fixed** |
| **Issue 6: Hook Recovery, OpenCode Auto-Restart & Client/Adapter Hardening** | **P2** | 6.1 | Retried `ensureRunning` once in `rotbot hook show` on failed/503 `/show`; added detached `rotbot hook show` fallback in OpenCode plugin when `fetch('/show')` fails; rejected `requestJson` on premature response abort/error; required non-empty `rotbot` object in `antigravity.isInstalled()`. | `test/stateAndDaemon.test.js` (aborted HTTP response rejection, empty Antigravity config detection, OpenCode recovery plugin verification) | **Fixed** |
| **Issue 7: Sticky User Pause & Exclusive Session Ownership for Orchestration / Subagents** | **P0** | 7.1, 7.2 | Made `window.__rotbotUserPaused` sticky across media events, DOM `<video>` swaps, guard re-injection, and navigation until explicit user unpause or hide/restart; skipped `PLAY_ACTIVE_VIDEO_JS` in `showWindow()` when already visible; added exclusive `ownerSessionId` display lease in `app/server.js` so subagents and parallel sessions cannot alter or hide an active session's overlay (and released ownership if the owner exits via `/shutdown`); added atomic port-scoped spawn lockfile in `lib/daemon.js` for parallel cold-start fan-out and regex fallback for large stdin payloads in `bin/cli.js`. | `test/pageScripts.test.js` (sticky pause across media events, DOM swap, guard re-injection, navigation, and hide/restart default); `test/windowController.test.js` (repeated `showWindow` preserves pause, hide→show resets); `test/server.test.js` (exclusive session ownership vs subagents/parallel sessions/owner exit); `test/stateAndDaemon.test.js` (5-way parallel cold-start single spawn) | **Fixed** |
