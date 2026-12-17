import type { WebContents } from 'electron';

/**
 * Go to Heading (Cmd+Shift+O, `@` in the Cmd+P box): the page's headings as a list,
 * like VS Code's Go to Symbol.
 *
 * Built the same way as find in page (findInPage.ts): the engine is serialized and
 * run on demand in its own isolated world, so the page cannot see it, nothing runs
 * before the list is opened, and the DOM is never modified. The selected heading is
 * painted with the CSS Custom Highlight API; its `::highlight()` rule goes in with
 * `insertCSS`, which the page's CSP does not block.
 *
 * Moving through the list scrolls the page to each heading. Closing the list
 * without choosing one scrolls everything back.
 *
 * Known gaps, as for find: only the main frame (no iframes), no shadow roots.
 */

export interface OutlineItem {
  /** 1–6; `role="heading"` without `aria-level` counts as 2, as in ARIA. */
  level: number;
  text: string;
  /** The heading can be linked to (it or a self-link next to it has a fragment). */
  linkable: boolean;
}

export interface OutlineResult {
  items: OutlineItem[];
  /** Index of the heading of the section the reader is in, -1 when above the first. */
  current: number;
}

export const EMPTY_OUTLINE: OutlineResult = { items: [], current: -1 };

/** Not 0 (main world), 999 (Electron's contextIsolation world) or 1717 (find in page). */
const OUTLINE_WORLD_ID = 1718;

const HIGHLIGHT_CSS = `::highlight(pure-outline) { background-color: rgba(255, 150, 50, 0.45); }`;

/**
 * Installs `globalThis.__pureOutline` in the isolated world and returns true if it
 * was not there yet (a new document). Serialized with `toString()`, so it must not
 * reference anything outside its own body.
 */
function installOutlineEngine(): boolean {
  const g = globalThis as any;
  if (g.__pureOutline) return false;

  const HL = 'pure-outline';
  const SELECTOR = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
  const MAX_HEADINGS = 2000;
  const MAX_TEXT = 300;
  /** How long the chosen heading stays highlighted. */
  const FLASH_MS = 1200;
  /** A revealed heading is put this far down the visible height, clear of most sticky headers. */
  const REVEAL_AT = 0.2;
  /** A heading already within this top part of the visible height is not scrolled to. */
  const COMFORT = 0.8;
  // tsconfig has no DOM.Iterable, which is where the maplike methods are typed.
  const registry = CSS.highlights as unknown as Map<string, Highlight>;
  const instant = 'instant' as ScrollBehavior;

  interface Heading { el: Element; text: string }

  let headings: Heading[] = [];
  /**
   * Scroll positions from before the first preview of this session, keyed by
   * scroll container (null = the viewport). Null when no session is open.
   */
  let saved: Map<Element | null, [number, number]> | null = null;
  let flashTimer: ReturnType<typeof setTimeout> | undefined;

  const textOf = (el: Element) =>
    ((el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);

  function levelOf(el: Element): number {
    const m = /^h([1-6])$/.exec(el.localName);
    if (m) return Number(m[1]);
    const n = parseInt(el.getAttribute('aria-level') ?? '', 10);
    return n >= 1 && n <= 6 ? n : 2;
  }

  const selfLink = (el: Element | null): string | null => {
    const href = el?.matches('a[href^="#"]') ? el.getAttribute('href')!.slice(1) : '';
    return href || null;
  };

  /** The URL fragment that leads to this heading, as the page itself would link it. */
  function fragmentOf(el: Element): string | null {
    if (el.id) return encodeURIComponent(el.id);
    // A self-link inside the heading or right next to it (GitHub, MDN, most doc generators).
    const link = selfLink(el.querySelector('a[href^="#"]'))
      ?? selfLink(el.nextElementSibling)
      ?? selfLink(el.previousElementSibling);
    if (link) return link;
    const inner = el.querySelector('[id], a[name]');
    if (inner) return encodeURIComponent(inner.id || inner.getAttribute('name')!);
    // <a name="x"></a><h2>, an old way of making an anchor.
    const prev = el.previousElementSibling;
    if (prev?.matches('a[name], a[id]') && !prev.textContent?.trim()) {
      return encodeURIComponent(prev.id || prev.getAttribute('name')!);
    }
    // <section id="x"><h2>
    const parent = el.parentElement;
    if (parent?.id && parent.firstElementChild === el && parent !== document.body) return encodeURIComponent(parent.id);
    return null;
  }

  function collect(): Heading[] {
    const out: Heading[] = [];
    for (const el of Array.from(document.querySelectorAll(SELECTOR))) {
      if (out.length >= MAX_HEADINGS) break;
      // A role="heading" inside an <h2>, or the reverse: keep the outer one.
      if (out.length && out[out.length - 1].el.contains(el)) continue;
      if (!el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true } as any)) continue;
      const r = el.getBoundingClientRect();
      // Visually hidden headings for screen readers are clipped to about 1px.
      if (r.width < 2 || r.height < 2) continue;
      const text = textOf(el);
      if (text) out.push({ el, text });
    }
    return out;
  }

  /** The last heading at or above the upper quarter of the viewport. */
  function currentIndex(): number {
    const line = (document.documentElement.clientHeight || innerHeight) * 0.25;
    let cur = -1;
    headings.forEach((h, i) => {
      if (h.el.getBoundingClientRect().top <= line) cur = i;
    });
    return cur;
  }

  function remember(scroller: Element | null) {
    if (!saved || saved.has(scroller)) return;
    saved.set(scroller, scroller ? [scroller.scrollLeft, scroller.scrollTop] : [scrollX, scrollY]);
  }

  /** Scroll each scroll container (innermost first), then the viewport, to bring the heading near the top. */
  function reveal(el: Element) {
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      if (a.scrollHeight <= a.clientHeight) continue;
      if (!/auto|scroll|overlay/.test(getComputedStyle(a).overflowY)) continue;
      const r = el.getBoundingClientRect();
      const ar = a.getBoundingClientRect();
      if (r.top >= ar.top && r.bottom <= ar.top + a.clientHeight * COMFORT) continue;
      remember(a);
      a.scrollBy({ top: r.top - ar.top - a.clientHeight * REVEAL_AT, behavior: instant });
    }
    const r = el.getBoundingClientRect();
    const vh = document.documentElement.clientHeight || innerHeight;
    if (r.top >= 0 && r.bottom <= vh * COMFORT) return;
    remember(null);
    scrollBy({ top: r.top - vh * REVEAL_AT, behavior: instant });
  }

  function mark(el: Element | null) {
    clearTimeout(flashTimer);
    if (!el) {
      registry.delete(HL);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(el);
    registry.set(HL, new Highlight(range));
  }

  /** Open a session (if none is open) and list the headings. */
  function list() {
    headings = collect();
    if (!saved) saved = new Map();
    return {
      items: headings.map((h) => ({ level: levelOf(h.el), text: h.text, linkable: fragmentOf(h.el) !== null })),
      current: currentIndex(),
    };
  }

  function preview(i: number): boolean {
    const h = headings[i];
    if (!h || !h.el.isConnected) return false;
    mark(h.el);
    reveal(h.el);
    return true;
  }

  /**
   * End the session at heading `i`: stay there, flash it, and move the caret to it
   * so that Tab continues from the heading. Returns the heading's URL when asked to
   * and it has a fragment.
   */
  function commit(i: number, wantLink: boolean): string | null {
    const h = headings[i];
    const ok = preview(i);
    saved = null;
    headings = [];
    if (!ok || !h) {
      mark(null);
      return null;
    }
    flashTimer = setTimeout(() => registry.delete(HL), FLASH_MS);
    try { getSelection()?.collapse(h.el, 0); } catch { /* detached */ }
    if (!wantLink) return null;
    const fragment = fragmentOf(h.el);
    return fragment ? `${location.href.replace(/#.*$/, '')}#${fragment}` : null;
  }

  /** End the session without choosing: unpaint and scroll everything back. */
  function cancel() {
    mark(null);
    if (saved) {
      for (const [scroller, [x, y]] of saved) {
        if (scroller) scroller.scrollTo({ left: x, top: y, behavior: instant });
        else scrollTo({ left: x, top: y, behavior: instant });
      }
    }
    saved = null;
    headings = [];
  }

  g.__pureOutline = { list, preview, commit, cancel };
  return true;
}

const ENGINE_SOURCE = installOutlineEngine.toString();

/** Run one engine operation in the tab, installing the engine and its CSS on a new document. */
async function runEngine<T>(wc: WebContents, op: string, args: unknown[]): Promise<T> {
  const code = `(() => {
    const fresh = (${ENGINE_SOURCE})();
    return { fresh, value: globalThis.__pureOutline.${op}(...${JSON.stringify(args)}) };
  })()`;
  const { fresh, value } = await wc.executeJavaScriptInIsolatedWorld(OUTLINE_WORLD_ID, [{ code }]);
  if (fresh) await wc.insertCSS(HIGHLIGHT_CSS);
  return value as T;
}

export async function listOutline(wc: WebContents): Promise<OutlineResult> {
  try {
    return await runEngine<OutlineResult>(wc, 'list', []);
  } catch (err) {
    console.error('[outline] list failed:', err);
    return EMPTY_OUTLINE;
  }
}

export async function previewOutline(wc: WebContents, index: number): Promise<void> {
  try {
    await runEngine<boolean>(wc, 'preview', [index]);
  } catch (err) {
    console.error('[outline] preview failed:', err);
  }
}

/** Go to heading `index` and end the session. Returns its link if `wantLink` and it has one. */
export async function commitOutline(wc: WebContents, index: number, wantLink: boolean): Promise<string | null> {
  try {
    return await runEngine<string | null>(wc, 'commit', [index, wantLink]);
  } catch (err) {
    console.error('[outline] commit failed:', err);
    return null;
  }
}

/** End the session and restore scrolling. Does not install the engine if the document never had it. */
export async function cancelOutline(wc: WebContents): Promise<void> {
  try {
    await wc.executeJavaScriptInIsolatedWorld(OUTLINE_WORLD_ID, [{
      code: 'globalThis.__pureOutline && globalThis.__pureOutline.cancel()',
    }]);
  } catch (err) {
    console.error('[outline] cancel failed:', err);
  }
}
