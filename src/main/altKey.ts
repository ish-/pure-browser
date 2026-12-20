import { app, WebContents, webContents } from 'electron';

/**
 * Whether ⌥/Alt is held, for the app's own uses of it: it keeps the auto-hiding title bar from
 * coming (titleBarAutoHide.ts) and shows where the link under the pointer goes (linkHint.ts).
 *
 * Electron cannot ask the keyboard for its modifiers: the key is followed through the key events
 * of every webContents of the app (`before-input-event`), which come only while the app is in
 * front. Its release may come while another app has the keyboard, so it counts as let go when a
 * window of the app loses the focus.
 */

let down = false;
/** Shift, Control or ⌘/Meta is down with it. */
let others = false;
let started = false;
const watched = new WeakSet<WebContents>();
const listeners = new Set<(down: boolean) => void>();

function set(next: boolean) {
  if (next === down) return;
  down = next;
  for (const listener of listeners) listener(down);
}

function watch(wc: WebContents) {
  if (watched.has(wc)) return;
  watched.add(wc);
  wc.on('before-input-event', (_event, input) => {
    const pressed = input.type === 'keyDown';
    const held = (key: string, flag: boolean) => (input.key === key ? pressed : flag);
    others = held('Shift', input.shift) || held('Control', input.control) || held('Meta', input.meta);
    set(held('Alt', input.alt));
  });
}

function start() {
  if (started) return;
  started = true;
  for (const wc of webContents.getAllWebContents()) watch(wc);
  app.on('web-contents-created', (_event, wc) => watch(wc));
  app.on('browser-window-blur', () => {
    others = false;
    set(false);
  });
}

/** ⌥/Alt is down, as the key events of the app's pages last told. */
export function altKeyDown(): boolean {
  start();
  return down;
}

/** ⌥/Alt is down and no other modifier: what an ⌥-click needs, as mouse events do not tell their modifiers. */
export function onlyAltDown(): boolean {
  start();
  return down && !others;
}

/** Call `listener` whenever ⌥/Alt goes down or up. Returns the unsubscribe. */
export function onAltKey(listener: (down: boolean) => void): () => void {
  start();
  listeners.add(listener);
  return () => listeners.delete(listener);
}
