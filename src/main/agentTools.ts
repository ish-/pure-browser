import { nativeImage, type WebContents } from 'electron';
import { AgentError } from './agentAccess';

/*
 * What an agent does inside a tab, through that tab's own Chrome DevTools Protocol
 * session (webContents.debugger). There is no browser-wide CDP endpoint: the
 * agent reaches only tabs that agentAccess.ts lets mcpServer.ts hand over, and only
 * through the operations below, never raw CDP (a page session can read every
 * site's cookies, e.g. Network.getAllCookies).
 */

const PROTOCOL_VERSION = '1.3';
/** Objects resolved for one call, released after it. */
const OBJECT_GROUP = 'pure-browser-agent';
/** Tool output is read by a model: past this many characters it is cut. */
export const TEXT_LIMIT = 60_000;
/** How long evaluate waits for its value, unless the agent asks for another wait up to the maximum. */
export const EVALUATE_TIMEOUT_MS = 30_000;
export const EVALUATE_TIMEOUT_MAX_MS = 120_000;
/** Longest side of a screenshot, in pixels; larger images only cost the agent tokens. */
const SCREENSHOT_MAX = 1568;

type Cdp = <T = any>(method: string, params?: Record<string, unknown>) => Promise<T>;

function session(wc: WebContents): Cdp {
  return async (method, params) => {
    if (wc.isDestroyed()) throw new AgentError('The tab was closed.');
    const dbg = wc.debugger;
    if (!dbg.isAttached()) {
      try {
        dbg.attach(PROTOCOL_VERSION);
      } catch (err) {
        throw new AgentError(`Cannot attach to the tab: ${(err as Error).message}`);
      }
      // A tab that is not in front (or a window that is not focused) does not get focus
      // and key events otherwise. The page then also reads document.hasFocus() as true.
      await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    }
    return dbg.sendCommand(method, params);
  };
}

/** Let go of a tab that is no longer shared. */
export function detachAgent(wc: WebContents) {
  if (wc.isDestroyed() || !wc.debugger.isAttached()) return;
  try {
    wc.debugger.detach();
  } catch {
    /* already detached */
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** After an input: give a navigation it caused the time to start, then wait for it. */
async function settle(wc: WebContents) {
  await delay(300);
  if (!wc.isDestroyed() && wc.isLoadingMainFrame()) await waitForLoad(wc, 15_000);
}

/** The marker after cut output: with the full length, so the agent knows how much is left. */
function cutNote(total: number, hint: string): string {
  const n = (x: number) => x.toLocaleString('en-US');
  return `… [cut at ${n(TEXT_LIMIT)} of ${n(total)} characters: ${hint}]`;
}

function clip(text: string, hint: string): string {
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}\n${cutNote(text.length, hint)}` : text;
}

/* ────── Refs: backend DOM node ids, as `e123` ────── */

function parseRef(ref: unknown): number {
  const m = /^e(\d+)$/.exec(String(ref ?? '').trim());
  if (!m) throw new AgentError(`Not a ref: ${String(ref)}. Refs look like e123 and come from snapshot.`);
  return Number(m[1]);
}

/** Run a function with `this` = the node of a ref. */
async function callOn<T>(cdp: Cdp, ref: string, backendNodeId: number, fn: string, args: unknown[] = []): Promise<T> {
  let objectId: string;
  try {
    ({ object: { objectId } } = await cdp('DOM.resolveNode', { backendNodeId, objectGroup: OBJECT_GROUP }));
  } catch {
    throw new AgentError(`${ref} is not on the page any more. Take a new snapshot.`);
  }
  try {
    const r = await cdp('Runtime.callFunctionOn', {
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
    cdp('Runtime.releaseObjectGroup', { objectGroup: OBJECT_GROUP }).catch(() => {});
  }
}

function exceptionText(details: any): string {
  return details?.exception?.description ?? details?.exception?.value ?? details?.text ?? 'The page threw an error.';
}

/* ────── snapshot ────── */

interface AXValue {
  type: string;
  value?: unknown;
}

interface AXNode {
  nodeId: string;
  ignored: boolean;
  role?: AXValue;
  name?: AXValue;
  value?: AXValue;
  properties?: { name: string; value: AXValue }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
}

/** Never printed, nor their children (InlineTextBox repeats its StaticText). */
const SKIP_ROLES = new Set(['InlineTextBox', 'LineBreak', 'ListMarker']);
/** Layout wrappers: printed only when named; otherwise their children move up a level. */
const WRAPPER_ROLES = new Set(['generic', 'none', 'presentation', 'GenericContainer', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell', 'Unknown']);
const TRUE_FLAGS = ['disabled', 'selected', 'pressed', 'required', 'focused', 'modal'];

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The page as an indented accessibility tree, one node a line, in the style of
 * Playwright's ARIA snapshots: `- role "name" [ref=e12] [flags] value=… -> url`.
 * Main frame only.
 */
export async function snapshot(wc: WebContents): Promise<string> {
  const cdp = session(wc);
  const { nodes } = await cdp<{ nodes: AXNode[] }>('Accessibility.getFullAXTree');
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId) ?? nodes[0];
  const children = (n: AXNode) => (n.childIds ?? []).map((id) => byId.get(id)).filter((c): c is AXNode => !!c);

  /** The text of a subtree that holds only text and wrappers; null if it holds anything else. */
  const plainText = (n: AXNode): string | null => {
    let text = '';
    for (const c of children(n)) {
      const role = str(c.role?.value);
      if (SKIP_ROLES.has(role)) continue;
      if (role === 'StaticText') text += ` ${str(c.name?.value)}`;
      else if (c.ignored || (WRAPPER_ROLES.has(role) && !squash(str(c.name?.value)))) {
        const inner = plainText(c);
        if (inner === null) return null;
        text += ` ${inner}`;
      } else return null;
    }
    return squash(text);
  };

  // Past the limit the tree is still walked, only to count its full length for the marker.
  const lines: string[] = [];
  let size = 0;
  let cut = false;
  const push = (line: string) => {
    size += line.length + 1;
    if (cut) return;
    if (size > TEXT_LIMIT) cut = true;
    else lines.push(line);
  };

  const visit = (n: AXNode, depth: number) => {
    const role = str(n.role?.value);
    if (SKIP_ROLES.has(role)) return;
    const name = squash(str(n.name?.value));
    if (n.ignored || (WRAPPER_ROLES.has(role) && !name)) {
      for (const c of children(n)) visit(c, depth);
      return;
    }
    const pad = '  '.repeat(depth);
    if (role === 'StaticText') {
      if (name) push(`${pad}- text: ${name.length > 500 ? `${name.slice(0, 500)}…` : name}`);
      return;
    }

    const props = Object.fromEntries((n.properties ?? []).map((p) => [p.name, p.value?.value]));
    const flags: string[] = [];
    const checked = str(props.checked);
    if (checked === 'true') flags.push('checked');
    else if (checked === 'mixed') flags.push('checked=mixed');
    if (props.expanded !== undefined) flags.push(props.expanded === true || props.expanded === 'true' ? 'expanded' : 'collapsed');
    for (const key of TRUE_FLAGS) if (props[key] === true || props[key] === 'true') flags.push(key);
    if (props.level !== undefined) flags.push(`level=${str(props.level)}`);

    let line = `${pad}- ${role}`;
    if (name) line += ` ${JSON.stringify(name.length > 200 ? `${name.slice(0, 200)}…` : name)}`;
    if (n.backendDOMNodeId) line += ` [ref=e${n.backendDOMNodeId}]`;
    line += flags.map((f) => ` [${f}]`).join('');
    const value = str(n.value?.value);
    if (value && value !== name) line += ` value=${JSON.stringify(value.length > 200 ? `${value.slice(0, 200)}…` : value)}`;
    if (role === 'link' && props.url) line += ` -> ${str(props.url)}`;
    push(line);

    // A link or button whose only content is its own name, a field whose only content is its
    // value: the text lines would repeat it.
    const inner = plainText(n);
    if (inner !== null && (!inner || inner === name || inner === squash(value))) return;
    for (const c of children(n)) visit(c, depth + 1);
  };

  if (root) for (const c of children(root)) visit(c, 0);
  if (cut) lines.push(cutNote(size, 'use evaluate to read the rest'));
  const loading = wc.isLoading() ? ' (still loading)' : '';
  return `Tab ${wc.id}: ${wc.getTitle()}\nURL: ${wc.getURL()}${loading}\n\n${lines.join('\n') || '(the page has no accessible content)'}`;
}

/* ────── click, type, press_key ────── */

/** The centre of the node's first visible box, scrolled into view, in CSS px of the viewport. */
async function pointOf(cdp: Cdp, ref: string, backendNodeId: number): Promise<{ x: number; y: number }> {
  await cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
  let quads: number[][];
  try {
    ({ quads } = await cdp<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId }));
  } catch {
    throw new AgentError(`${ref} is not on the page any more, or has no box. Take a new snapshot.`);
  }
  for (const q of quads) {
    const xs = [q[0], q[2], q[4], q[6]];
    const ys = [q[1], q[3], q[5], q[7]];
    if (Math.max(...xs) - Math.min(...xs) >= 1 && Math.max(...ys) - Math.min(...ys) >= 1) {
      return { x: xs.reduce((a, b) => a + b) / 4, y: ys.reduce((a, b) => a + b) / 4 };
    }
  }
  throw new AgentError(`${ref} is not visible.`);
}

/** What is on top at the point: '' when it is the node itself (or inside it, or its label). */
const COVERED_BY = `function (x, y) {
  let e = document.elementFromPoint(x, y);
  while (e && e.shadowRoot) {
    const inner = e.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === e) break;
    e = inner;
  }
  if (!e) return 'nothing';
  if (e === this || this.contains(e) || e.control === this) return '';
  const cls = typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\\s+/).join('.') : '';
  return e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + cls;
}`;

/**
 * A trusted mouse click at the node's centre. If something else covers that point,
 * a synthetic click on the node instead, as find in page does (findInPage.ts).
 */
export async function click(wc: WebContents, ref: string): Promise<string> {
  const cdp = session(wc);
  const id = parseRef(ref);
  const { x, y } = await pointOf(cdp, ref, id);
  const cover = await callOn<string>(cdp, ref, id, COVERED_BY, [x, y]);
  let note = '';
  if (cover) {
    await callOn(cdp, ref, id, 'function () { this.click(); }');
    note = ` (${cover} covers it, so the click was a synthetic one on ${ref})`;
  } else {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }
  await settle(wc);
  return `Clicked ${ref}${note}.`;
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

export async function typeText(wc: WebContents, ref: string, text: string, opts: { append?: boolean; submit?: boolean }): Promise<string> {
  const cdp = session(wc);
  const id = parseRef(ref);
  await cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId: id }).catch(() => {});
  const focused = await callOn<boolean>(cdp, ref, id, FOCUS_FIELD, [opts.append === true]);
  if (!focused) throw new AgentError(`${ref} does not take the focus: is it a text field?`);
  if (text) await cdp('Input.insertText', { text });
  else if (!opts.append) await dispatchKey(cdp, 'Backspace');
  if (opts.submit) await dispatchKey(cdp, 'Enter');
  await settle(wc);
  return `Typed into ${ref}${opts.submit ? ' and pressed Enter' : ''}.`;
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

async function dispatchKey(cdp: Cdp, combo: string) {
  const { def, modifiers } = parseKey(combo);
  // With Control, Alt or Meta held, a key is a shortcut and types nothing.
  const text = modifiers & ~MODIFIERS.Shift ? undefined : def.text;
  const base = { key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, modifiers };
  await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, text, unmodifiedText: text });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

export async function pressKey(wc: WebContents, combo: string): Promise<string> {
  await dispatchKey(session(wc), combo);
  await settle(wc);
  return `Pressed ${combo}.`;
}

/* ────── screenshot, evaluate ────── */

/** The visible part of the page as a JPEG, base64. */
export async function screenshot(wc: WebContents): Promise<string> {
  const cdp = session(wc);
  let image: Electron.NativeImage;
  try {
    const { data } = await cdp<{ data: string }>('Page.captureScreenshot', { format: 'png' });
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
  const cdp = session(wc);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    const message =
      `The expression did not finish within ${timeoutMs / 1000} s. It goes on running in the page. ` +
      'For longer work, start it without awaiting it, keep its progress in a global, and read that in later calls.';
    timer = setTimeout(() => reject(new AgentError(message)), timeoutMs);
  });
  const r = await Promise.race([
    cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }),
    timeout,
  ]).finally(() => clearTimeout(timer));
  if (r.exceptionDetails) throw new AgentError(exceptionText(r.exceptionDetails));
  const { type, value, unserializableValue, description } = r.result ?? {};
  if (unserializableValue !== undefined) return String(unserializableValue);
  if (type === 'undefined') return 'undefined';
  if (value === undefined) return description ?? String(type); // e.g. a DOM node, which does not serialize
  return clip(typeof value === 'string' ? value : JSON.stringify(value, null, 2), 'return the value in slices to read the rest');
}
