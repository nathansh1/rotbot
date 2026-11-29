# rotbot

You don't need your phone anymore to doomscroll IG reels in between coding agent prompts.

## installation

```bash
npm install
npm link
rotbot init
```

`rotbot init` auto-detects installed CLI agents (`claude`, `gemini`, `codex`, `cursor`, `opencode`), merges hooks/plugins without touching existing user configs, and opens the Instagram login/sign-up flow once. Your login session is persisted in Electron partition `persist:rotbot`.

## CLI Commands

- `rotbot init [--agent <name>] [--all]` — Install hooks/plugins for detected (or selected) CLI agents and open the Instagram login flow.
- `rotbot sync [--agent <name>] [--all]` — Connect any newly installed CLI agents later without popping up the login window.
- `rotbot add <agent...>` — Install `rotbot` hooks/plugin for specific agent(s) (e.g., `rotbot add gemini codex`).
- `rotbot start` — Launch or show the floating Reels window after initial setup (without modifying agent configs).
- `rotbot on` — Enable Reels popups while an agent is thinking (persisted in `~/.rotbot/state.json`).
- `rotbot off` — Disable Reels popups and immediately pause/hide any active Reel (persisted in `~/.rotbot/state.json`).
- `rotbot status` — Show whether rotmode is ON/OFF, daemon status, configured agents, and any newly detected agents ready to `sync`.
- `rotbot ensure-running` — Silently start the background Electron daemon if `127.0.0.1:42069` isn't responding (zero stdout/stderr, always exits `0`).
- `rotbot stop` — Shut down the background Electron daemon.
- `rotbot uninstall [--agent <name>] [--all]` — Surgically remove only `rotbot`'s hooks/plugins (for all agents or a specific `--agent`) and stop the daemon.

Toggle Reels right inside Claude Code with `!rotbot off`, `!rotbot on`, or `!rotbot status`.

## Overlay Controls (Active Only While Visible)

| Control | Action |
| --- | --- |
| Click Reel video or `Ctrl+Option+P` (`Control+Alt+P`) | Pause / Unpause the current Reel in place |
| `Ctrl+Option+L` (`Control+Alt+L`) | Like / Unlike the active Reel |
| `Ctrl+Option+S` (`Control+Alt+S`) | Save / Remove the active Reel |
| `Ctrl+Option+C` (`Control+Alt+C`) | Toggle Comments (expands overlay `320px -> 620px`) |

Shortcuts are registered only while the Reels overlay is visible and unregistered immediately on hide or quit.

## Supported CLI Agents

| Agent | ID | Config / Plugin Path |
| --- | --- | --- |
| Claude Code | `claude` | `~/.claude/settings.json` |
| Gemini CLI | `gemini` | `~/.gemini/settings.json` |
| OpenAI Codex CLI | `codex` | `~/.codex/hooks.json` (`$CODEX_HOME/hooks.json`) |
| Cursor | `cursor` | `~/.cursor/hooks.json` |
| OpenCode | `opencode` | `~/.config/opencode/plugins/rotbot.js` |
