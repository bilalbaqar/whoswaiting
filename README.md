# whoswaiting

See which of your Claude Code, Codex and Antigravity sessions are waiting on you, across every VS Code window.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="The whoswaiting page: four sessions waiting on you, three working, with waiting times and row colors" src="docs/screenshot-light.png">
</picture>

If you run several coding agents at once, it's easy to forget that one stopped an hour ago to ask you something. This is one local page that lists every session, what it's working on, and how long it has been waiting. Click a row to bring up its VS Code window.

**Windows only.** It uses Windows tools to find running sessions and switch windows. Needs [Node.js](https://nodejs.org) 18 or later, and has no other dependencies. Everything stays on your computer.

## Setup

Clone it to a path without spaces, then:

```
npm run install-hooks
start.cmd
```

Keep http://localhost:4747 open. Set the `PORT` environment variable to use a different port (`start.cmd` always opens 4747).

- **Claude Code** needs no setup.
- **Codex** asks you to approve new hooks: run `/hooks` inside Codex and trust the four `whoswaiting` entries.
- **Codex and Antigravity** load hooks when they start, so restart any session that was already open.

## How it knows

| Tool | Source |
|---|---|
| Claude Code | Status files it already writes in `~/.claude/sessions`. Undocumented, so an update could change them. |
| Codex | Global hooks in `~/.codex/hooks.json` |
| Antigravity | Global hooks in `~/.gemini/config/hooks.json` |

`hook.js` writes one small file per Codex or Antigravity session to `~/.whoswaiting/sessions`. It includes the first 140 characters of your last prompt, used as the row's title.

## Good to know

- **Clicking a row** brings up the window whose workspace contains the session's folder. It can't select the exact terminal tab. Windows normally stops background programs from taking focus; `focus.ps1` handles that when you click.
- **Times:** waiting rows show how long since the session stopped. Working rows show a live running time. Finished rows also show how long the turn ran; for Claude Code, that needs whoswaiting to have been running during the turn.
- **Sorting:** use "Sort by", or drag rows to set your own order. Rows stay within their section.
- **Colors:** click the dot on a row to give that session a color. The browser remembers it.
- **Notes:** click the pencil on a row to write a private note in a popup. The pencil turns orange when a session has a note. Notes save as you type and stay in your browser; clear the text to delete one.
- **Dismiss** hides a session until its state next changes.
- **Antigravity approvals:** it has no "needs approval" event, so a tool that hasn't returned after 60 seconds is listed as "may need approval". A long-running command looks the same.
- **Closed sessions** disappear when their process exits. Codex's `SessionEnd` is ignored on purpose, because it also fires after 30 idle minutes with the terminal still open.

## Uninstall

`npm run uninstall-hooks` removes only its own entries. Other hooks are kept, and the previous file is backed up next to the original. Then delete this folder and `~/.whoswaiting`.

## Development

`npm test` runs the tests. `npm run mock` rebuilds `docs/mock.html`, the page with made-up sessions that the screenshots above come from. Open it in a browser to try the page without running any agents.

A VS Code extension could focus the exact terminal, but each window only sees its own terminals. Watching for silent output mistakes long, quiet tasks for waiting. Asking the agents themselves avoids both.

## License

MIT
