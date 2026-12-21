# Agents over MCP

Sygn lets an AI agent (Claude Code or any other MCP client) read and control tabs, but only the tabs you share with it.

## Connect an agent

The browser must be running: the MCP server lives inside it (`src/main/mcpServer.ts`). Register the stdio script with the agent:

```sh
claude mcp add sygn -- node /path/to/sygn-browser/bin/sygn-mcp.cjs
```

`browser://home` shows this command with the paths filled in (and `--user-data-dir` when the profile is not the default one), with a Copy button, and says when the server is not running.

Options for the script:
- `--user-data-dir=<dir>`: the profile the browser runs with, if it is not the default one;
- `--socket=<path>`: the socket itself. The browser logs it at startup as `[Agent] MCP server listening on …`.

If the browser was not running when the agent started, start it and reconnect the server (`/mcp` in Claude Code).

## What the agent may do

Nothing is shared at first. A tab becomes shared in one of two ways:

1. **You share it.** Cmd+Shift+A (File → Share Tab with Agent / Stop Sharing, or the command palette) shares the tab in front with the site it is on. Pressing it again stops sharing. Share with Agents / Stop Sharing with Agents in a tab's right-click menu in the Cmd+P switcher does the same for that tab, in front or not.
2. **The agent asks, you allow.** `open_tab` shows a prompt with the URL, and the agent waits for your answer. Deny is the default button, so pressing Enter while you type elsewhere does not allow anything.

Access is per tab and per site. If a shared tab moves to another site (a link, a redirect, or you typing an address), it is **paused**: the agent sees its URL and nothing else. The agent can ask for that site with `request_access`, or you can press Cmd+Shift+A in the tab. A `navigate` to a site the tab is not yet allowed on asks first as well.

A tab that a shared tab's page opens (a sign-in popup, a link to a new tab, `window.open`) is shared too, with the same sites. On another site it starts paused, so a popup of a sign-in provider needs your Allow before the agent can see it. Tabs you open from the context menu are not shared.

Before a page gets files from your disk (`upload_file`), you are asked as well, with the list of files and their sizes.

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
| `snapshot {tabId, ref?, interactive?}` | The accessibility tree, one element a line, with refs (`e123`), iframes included. `ref`: only that element's part; `interactive`: only what can be acted on, with headings and landmarks |
| `find {tabId, text}` | The snapshot's lines that contain the text (case ignored); a line of plain text also names the element it is in |
| `click {tabId, ref}` | A real mouse click at the element's centre; a synthetic click if something covers it |
| `hover {tabId, ref}` | Moves the mouse over the element, for menus that open on hover |
| `type {tabId, ref, text, append?, submit?}` | Replaces the field's text (or appends to it), optionally presses Enter |
| `select_option {tabId, ref, values}` | Chooses options of a `<select>` by value or label, then fires `input` and `change` |
| `press_key {tabId, key}` | `Enter`, `Shift+Tab`, `Escape`, a character, … |
| `handle_dialog {tabId, accept}` | Answers the page's `alert` or `confirm` |
| `upload_file {tabId, ref, paths}` | Asks you, then sets the files on a file input (absolute paths, or `~/…`) |
| `wait_for {tabId, text? \| gone? \| url?, timeoutMs?}` | Waits until text appears or disappears (the main frame's visible text) or the URL contains some text; 10 s, or `timeoutMs` up to 120 s |
| `screenshot {tabId}` | The visible part of the tab, JPEG, longest side at most 1568 px |
| `evaluate {tabId, expression, timeoutMs?}` | JavaScript in the page's main frame; promises are awaited (30 s, or `timeoutMs` up to 120 s), the value is returned as JSON. The page goes on running the expression after the wait ends, so longer work can keep its progress in a global for later calls |
| `close_tab {tabId}` | Closes a shared tab |

The output of `snapshot` and `evaluate` is read by a model, so past 60,000 characters it is cut. The marker at the cut gives the full length (`… [cut at 60,000 of 91,234 characters: …]`), so the agent knows how much is left to read.

Refs:
- An element in an iframe of another site (a frame in a process of its own) has a ref like `f1e23`; frames of the page's own process use plain refs.
- Text in a container that has no role or name of its own (a `<div>` with a click handler) gets a ref of its own: `click` and `hover` on it act at the text.

What an input (`click`, `hover`, `type`, `select_option`, `press_key`, `upload_file`) reports besides where the tab is:
- **A tab the page opened**, with its id, and whether it is shared or paused. The result waits up to 5 s for that tab's first page: until then the tab has no site, and it would read as paused even on an allowed one (it did, whenever the new page answered after the input's 300 ms settle).
- **A dialog.** While `alert` or `confirm` is open, the page waits, and so does the input that opened it, and every read. So the input comes back as soon as the dialog opens and says so, reads fail with the dialog's text, and the agent answers it with `handle_dialog`, or you answer it yourself in the box the browser shows. `open_tab`, `navigate` and `evaluate` report a dialog the same way.
- **A file chooser.** During an input, a file chooser the page opens is not shown; the result names the file input, for `upload_file`.

## Security model

- **The socket is owner-only.** It sits in a `0700` folder and is created under `umask 077`, so only processes of your user can connect, and web pages cannot. Any such process can still send prompts. The agent's name in a prompt comes from the MCP client and is not verified.
- **Agents get no raw CDP.** Each tool goes through the tab's own `webContents.debugger`. A page-level CDP session can read every site's cookies, so it is never handed out.
- **Reads are checked twice.** Reads (`snapshot`, `find`, `screenshot`, `evaluate`) check access before and after they run. If the tab left its allowed sites in the meantime, the result is dropped. `wait_for` reads the page only while the tab is on an allowed site.
- **iframes are part of the page.** `snapshot`, `click` and `type` reach into iframes of other sites inside an allowed page (a payment form, a sign-in widget), as `screenshot` already showed them. `evaluate` and `wait_for` run in the main frame only.
- **Files need your Allow.** You allowed a site, not your disk, and a page could talk an agent into sending any file it can read. So `upload_file` asks every time, and the answer holds only if the tab is still on the site the prompt named.
- **Some pages are never offered.** `browser://` pages (which run with the full `browserAPI`) and anything that is not `http`, `https` or `file` cannot be shared. For `file:` the allowed "site" is the single file, not the disk.

## Verified, and known gaps

Verified on macOS on 2026-12-17, with an isolated profile at 125 % page zoom. An MCP client drove the browser through `bin/sygn-mcp.cjs`, and the prompts were answered by replacing `dialog.showMessageBox` through the main-process inspector. These worked:
- the greeting with and without shared tabs;
- open with deny and allow;
- snapshot, type, click (on a plain element, an element far down that needed scrolling, a covered element, and a checkbox through its label), press_key, evaluate (value, promise and exception), and screenshot (also of a background tab in a window that was not focused);
- pausing on a cross-site link and resuming with request_access;
- navigate with and without a prompt, and refusal of `javascript:` and `browser:` URLs;
- the share hotkey on and off (through its menu item), the title bar and switcher marks, close_tab, and removal of the socket on quit.

Verified on macOS on 2026-12-20, the same way, against a local test page with a same-site and a cross-site iframe (the second in a process of its own); page dialogs were the real boxes Electron shows:
- `alert` and `confirm` from a click, from a timer, from `evaluate` and while a page loads (after `open_tab`, `navigate` and reload): the call came back at once, reads failed with the dialog's text, `handle_dialog` answered and the browser's box closed; an answer from the box itself (simulated) unblocked reads too. Before this, a `click` that opened an `alert` waited until someone answered it, and every read of the tab waited with it;
- snapshot with both iframes, `interactive`, `ref`, and `find`; type and click in both iframes, also with the page scrolled so that the frame was out of view, and at 125 % page zoom;
- `select_option` by label and by value, with an unknown option, two options for a single select, and on a field that is no `<select>`. Before this, a click and arrow keys on a `<select>` did not change it;
- `hover` on a text in an unnamed `<div>` with a menu that opens on `:hover`, then a click on the menu item;
- a click on a file input reporting the chooser, which was not shown; `upload_file` with the prompt allowed and denied, a relative path, a missing file and a field that is no file input;
- a same-site and a cross-site link to a new tab and a `window.open` popup shared along (the cross-site one paused), and the popup closing itself with `window.close()` through a click;
- `wait_for` text, gone (timing out) and url;
- Stop Sharing All Tabs with Agents through its menu item: every tab unshared and every debugger detached.

Tested on every run by `tests/e2e/agent.test.ts` (`npm run test:e2e -- agent`): a client of `bin/sygn-mcp.cjs`, the prompts stubbed. A tab nobody shared refuses every tool, with no prompt; `open_tab` asks, and opens nothing on Deny; `javascript:`, `data:`, `browser://` and `chrome://` URLs are refused without a prompt, in `open_tab` and `navigate`; a shared tab the user takes to another site is paused for reads until `request_access` is allowed; `navigate` asks for a new site only; tabs the page opens are shared along, paused on another site, also when the new page answers 1.5 s late; the share command on and off, never on `browser://` pages; Stop Sharing All; closing a window ends its grants; `upload_file` asks every time and lists the files; quitting with a shared tab in front throws nothing in main (it did: `pageColor` read the page of a view whose page was gone). Not in that file: the re-check of a read that returns after its tab left the allowed sites (`readTab`), dialogs, frames, `select_option`, `hover` and `wait_for` (checked by hand, above).

Not verified:
- the real prompt window and the Dock bounce, since tests replaced the dialog;
- a physical Cmd+Shift+A key press;
- an iframe of another site inside another one (the frame origin is summed over the chain, untested);
- a dialog that a frame of another site opens;
- Windows and Linux.

Known gaps:
- Sharing a tab while the title bar strip is hidden gives no immediate feedback; the switcher shows it.
- A popup that a shared tab in the background opens comes to the front, as any adopted popup does (`TabManager`'s window open handler).
- A dialog the page opened before the agent's first call on the tab is not known: reads time out after 20 s, saying the page may be showing a dialog. The user has to answer it.
- "Leave site?" (`beforeunload`, see `beforeUnload.ts`) holds the whole browser until you answer, so an agent's `navigate` from such a page waits for you too.
- `prompt()` is not a dialog here: Electron answers it with `null` at once.
- A file chooser you open yourself in a shared tab while an agent's input runs is not shown either; it goes to the agent's result.
- `evaluate` and `wait_for`'s text run in the main frame only.

## Implementation

Files in `src/main`: `agentAccess.ts`, `agentSession.ts`, `agentTools.ts`, `agentSnapshot.ts`, `mcpServer.ts`; the stdio script `bin/sygn-mcp.cjs`.

- `mcpServer.ts` speaks MCP (newline-delimited JSON-RPC) on a Unix socket, `userData/mcp/agent.sock` (owner-only), or a socket in `os.tmpdir()` when that path is over the 104-byte limit. Agents run `bin/sygn-mcp.cjs`, which only pipes stdio to the socket and computes the same path: keep `agentSocketPath` and the script in step. There is no TCP port and no browser-wide CDP endpoint.
- `agentAccess.ts` holds the grants: per tab (`webContents`), a set of allowed sites (`siteOf`: host without `www.`, or the single file for `file:`). A tab on a site not in its set is `paused`. Grants are in memory only. Sharing comes from the `agent.shareTab` command (Cmd+Shift+A) or from Allow in the prompts of `open_tab` / `navigate` to a new site / `request_access` (`dialog.showMessageBox`, Deny by default, one at a time); `agent.stopAll` revokes every grant. A tab that a shared tab's page opens inherits its sites (`shareOpenedTab`, called from `TabManager`'s window open handler). `upload_file` asks before every upload (`requestUpload`).
- `agentTools.ts` works through the tab's own `webContents.debugger` and exposes fixed operations only, never raw CDP: a page session can read every site's cookies. A shared tab is never hidden (`syncTabVisibility`): on a hidden page CDP's `Page.captureScreenshot` and `Input.dispatchMouseEvent` did not answer (4 s and 3 s in a test), though the click reached the page. Reads are re-checked after they return and dropped if the tab left its allowed sites meanwhile (`readTab` in `mcpServer.ts`).
- `agentSession.ts` is the tab's CDP session. Frames of another site are out-of-process: `Target.setAutoAttach` with `flatten` gives each a session (`debugger.sendCommand`'s third argument), refs into it are `f<n>e<id>`, and its coordinates are offset by the `<iframe>` content boxes (`frameOrigin`). `alert`/`confirm` block the page, every input sent to it and every read: inputs race `Page.javascriptDialogOpening` (`raceDialog`), reads fail fast, `handle_dialog` answers with `Page.handleJavaScriptDialog`. That does not close the box Electron shows (its `-run-dialog` handler calls `dialog.showMessageBox`), so `answerDialog` emits Electron's internal `-cancel-dialogs` on the webContents. Commands that go to the renderer (`Page.setInterceptFileChooserDialog`, `Target.setAutoAttach`) do not answer while a dialog is open: never await them where one may be.
- `browser://home` shows how to connect (`src/renderer/components/AgentConnect`): the `claude mcp add` command that `agentConnectInfo` builds (the script's path, and `--user-data-dir` unless the profile is the default one) and whether the server listens, over `agent:connect-info`, which `startAgentServer` registers.
- `browser://` pages are never offered (`TabManager.agentTabs`). The title bar (`TitleBarInfo.agent`) and the tab switcher (`TabInfo.agent`) mark shared and paused tabs; `TabManager.refreshAgentState` redraws both when a grant changes.
