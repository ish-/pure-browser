import type { WebContents } from 'electron';

/**
 * Find in page with regex and case-sensitivity support.
 *
 * Electron's native `webContents.findInPage` has no regex mode, so matching runs
 * in our own engine. The engine is executed on demand in a dedicated isolated
 * world of the tab: the page cannot see it, nothing runs before the user opens
 * the find bar, and the DOM is never modified. Matches are painted with the CSS
 * Custom Highlight API; the `::highlight()` rules are added with `insertCSS`,
 * which is not subject to the page's CSP.
 *
 * Known gaps: only the main frame is searched (no iframes); text inside shadow
 * roots and form fields is not searched.
 */

export interface FindOptions {
  regex: boolean;
  caseSensitive: boolean;
}

export interface FindResult {
  /** Number of matches (capped, see `limited`). */
  count: number;
  /** 1-based index of the active match, 0 when there is none. */
  active: number;
  /** True when the match cap was hit and `count` is a lower bound. */
  limited: boolean;
  /** Regex syntax error, when the query does not compile. */
  error?: string;
}

export const EMPTY_FIND_RESULT: FindResult = { count: 0, active: 0, limited: false };

/** Any id other than 0 (main world) and 999 (Electron's contextIsolation world). */
const FIND_WORLD_ID = 1717;

const HIGHLIGHT_CSS = `
::highlight(pure-find) { background-color: #ffff00; color: #000; }
::highlight(pure-find-active) { background-color: #ff9632; color: #000; }
`;

/**
 * Installs `globalThis.__pureFind` in the isolated world and returns true if it
 * was not there yet (a new document). Serialized with `toString()`, so it must
 * not reference anything outside its own body.
 */
function installFindEngine(): boolean {
  const g = globalThis as any;
  if (g.__pureFind) return false;

  const HL = 'pure-find';
  const HL_ACTIVE = 'pure-find-active';
  const MAX_MATCHES = 10000;
  const SKIP_TAGS = new Set([
    'script', 'style', 'noscript', 'template', 'head', 'title',
    'iframe', 'object', 'embed', 'canvas', 'video', 'audio',
    'input', 'textarea', 'select', 'option',
  ]);
  // tsconfig has no DOM.Iterable, which is where the maplike methods are typed.
  const registry = CSS.highlights as unknown as Map<string, Highlight>;
  const FOCUSABLE = 'a[href], area[href], button, summary, [role="link"], [role="button"], [tabindex]:not([tabindex="-1"])';

  interface Segment { node: Text; start: number; len: number; map: number[] | null }
  interface Index { text: string; segs: Segment[] }

  let index: Index | null = null;
  let dirty = true;
  let observer: MutationObserver | null = null;
  let ranges: StaticRange[] = [];
  let starts: number[] = [];
  let active = -1;
  let anchor = -1;
  let limited = false;

  const styleCache = new Map<Element, CSSStyleDeclaration>();
  const style = (el: Element) => {
    let cs = styleCache.get(el);
    if (!cs) { cs = getComputedStyle(el); styleCache.set(el, cs); }
    return cs;
  };
  const isInline = (el: Element) => {
    const d = style(el).display;
    return d.startsWith('inline') || d === 'contents';
  };

  function watch() {
    if (observer) return;
    observer = new MutationObserver(() => { dirty = true; });
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  }

  /** Flatten visible text into one string, collapsing whitespace the way rendering does. */
  function buildIndex(): Index {
    styleCache.clear();
    const blockCache = new Map<Element, Element>();
    const visibleCache = new Map<Element, boolean>();
    const root = document.body || document.documentElement;
    const parts: string[] = [];
    const segs: Segment[] = [];
    let len = 0;
    let last = '\n';
    let lastBlock: Element | null = null;
    let lastCollapsible = false;

    const blockOf = (el: Element): Element => {
      const path: Element[] = [];
      let e: Element | null = el;
      let found: Element = root;
      while (e && e !== root) {
        const cached = blockCache.get(e);
        if (cached) { found = cached; break; }
        path.push(e);
        if (!isInline(e)) { found = e; break; }
        e = e.parentElement;
      }
      for (const p of path) blockCache.set(p, found);
      return found;
    };

    const isVisible = (el: Element) => {
      let v = visibleCache.get(el);
      if (v === undefined) {
        v = el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true } as any);
        visibleCache.set(el, v);
      }
      return v;
    };

    // Drop a collapsible trailing space before a line break, as rendering does.
    const trimTrailingSpace = () => {
      if (last !== ' ' || !lastCollapsible || segs.length === 0) return;
      const seg = segs[segs.length - 1];
      seg.len--;
      seg.map?.pop();
      parts[parts.length - 1] = parts[parts.length - 1].slice(0, -1);
      len--;
      if (seg.len === 0) { segs.pop(); parts.pop(); }
      last = len > 0 ? '\0' : '\n';
    };

    const lineBreak = () => {
      trimTrailingSpace();
      if (last !== '\n') { parts.push('\n'); len++; last = '\n'; }
    };

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === Node.ELEMENT_NODE) {
          const el = n as Element;
          if (SKIP_TAGS.has(el.localName)) return NodeFilter.FILTER_REJECT;
          if (style(el).display === 'none') return NodeFilter.FILTER_REJECT;
          return el.localName === 'br' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === Node.ELEMENT_NODE) { lineBreak(); continue; } // <br>
      const node = n as Text;
      const data = node.data;
      const parent = node.parentElement;
      if (!data || !parent || !isVisible(parent)) continue;

      const block = blockOf(parent);
      if (block !== lastBlock) { lineBreak(); lastBlock = block; }

      const cs = style(parent);
      const collapse = (cs as any).whiteSpaceCollapse
        ? (cs as any).whiteSpaceCollapse === 'collapse'
        : !/^pre|break-spaces/.test(cs.whiteSpace);

      if (!collapse) {
        const s = data.replace(/\u00a0/g, ' ');
        segs.push({ node, start: len, len: s.length, map: null });
        parts.push(s);
        len += s.length;
        last = s[s.length - 1];
        lastCollapsible = false;
        continue;
      }

      let out = '';
      const map: number[] = [];
      let skipped = 0;
      for (let i = 0; i < data.length; i++) {
        const ch = data[i];
        if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r' || ch === '\f') {
          if (last === ' ' || last === '\n') { skipped++; continue; }
          out += ' ';
          last = ' ';
        } else if (ch === '\u00a0') {
          out += ' ';
          last = '\0'; // non-collapsible space
        } else {
          out += ch;
          last = ch;
        }
        map.push(i);
      }
      if (!out) continue;
      segs.push({ node, start: len, len: out.length, map: skipped ? map : null });
      parts.push(out);
      len += out.length;
      lastCollapsible = true;
    }

    return { text: parts.join(''), segs };
  }

  function ensureIndex(): Index {
    watch();
    if (!index || dirty) {
      index = buildIndex();
      dirty = false;
    }
    return index;
  }

  /** Map a flat-text position to a DOM point. `end` positions are exclusive. */
  function locate(segs: Segment[], pos: number, end: boolean): [Text, number] | null {
    const ch = end ? pos - 1 : pos;
    let lo = 0, hi = segs.length - 1, at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid].start <= ch) { at = mid; lo = mid + 1; } else hi = mid - 1;
    }
    const offsetIn = (seg: Segment, i: number) => (seg.map ? seg.map[i] : i);
    if (at >= 0 && ch < segs[at].start + segs[at].len) {
      const seg = segs[at];
      const o = offsetIn(seg, ch - seg.start);
      return [seg.node, end ? o + 1 : o];
    }
    // `ch` falls on a line break between segments.
    if (end) {
      if (at < 0) return null;
      const seg = segs[at];
      return [seg.node, offsetIn(seg, seg.len - 1) + 1];
    }
    const seg = segs[at + 1];
    return seg ? [seg.node, offsetIn(seg, 0)] : null;
  }

  function compile(query: string, opts: { regex: boolean; caseSensitive: boolean }): RegExp {
    const flags = 'gm' + (opts.caseSensitive ? '' : 'i');
    if (!opts.regex) return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags + 'u');
    try {
      return new RegExp(query, flags + 'u');
    } catch {
      // Patterns like `\-` are valid only without the u flag.
      return new RegExp(query, flags);
    }
  }

  const liveRange = (r: StaticRange) => {
    const range = document.createRange();
    range.setStart(r.startContainer, r.startOffset);
    range.setEnd(r.endContainer, r.endOffset);
    return range;
  };

  const startElement = (r: StaticRange) => {
    const n = r.startContainer;
    return n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
  };

  /** Scroll every scroll container (innermost first) and then the viewport so the range is centred. */
  function reveal(range: Range) {
    const el = startElement(range);
    for (let a = el?.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const canY = a.scrollHeight > a.clientHeight;
      const canX = a.scrollWidth > a.clientWidth;
      if (!canY && !canX) continue;
      const cs = getComputedStyle(a);
      const oy = canY && /auto|scroll|overlay/.test(cs.overflowY);
      const ox = canX && /auto|scroll|overlay/.test(cs.overflowX);
      if (!oy && !ox) continue;
      const r = range.getBoundingClientRect();
      const ar = a.getBoundingClientRect();
      if (oy && (r.top < ar.top || r.bottom > ar.bottom)) a.scrollTop += r.top - ar.top - (a.clientHeight - r.height) / 2;
      if (ox && (r.left < ar.left || r.right > ar.right)) a.scrollLeft += r.left - ar.left - (a.clientWidth - r.width) / 2;
    }
    const r = range.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || innerWidth;
    const vh = document.documentElement.clientHeight || innerHeight;
    const dy = r.top < 0 || r.bottom > vh ? r.top - (vh - r.height) / 2 : 0;
    const dx = r.left < 0 || r.right > vw ? r.left - (vw - r.width) / 2 : 0;
    if (dx || dy) window.scrollBy({ left: dx, top: dy, behavior: 'instant' as ScrollBehavior });
  }

  function setActive(i: number) {
    active = i;
    if (i < 0 || i >= ranges.length) {
      registry.delete(HL_ACTIVE);
      return;
    }
    anchor = starts[i];
    const h = new Highlight(ranges[i]);
    h.priority = 1;
    registry.set(HL_ACTIVE, h);
    try { reveal(liveRange(ranges[i])); } catch { /* range went stale */ }
  }

  /** First match that is not above the viewport, so a new search starts where the user is reading. */
  function firstInView(): number {
    for (let i = 0; i < ranges.length; i++) {
      try {
        if (liveRange(ranges[i]).getBoundingClientRect().bottom > 0) return i;
      } catch { /* skip stale */ }
    }
    return 0;
  }

  const result = (error?: string) => ({
    count: ranges.length,
    active: active + 1,
    limited,
    ...(error ? { error } : {}),
  });

  function find(query: string, opts: { regex: boolean; caseSensitive: boolean }) {
    ranges = [];
    starts = [];
    limited = false;
    active = -1;
    registry.delete(HL);
    registry.delete(HL_ACTIVE);
    if (!query) return result();

    let re: RegExp;
    try {
      re = compile(query, opts);
    } catch (e) {
      const msg = String((e as Error).message).replace(/^Invalid regular expression: \/.*\/[a-z]*: /s, '');
      return result(msg);
    }

    const { text, segs } = ensureIndex();
    const found: StaticRange[] = [];
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const s = m.index;
      const e = s + m[0].length;
      if (e === s) {
        // Skip empty matches without splitting a surrogate pair.
        const c = text.charCodeAt(re.lastIndex);
        re.lastIndex += re.unicode && c >= 0xd800 && c <= 0xdbff ? 2 : 1;
        continue;
      }
      const a = locate(segs, s, false);
      const b = locate(segs, e, true);
      if (!a || !b) continue;
      try {
        const r = new StaticRange({ startContainer: a[0], startOffset: a[1], endContainer: b[0], endOffset: b[1] });
        found.push(r);
        starts.push(s);
      } catch { continue; }
      if (found.length >= MAX_MATCHES) { limited = true; break; }
    }
    ranges = found;
    if (ranges.length === 0) return result();

    registry.set(HL, new Highlight(...ranges));
    let i = anchor >= 0 ? starts.findIndex(st => st >= anchor) : firstInView();
    if (i < 0) i = 0;
    setActive(i);
    return result();
  }

  function step(dir: number) {
    if (ranges.length > 0) setActive((active + dir + ranges.length) % ranges.length);
    return result();
  }

  function reset() {
    registry.delete(HL);
    registry.delete(HL_ACTIVE);
    observer?.disconnect();
    observer = null;
    index = null;
    dirty = true;
    ranges = [];
    starts = [];
    active = -1;
    anchor = -1;
    limited = false;
    styleCache.clear();
  }

  /** Close the find session. Like Chrome, optionally leave the active match selected and its link focused. */
  function clear(keepSelection: boolean) {
    const r = active >= 0 ? ranges[active] : null;
    reset();
    if (!keepSelection || !r) return;
    try {
      const range = liveRange(r);
      const focusable = startElement(r)?.closest(FOCUSABLE) as HTMLElement | null;
      focusable?.focus({ preventScroll: true });
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } catch { /* stale */ }
  }

  /**
   * Prepare a click on the active match. Returns viewport coordinates (DIP before
   * page zoom) for a trusted click from the main process. When something else
   * covers that point, clicks the element directly and returns `synthetic`.
   */
  function activate(): { x: number; y: number } | { synthetic: true } | null {
    const r = active >= 0 ? ranges[active] : null;
    reset();
    if (!r) return null;
    const target = startElement(r);
    if (!target) return null;
    let range: Range;
    try { range = liveRange(r); } catch { return null; }
    reveal(range);

    const rect = Array.from(range.getClientRects()).find(c => c.width > 0 && c.height > 0)
      ?? range.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    const onTarget = hit && (hit === target || target.contains(hit)
      || (hit.contains(target) && hit !== document.body && hit !== document.documentElement));
    if (onTarget) {
      const vv = window.visualViewport;
      return {
        x: (x - (vv?.offsetLeft ?? 0)) * (vv?.scale ?? 1),
        y: (y - (vv?.offsetTop ?? 0)) * (vv?.scale ?? 1),
      };
    }

    const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0 };
    target.dispatchEvent(new PointerEvent('pointerdown', init));
    target.dispatchEvent(new MouseEvent('mousedown', init));
    target.dispatchEvent(new PointerEvent('pointerup', init));
    target.dispatchEvent(new MouseEvent('mouseup', init));
    if (target instanceof HTMLElement) target.click();
    else target.dispatchEvent(new MouseEvent('click', init));
    return { synthetic: true };
  }

  g.__pureFind = { find, step, clear, activate };
  return true;
}

const ENGINE_SOURCE = installFindEngine.toString();

/** Run one engine operation in the tab, installing the engine and its CSS on a new document. */
async function runEngine<T>(wc: WebContents, op: string, args: unknown[], userGesture = false): Promise<T> {
  const code = `(() => {
    const fresh = (${ENGINE_SOURCE})();
    return { fresh, value: globalThis.__pureFind.${op}(...${JSON.stringify(args)}) };
  })()`;
  const { fresh, value } = await wc.executeJavaScriptInIsolatedWorld(FIND_WORLD_ID, [{ code }], userGesture);
  if (fresh) await wc.insertCSS(HIGHLIGHT_CSS);
  return value as T;
}

export async function findInPage(wc: WebContents, query: string, opts: FindOptions): Promise<FindResult> {
  try {
    return await runEngine<FindResult>(wc, 'find', [query, { regex: !!opts.regex, caseSensitive: !!opts.caseSensitive }]);
  } catch (err) {
    console.error('[find] find failed:', err);
    return EMPTY_FIND_RESULT;
  }
}

export async function findStep(wc: WebContents, direction: 1 | -1): Promise<FindResult> {
  try {
    return await runEngine<FindResult>(wc, 'step', [direction === -1 ? -1 : 1]);
  } catch (err) {
    console.error('[find] step failed:', err);
    return EMPTY_FIND_RESULT;
  }
}

/** End the find session in this tab. Does not install the engine if the document never had it. */
export async function clearFind(wc: WebContents, keepSelection: boolean): Promise<void> {
  try {
    await wc.executeJavaScriptInIsolatedWorld(FIND_WORLD_ID, [{
      code: `globalThis.__pureFind && globalThis.__pureFind.clear(${keepSelection ? 'true' : 'false'})`,
    }]);
  } catch (err) {
    console.error('[find] clear failed:', err);
  }
}

/**
 * Ends the session and reports where to click the active match. `point` is in the
 * webContents' DIP, ready for `sendInputEvent`; `null` means the engine already
 * clicked (or there was nothing to click).
 */
export async function prepareFindClick(wc: WebContents): Promise<{ x: number; y: number } | null> {
  try {
    const res = await runEngine<{ x: number; y: number } | { synthetic: true } | null>(wc, 'activate', [], true);
    if (!res || 'synthetic' in res) return null;
    const zoom = wc.getZoomFactor();
    return { x: Math.round(res.x * zoom), y: Math.round(res.y * zoom) };
  } catch (err) {
    console.error('[find] activate failed:', err);
    return null;
  }
}

/** A trusted left click: real pointer and mouse events, with user activation. */
export function sendClick(wc: WebContents, point: { x: number; y: number }) {
  const { x, y } = point;
  wc.sendInputEvent({ type: 'mouseMove', x, y });
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
}
