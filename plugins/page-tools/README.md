# page-tools

Three browser rails for any MCP client that loads Claude Code plugins (Claude Code,
grok, qwen). The method is the `page-tools` skill; the servers are this plugin's
`.mcp.json`.

## What it ships

| Piece | Role |
|---|---|
| server `playwright` → `playwright-chrome-mcp` | Microsoft Playwright MCP in `--extension` mode: the operator's real Chrome, one tab group per client |
| server `chrome-devtools` → `chrome-devtools-cft-mcp` | Google chrome-devtools-mcp launching a pinned, headless Chrome for Testing with a throwaway profile |
| server `opera` → `opera-devtools-mcp` | Google chrome-devtools-mcp attached (`--browserUrl`) to the operator's own Opera, under an `opera-cdp` lease; never relaunches it |
| `hooks/hooks.json` + `scripts/opera-focus-guard.js` | `PreToolUse` on the `opera` server's `new_page` / `select_page` only: denies a foreground `new_page` (no `background: true`) and `select_page` with `bringToFront: true`; exit 2, reason on stderr |
| `skills/page-tools` | Which rail, in what order, and what none can do |

## Why the Opera guard

chrome-devtools-mcp 1.13.0 has **no flag** to keep it in the background (read from its
build, `tools/pages.js`): `new_page.background` defaults to `false` (foreground), and
`select_page.bringToFront` calls `page.bringToFront()`. Both pull a tab in front of the
operator's work in a browser they are using. Golden cases: `tests/opera-focus-guard.sh`
(the guard through its real stdin entry, and the hook matcher against neighbouring tool
names).

## Requires

- The three launchers on `PATH`. They carry every argument, so no client config adds any.
  In `kattakath/nix-config`:
  - `playwright-chrome-mcp` = nixpkgs `playwright-mcp` + `--extension`
  - `chrome-devtools-cft-mcp` = chrome-devtools-mcp launching the pinned CfT, isolated and headless
    (both in `modules/home/pinned-chrome.nix`)
  - `opera-devtools-mcp` = chrome-devtools-mcp attached to Opera's CDP port (`--browserUrl`)
  - chrome-devtools-mcp's version and launch arguments: one pin, `modules/_lib/chrome-devtools-mcp.nix`
    and `modules/home/pinned-chrome.nix`; this README does not restate them.
  Elsewhere, put your own scripts with those names on `PATH`.
- For `opera`: Opera's CDP port open, through a lease (`opera-cdp exec -- true`). With it
  closed, every call fails "Could not connect".
- `node` on `PATH` for the guard.
- The [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm)
  (`mmlmfjhmonkocbjadbfplnigmagldckm`) installed in Chrome.
- A fresh session after the plugin is installed or updated.

## Why these two

| Option | Verdict |
|---|---|
| Playwright MCP `--extension` | **Chosen** for the real browser: per-tab-group scope, no listening port, in nixpkgs |
| chrome-devtools-mcp `--autoConnect` | Rejected for the real browser: needs Chrome's remote-debugging switch, which grants any local app the whole browser |
| chrome-devtools-mcp, launch mode | **Chosen** for debugging: richest tools, and the browser it drives holds nothing |
| Kapture (`kapture-mcp`, 1.0.0 of this plugin) | Replaced: one maintainer, and its loopback port admits requests with no Origin |

## Install

```
/plugin install page-tools@kattakath
```

grok and qwen read the same plugin (`qwen extensions install <marketplace-url>:page-tools`).
