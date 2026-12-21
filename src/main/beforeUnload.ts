import { dialog, BrowserWindow, WebContents } from 'electron';

/**
 * Pages that ask before they are left: a `beforeunload` handler that cancels the event (YouTube
 * Music while it plays, editors with unsaved changes).
 *
 * Chromium asks the browser whether to leave such a page, and Electron passes the question on as
 * the WebContents event 'will-prevent-unload', answered synchronously: unless a listener calls
 * preventDefault(), the page stays. With no listener, Cmd+R, back/forward, the omnibar and links
 * did nothing on such a page, without a word. Chrome asks "Reload site?" or "Leave site?"; so do
 * we, with a sheet on the tab's window.
 *
 * The answer cannot wait, so the sheet is showMessageBoxSync: the main process waits on it. The
 * page asks only after the user has interacted with it (Chromium's sticky user activation), so
 * the sheet comes after a click or a key press, not by itself.
 *
 * Closing a tab (webContents.close() without waitForBeforeUnload) does not ask.
 */

/** Pages being reloaded (markReload): their question is "Reload site?". */
const reloading = new WeakSet<WebContents>();

/** Call before reload() / reloadIgnoringCache(), so that a page that asks is asked "Reload site?". */
export function markReload(wc: WebContents): void {
  reloading.add(wc);
}

function hostOf(url: string): string {
  try { return new URL(url).host || url; } catch { return url; }
}

export function watchBeforeUnload(wc: WebContents, windowOf: () => BrowserWindow | null): void {
  wc.on('will-prevent-unload', (event) => {
    const reload = reloading.delete(wc);
    // Asked when it happens: the tab may have moved to another window since (TabManager.moveTabTo).
    const win = windowOf();
    // No window shows the page (a tab set not on screen): it stays, as without the dialog.
    if (!win || win.isDestroyed()) return;
    const host = hostOf(wc.getURL());
    const response = dialog.showMessageBoxSync(win, {
      type: 'question',
      message: reload ? 'Reload site?' : 'Leave site?',
      detail: `Changes you made on ${host} may not be saved.`,
      buttons: [reload ? 'Reload' : 'Leave', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0) event.preventDefault();
  });
  // A navigation that started went through without asking (no handler, or no user activation):
  // the mark is spent. One that was asked about cleared it above.
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame) reloading.delete(wc);
  });
}
