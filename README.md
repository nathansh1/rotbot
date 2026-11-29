# rotbot

A lightweight global Node.js CLI + Electron mini-screen that hooks into Claude Code's lifecycle events, automatically popping up an always-on-top 9:16 Instagram Reels player while Claude is thinking and pausing/hiding it when Claude finishes or asks for permission.

## Quick Local Setup & Testing

```bash
npm install
npm link
rotbot init
```

`rotbot init` safely merges the 6 Claude Code hooks into `~/.claude/settings.json` (preserving any existing settings and hooks) and opens the floating Reels window so you can log into Instagram once. Your login session is persisted in Electron partition `persist:rotbot`.

## CLI Commands

- `rotbot init` — Merge hooks into `~/.claude/settings.json` and launch the Reels window visibly for one-time Instagram login.
- `rotbot ensure-running` — Silently start the background Electron daemon if `127.0.0.1:42069` isn't responding (zero stdout/stderr, always exits `0`).
- `rotbot stop` — Cleanly shut down the background Electron daemon.
- `rotbot uninstall` — Surgically remove only `rotbot`'s hook entries from `~/.claude/settings.json` and stop any running daemon.

## Registered Claude Code Hooks

| Event | Type | Target |
| --- | --- | --- |
| `SessionStart` | `command` | `rotbot ensure-running` |
| `UserPromptSubmit` | `http` | `POST http://127.0.0.1:42069/show` |
| `PermissionRequest` | `http` | `POST http://127.0.0.1:42069/hide` |
| `Stop` | `http` | `POST http://127.0.0.1:42069/hide` |
| `StopFailure` | `http` | `POST http://127.0.0.1:42069/hide` |
| `SessionEnd` | `http` | `POST http://127.0.0.1:42069/shutdown` |

## Manual Smoke Test (with `curl`)

Simulate a full Claude Code session lifecycle locally:

```bash
# 1. Start silently like SessionStart
echo '{"session_id":"demo-1"}' | rotbot ensure-running

# 2. Check health
curl -s http://127.0.0.1:42069/health

# 3. Simulate UserPromptSubmit (shows without stealing focus & unmutes/plays)
curl -s -X POST http://127.0.0.1:42069/show \
  -H 'Content-Type: application/json' \
  -d '{"session_id":"demo-1"}'

# 4. Simulate PermissionRequest / Stop (pauses all videos & hides)
curl -s -X POST http://127.0.0.1:42069/hide \
  -H 'Content-Type: application/json' \
  -d '{"session_id":"demo-1"}'

# 5. Simulate SessionEnd (quits Electron once no active sessions remain)
curl -s -X POST http://127.0.0.1:42069/shutdown \
  -H 'Content-Type: application/json' \
  -d '{"session_id":"demo-1"}'
```

## Running Automated Tests

```bash
npm test
```
