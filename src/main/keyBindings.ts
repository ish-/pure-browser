import { app, WebContents } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import {
  COMMANDS,
  CommandId,
  KeyBindingResult,
  KeyBindings,
  checkBindable,
  commandAccelerator,
  defaultAccelerator,
  isCommandId,
  normalizeAccelerator,
  setKeyBindings,
} from '../shared/commands';
import { reservedKeyOwner } from './extensionCommands';
import { writeFileAtomic } from './writeFileAtomic';

/**
 * The user's hotkeys (browser://settings → Keyboard Shortcuts), in `userData/keybindings.json`:
 * `{ "tab.new": "Cmd+Shift+N", "view.history": null }`, only the commands that differ from the
 * table in src/shared/commands.ts, null for none. A file of its own, so Reset to defaults in
 * Settings leaves the hotkeys alone. Accelerators are written for this platform ("Cmd", "Ctrl").
 *
 * One command per key combination: keys given to a command are taken from the command that had
 * them. The menu's role keys (Copy, Quit…) and the keys the overlays handle themselves cannot be
 * taken (reservedKeyOwner). A change rebuilds the menu and goes to every overlay, internal page
 * and title bar (onChange, from main.ts).
 */

const isMac = process.platform === 'darwin';
const FILE = () => path.join(app.getPath('userData'), 'keybindings.json');

let bindings: KeyBindings = {};
let onChange: () => void = () => {};

export function loadKeyBindings(changed: () => void) {
  onChange = changed;
  try {
    const data: unknown = JSON.parse(fs.readFileSync(FILE(), 'utf-8'));
    if (data && typeof data === 'object') {
      for (const [id, acc] of Object.entries(data)) {
        if (!isCommandId(id)) continue;
        if (acc === null || (typeof acc === 'string' && checkBindable(acc, isMac) === 'ok')) bindings[id] = acc;
      }
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') console.error('[keyBindings] Could not read keybindings.json:', err);
  }
  setKeyBindings(bindings);
}

export function keyBindings(): KeyBindings {
  return { ...bindings };
}

function save() {
  setKeyBindings(bindings);
  try {
    writeFileAtomic(FILE(), JSON.stringify(bindings, null, 2));
  } catch (err) {
    console.error('[keyBindings] Could not save keybindings.json:', err);
  }
  onChange();
}

/** Bind or unbind (null) without saving; the default leaves the file. */
function put(id: CommandId, accelerator: string | null) {
  const def = defaultAccelerator(id, isMac);
  const same = accelerator === null ? def === undefined : def !== undefined && normalizeAccelerator(def, isMac) === normalizeAccelerator(accelerator, isMac);
  if (same) delete bindings[id];
  else bindings[id] = accelerator;
}

/** The other command that has these keys now, if any. */
function holderOf(accelerator: string, except: CommandId): CommandId | undefined {
  const key = normalizeAccelerator(accelerator, isMac);
  return (Object.keys(COMMANDS) as CommandId[]).find((id) => {
    if (id === except) return false;
    const acc = commandAccelerator(id, isMac);
    return acc !== undefined && normalizeAccelerator(acc, isMac) === key;
  });
}

/** Give `id` these keys (taking them from the command that has them), or none (null). */
export function setKeyBinding(id: unknown, accelerator: unknown): KeyBindingResult {
  if (!isCommandId(id)) return { ok: false, error: 'invalid' };
  if (accelerator === null) {
    put(id, null);
    save();
    return { ok: true };
  }
  if (typeof accelerator !== 'string') return { ok: false, error: 'invalid' };
  const check = checkBindable(accelerator, isMac);
  if (check !== 'ok') return { ok: false, error: check };
  const owner = reservedKeyOwner(accelerator);
  if (owner) return { ok: false, error: 'reserved', owner };
  const tookFrom = holderOf(accelerator, id);
  if (tookFrom) put(tookFrom, null);
  put(id, accelerator);
  save();
  return { ok: true, tookFrom };
}

/** Back to the default keys, taken from the command that has them meanwhile; no id: every command. */
export function resetKeyBinding(id?: unknown): KeyBindingResult {
  if (id === undefined || id === null) {
    bindings = {};
    save();
    return { ok: true };
  }
  if (!isCommandId(id)) return { ok: false, error: 'invalid' };
  delete bindings[id];
  const def = defaultAccelerator(id, isMac);
  const tookFrom = def ? holderOf(def, id) : undefined;
  if (tookFrom) put(tookFrom, null);
  save();
  return { ok: true, tookFrom };
}

/* ────── Recording keys ────── */

/** KeyboardEvent.code → Electron's key name; codes not listed cannot be bound. */
const CODE_KEYS: Record<string, string> = {
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.',
  Slash: '/', Backslash: '\\', Backquote: '`', Space: 'Space', Tab: 'Tab', Enter: 'Enter', NumpadEnter: 'Enter',
  Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Escape: 'Escape', ArrowUp: 'Up', ArrowDown: 'Down',
  ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
};

/** The physical key, as on a US keyboard: ⌘T stays ⌘T in a Cyrillic layout, as the menu matches it. */
function keyOf(code: string): string | undefined {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return CODE_KEYS[code];
}

const recordings = new Map<WebContents, (accelerator: string | null) => void>();

/**
 * The next key combination pressed in `wc`, null on Escape or cancelRecording. Until then
 * `before-input-event` holds every key down back from the page and from the menu, so ⌘T is
 * recorded instead of opening a tab.
 */
export function recordKeys(wc: WebContents): Promise<string | null> {
  cancelRecording(wc);
  return new Promise((resolve) => {
    const onInput = (event: Electron.Event, input: Electron.Input) => {
      if (input.type !== 'keyDown') return;
      event.preventDefault();
      if (input.isAutoRepeat) return;
      const plain = !input.shift && !input.control && !input.alt && !input.meta;
      if (input.key === 'Escape' && plain) return finish(null);
      const key = keyOf(input.code);
      if (!key) return; // a modifier on its own, or a key that cannot be bound: keep waiting
      const mods = [
        ...(input.meta ? [isMac ? 'Cmd' : 'Super'] : []),
        ...(input.control ? ['Ctrl'] : []),
        ...(input.alt ? ['Alt'] : []),
        ...(input.shift ? ['Shift'] : []),
      ];
      finish([...mods, key].join('+'));
    };
    const finish = (accelerator: string | null) => {
      if (recordings.get(wc) !== finish) return;
      recordings.delete(wc);
      if (!wc.isDestroyed()) {
        wc.off('before-input-event', onInput);
        wc.off('did-start-navigation', cancel);
      }
      resolve(accelerator);
    };
    const cancel = () => finish(null);
    recordings.set(wc, finish);
    wc.on('before-input-event', onInput);
    wc.on('did-start-navigation', cancel);
    wc.once('destroyed', cancel);
  });
}

export function cancelRecording(wc: WebContents) {
  recordings.get(wc)?.(null);
}
