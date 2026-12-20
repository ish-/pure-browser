import type { WebContents } from 'electron';
import { AgentSession } from './agentSession';

/*
 * A tab kept awake (TabManager.setKeepAwake) runs as the tab in front does. Its view stays visible
 * (TabManager.syncTabVisibility), so the page never reads `hidden` and its timers are not
 * throttled. This module keeps it focused as well: switching tabs moves the keyboard to another
 * page, and the page would get `blur` and read document.hasFocus() as false. CDP's
 * Emulation.setFocusEmulationEnabled keeps the page focused whatever has the keyboard, through the
 * tab's own debugger, attached for as long as the tab is kept awake. The agent sessions
 * (agentSession.ts) turn on the same emulation and share that attachment.
 *
 * While the debugger is attached Chromium reports no hang of the page ('unresponsive'), and
 * tabLifecycle.ts would not freeze it (a kept-awake tab is never frozen anyway).
 */

const PROTOCOL_VERSION = '1.3';

/** Pages kept focused. */
const kept = new WeakSet<WebContents>();
/** Pages whose debugger this module attached (not an agent's session). */
const attachedHere = new WeakSet<WebContents>();
/** Pages with our 'detach' listener. */
const watched = new WeakSet<WebContents>();

async function emulateFocus(wc: WebContents) {
  if (wc.isDestroyed() || !kept.has(wc)) return;
  const dbg = wc.debugger;
  if (!dbg.isAttached()) {
    try {
      dbg.attach(PROTOCOL_VERSION);
      attachedHere.add(wc);
    } catch (err) {
      console.error('[KeepAwake] Cannot attach:', err);
      return;
    }
  }
  if (!watched.has(wc)) {
    watched.add(wc);
    // DevTools or Chromium ended the session: attach again while the tab is still kept awake.
    dbg.on('detach', () => {
      attachedHere.delete(wc);
      setImmediate(() => void emulateFocus(wc));
    });
  }
  try {
    await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  } catch (err) {
    console.error('[KeepAwake] Focus emulation failed:', err);
  }
}

/** Keep the page focused while its tab is kept awake, or let it go. */
export function keepPageFocused(wc: WebContents, on: boolean) {
  if (wc.isDestroyed()) return;
  if (on) {
    kept.add(wc);
    void emulateFocus(wc);
    return;
  }
  kept.delete(wc);
  // An agent's session keeps the emulation on for itself, and its debugger.
  if (!attachedHere.has(wc) || AgentSession.peek(wc)) return;
  attachedHere.delete(wc);
  const dbg = wc.debugger;
  if (!dbg.isAttached()) return;
  dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false })
    .catch(() => {})
    .finally(() => {
      // Kept awake again meanwhile: leave it attached.
      if (kept.has(wc) || wc.isDestroyed() || AgentSession.peek(wc)) return;
      try { dbg.detach(); } catch {}
    });
}

/**
 * An agent's session let go of the debugger (AgentSession.detach), which ends the emulation with
 * it: a page kept awake gets both back. Electron emits no 'detach' for a detach() of its own.
 */
export function debuggerReleased(wc: WebContents) {
  if (!wc.isDestroyed() && kept.has(wc)) void emulateFocus(wc);
}
