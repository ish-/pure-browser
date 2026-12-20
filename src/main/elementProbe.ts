import type { WebContents } from 'electron';

/**
 * What is under the pointer in a tab's page, for the link hint (linkHint.ts) while ⌥/Alt is held:
 * the link there, the image, the form's submit button, the heading.
 *
 * Built as Go to Heading is (pageOutline.ts): the engine is serialized and run on demand in an
 * isolated world of its own, so the page cannot see it, it changes nothing, and nothing runs
 * while ⌥ is up. Only the main frame and open shadow roots: an iframe is told as such.
 */

/** In CSS px of the page's view, as the point was given (see probeAt). */
export interface ProbeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProbedLink {
  href: string;
  /** The `download` attribute: the file name asked for ('' for the server's); null without one. */
  download: string | null;
  /** Chromium honours `download` on same-origin, blob: and data: links only. */
  downloadHonoured: boolean;
  /** rel="sponsored": an ad or a paid link. */
  sponsored: boolean;
  rect: ProbeRect;
}

export interface ProbedImage {
  src: string;
  width: number;
  height: number;
  alt: string;
  /** Size of the file as it came, from Resource Timing; 0 when unknown (cross-origin, cache). */
  bytes: number;
  rect: ProbeRect;
}

export interface ProbedForm {
  /** Where the form goes, as the button would send it. */
  action: string;
  method: string;
  /** The form has a password field. */
  password: boolean;
  rect: ProbeRect;
}

export interface ProbedHeading {
  /** The page's address with the heading's fragment. */
  url: string;
  rect: ProbeRect;
}

export interface Probe {
  link?: ProbedLink;
  image?: ProbedImage;
  form?: ProbedForm;
  heading?: ProbedHeading;
  /** The pointer is over an iframe, whose insides the engine does not see. */
  frame?: ProbeRect;
}

/** Not 0 (main world), 999 (Electron's), 1717 (find), 1718 (outline) or 1719 (close fade). */
const PROBE_WORLD_ID = 1720;

/**
 * Installs `globalThis.__pureProbe` in the isolated world. Serialized with `toString()`, so it
 * must not reference anything outside its own body.
 */
function installProbe() {
  const g = globalThis as any;
  if (g.__pureProbe) return;

  /** An image under at most this many elements at the point counts (transparent overlays over photos). */
  const IMAGE_DEPTH = 3;
  const MAX_ALT = 300;

  const vv = () => window.visualViewport;
  /** The point given, in the layout viewport's CSS px (pinch zoom moves and scales the visual one). */
  const toClient = (x: number, y: number) => {
    const v = vv();
    return v ? { x: v.offsetLeft + x / v.scale, y: v.offsetTop + y / v.scale } : { x, y };
  };
  /** An element's box, back in the units of the point given. */
  const rectOf = (el: Element) => {
    const r = el.getBoundingClientRect();
    const v = vv();
    const s = v?.scale ?? 1;
    return { x: (r.x - (v?.offsetLeft ?? 0)) * s, y: (r.y - (v?.offsetTop ?? 0)) * s, width: r.width * s, height: r.height * s };
  };

  /** The topmost element at the point, inside open shadow roots too. */
  function topAt(x: number, y: number): Element | null {
    let el = document.elementFromPoint(x, y);
    for (let depth = 0; el?.shadowRoot && depth < 20; depth++) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  /** Element.closest across shadow roots. */
  function closest(el: Element | null, selector: string): Element | null {
    while (el) {
      const hit = el.closest(selector);
      if (hit) return hit;
      const root = el.getRootNode() as ShadowRoot;
      el = root && root !== (document as unknown) && root.host ? root.host : null;
    }
    return null;
  }

  function link(el: Element | null) {
    const a = closest(el, 'a[href], area[href]');
    if (!a) return undefined;
    const raw = (a as HTMLAnchorElement).href as unknown;
    let href: string;
    try {
      href = typeof raw === 'string' ? raw : new URL(a.getAttribute('href') ?? '', document.baseURI).href;
    } catch {
      return undefined;
    }
    const download = a.hasAttribute('download') ? a.getAttribute('download') ?? '' : null;
    let honoured = false;
    try {
      const u = new URL(href);
      honoured = u.protocol === 'blob:' || u.protocol === 'data:' || u.origin === location.origin;
    } catch {
      // not a URL: nothing to download
    }
    const rel = (a.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
    return { href, download, downloadHonoured: honoured, sponsored: rel.includes('sponsored'), rect: rectOf(a) };
  }

  function image(top: Element | null, x: number, y: number) {
    let img: HTMLImageElement | undefined;
    if (top?.localName === 'img') img = top as HTMLImageElement;
    else {
      const stack = document.elementsFromPoint(x, y).slice(0, IMAGE_DEPTH);
      img = stack.find((e) => e.localName === 'img') as HTMLImageElement | undefined;
    }
    const src = img?.currentSrc || img?.src;
    if (!img || !src) return undefined;
    let bytes = 0;
    try {
      const entry = performance.getEntriesByName(src)[0] as PerformanceResourceTiming | undefined;
      bytes = entry?.encodedBodySize ?? 0;
    } catch {
      // no timing
    }
    const alt = (img.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ALT);
    return { src, width: img.naturalWidth, height: img.naturalHeight, alt, bytes, rect: rectOf(img) };
  }

  function form(el: Element | null) {
    const button = closest(el, 'button, input[type="submit" i], input[type="image" i]') as HTMLButtonElement | HTMLInputElement | null;
    if (!button || (button.type !== 'submit' && button.type !== 'image')) return undefined;
    const f = button.form;
    if (!f) return undefined;
    // formAction without the attribute is the document's address, not the form's.
    const action = button.hasAttribute('formaction') ? button.formAction : f.action;
    const method = (button.hasAttribute('formmethod') ? button.formMethod : f.method) || 'get';
    if (method === 'dialog') return undefined;
    const password = Array.from(f.elements).some((e) => e.localName === 'input' && (e as HTMLInputElement).type === 'password');
    return { action, method: method.toUpperCase(), password, rect: rectOf(button) };
  }

  const selfLink = (el: Element | null): string | null => {
    const href = el?.matches('a[href^="#"]') ? el.getAttribute('href')!.slice(1) : '';
    return href || null;
  };

  /** The URL fragment that leads to this heading, as the page itself would link it (pageOutline.ts). */
  function fragmentOf(el: Element): string | null {
    if (el.id) return encodeURIComponent(el.id);
    const link = selfLink(el.querySelector('a[href^="#"]'))
      ?? selfLink(el.nextElementSibling)
      ?? selfLink(el.previousElementSibling);
    if (link) return link;
    const inner = el.querySelector('[id], a[name]');
    if (inner) return encodeURIComponent(inner.id || inner.getAttribute('name')!);
    const prev = el.previousElementSibling;
    if (prev?.matches('a[name], a[id]') && !prev.textContent?.trim()) {
      return encodeURIComponent(prev.id || prev.getAttribute('name')!);
    }
    const parent = el.parentElement;
    if (parent?.id && parent.firstElementChild === el && parent !== document.body) return encodeURIComponent(parent.id);
    return null;
  }

  function heading(el: Element | null) {
    const h = closest(el, 'h1, h2, h3, h4, h5, h6, [role="heading"]');
    const fragment = h && fragmentOf(h);
    if (!h || !fragment) return undefined;
    return { url: `${location.href.replace(/#.*$/, '')}#${fragment}`, rect: rectOf(h) };
  }

  g.__pureProbe = (px: number, py: number) => {
    const { x, y } = toClient(px, py);
    const top = topAt(x, y);
    if (!top) return {};
    if (top.localName === 'iframe' || top.localName === 'frame') return { frame: rectOf(top) };
    return { link: link(top), image: image(top, x, y), form: form(top), heading: heading(top) };
  };
}

const ENGINE_SOURCE = installProbe.toString();

/**
 * What is at (x, y) of `wc`'s page, in CSS px of its view: the view's DIP divided by its zoom
 * factor. Rects come back in the same units. Undefined when the page cannot be asked.
 */
export async function probeAt(wc: WebContents, x: number, y: number): Promise<Probe | undefined> {
  const call = `globalThis.__pureProbe(${x}, ${y})`;
  try {
    // The engine goes along only to a document that has none yet: this runs 20 times a second.
    const found = await wc.executeJavaScriptInIsolatedWorld(PROBE_WORLD_ID, [{ code: `globalThis.__pureProbe ? ${call} : null` }]);
    if (found) return found as Probe;
    return (await wc.executeJavaScriptInIsolatedWorld(PROBE_WORLD_ID, [{ code: `(${ENGINE_SOURCE})(), ${call}` }])) as Probe;
  } catch {
    return undefined;
  }
}
