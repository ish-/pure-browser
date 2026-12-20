import { nativeImage, type WebContents } from 'electron';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AgentError, agentTabState } from './agentAccess';
import { AgentSession, type NodeRef, type PageDialog } from './agentSession';
import { cutNote, find, snapshot, TEXT_LIMIT, type SnapshotOptions } from './agentSnapshot';

export { TEXT_LIMIT } from './agentSnapshot';

/*
 * What an agent does inside a tab, through that tab's own Chrome DevTools Protocol
 * session (agentSession.ts). There is no browser-wide CDP endpoint: the agent reaches
 * only tabs that agentAccess.ts lets mcpServer.ts hand over, and only through the
 * operations below, never raw CDP (a page session can read every site's cookies,
 * e.g. Network.getAllCookies).
 */

/** Objects resolved for one call, released after it. */
const OBJECT_GROUP = 'sygn-agent';
/** How long evaluate waits for its value, unless the agent asks for another wait up to the maximum. */
export const EVALUATE_TIMEOUT_MS = 30_000;
export const EVALUATE_TIMEOUT_MAX_MS = 120_000;
/** How long wait_for waits by default, and at most. */
export const WAIT_TIMEOUT_MS = 10_000;
export const WAIT_TIMEOUT_MAX_MS = 120_000;
/** snapshot, find and screenshot give up on a page that does not answer. */
const READ_TIMEOUT_MS = 20_000;
/** Longest side of a screenshot, in pixels; larger images only cost the agent tokens. */
const SCREENSHOT_MAX = 1568;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Let go of a tab that is no longer shared. */
export function detachAgent(wc: WebContents) {
  AgentSession.peek(wc)?.detach();
}

/** Wait until the tab stops loading, at most timeoutMs. False on timeout or when the tab closes. */
export function waitForLoad(wc: WebContents, timeoutMs = 20_000): Promise<boolean> {
  return new Promise((resolve) => {
    if (wc.isDestroyed()) return resolve(false);
    if (!wc.isLoading()) return resolve(true);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      wc.removeListener('did-stop-loading', onStop);
      wc.removeListener('destroyed', onGone);
      resolve(ok);
    };
    const onStop = () => done(true);
    const onGone = () => done(false);
    const timer = setTimeout(() => done(false), timeoutMs);
    wc.on('did-stop-loading', onStop);
    wc.on('destroyed', onGone);
  });
}

/**
 * Wait for the tab's load (open_tab, navigate), or for a dialog that holds it up: the page
 * does not finish loading while one is open. The dialog's text, or ''.
 */
export async function waitForPage(wc: WebContents): Promise<string> {
  const s = await AgentSession.for(wc);
  if (s.dialog) return dialogText(s.dialog);
  const outcome = await s.raceDialog(waitForLoad(wc));
  return 'dialog' in outcome ? dialogText(outcome.dialog) : '';
}

/** After an input: give a navigation it caused the time to start, then wait for it. */
async function settle(wc: WebContents) {
  await delay(300);
  if (!wc.isDestroyed() && wc.isLoadingMainFrame()) await waitForLoad(wc, 15_000);
}

function clip(text: string, hint: string): string {
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}\n${cutNote(text.length, hint)}` : text;
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AgentError(message)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

// A dialog the page opened before the tab's session was attached is not known (agentSession.ts), and reads wait on it too.
const PAGE_SILENT = `The page did not answer within ${READ_TIMEOUT_MS / 1000} s: it may be busy, or showing a dialog the user has to answer.`;

/* ────── Dialogs ────── */

export function dialogText(dialog: PageDialog): string {
  const answer = dialog.type === 'confirm' ? 'accept true for OK, false for Cancel' : 'accept true';
  return (
    `The page opened ${dialog.type === 'alert' ? 'an alert' : `a ${dialog.type}`}: ${JSON.stringify(dialog.message)}. ` +
    `It waits until the dialog is answered, and reads wait too: call handle_dialog (${answer}), or let the user answer it.`
  );
}

/** The tab's session for a read. A read sent while a dialog is open would wait on it. */
async function readSession(wc: WebContents): Promise<AgentSession> {
  const s = await AgentSession.for(wc);
  if (s.dialog) throw new AgentError(dialogText(s.dialog));
  return s;
}

/**
 * Input to the page. File choosers it opens meanwhile are not shown but held for upload_file,
 * and the call comes back as soon as a dialog opens, as the input does not finish before the
 * dialog is answered.
 * @param label What was done, for when a dialog cuts the input's own report short.
 */
async function input(wc: WebContents, label: string, fn: (s: AgentSession) => Promise<string>): Promise<string> {
  const s = await readSession(wc);
  s.takeFileChooser();
  await s.interceptFileChoosers(true);
  try {
    const outcome = await s.raceDialog(fn(s).then(async (done) => {
      await settle(wc);
      return done;
    }));
    if ('dialog' in outcome) return `${label}. ${dialogText(outcome.dialog)}`;
    const chooser = s.takeFileChooser();
    if (!chooser) return outcome.value;
    return (
      `${outcome.value}\nThe page opened a file chooser for ${chooser.ref}${chooser.multiple ? ' (several files allowed)' : ''}; ` +
      `it was not shown. Call upload_file with ref ${chooser.ref} to choose files.`
    );
  } finally {
    // Not awaited: the command goes to the renderer, which does not answer while a dialog is open.
    // A session dispatches commands in the order they are sent, so the next input's `true` comes after it.
    void s.interceptFileChoosers(false);
  }
}

/* ────── Elements by ref ────── */

/** Run a function with `this` = the node of a ref. */
async function callOn<T>(node: NodeRef, fn: string, args: unknown[] = []): Promise<T> {
  let objectId: string;
  try {
    ({ object: { objectId } } = await node.cdp('DOM.resolveNode', { backendNodeId: node.backendNodeId, objectGroup: OBJECT_GROUP }));
  } catch {
    throw new AgentError(`${node.ref} is not on the page any more. Take a new snapshot.`);
  }
  try {
    const r = await node.cdp('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: fn,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (r.exceptionDetails) throw new AgentError(exceptionText(r.exceptionDetails));
    return r.result?.value as T;
  } finally {
    node.cdp('Runtime.releaseObjectGroup', { objectGroup: OBJECT_GROUP }).catch(() => {});
  }
}

function exceptionText(details: any): string {
  return details?.exception?.description ?? details?.exception?.value ?? details?.text ?? 'The page threw an error.';
}

interface Point {
  /** In the tab's viewport, CSS px: where mouse events go. */
  x: number;
  y: number;
  /** For COVERED_BY: the point, and the top left of the node's boxes, in its session's coordinates. */
  local: [number, number, number, number];
}

/** The centre of the node's first visible box, scrolled into view (and the iframes holding it). */
async function pointOf(s: AgentSession, node: NodeRef): Promise<Point> {
  await s.revealFrame(node.sessionId);
  await node.cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId: node.backendNodeId }).catch(() => {});
  let quads: number[][];
  try {
    ({ quads } = await node.cdp<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId: node.backendNodeId }));
  } catch {
    throw new AgentError(`${node.ref} is not on the page any more, or has no box. Take a new snapshot.`);
  }
  const xsOf = (q: number[]) => [q[0], q[2], q[4], q[6]];
  const ysOf = (q: number[]) => [q[1], q[3], q[5], q[7]];
  const box = quads.find((q) => Math.max(...xsOf(q)) - Math.min(...xsOf(q)) >= 1 && Math.max(...ysOf(q)) - Math.min(...ysOf(q)) >= 1);
  if (!box) throw new AgentError(`${node.ref} is not visible.`);
  const x = xsOf(box).reduce((a, b) => a + b) / 4;
  const y = ysOf(box).reduce((a, b) => a + b) / 4;
  const minX = Math.min(...quads.flatMap(xsOf));
  const minY = Math.min(...quads.flatMap(ysOf));
  // A frame of another site: its own coordinates, offset by the iframes that hold it.
  const origin = await s.frameOrigin(node.sessionId);
  return { x: origin.x + x, y: origin.y + y, local: [x, y, minX, minY] };
}

/**
 * What is on top at the point: '' when it is the node itself (or inside it, or its label).
 * The point is in the coordinates of the node's session, which for a frame of the same process
 * are not its document's: they differ by as much as the node's boxes there and its client rect.
 * A ref can be a text node (snapshot gives one to text in an unnamed wrapper): its element is its parent.
 */
const COVERED_BY = `function (x, y, minX, minY) {
  const el = this.nodeType === 1 ? this : this.parentElement;
  let r;
  if (this.nodeType === 1) r = this.getBoundingClientRect();
  else {
    const range = document.createRange();
    range.selectNodeContents(this);
    r = range.getBoundingClientRect();
  }
  x += r.left - minX;
  y += r.top - minY;
  let e = document.elementFromPoint(x, y);
  while (e && e.shadowRoot) {
    const inner = e.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === e) break;
    e = inner;
  }
  if (!e) return 'nothing';
  if (!el || e === el || el.contains(e) || e.control === el) return '';
  const cls = typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\\s+/).join('.') : '';
  return e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + cls;
}`;

/* ────── click, hover, type, press_key, select_option ────── */

/**
 * A trusted mouse click at the node's centre. If something else covers that point,
 * a synthetic click on the node instead, as find in page does (findInPage.ts).
 */
export function click(wc: WebContents, ref: string): Promise<string> {
  return input(wc, `Clicked ${ref}`, async (s) => {
    const node = s.node(ref);
    const p = await pointOf(s, node);
    const cover = await callOn<string>(node, COVERED_BY, p.local);
    if (cover) {
      await callOn(node, 'function () { (this.nodeType === 1 ? this : this.parentElement).click(); }');
      return `Clicked ${node.ref} (${cover} covers it, so the click was a synthetic one on ${node.ref}).`;
    }
    const cdp = s.cdp();
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
    return `Clicked ${node.ref}.`;
  });
}

/** Move the mouse over the node, for menus and tooltips that open on hover. */
export function hover(wc: WebContents, ref: string): Promise<string> {
  return input(wc, `Moved the mouse over ${ref}`, async (s) => {
    const node = s.node(ref);
    const p = await pointOf(s, node);
    const cover = await callOn<string>(node, COVERED_BY, p.local);
    await s.cdp()('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    return cover
      ? `Moved the mouse to ${node.ref}, but ${cover} covers it there, so the pointer is over that instead.`
      : `Moved the mouse over ${node.ref}.`;
  });
}

/** Focus the field; select its content unless appending. Whether it took the focus. */
const FOCUS_FIELD = `function (append) {
  this.focus();
  const root = this.getRootNode();
  const active = root.activeElement;
  if (!(active === this || this.contains(active))) return false;
  if (append) {
    if (typeof this.value === 'string' && typeof this.setSelectionRange === 'function') {
      try { this.setSelectionRange(this.value.length, this.value.length); } catch (e) {}
    }
  } else if (typeof this.select === 'function') {
    this.select();
  } else if (this.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(this);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  return true;
}`;

export function typeText(wc: WebContents, ref: string, text: string, opts: { append?: boolean; submit?: boolean }): Promise<string> {
  const done = `Typed into ${ref}${opts.submit ? ' and pressed Enter' : ''}`;
  return input(wc, done, async (s) => {
    const node = s.node(ref);
    await s.revealFrame(node.sessionId);
    await node.cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId: node.backendNodeId }).catch(() => {});
    const focused = await callOn<boolean>(node, FOCUS_FIELD, [opts.append === true]);
    if (!focused) throw new AgentError(`${node.ref} does not take the focus: is it a text field?`);
    // Text and keys go to the focused element, in whichever frame it is.
    const cdp = s.cdp();
    if (text) await cdp('Input.insertText', { text });
    else if (!opts.append) await dispatchKey(s, 'Backspace');
    if (opts.submit) await dispatchKey(s, 'Enter');
    return `${done}.`;
  });
}

/** Choose options of a <select> by value or label, as a user's choice would: input and change follow. */
const SELECT_OPTIONS = `function (wanted) {
  if (this.tagName !== 'SELECT') return { error: 'not-select' };
  if (this.disabled) return { error: 'disabled' };
  const options = [...this.options];
  const picked = [];
  for (const w of wanted) {
    const o = options.find((o) => o.value === w) || options.find((o) => o.label === w || o.text.trim() === w);
    if (!o) return { error: 'missing', missing: w, options: options.slice(0, 50).map((o) => o.label + (o.value !== o.label ? ' (' + o.value + ')' : '')) };
    if (o.disabled) return { error: 'option-disabled', missing: w };
    picked.push(o);
  }
  if (picked.length > 1 && !this.multiple) return { error: 'single' };
  for (const o of options) o.selected = picked.includes(o);
  this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return { selected: picked.map((o) => o.label) };
}`;

export function selectOption(wc: WebContents, ref: string, values: string[]): Promise<string> {
  return input(wc, `Chose ${values.map((v) => JSON.stringify(v)).join(', ')} in ${ref}`, async (s) => {
    const node = s.node(ref);
    const r = await callOn<{ error?: string; missing?: string; options?: string[]; selected?: string[] }>(node, SELECT_OPTIONS, [values]);
    switch (r.error) {
      case 'not-select':
        throw new AgentError(`${node.ref} is not a <select>. For a custom list, click it and then its option.`);
      case 'disabled':
        throw new AgentError(`${node.ref} is disabled.`);
      case 'missing':
        throw new AgentError(`${node.ref} has no option ${JSON.stringify(r.missing)}. Its options: ${(r.options ?? []).join('; ')}`);
      case 'option-disabled':
        throw new AgentError(`The option ${JSON.stringify(r.missing)} of ${node.ref} is disabled.`);
      case 'single':
        throw new AgentError(`${node.ref} takes one option only.`);
    }
    return `Chose ${(r.selected ?? []).map((l) => JSON.stringify(l)).join(', ')} in ${node.ref}.`;
  });
}

interface KeyDef {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

const NAMED_KEYS: Record<string, KeyDef> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};

/** CDP modifier bits. */
const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Shift: 8 };

/** 'Enter', 'Shift+Tab', 'Control+a', 'x'. */
function parseKey(combo: string): { def: KeyDef; modifiers: number } {
  // The last part is the key; a trailing '+' ('+', 'Control++') is the plus key itself.
  const at = combo.endsWith('+') ? combo.length - 1 : combo.lastIndexOf('+') + 1;
  const name = combo.slice(at).trim();
  const parts = combo.slice(0, Math.max(at - 1, 0)).split('+').map((p) => p.trim());
  let modifiers = 0;
  for (const p of parts.filter(Boolean)) {
    if (!(p in MODIFIERS)) throw new AgentError(`Unknown modifier ${p}. Use Shift, Control, Alt or Meta.`);
    modifiers |= MODIFIERS[p];
  }
  const named = NAMED_KEYS[name];
  if (named) return { def: named, modifiers };
  if ([...name].length !== 1) {
    throw new AgentError(`Unknown key ${name}. Use one character or one of: ${Object.keys(NAMED_KEYS).join(', ')}.`);
  }
  const upper = name.toUpperCase();
  const code = /[a-z]/i.test(name) ? `Key${upper}` : /\d/.test(name) ? `Digit${name}` : '';
  const shifted = modifiers & MODIFIERS.Shift ? upper : name;
  return { def: { key: shifted, code, keyCode: upper.charCodeAt(0), text: shifted }, modifiers };
}

async function dispatchKey(s: AgentSession, combo: string) {
  const { def, modifiers } = parseKey(combo);
  // With Control, Alt or Meta held, a key is a shortcut and types nothing.
  const text = modifiers & ~MODIFIERS.Shift ? undefined : def.text;
  const base = { key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, modifiers };
  const cdp = s.cdp();
  await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, text, unmodifiedText: text });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

export function pressKey(wc: WebContents, combo: string): Promise<string> {
  parseKey(combo); // a bad key is the agent's mistake, before anything is sent
  return input(wc, `Pressed ${combo}`, async (s) => {
    await dispatchKey(s, combo);
    return `Pressed ${combo}.`;
  });
}

/* ────── Dialogs and files ────── */

export async function handleDialog(wc: WebContents, accept: boolean): Promise<string> {
  const s = await AgentSession.for(wc);
  const dialog = await s.answerDialog(accept);
  const what = dialog.type === 'alert' ? 'Closed the alert' : `${accept ? 'Accepted' : 'Dismissed'} the ${dialog.type}`;
  // The input that opened it goes on now; the page may open another dialog right away.
  const outcome = await s.raceDialog(settle(wc));
  return `${what} ${JSON.stringify(dialog.message)}.${'dialog' in outcome ? ` ${dialogText(outcome.dialog)}` : ''}`;
}

export interface UploadFile {
  path: string;
  size: number;
}

/** The files upload_file was given: absolute paths (or ~/…) of files that exist. */
export function uploadFiles(paths: unknown): UploadFile[] {
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every((p) => typeof p === 'string' && p)) {
    throw new AgentError('paths must be a list of file paths.');
  }
  return paths.map((given: string) => {
    const p = given === '~' || given.startsWith('~/') ? path.join(os.homedir(), given.slice(1)) : given;
    if (!path.isAbsolute(p)) throw new AgentError(`${given} is not an absolute path.`);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(p);
    } catch {
      throw new AgentError(`${given} does not exist.`);
    }
    if (!stat.isFile()) throw new AgentError(`${given} is not a file.`);
    return { path: p, size: stat.size };
  });
}

const FILE_INPUT = `function (count) {
  if (this.tagName !== 'INPUT' || this.type !== 'file') return 'not-file-input';
  if (this.disabled) return 'disabled';
  if (count > 1 && !this.multiple) return 'single';
  return '';
}`;

/**
 * Set files on a file input, as choosing them in the dialog would.
 * @param confirm Asks the user (agentAccess.ts), after the input is checked and before the page gets anything.
 */
export async function uploadFile(wc: WebContents, ref: string, files: UploadFile[], confirm: () => Promise<void>): Promise<string> {
  const s = await readSession(wc);
  const node = s.node(ref);
  switch (await callOn<string>(node, FILE_INPUT, [files.length])) {
    case 'not-file-input':
      throw new AgentError(`${node.ref} is not a file input. A button that opens a file chooser: click it, and the result names the input.`);
    case 'disabled':
      throw new AgentError(`${node.ref} is disabled.`);
    case 'single':
      throw new AgentError(`${node.ref} takes one file only.`);
  }
  await confirm();
  const names = files.map((f) => path.basename(f.path)).join(', ');
  return input(wc, `Chose ${names} for ${node.ref}`, async () => {
    await node.cdp('DOM.setFileInputFiles', { files: files.map((f) => f.path), backendNodeId: node.backendNodeId });
    return `Chose ${names} for ${node.ref}.`;
  });
}

/* ────── snapshot, find, screenshot, evaluate, wait_for ────── */

export async function snapshotTab(wc: WebContents, opts: SnapshotOptions): Promise<string> {
  const s = await readSession(wc);
  return withTimeout(snapshot(s, wc, opts), READ_TIMEOUT_MS, PAGE_SILENT);
}

export async function findInTab(wc: WebContents, text: string): Promise<string> {
  const s = await readSession(wc);
  return withTimeout(find(s, wc, text), READ_TIMEOUT_MS, PAGE_SILENT);
}

/** The visible part of the page as a JPEG, base64. */
export async function screenshot(wc: WebContents): Promise<string> {
  const s = await readSession(wc);
  let image: Electron.NativeImage;
  try {
    const capture = s.cdp()<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    const { data } = await withTimeout(capture, READ_TIMEOUT_MS, PAGE_SILENT);
    image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
  } catch {
    image = await wc.capturePage();
  }
  if (image.isEmpty()) throw new AgentError('The tab has nothing painted to capture yet.');
  const { width, height } = image.getSize();
  const scale = Math.min(1, SCREENSHOT_MAX / Math.max(width, height));
  if (scale < 1) image = image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'good' });
  return image.toJPEG(80).toString('base64');
}

/**
 * Run an expression in the page (its own JavaScript world) and return the result as text.
 * Nothing stops the expression when the wait ends: a promise goes on in the page, so state it keeps can be read later.
 */
export async function evaluate(wc: WebContents, expression: string, timeoutMs = EVALUATE_TIMEOUT_MS): Promise<string> {
  const s = await readSession(wc);
  const message =
    `The expression did not finish within ${timeoutMs / 1000} s. It goes on running in the page. ` +
    'For longer work, start it without awaiting it, keep its progress in a global, and read that in later calls.';
  const run = s.cdp()('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  const outcome = await s.raceDialog(withTimeout(run, timeoutMs, message));
  if ('dialog' in outcome) return `The expression has not finished. ${dialogText(outcome.dialog)}`;
  const r = outcome.value;
  if (r.exceptionDetails) throw new AgentError(exceptionText(r.exceptionDetails));
  const { type, value, unserializableValue, description } = r.result ?? {};
  if (unserializableValue !== undefined) return String(unserializableValue);
  if (type === 'undefined') return 'undefined';
  if (value === undefined) return description ?? String(type); // e.g. a DOM node, which does not serialize
  return clip(typeof value === 'string' ? value : JSON.stringify(value, null, 2), 'return the value in slices to read the rest');
}

export interface WaitCondition {
  /** Text that must be on the page (its main frame's visible text). */
  text?: string;
  /** Text that must not be on the page any more. */
  gone?: string;
  /** Text the URL must contain. */
  url?: string;
}

/** The main frame's visible text; null while it does not answer (navigating, busy). */
async function pageText(s: AgentSession): Promise<string | null> {
  try {
    const run = s.cdp()('Runtime.evaluate', { expression: 'document.body ? document.body.innerText : ""', returnByValue: true });
    const r = await withTimeout(run, 2_000, '');
    return typeof r.result?.value === 'string' ? r.result.value : null;
  } catch {
    return null;
  }
}

/** Poll until every condition holds. Reads the page only while the tab is on an allowed site. */
export async function waitFor(wc: WebContents, cond: WaitCondition, timeoutMs = WAIT_TIMEOUT_MS): Promise<string> {
  const s = await readSession(wc);
  const started = Date.now();
  const q = JSON.stringify;
  const parts = [
    cond.text !== undefined && { done: `${q(cond.text)} is on the page`, until: `${q(cond.text)} to appear` },
    cond.gone !== undefined && { done: `${q(cond.gone)} is gone from the page`, until: `${q(cond.gone)} to go` },
    cond.url !== undefined && { done: `the URL contains ${q(cond.url)}`, until: `the URL to contain ${q(cond.url)}` },
  ].filter((p): p is { done: string; until: string } => !!p);
  if (parts.length === 0) throw new AgentError('Give text, gone or url to wait for.');
  const readsPage = cond.text !== undefined || cond.gone !== undefined;
  for (;;) {
    if (wc.isDestroyed()) throw new AgentError('The tab was closed.');
    if (s.dialog) return `Stopped waiting. ${dialogText(s.dialog)}`;
    let holds = cond.url === undefined || wc.getURL().includes(cond.url);
    if (holds && readsPage) {
      if (agentTabState(wc) !== 'on') return 'Stopped waiting: the tab moved to a site it is not allowed on.';
      const text = await pageText(s);
      holds = text !== null && (cond.text === undefined || text.includes(cond.text)) && (cond.gone === undefined || !text.includes(cond.gone));
    }
    const waited = ((Date.now() - started) / 1000).toFixed(1);
    if (holds) return `After ${waited} s: ${parts.map((p) => p.done).join(', and ')}.`;
    if (Date.now() - started >= timeoutMs) {
      throw new AgentError(`Gave up after ${waited} s of waiting for ${parts.map((p) => p.until).join(' and ')}.`);
    }
    await delay(250);
  }
}
