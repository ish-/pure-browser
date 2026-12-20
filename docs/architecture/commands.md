# Commands, menu and hotkeys

## The command registry

Hotkeys are Application Menu accelerators, not `globalShortcut`. This keeps them local to the app. Our menu items come from the command registry `src/shared/commands.ts` (title, category, accelerator), which feeds three places: the menu (`commandMenuItem` in `setupMenu`), the command palette, and the cheat sheet on `browser://home` (`keysOf` in `src/renderer/components/Hotkeys/hotkeyGroups.ts`). Outside macOS the Window menu's `close` role is re-bound to Ctrl+Shift+W, because its default Ctrl+W is Close Tab's. What each command does is in `HANDLERS` in `src/main/commands.ts`; the `Record<CommandId, …>` type makes a command without a handler a type error. To add a command: an entry in `COMMANDS`, a handler, and a `cmd('id')` in `setupMenu` if it belongs in the menu (otherwise it is palette-only). `hotkeyGroups.ts` is still hand-kept for the overlays' own keys and for Electron's role accelerators (zoom, full screen). History is ⌘Y on macOS and Ctrl+H elsewhere, as in Chrome: Ctrl+Y is the Edit menu's Redo on Windows.

Close Tab (`CmdOrCtrl+W`) also closes windows that have no `TabManager` (extension popups) with `win.close()`. Before anything else that handler closes DevTools that have the keyboard (`isDevToolsFocused`), docked or detached: a detached DevTools window is no `BrowserWindow`, and `getFocusedWindow()` is `null` there.

## Reassigning keys

Hotkeys can be reassigned in browser://settings → Keyboard Shortcuts (`src/renderer/components/KeyBindings`). The overrides (command id → accelerator, `null` for none) are in `keybindings.json` (`src/main/keyBindings.ts`), and `commandAccelerator` in `src/shared/commands.ts` reads them before the table (`setKeyBindings`; `defaultAccelerator` is the table's).

Keys are recorded in main, not in the page: `recordKeys` takes the settings tab's `before-input-event` and `preventDefault`s every key down, so the menu does not run what is pressed. A key is read from `input.code`, so keys are named by their US layout position. A key needs ⌘, Ctrl or Alt (an F key or Shift+Esc may stand alone), and ⌘ (Super) is refused outside macOS (`checkBindable`). Keys another command has move over to the new one, and the page says whose they were (`tookFrom`). Keys the overlays use and the role items' keys (⌘C, ⌘Z, zoom…) are refused (`reservedKeyOwner` in `extensionCommands.ts`, filled from `OVERLAY_KEYS` and the role menu items).

A palette-only command given keys has no menu item to bind them, so `setupMenu` lists every command with keys but no item under View → More Commands. Any change rebuilds the menu and sends `keybindings:changed` to the overlays and internal pages, where `accelerator(id)` in `src/renderer/keyBindings.ts` is reactive, and refreshes the title bar strip's tooltips (`refreshTitleBars`, `titleBarTips`). Texts that name keys take them from there (`commandKeysText`, `keysText` in `hotkeyGroups.ts`), not hand-written ⌘s.

Removing the selected row of a list (an extension, a process) is ⌘⌫ on macOS and Shift+Delete elsewhere (`removeRowAccelerator`, `isRemoveRowKey`): there Ctrl+Backspace deletes a word in the search box.
