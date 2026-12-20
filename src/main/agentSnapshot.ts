import type { WebContents } from 'electron';
import { AgentError } from './agentAccess';
import type { AgentSession } from './agentSession';

/*
 * What snapshot and find show an agent: the page's accessibility tree, one node a line, in
 * the style of Playwright's ARIA snapshots: `- role "name" [ref=e12] [flags] value=… -> url`.
 * The trees of iframes are read too and printed under their <iframe>, frames of another site
 * through their own session (agentSession.ts), so their refs look like f1e23.
 */

/** Tool output is read by a model: past this many characters it is cut. */
export const TEXT_LIMIT = 60_000;
/** iframes read per snapshot, and how deep they may nest: ad slots can hold many. */
const MAX_FRAMES = 40;
const MAX_FRAME_DEPTH = 4;
/** Lines find returns. */
const MAX_MATCHES = 100;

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

/** One frame's tree, with the trees of the iframes in it by the backend id of their <iframe>. */
interface FrameTree {
  sessionId: string;
  byId: Map<string, AXNode>;
  root?: AXNode;
  frames: Map<number, FrameTree>;
}

/** Never printed, nor their children (InlineTextBox repeats its StaticText). */
const SKIP_ROLES = new Set(['InlineTextBox', 'LineBreak', 'ListMarker']);
/** Layout wrappers: printed only when named; otherwise their children move up a level. */
const WRAPPER_ROLES = new Set(['generic', 'none', 'presentation', 'GenericContainer', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell', 'Unknown']);
const TRUE_FLAGS = ['disabled', 'selected', 'pressed', 'required', 'focused', 'modal'];
const FRAME_ROLES = new Set(['Iframe', 'IframePresentational']);
/** What snapshot's `interactive` keeps: what an agent acts on, and the headings and landmarks to find it by. */
const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'checkbox', 'radio', 'switch', 'slider',
  'spinbutton', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'treeitem', 'heading', 'dialog', 'alertdialog',
  'navigation', 'main', 'banner', 'contentinfo', 'complementary', 'form', 'search', 'region', 'Iframe', 'IframePresentational',
]);

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const short = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);

/** The marker after cut output: with the full length, so the agent knows how much is left. */
export function cutNote(total: number, hint: string): string {
  const n = (x: number) => x.toLocaleString('en-US');
  return `… [cut at ${n(TEXT_LIMIT)} of ${n(total)} characters: ${hint}]`;
}

/* ────── Reading the trees ────── */

async function readTree(s: AgentSession, sessionId: string, frameId: string | undefined, depth: number, budget: { frames: number }): Promise<FrameTree> {
  const cdp = s.cdp(sessionId);
  const { nodes } = await cdp<{ nodes: AXNode[] }>('Accessibility.getFullAXTree', frameId ? { frameId } : {});
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const tree: FrameTree = { sessionId, byId, root: nodes.find((n) => !n.parentId) ?? nodes[0], frames: new Map() };
  if (depth >= MAX_FRAME_DEPTH) return tree;
  for (const n of nodes) {
    if (n.ignored || !FRAME_ROLES.has(str(n.role?.value)) || !n.backendDOMNodeId || budget.frames <= 0) continue;
    budget.frames--;
    try {
      const { node } = await cdp<{ node: { frameId?: string } }>('DOM.describeNode', { backendNodeId: n.backendDOMNodeId });
      if (!node.frameId) continue;
      // A frame of another site has a session of its own; one of the same process is read through this one.
      const own = s.frameSession(node.frameId);
      const child = own ? await readTree(s, own, undefined, depth + 1, budget) : await readTree(s, sessionId, node.frameId, depth + 1, budget);
      tree.frames.set(n.backendDOMNodeId, child);
    } catch {
      /* the frame went away, or has no document yet */
    }
  }
  return tree;
}

/* ────── Printing ────── */

interface Line {
  depth: number;
  text: string;
  hasRef: boolean;
  /** The nearest printed ancestor, for find's context. */
  parent?: Line;
}

interface PrintOptions {
  interactive: boolean;
}

function print(s: AgentSession, top: FrameTree, start: { tree: FrameTree; node: AXNode } | undefined, opts: PrintOptions): Line[] {
  const lines: Line[] = [];

  const children = (tree: FrameTree, n: AXNode) =>
    (n.childIds ?? []).map((id) => tree.byId.get(id)).filter((c): c is AXNode => !!c);

  /** The text of a subtree that holds only text and wrappers; null if it holds anything else. */
  const plainText = (tree: FrameTree, n: AXNode): string | null => {
    let text = '';
    for (const c of children(tree, n)) {
      const role = str(c.role?.value);
      if (SKIP_ROLES.has(role)) continue;
      if (role === 'StaticText') text += ` ${str(c.name?.value)}`;
      else if (c.ignored || (WRAPPER_ROLES.has(role) && !squash(str(c.name?.value)))) {
        const inner = plainText(tree, c);
        if (inner === null) return null;
        text += ` ${inner}`;
      } else return null;
    }
    return squash(text);
  };

  /**
   * @param underParent Whether n's parent in the tree has a line. Text under a wrapper that has
   * none gets a ref of its own (its text node): the way to click or hover a <div> with a handler.
   */
  const visit = (tree: FrameTree, n: AXNode, depth: number, parent: Line | undefined, underParent: boolean) => {
    const role = str(n.role?.value);
    if (SKIP_ROLES.has(role)) return;
    const name = squash(str(n.name?.value));
    if (n.ignored || (WRAPPER_ROLES.has(role) && !name)) {
      for (const c of children(tree, n)) visit(tree, c, depth, parent, false);
      return;
    }
    const pad = '  '.repeat(depth);
    if (role === 'StaticText') {
      if (!name || opts.interactive) return;
      const ref = !underParent && n.backendDOMNodeId ? ` [ref=${s.refOf(tree.sessionId, n.backendDOMNodeId)}]` : '';
      lines.push({ depth, text: `${pad}- text: ${short(name, 500)}${ref}`, hasRef: !!ref, parent });
      return;
    }

    const props = Object.fromEntries((n.properties ?? []).map((p) => [p.name, p.value?.value]));
    const shown = !opts.interactive || INTERACTIVE_ROLES.has(role) || props.focusable === true;
    let line: Line | undefined;
    if (shown) {
      const flags: string[] = [];
      const checked = str(props.checked);
      if (checked === 'true') flags.push('checked');
      else if (checked === 'mixed') flags.push('checked=mixed');
      if (props.expanded !== undefined) flags.push(props.expanded === true || props.expanded === 'true' ? 'expanded' : 'collapsed');
      for (const key of TRUE_FLAGS) if (props[key] === true || props[key] === 'true') flags.push(key);
      if (props.level !== undefined) flags.push(`level=${str(props.level)}`);

      let text = `${pad}- ${role}`;
      if (name) text += ` ${JSON.stringify(short(name, 200))}`;
      if (n.backendDOMNodeId) text += ` [ref=${s.refOf(tree.sessionId, n.backendDOMNodeId)}]`;
      text += flags.map((f) => ` [${f}]`).join('');
      const value = str(n.value?.value);
      if (value && value !== name) text += ` value=${JSON.stringify(short(value, 200))}`;
      if (role === 'link' && props.url) text += ` -> ${str(props.url)}`;
      line = { depth, text, hasRef: !!n.backendDOMNodeId, parent };
      lines.push(line);
    }
    const next = shown ? depth + 1 : depth;
    const holder = line ?? parent;

    const frame = n.backendDOMNodeId ? tree.frames.get(n.backendDOMNodeId) : undefined;
    if (frame) {
      if (frame.root) for (const c of children(frame, frame.root)) visit(frame, c, next, holder, false);
      return;
    }
    // A link or button whose only content is its own name, a field whose only content is its
    // value: the text lines would repeat it.
    const inner = plainText(tree, n);
    if (inner !== null && (!inner || inner === name || inner === squash(str(n.value?.value)))) return;
    for (const c of children(tree, n)) visit(tree, c, next, holder, shown);
  };

  if (start) visit(start.tree, start.node, 0, undefined, false);
  else if (top.root) for (const c of children(top, top.root)) visit(top, c, 0, undefined, false);
  return lines;
}

/** The tree an element's ref points into, and its node there. */
function findNode(tree: FrameTree, sessionId: string, backendNodeId: number): { tree: FrameTree; node: AXNode } | undefined {
  if (tree.sessionId === sessionId) {
    for (const n of tree.byId.values()) if (n.backendDOMNodeId === backendNodeId && !n.ignored) return { tree, node: n };
  }
  for (const child of tree.frames.values()) {
    const found = findNode(child, sessionId, backendNodeId);
    if (found) return found;
  }
  return undefined;
}

function header(wc: WebContents): string {
  const loading = wc.isLoading() ? ' (still loading)' : '';
  return `Tab ${wc.id}: ${wc.getTitle()}\nURL: ${wc.getURL()}${loading}`;
}

export interface SnapshotOptions {
  /** Only this element and what is inside it. */
  ref?: string;
  /** Only what can be acted on, with the headings and landmarks around it. */
  interactive?: boolean;
}

export async function snapshot(s: AgentSession, wc: WebContents, opts: SnapshotOptions = {}): Promise<string> {
  const top = await readTree(s, '', undefined, 0, { frames: MAX_FRAMES });
  let start: { tree: FrameTree; node: AXNode } | undefined;
  if (opts.ref) {
    const node = s.node(opts.ref);
    start = findNode(top, node.sessionId, node.backendNodeId);
    if (!start) throw new AgentError(`${node.ref} is not in the accessibility tree any more. Take a new snapshot.`);
  }
  const lines = print(s, top, start, { interactive: opts.interactive === true });

  // Past the limit the lines are still counted, only for the full length in the marker.
  const out: string[] = [];
  let size = 0;
  let cut = false;
  for (const line of lines) {
    size += line.text.length + 1;
    if (size > TEXT_LIMIT) cut = true;
    else out.push(line.text);
  }
  if (cut) out.push(cutNote(size, 'snapshot one part with ref, use interactive, or find text'));
  const scope = [opts.ref && `inside ${opts.ref}`, opts.interactive && 'interactive elements only'].filter(Boolean).join(', ');
  const empty = opts.interactive ? '(nothing to act on)' : '(the page has no accessible content)';
  return `${header(wc)}${scope ? `\nShowing: ${scope}` : ''}\n\n${out.join('\n') || empty}`;
}

/** The lines of the snapshot that contain the text, each text line with the element it is in. */
export async function find(s: AgentSession, wc: WebContents, query: string): Promise<string> {
  const needle = squash(query).toLowerCase();
  if (!needle) throw new AgentError('Give some text to find.');
  const top = await readTree(s, '', undefined, 0, { frames: MAX_FRAMES });
  const matches = print(s, top, undefined, { interactive: false }).filter((l) => l.text.toLowerCase().includes(needle));
  const shown = matches.slice(0, MAX_MATCHES).map((l) => {
    const text = l.text.trim();
    if (l.hasRef) return text;
    let holder = l.parent;
    while (holder && !holder.hasRef) holder = holder.parent;
    return holder ? `${text}\n    in: ${short(holder.text.trim(), 160)}` : text;
  });
  const more = matches.length > MAX_MATCHES ? `\n… and ${matches.length - MAX_MATCHES} more: make the text longer.` : '';
  const head = matches.length ? `${matches.length} line${matches.length === 1 ? '' : 's'} with ${JSON.stringify(query)}:` : `Nothing with ${JSON.stringify(query)} in the accessibility tree.`;
  return `${header(wc)}\n\n${head}\n${shown.join('\n')}${more}`;
}
