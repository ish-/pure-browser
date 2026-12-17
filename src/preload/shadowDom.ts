// UI that a tab preload draws into a web page (the swipe arrow, the DRM notice) lives in a closed
// shadow root and is built here without HTML strings. A page may require Trusted Types (YouTube
// sends `require-trusted-types-for 'script'`), and Chromium enforces that in the preload's
// isolated world too: assigning a string to `innerHTML` throws there. Styles go in as a
// constructed sheet, which is no string sink either.

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An element with attributes and children; a tag written `svg:name` makes an SVG element. */
export function h(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): Element {
  const el = tag.startsWith('svg:') ? document.createElementNS(SVG_NS, tag.slice(4)) : document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.append(...children);
  return el;
}

/** Attaches a closed shadow root to `host`, styled with `css`. */
export function closedShadow(host: HTMLElement, css: string): ShadowRoot {
  const shadow = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  shadow.adoptedStyleSheets = [sheet];
  return shadow;
}
