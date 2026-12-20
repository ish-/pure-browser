import { desktopCapturer, dialog, session, webContents, type BrowserWindow, type WebContents } from 'electron';
import { noteMediaCapture } from './tabLifecycle';

/*
 * Screen sharing: `navigator.mediaDevices.getDisplayMedia()`.
 *
 * Electron answers it only through `session.setDisplayMediaRequestHandler`; without one the page
 * gets NotSupportedError (tested). Before the handler Electron asks the permission handler for
 * 'display-capture', which sitePermissions.ts grants without a prompt: the picker below is the
 * consent, as in Chrome and Safari, and a remembered Allow would skip nothing.
 *
 * The spec wants transient activation; Electron 45 does not check (tested: the handler runs with
 * `userGesture: false`), so a page could open the picker on load. This handler refuses such calls.
 *
 * On macOS 15+ the picker is the system's own (ScreenCaptureKit's SCContentSharingPicker: a
 * screen, a window or an app, with the system's own sharing indicator). Electron's
 * `useSystemPicker` option would open it before the handler runs, so nothing could refuse a call
 * without a gesture. Instead the handler answers as Electron's own wrapper does
 * (lib/browser/api/session.ts): with a video source whose id names the native picker,
 * `window:-4:<n>` (kMacOsNativePickerId in content/public/browser/desktop_media_id.h), `n` a fresh
 * negative number per request. Tested on macOS 15.3: the picker opens, the page's promise waits,
 * and capture starts only once something is picked (the system log shows `pickerDidEnd`, then
 * `SCStream startCapture`, and replayd "skip alert for contentFilter from picker"). Whether an app
 * without Screen Recording permission gets a prompt was not tested. That id is Electron's internal
 * detail: check it after an Electron upgrade.
 *
 * Known issue: Electron 45's patch behind that id
 * (feat_allow_usage_of_sccontentsharingpicker_on_supported_platforms.patch) opens the picker on
 * every start of the capture device and keeps no choice, so a device restart asks again. Blink
 * restarts it when `applyConstraints()` changes the format of a track that is its source's only
 * one (apply_constraints_processor.cc). Google Meet asks twice: the system log shows `present`,
 * a pick, `startCapture`, `stopCapture` 40 ms later and `present` again. Electron 46 drives
 * `useSystemPicker` through Chromium's own picker, which keeps the choice across restarts
 * (electron/electron#51243, backported to 46 in #55856), and rejects picker ids returned from
 * the handler: on 46 this module has to move to `useSystemPicker: true`.
 *
 * Elsewhere a message box offers the screens from desktopCapturer, and on Windows the system's
 * sound (`loopback`) when the page asks for audio. No windows and no tabs (untested).
 */

/** content/public/browser/desktop_media_id.h, kMacOsNativePickerId. */
const MAC_NATIVE_PICKER_ID = -4;
let nativePickerRequest = -1;

export interface DisplayCaptureHost {
  /** The window a tab's webContents belongs to, also for tabs not on screen. */
  windowFor: (wc: WebContents) => BrowserWindow | undefined;
}

function hasSystemPicker(): boolean {
  return process.platform === 'darwin' && Number(process.getSystemVersion().split('.')[0]) >= 15;
}

function displayName(origin: string): string {
  try {
    const url = new URL(origin);
    return url.protocol === 'file:' ? 'A local file' : url.host;
  } catch {
    return 'This page';
  }
}

/** A message box with the screens: the picker where the system has none. */
async function chooseScreen(
  wc: WebContents,
  origin: string,
  audioRequested: boolean,
  host: DisplayCaptureHost
): Promise<Electron.Streams | null> {
  const screens = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  if (screens.length === 0 || wc.isDestroyed()) return null;

  const offerSound = process.platform === 'win32' && audioRequested;
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    message: `${displayName(origin)} wants to share your screen`,
    buttons: [
      ...screens.map((s) => (screens.length === 1 ? 'Share Entire Screen' : `Share ${s.name}`)),
      'Cancel',
    ],
    // Cancel is the default: the box can appear while you type in the page.
    defaultId: screens.length,
    cancelId: screens.length,
    ...(offerSound ? { checkboxLabel: 'Also share system audio', checkboxChecked: false } : {}),
  };
  const win = host.windowFor(wc);
  const { response, checkboxChecked } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  const screen = screens[response];
  if (!screen || wc.isDestroyed()) return null;
  return { video: screen, ...(offerSound && checkboxChecked ? { audio: 'loopback' as const } : {}) };
}

/** Install the handler on the default session. Call before any tab is created. */
export function setupDisplayCapture(host: DisplayCaptureHost) {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const { frame } = request;
    const wc = frame && !frame.isDestroyed() ? webContents.fromFrame(frame) : undefined;
    // `callback(null)` rejects the page's promise (AbortError).
    if (!request.userGesture || !request.videoRequested || !wc || wc.isDestroyed()) {
      callback(null);
      return;
    }

    if (hasSystemPicker()) {
      // A capturing page does not freeze, sleep or get archived (tabLifecycle.ts), even if the
      // picker is then cancelled: the system picker tells nobody which.
      noteMediaCapture(wc);
      callback({ video: { id: `window:${MAC_NATIVE_PICKER_ID}:${nativePickerRequest--}`, name: '' } });
      return;
    }

    chooseScreen(wc, request.securityOrigin, request.audioRequested, host).then((streams) => {
      if (streams && !wc.isDestroyed()) noteMediaCapture(wc);
      callback(streams);
    }, (err) => {
      console.error('[DisplayCapture] Picking a screen failed:', err);
      callback(null);
    });
  });
}
