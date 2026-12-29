---
name: page-tools
compatibility: "Requires launchers named playwright-chrome-mcp, chrome-devtools-cft-mcp and opera-devtools-mcp on PATH (kattakath/nix-config, or your own scripts with those names)."
description: >-
  Pick and drive a browser rail. Use when a task needs a web page driven or
  inspected: in the operator's real, logged-in Chrome through Playwright MCP
  (`playwright` server, Playwright Extension); in a throwaway headless Chrome
  for Testing through chrome-devtools-mcp (`chrome-devtools` server) for
  debugging, performance traces and Lighthouse; or in the operator's own,
  logged-in Opera through chrome-devtools-mcp (`opera` server), background
  only. Covers which rail to use, in what order, and what none can do. Do not
  use this to author a userscript.
---

# Page tools — three browser rails

| Server | Browser | Sessions | Use it for |
|---|---|---|---|
| `playwright` → `playwright-chrome-mcp` | The operator's **real Chrome**, via the Playwright Extension | **The operator's own logins** | Acting as the operator: reading, forms, uploads |
| `chrome-devtools` → `chrome-devtools-cft-mcp` | A **throwaway, headless Chrome for Testing**, pinned | **None** | Debugging, repro, performance traces, Lighthouse |
| `opera` → `opera-devtools-mcp` | The operator's **own Opera**, attached over its CDP port under an `opera-cdp` lease | **The operator's own logins** | Automation and debugging in Opera, **background tabs only** |

All three commands are launchers on `PATH` that carry every argument (in
`kattakath/nix-config`: `modules/home/pinned-chrome.nix` for the first two,
and `opera-devtools-mcp` = chrome-devtools-mcp attached to Opera's CDP port; the
version pin is `modules/_lib/chrome-devtools-mcp.nix`). Never add arguments in a client config.

## Which rail — pick once per task, say which, never switch silently

1. **A Claude Code session whose Claude in Chrome connects** (`tabs_context_mcp`
   answers) → use **Claude in Chrome**, not this plugin.
2. **Anything else that needs the real browser** — grok, qwen, Antigravity, or
   a Claude session whose Claude in Chrome is signed into another account →
   **`playwright`**.
3. **The job is in the operator's Opera** (its logins, its tabs) → **`opera`**.
   Opera has no Claude in Chrome or Playwright Extension rail. For Chrome,
   rules 1 and 2 still win.
4. **No logins needed, or a debugging job** → **`chrome-devtools`**.
5. On a permission wall, a site that refuses, or a tool error: **stop and ask
   the operator.** Do not fall back to the other rail on your own.

## `playwright` (real Chrome)

- Start with `browser_tabs` (`action: "list"`) or `browser_navigate`. The client
  gets **its own tab group**; it does not see or touch the operator's other tabs.
- Measured 2026-11-18: a connection completes in ~2 s with no prompt waiting (any
  earlier approval may be remembered). If Chrome ever shows a Playwright **Allow /
  connect** page, the operator clicks it; do not try to.
- Act from a fresh `browser_snapshot`. `browser_click` takes `element` (a human
  description) and `target` (the `ref` from the snapshot, e.g. `e13`). Refs go
  stale after a navigation: snapshot again.
- **Measured 2026-11-18** (nixpkgs `playwright-mcp` 0.0.83, extension 0.6.0, Chrome
  158): clicks are **trusted** (`event.isTrusted === true`), and it worked on an
  https page with Claude in Chrome also installed.
- A page that embeds another extension's `chrome-extension://` frame can detach
  the debugger. If a tab drops mid-task, say so; don't retry in a loop.
- Do not type a secret. Do not close a tab the operator opened.

## `chrome-devtools` (throwaway CfT)

- Launches its own headless Chrome for Testing with an **isolated, temporary
  profile** and talks to it over a pipe: no port, no operator data, nothing
  survives the session.
- Tools take a `pageId`: get it from `list_pages` or `new_page`, then pass it to
  `take_snapshot`, `click` (`uid`), `evaluate_script`, `close_page`.
- **Measured 2026-11-18** (`chrome-devtools-mcp` 1.13.0, CfT 156): clicks are
  trusted.
- The CfT version trails stable Chrome. A rendering difference may be the version,
  not the site.

## `opera` (the operator's Opera, background only)

**Port: attach-only.** The launcher attaches to Opera's CDP port; it never
relaunches Opera.
- Port closed → **every tool call fails "Could not connect"**.
- To open it, take a lease: `opera-cdp exec -- true`. The port then stays open
  until idle auto-close.
- **Never run `opera-cdp on`, `off` or `restart` from an agent.** A restart
  closes the port under another session's lease.

**Focus: never take it.** The plugin's guard (`scripts/opera-focus-guard.js`)
denies:
- `new_page` unless `background: true`. Upstream's default is foreground.
- `select_page` with `bringToFront: true`. Selecting without it still works.

**Traps (measured, chrome-devtools-mcp 1.13.0 on Opera):**
1. **Every page tool requires `pageId`.** Keep the id `new_page` returned.
2. **`list_pages` returns the operator's tab titles. They are private: never
   echo them.** Work only in pages you opened, and **close only your own**.
3. On raw CDP, a background target gets **no key events** until
   `Emulation.setFocusEmulationEnabled {enabled: true}`. The server's own
   `fill` and `press_key` already work.
4. **Background screenshots drop `:hover`.** Verify hover with computed styles
   (`evaluate_script` → `getComputedStyle`), not an image.
5. **`resize_page` is unsupported on Opera** (`Browser.setContentsSize`). Use
   `emulate` with a viewport instead.
6. **A snapshot's `RootWebArea` line carries the full page URL.** Match uids on
   role + name lines, never on substrings. Don't echo a URL that may carry a
   token.

- **Measured:** hover and click are **trusted** (`event.isTrusted === true`).

## No rail opens `chrome://` pages

- Extensions are not allowed to debug `chrome://` pages, and `chrome-devtools-mcp`
  refuses them itself (`Navigating to chrome: URLs is not allowed`, measured).
- Browser configuration (extensions, DevTools, settings) is **declared as Chrome
  policy**, not clicked. To read what applied, ask the operator to open
  `chrome://policy`.
- The operator's real Chrome has remote debugging **disabled by policy**
  (`RemoteDebuggingAllowed = false`), so there is no CDP port to attach to. Do not
  ask for it to be turned on. (Opera's port is separate, and only opens under an
  `opera-cdp` lease.)
