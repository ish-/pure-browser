import { app, dialog, BrowserWindow, RenderProcessGoneDetails, WebContents } from 'electron';

/**
 * Pages that crashed or hang.
 *
 * A tab whose page crashed shows nothing: its view keeps a white background and no renderer. For
 * the active tab, TabManager asks here what to do (Chrome's "Aw, Snap!" page has the same choice);
 * a tab in the background is reloaded when it is switched to.
 *
 * A page that stops answering input ('unresponsive', Chromium's hang monitor) gets Chrome's "Page
 * Unresponsive" choice: wait, or end its renderer and reload or close the tab. The sheet goes away
 * by itself when the page answers again ('responsive').
 *
 * Several tabs of one site can share a renderer process and crash or hang together; only the
 * active one asks.
 */

let quitting = false;
app.on('before-quit', () => { quitting = true; });

/** Pages whose renderer we end ourselves (exitHungPage): their crash is not one to tell about. */
const exiting = new WeakSet<WebContents>();

/** Whether a gone renderer is a crash to tell about: not a clean exit, not the app quitting, not ours. */
export function isCrash(details: RenderProcessGoneDetails, wc?: WebContents): boolean {
  if (wc && exiting.has(wc)) {
    exiting.delete(wc);
    return false;
  }
  return !quitting && details.reason !== 'clean-exit';
}

/**
 * End a hung page's renderer; resolves once it is gone. The process dies asynchronously, and a
 * reload() issued before that is lost: the page stays white, crashed.
 */
export function exitHungPage(wc: WebContents): Promise<void> {
  if (wc.isDestroyed() || wc.isCrashed()) return Promise.resolve();
  exiting.add(wc);
  const gone = new Promise<void>((resolve) => {
    const done = () => {
      wc.off('render-process-gone', done);
      wc.off('destroyed', done);
      resolve();
    };
    wc.on('render-process-gone', done);
    wc.on('destroyed', done);
  });
  wc.forcefullyCrashRenderer();
  return gone;
}

export type HangChoice = 'wait' | 'reload' | 'close';

/** Pages with an open "unresponsive" sheet: Chromium may report the same hang again meanwhile. */
const askingAboutHang = new WeakSet<WebContents>();

/** Wait (Return, Escape), Reload or Close Tab; 'wait' as well when the page answers again first. */
export async function askAboutHang(win: BrowserWindow, page: { title: string; url: string }, wc: WebContents): Promise<HangChoice> {
  if (askingAboutHang.has(wc)) return 'wait';
  askingAboutHang.add(wc);
  const answered = new AbortController();
  const onResponsive = () => answered.abort();
  wc.once('responsive', onResponsive);
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      message: 'Page unresponsive',
      detail: `${page.title || page.url}\n${page.url}\n\nYou can wait for it to become responsive, or end it and reload or close the tab.`,
      buttons: ['Wait', 'Reload', 'Close Tab'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal: answered.signal,
    });
    return response === 1 ? 'reload' : response === 2 ? 'close' : 'wait';
  } finally {
    askingAboutHang.delete(wc);
    if (!wc.isDestroyed()) wc.off('responsive', onResponsive);
  }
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
