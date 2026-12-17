import { app, dialog, BrowserWindow, RenderProcessGoneDetails } from 'electron';

/**
 * A tab whose page crashed shows nothing: its view keeps a white background and no renderer. For
 * the active tab, TabManager asks here what to do (Chrome's "Aw, Snap!" page has the same choice);
 * a tab in the background is reloaded when it is switched to.
 *
 * Several tabs of one site can share a renderer process and crash together; only the active one
 * asks.
 */

let quitting = false;
app.on('before-quit', () => { quitting = true; });

/** Whether a gone renderer is a crash to tell about: not a clean exit, not the app quitting. */
export function isCrash(details: RenderProcessGoneDetails): boolean {
  return !quitting && details.reason !== 'clean-exit';
}

const REASONS: Partial<Record<RenderProcessGoneDetails['reason'], string>> = {
  crashed: 'The page crashed.',
  oom: 'The page ran out of memory.',
  killed: 'The process of the page was killed.',
  'abnormal-exit': 'The process of the page exited unexpectedly.',
  'launch-failed': 'The process of the page could not start.',
  'integrity-failure': 'The code integrity checks of Windows failed.',
  'memory-eviction': 'The page was dropped to free memory.',
};

export type CrashChoice = 'reload' | 'close' | 'keep';

/** A sheet on the window: Reload (Return), Close Tab, or Cancel (Escape) to leave the tab blank. */
export async function askAboutCrash(win: BrowserWindow, page: { title: string; url: string }, details: RenderProcessGoneDetails): Promise<CrashChoice> {
  const reason = REASONS[details.reason] ?? `The page stopped (${details.reason}).`;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    message: 'Something went wrong while displaying this page',
    detail: `${page.title || page.url}\n${page.url}\n\n${reason}`,
    buttons: ['Reload', 'Close Tab', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  return response === 0 ? 'reload' : response === 1 ? 'close' : 'keep';
}
