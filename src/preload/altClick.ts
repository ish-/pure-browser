// ---------------------------------------------------------------------------
// Alt+click on a link follows it as a plain click does, as in Firefox, instead of Chromium's
// download. Chromium makes a download of any click with ⌥ and without ⌘ or ⇧
// (`NavigationPolicyFromEventModifiers`, third_party/blink/renderer/core/loader/navigation_policy.cc);
// Sygn has ⌥ held for its own ends (the auto-hiding title bar stays away, the link hint shows,
// src/main/altKey.ts), so a click made meanwhile saved the page instead of opening it. To save a
// link, the context menu has Download Link.
//
// The page gets the real event, once and untouched, and decides first: routers leave modified
// clicks to the browser, and a page with an Alt+click of its own calls preventDefault() (htmx's
// boosted links do). Only where the event ends, after the page's listeners there, and only if
// nothing prevented its default, is the download cancelled and a detached copy of the link
// clicked: outside the document it reaches no listener of the page, and Chromium follows it as a
// plain click, with its referrer, Sec-Fetch headers, `target` and `rel`. Cancelling first would
// leave the page `defaultPrevented` from its first listener, and leave us not knowing whether it
// took the click.
//
// - "Where the event ends": on every node of its path, one listener of ours added while the event
//   is in capture at window, so after the page's own on that node, in both phases. The one that
//   finds `cancelBubble` (the page stopped propagation there) acts, or else the one on window.
// - The copy is clicked DOUBLE_CLICK_MS later, as Chromium delays its download (`kDoubleClickTimeMs`
//   in html_anchor_element.cc): a second click meanwhile makes a double click, which selects a word
//   of the link, and nothing is followed. Alt+drag selects text and makes no click at all.
//
// Not covered, so Chromium downloads as before: a click whose propagation the page stops in a
// listener of window's capture phase or with stopImmediatePropagation() (which skips ours too),
// links in iframes (this preload runs in the main frame only) and inside closed shadow roots
// (composedPath() hides them from window). The page can tell only by reading `defaultPrevented`
// after the event: true.
// ---------------------------------------------------------------------------

/** Chromium's delay of an Alt+click download, the time a second click has to make a double click. */
const DOUBLE_CLICK_MS = 500;

type Link = HTMLAnchorElement | HTMLAreaElement | SVGAElement;

function isLink(node: EventTarget): node is Link {
  if (node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement) return node.hasAttribute('href');
  return node instanceof SVGAElement && node.href.baseVal !== '';
}

/** A copy of `link` outside the document: a click on it reaches no listener of the page. */
function detachedCopy(link: Link): HTMLAnchorElement {
  const copy = document.createElement('a');
  if (link instanceof SVGAElement) {
    copy.href = new URL(link.href.animVal, link.baseURI).href;
    copy.target = link.target.animVal;
  } else {
    copy.href = link.href;
    copy.target = link.target;
  }
  for (const name of ['rel', 'referrerpolicy', 'download', 'ping']) {
    const value = link.getAttribute(name);
    if (value !== null) copy.setAttribute(name, value);
  }
  return copy;
}

export function followLinksOnAltClick(): void {
  let pending: ReturnType<typeof setTimeout> | undefined;

  // The second press of a double click: the first click's link is not followed.
  window.addEventListener('mousedown', (e) => {
    if (!e.isTrusted || e.detail < 2 || pending === undefined) return;
    clearTimeout(pending);
    pending = undefined;
  }, true);

  window.addEventListener('click', (e) => {
    if (!e.isTrusted || !e.altKey || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const path = e.composedPath();
    const at = path.findIndex(isLink);
    if (at < 0) return;
    const link = path[at] as Link;

    const forget = () => {
      for (const node of path) {
        node.removeEventListener('click', atEnd, true);
        node.removeEventListener('click', atEnd);
      }
    };
    function atEnd(event: Event) {
      // Deprecated, but the only way to read whether propagation was stopped.
      if (event !== e || !(e.cancelBubble || event.currentTarget === window)) return;
      forget();
      if (e.defaultPrevented) return;
      e.preventDefault();
      const copy = detachedCopy(link);
      clearTimeout(pending);
      pending = setTimeout(() => {
        pending = undefined;
        copy.click();
      }, DOUBLE_CLICK_MS);
    }

    // The whole path, from the clicked node: the link follows itself even if propagation stops
    // below it, on a <span> inside.
    for (const node of path) {
      // Window's capture listeners are past: this one is running among them.
      if (node !== window) node.addEventListener('click', atEnd, true);
      node.addEventListener('click', atEnd);
    }
    // When none of ours ran (stopImmediatePropagation), none stays behind.
    setTimeout(forget);
  }, true);
}
