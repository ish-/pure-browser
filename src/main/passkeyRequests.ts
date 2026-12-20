import { BrowserWindow, dialog, ipcMain, WebContents } from 'electron';

/**
 * A sheet with Cancel while a page waits for a passkey or a security key (src/preload/passkeyRequests.ts):
 * Electron has no window of its own for it, and Chromium keeps the request pending for at least
 * 3 minutes.
 */

/**
 * How long a request waits before its sheet shows. Requests that fail do so at once (another one
 * pending, a document without focus), and so does a security key that is already at hand.
 */
const SHOW_AFTER_MS = 500;

/** Pages whose request waits, with what ends the wait in main: the delay, then the sheet. */
const waiting = new Map<WebContents, AbortController>();

export function setupPasskeyRequests(isActiveTab: (wc: WebContents) => boolean): void {
  // Answers whether the user cancelled. A tab not in front is answered yes at once: its sheet
  // would sit over another site, and nothing there would answer the request anyway.
  ipcMain.handle('webauthn:pending', async (event, kind: unknown): Promise<boolean> => {
    const wc = event.sender;
    if (!isActiveTab(wc)) return true;
    waiting.get(wc)?.abort();
    const done = new AbortController();
    waiting.set(wc, done);
    // A page that navigates or goes away takes its request with it, and says nothing.
    const end = () => done.abort();
    wc.on('did-navigate', end);
    wc.on('render-process-gone', end);
    wc.once('destroyed', end);
    try {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, SHOW_AFTER_MS);
        done.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      if (done.signal.aborted) return false;
      const win = BrowserWindow.fromWebContents(wc);
      if (!win) return true;
      await dialog.showMessageBox(win, {
        type: 'info',
        message: kind === 'create'
          ? `${siteOf(wc)} wants to save a passkey or security key`
          : `${siteOf(wc)} asks for a passkey or security key`,
        detail: 'Sygn can’t show passkeys from your phone (QR code) or from iCloud Keychain. '
          + 'If you have a USB security key, insert it and touch it.\n\n'
          + 'Cancel lets the site offer another way.',
        buttons: ['Cancel'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal: done.signal,
      });
      return !done.signal.aborted;
    } finally {
      if (waiting.get(wc) === done) waiting.delete(wc);
      if (!wc.isDestroyed()) {
        wc.off('did-navigate', end);
        wc.off('render-process-gone', end);
        wc.off('destroyed', end);
      }
    }
  });

  ipcMain.on('webauthn:settled', (event) => waiting.get(event.sender)?.abort());
}

function siteOf(wc: WebContents): string {
  try {
    return new URL(wc.getURL()).host || 'This page';
  } catch {
    return 'This page';
  }
}
