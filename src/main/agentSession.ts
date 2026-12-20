import type { WebContents } from 'electron';
import { AgentError } from './agentAccess';
import { debuggerReleased } from './tabKeepAwake';

/*
 * An agent's Chrome DevTools Protocol session with one shared tab: the tab's own
 * webContents.debugger, attached on first use and let go when the tab stops being shared
 * (detach, from agentTools.ts detachAgent). There is no browser-wide endpoint.
 *
 * Besides carrying agentTools.ts's commands, it keeps track of three things:
 * - Frames of another site in a renderer of their own (out-of-process iframes). The tab's
 *   session does not reach into them: Target.setAutoAttach with `flatten` gives each one a
 *   session of its own, and refs into such a frame carry its number (`f2e45`). Frames of the
 *   same process are part of their parent's session and their refs are plain (`e45`).
 * - JavaScript dialogs (alert, confirm). While one is open the page's main thread waits, and so
 *   does every input event and read sent to it: agentTools.ts returns as soon as one opens,
 *   and handle_dialog answers it.
 * - File choosers. While an agent's input runs, a chooser the page opens is not shown
 *   (Page.setInterceptFileChooserDialog) but kept for upload_file.
 */

const PROTOCOL_VERSION = '1.3';

export type Cdp = <T = any>(method: string, params?: Record<string, unknown>) => Promise<T>;

/** A dialog the page waits on. beforeunload is not one: beforeUnload.ts asks the user itself. */
export interface PageDialog {
  type: 'alert' | 'confirm' | 'prompt';
  message: string;
  /** The session that reported it, which answers it. */
  sessionId: string;
}

/** A file chooser the page opened during an agent's input; it was not shown. */
export interface FileChooser {
  ref: string;
  multiple: boolean;
}

/** An out-of-process iframe. Its frame id is also its target id. */
interface ChildFrame {
  sessionId: string;
  frameId: string;
  /** Refs into the frame start with f<index>. Not reused while the tab is attached. */
  index: number;
  /** The session of the frame holding its <iframe> element ('' is the tab's own). */
  parentSessionId: string;
}

/** An element, by the ref snapshot gave for it. */
export interface NodeRef {
  ref: string;
  sessionId: string;
  backendNodeId: number;
  cdp: Cdp;
}

const sessions = new WeakMap<WebContents, AgentSession>();

export class AgentSession {
  dialog?: PageDialog;
  /** The last chooser intercepted during an input (takeFileChooser). */
  private fileChooser?: FileChooser;
  private readonly frames = new Map<string, ChildFrame>();
  private nextIndex = 1;
  private readonly dialogWaiters = new Set<(dialog: PageDialog) => void>();
  private intercepting = false;
  private readonly ready: Promise<AgentSession>;

  /** The tab's session, attached and set up on first use. */
  static for(wc: WebContents): Promise<AgentSession> {
    if (wc.isDestroyed()) return Promise.reject(new AgentError('The tab was closed.'));
    let session = sessions.get(wc);
    if (!session || !wc.debugger.isAttached()) {
      session?.forget();
      session = new AgentSession(wc);
      sessions.set(wc, session);
    }
    return session.ready;
  }

  /** The tab's session if there is one, without attaching. */
  static peek(wc: WebContents): AgentSession | undefined {
    return sessions.get(wc);
  }

  private constructor(private readonly wc: WebContents) {
    this.ready = this.attach();
    this.ready.catch(() => sessions.get(wc) === this && sessions.delete(wc));
  }

  private async attach(): Promise<AgentSession> {
    const dbg = this.wc.debugger;
    if (!dbg.isAttached()) {
      try {
        dbg.attach(PROTOCOL_VERSION);
      } catch (err) {
        throw new AgentError(`Cannot attach to the tab: ${(err as Error).message}`);
      }
    }
    dbg.on('message', this.onMessage);
    dbg.on('detach', this.onDetach);
    const cdp = this.cdp();
    // Sent, not awaited: some go to the renderer, which does not answer while the page shows a
    // dialog (a page that alerts as it loads, right after open_tab). A session dispatches its
    // commands in the order they are sent, so whatever is sent next comes after them anyway.
    // A tab that is not in front (or a window that is not focused) does not get focus
    // and key events otherwise. The page then also reads document.hasFocus() as true.
    cdp('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    cdp('Page.enable').catch(() => {});
    void this.autoAttach('');
    return this;
  }

  /** Let go of the tab. */
  detach() {
    this.forget();
    if (this.wc.isDestroyed() || !this.wc.debugger.isAttached()) return;
    try {
      this.wc.debugger.detach();
    } catch {
      /* already detached */
    }
    // A tab kept awake gets its focus emulation back (tabKeepAwake.ts).
    debuggerReleased(this.wc);
  }

  private forget() {
    if (!this.wc.isDestroyed()) {
      this.wc.debugger.removeListener('message', this.onMessage);
      this.wc.debugger.removeListener('detach', this.onDetach);
    }
    if (sessions.get(this.wc) === this) sessions.delete(this.wc);
    this.frames.clear();
    this.dialog = undefined;
    this.dialogWaiters.clear();
  }

  private readonly onDetach = () => this.forget();

  /** Commands to the tab's own session (''), or to an out-of-process frame's. */
  cdp(sessionId = ''): Cdp {
    return (method, params) => {
      if (this.wc.isDestroyed()) return Promise.reject(new AgentError('The tab was closed.'));
      return this.wc.debugger.sendCommand(method, params, sessionId || undefined);
    };
  }

  private autoAttach(sessionId: string) {
    return this.cdp(sessionId)('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
  }

  private readonly onMessage = (_event: Electron.Event, method: string, params: any, sessionId?: string) => {
    const from = sessionId ?? '';
    switch (method) {
      case 'Target.attachedToTarget': {
        const child: string = params.sessionId;
        if (params.targetInfo?.type !== 'iframe') {
          // Workers come along with auto-attach; agents have no use for them.
          this.cdp(from)('Target.detachFromTarget', { sessionId: child }).catch(() => {});
          return;
        }
        this.frames.set(child, { sessionId: child, frameId: params.targetInfo.targetId, index: this.nextIndex++, parentSessionId: from });
        const cdp = this.cdp(child);
        void Promise.all([
          cdp('Page.enable').catch(() => {}),
          this.autoAttach(child),
          this.intercepting ? cdp('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {}) : undefined,
        ]);
        return;
      }
      case 'Target.detachedFromTarget':
        this.frames.delete(params.sessionId);
        return;
      case 'Page.javascriptDialogOpening': {
        const type = params.type;
        if (type !== 'alert' && type !== 'confirm' && type !== 'prompt') return;
        const dialog: PageDialog = { type, message: String(params.message ?? ''), sessionId: from };
        this.dialog = dialog;
        for (const waiter of this.dialogWaiters) waiter(dialog);
        this.dialogWaiters.clear();
        return;
      }
      case 'Page.javascriptDialogClosed':
        this.dialog = undefined;
        return;
      case 'Page.fileChooserOpened':
        if (typeof params.backendNodeId === 'number') {
          this.fileChooser = { ref: this.refOf(from, params.backendNodeId), multiple: params.mode === 'selectMultiple' };
        }
        return;
    }
  };

  /* ────── Dialogs ────── */

  /**
   * Wait for work, or for a dialog to open meanwhile: work that sends input to the page does
   * not finish until the dialog is answered. Work that loses the race goes on in the background.
   */
  async raceDialog<T>(work: Promise<T>): Promise<{ value: T } | { dialog: PageDialog }> {
    work.catch(() => {});
    let waiter!: (dialog: PageDialog) => void;
    const opened = new Promise<PageDialog>((resolve) => {
      waiter = resolve;
      this.dialogWaiters.add(resolve);
    });
    try {
      return await Promise.race([work.then((value) => ({ value })), opened.then((dialog) => ({ dialog }))]);
    } finally {
      this.dialogWaiters.delete(waiter);
    }
  }

  /** Answer the open dialog, and close the message box Electron shows for it. */
  async answerDialog(accept: boolean): Promise<PageDialog> {
    const dialog = this.dialog;
    if (!dialog) throw new AgentError('No dialog is open in this tab.');
    const answer = (sessionId: string) =>
      this.cdp(sessionId)('Page.handleJavaScriptDialog', { accept }).then(() => true, () => false);
    // The session that reported it, else the tab's own.
    const answered = (await answer(dialog.sessionId)) || (!!dialog.sessionId && (await answer('')));
    this.dialog = undefined;
    if (!answered) throw new AgentError('The dialog is not open any more: it was answered meanwhile.');
    // Electron shows alert() and confirm() itself (its '-run-dialog' handler in lib/browser/api/web-contents.ts),
    // and CDP's answer does not close that box. '-cancel-dialogs' is the internal event with which Chromium has
    // Electron close a tab's boxes: they close without answering again. If a later Electron drops the event, the
    // box stays until the user closes it, and that second answer is ignored (tried in Electron 45).
    this.wc.emit('-cancel-dialogs');
    return dialog;
  }

  /* ────── File choosers ────── */

  /** The chooser intercepted since the last call, if any. */
  takeFileChooser(): FileChooser | undefined {
    const chooser = this.fileChooser;
    this.fileChooser = undefined;
    return chooser;
  }

  async interceptFileChoosers(on: boolean) {
    this.intercepting = on;
    const ids = ['', ...this.frames.keys()];
    await Promise.all(ids.map((id) => this.cdp(id)('Page.setInterceptFileChooserDialog', { enabled: on }).catch(() => {})));
  }

  /* ────── Refs and frames ────── */

  refOf(sessionId: string, backendNodeId: number): string {
    const frame = sessionId ? this.frames.get(sessionId) : undefined;
    return frame ? `f${frame.index}e${backendNodeId}` : `e${backendNodeId}`;
  }

  node(ref: unknown): NodeRef {
    const text = String(ref ?? '').trim();
    const m = /^(?:f(\d+))?e(\d+)$/.exec(text);
    if (!m) throw new AgentError(`Not a ref: ${text}. Refs look like e123 (or f1e23 in a frame of another site) and come from snapshot.`);
    let sessionId = '';
    if (m[1]) {
      const frame = [...this.frames.values()].find((f) => f.index === Number(m[1]));
      if (!frame) throw new AgentError(`${text} is in a frame that is not on the page any more. Take a new snapshot.`);
      sessionId = frame.sessionId;
    }
    return { ref: text, sessionId, backendNodeId: Number(m[2]), cdp: this.cdp(sessionId) };
  }

  /** The session of an out-of-process frame, by frame id; undefined for a frame of its parent's process. */
  frameSession(frameId: string): string | undefined {
    for (const frame of this.frames.values()) if (frame.frameId === frameId) return frame.sessionId;
    return undefined;
  }

  /** Scroll the iframes that hold a session's frame into view, outermost first. */
  async revealFrame(sessionId: string): Promise<void> {
    const frame = sessionId ? this.frames.get(sessionId) : undefined;
    if (!frame) return;
    await this.revealFrame(frame.parentSessionId);
    const parent = this.cdp(frame.parentSessionId);
    const { backendNodeId } = await parent<{ backendNodeId: number }>('DOM.getFrameOwner', { frameId: frame.frameId });
    await parent('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
  }

  /**
   * Where a session's viewport starts in the tab's, in CSS px: the content box of each iframe
   * that holds it. Coordinates in the session (DOM.getContentQuads) plus this are the tab's.
   */
  async frameOrigin(sessionId: string): Promise<{ x: number; y: number }> {
    if (!sessionId) return { x: 0, y: 0 };
    const frame = this.frames.get(sessionId);
    if (!frame) throw new AgentError('The frame is not on the page any more. Take a new snapshot.');
    const outer = await this.frameOrigin(frame.parentSessionId);
    const parent = this.cdp(frame.parentSessionId);
    const { backendNodeId } = await parent<{ backendNodeId: number }>('DOM.getFrameOwner', { frameId: frame.frameId });
    const { model } = await parent<{ model: { content: number[] } }>('DOM.getBoxModel', { backendNodeId });
    return { x: outer.x + model.content[0], y: outer.y + model.content[1] };
  }
}
