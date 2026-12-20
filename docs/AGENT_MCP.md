# Agents over MCP

Sygn lets an AI agent (Claude Code or any other MCP client) read and control tabs, but only the tabs you share with it.

## Connect an agent

The browser must be running: the MCP server lives inside it (`src/main/mcpServer.ts`). Register the stdio script with the agent:

```sh
claude mcp add sygn -- node /path/to/pure-browser/bin/sygn-mcp.cjs
```

`browser://home` shows this command with the paths filled in (and `--user-data-dir` when the profile is not the default one), with a Copy button, and says when the server is not running.

Options for the script:
- `--user-data-dir=<dir>`: the profile the browser runs with, if it is not the default one;
- `--socket=<path>`: the socket itself. The browser logs it at startup as `[Agent] MCP server listening on …`.

If the browser was not running when the agent started, start it and reconnect the server (`/mcp` in Claude Code).

## What the agent may do

Nothing is shared at first. A tab becomes shared in one of two ways:

1. **You share it.** Cmd+Shift+A (File → Share Tab with Agent / Stop Sharing, or the command palette) shares the tab in front with the site it is on. Pressing it again stops sharing.
2. **The agent asks, you allow.** `open_tab` shows a prompt with the URL, and the agent waits for your answer. Deny is the default button, so pressing Enter while you type elsewhere does not allow anything.

Access is per tab and per site. If a shared tab moves to another site (a link, a redirect, or you typing an address), it is **paused**: the agent sees its URL and nothing else. The agent can ask for that site with `request_access`, or you can press Cmd+Shift+A in the tab. A `navigate` to a site the tab is not yet allowed on asks first as well.

File → Stop Sharing All Tabs with Agents (also in the command palette) unshares every tab at once.

Grants are kept in memory. They end when the tab closes or the browser quits.

When the agent connects, the greeting (`instructions` in the MCP `initialize` result) lists the tabs shared at that moment. `list_tabs` gives the current list.

Shared tabs are marked in two places:
- in the title bar strip (when it is on): **Agent**, or **Agent paused**;
- in the tab switcher (Cmd+P): a bot icon instead of the globe.

## Tools

| Tool | |
|---|---|
| `list_tabs` | Shared tabs, their URLs and allowed sites, paused or not |
| `open_tab {url, focus?}` | Asks you, then opens a new shared tab (in the background unless `focus`) |
| `navigate {tabId, url? \| action?}` | A URL (asks if its site is new for the tab), or `back` / `forward` / `reload` |
| `request_access {tabId}` | Asks you to allow the site a paused tab is on |
| `snapshot {tabId}` | The accessibility tree, one element a line, with refs (`e123`) |
| `click {tabId, ref}` | A real mouse click at the element's centre; a synthetic click if something covers it |
| `type {tabId, ref, text, append?, submit?}` | Replaces the field's text (or appends to it), optionally presses Enter |
| `press_key {tabId, key}` | `Enter`, `Shift+Tab`, `Escape`, a character, … |
| `screenshot {tabId}` | The visible part of the tab, JPEG, longest side at most 1568 px |
| `evaluate {tabId, expression, timeoutMs?}` | JavaScript in the page; promises are awaited (30 s, or `timeoutMs` up to 120 s), the value is returned as JSON. The page goes on running the expression after the wait ends, so longer work can keep its progress in a global for later calls |
| `close_tab {tabId}` | Closes a shared tab |

The output of `snapshot` and `evaluate` is read by a model, so past 60,000 characters it is cut. The marker at the cut gives the full length (`… [cut at 60,000 of 91,234 characters: …]`), so the agent knows how much is left to read.

## Security model

- **The socket is owner-only.** It sits in a `0700` folder and is created under `umask 077`, so only processes of your user can connect, and web pages cannot. Any such process can still send prompts. The agent's name in a prompt comes from the MCP client and is not verified.
- **Agents get no raw CDP.** Each tool goes through the tab's own `webContents.debugger`. A page-level CDP session can read every site's cookies, so it is never handed out.
- **Reads are checked twice.** Reads (`snapshot`, `screenshot`, `evaluate`) check access before and after they run. If the tab left its allowed sites in the meantime, the result is dropped.
- **Some pages are never offered.** `browser://` pages (which run with the full `browserAPI`) and anything that is not `http`, `https` or `file` cannot be shared. For `file:` the allowed "site" is the single file, not the disk.

## Verified, and known gaps

Verified on macOS on 2026-12-17, with an isolated profile at 125 % page zoom. An MCP client drove the browser through `bin/pure-browser-mcp.cjs` (now `bin/sygn-mcp.cjs`), and the prompts were answered by replacing `dialog.showMessageBox` through the main-process inspector. These worked:
- the greeting with and without shared tabs;
- open with deny and allow;
- snapshot, type, click (on a plain element, an element far down that needed scrolling, a covered element, and a checkbox through its label), press_key, evaluate (value, promise and exception), and screenshot (also of a background tab in a window that was not focused);
- pausing on a cross-site link and resuming with request_access;
- navigate with and without a prompt, and refusal of `javascript:` and `browser:` URLs;
- the share hotkey on and off (through its menu item), the title bar and switcher marks, close_tab, and removal of the socket on quit.

Not verified:
- the real prompt window and the Dock bounce, since tests replaced the dialog;
- a physical Cmd+Shift+A key press;
- Windows and Linux.

Known gaps:
- Sharing a tab while the title bar strip is hidden gives no immediate feedback; the switcher shows it.
- A tab that a shared tab opens (`target=_blank`, `window.open`) is not shared. The agent can `open_tab` its URL.
- `snapshot` covers the main frame only. Text in iframes is missing.
