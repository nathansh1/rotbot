# rotbot

You don't need your phone anymore to doomscroll IG reels in between claude code prompts. 

## installation

```bash
npm install
npm link
rotbot init
```

`rotbot init` merges the 6 Claude Code hooks into `~/.claude/settings.json` and opens the floating Reels window so you can log into Instagram once. Your login session is persisted in Electron partition `persist:rotbot`.

## CLI Commands

- `rotbot init` — Merge hooks into `~/.claude/settings.json` and open the Instagram login/sign-up flow for initial setup.
- `rotbot start` — Launch or show the floating Reels window after initial setup (without modifying Claude settings).
- `rotbot on` — Enable Reels popups while Claude is thinking (persisted in `~/.rotbot/state.json`).
- `rotbot off` — Disable Reels popups and immediately pause/hide any active Reel (persisted in `~/.rotbot/state.json`).
- `rotbot status` — Show whether rotmode is ON/OFF and whether the background daemon is running.
- `rotbot ensure-running` — Silently start the background Electron daemon if `127.0.0.1:42069` isn't responding (zero stdout/stderr, always exits `0`).
- `rotbot stop` — Shut down the background Electron daemon.
- `rotbot uninstall` — Remove only `rotbot`'s hook entries from `~/.claude/settings.json` and stop any running daemon.

Toggle Reels right inside Claude Code with `!rotbot off`, `!rotbot on`, or `!rotbot status`.

## Overlay Shortcuts (Active Only While Visible)

| Shortcut | Action |
| --- | --- |
| `Ctrl+Option+L` (`Control+Alt+L`) | Like / Unlike the active Reel |
| `Ctrl+Option+S` (`Control+Alt+S`) | Save / Remove the active Reel |
| `Ctrl+Option+C` (`Control+Alt+C`) | Toggle Comments (expands overlay `320px -> 620px`) |

Shortcuts are registered only while the Reels overlay is visible and unregistered immediately on hide or quit.

## Claude Code Hooks

| Event | Type | Target |
| --- | --- | --- |
| `SessionStart` | `command` | `rotbot ensure-running` |
| `UserPromptSubmit` | `http` | `POST http://127.0.0.1:42069/show` |
| `PermissionRequest` | `http` | `POST http://127.0.0.1:42069/hide` |
| `Stop` | `http` | `POST http://127.0.0.1:42069/hide` |
| `StopFailure` | `http` | `POST http://127.0.0.1:42069/hide` |
| `SessionEnd` | `http` | `POST http://127.0.0.1:42069/shutdown` |
