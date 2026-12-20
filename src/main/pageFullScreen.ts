import { BrowserWindow } from 'electron';

/**
 * Windows where a page is in full screen of its own (requestFullscreen, a video): it takes the
 * whole window, and neither title bar strip shows there (windowControls.ts, titleBarAutoHide.ts),
 * nor does the notice keep the strip's place (toast.ts). The user's own full screen keeps both strips.
 *
 * The window emits enter-html-full-screen before enter-full-screen, and leave-html-full-screen
 * before leave-full-screen (measured). Leaving full screen from the window first came without
 * leave-html-full-screen (measured once), so that clears the flag too: no page stays in full
 * screen in a window that is not. Watch a window before TabManager, which lays out on all four
 * events, adds its listeners: it then finds the flag current.
 */

const inFullScreen = new WeakSet<BrowserWindow>();
const watched = new WeakSet<BrowserWindow>();

export function watchPageFullScreen(win: BrowserWindow) {
  if (watched.has(win)) return;
  watched.add(win);
  win.on('enter-html-full-screen', () => inFullScreen.add(win));
  win.on('leave-html-full-screen', () => inFullScreen.delete(win));
  win.on('leave-full-screen', () => inFullScreen.delete(win));
}

/** Whether a page of `win` is in full screen of its own. */
export function inPageFullScreen(win: BrowserWindow): boolean {
  return inFullScreen.has(win);
}
