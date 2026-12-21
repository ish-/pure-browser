/**
 * The browser:// pages the omnibar suggests (src/renderer/index.tsx routes them, TabManager opens
 * any `browser://<name>` and reuses a tab that has it). browser://site-settings is about one site
 * (`?site=<origin>`) and is opened from that site's page, so it is not among them.
 */
export const INTERNAL_PAGES = [
  { name: 'home', title: 'Home' },
  { name: 'settings', title: 'Settings' },
  { name: 'downloads', title: 'Downloads' },
  { name: 'extensions', title: 'Extensions' },
] as const;

export type InternalPageName = (typeof INTERNAL_PAGES)[number]['name'];

const SCHEME = 'browser://';

/** Below this many letters a name is not looked for: "s" or "do" would bring a page up in most searches. */
export const INTERNAL_MIN_CHARS = 3;

export interface InternalPageMatch {
  name: InternalPageName;
  title: string;
  url: string;
  /** Typed as its address (`browser://se`): Enter may open it, as Chrome completes it in the input. */
  address: boolean;
  /** How many letters of the title the text matched, from its start. */
  matched: number;
}

/**
 * The pages typed text points to, in INTERNAL_PAGES order. Text that starts with `browser:` names
 * those whose name starts with what follows `browser://` (every page for `browser://` alone, none
 * of them then an `address`); text that starts `browser://` ("brows", from INTERNAL_MIN_CHARS on)
 * names every page; other text, from INTERNAL_MIN_CHARS letters on, those whose name starts with
 * it ("sett" → Settings). Text with a space names none.
 */
export function internalPagesFor(text: string): InternalPageMatch[] {
  const typed = text.trim().toLowerCase();
  if (/\s/.test(typed)) return [];
  const page = (p: (typeof INTERNAL_PAGES)[number], address: boolean, matched: number): InternalPageMatch => ({
    name: p.name, title: p.title, url: `${SCHEME}${p.name}`, address, matched,
  });

  if (typed.startsWith('browser:')) {
    const rest = typed.slice('browser:'.length).replace(/^\/{1,2}/, '');
    return INTERNAL_PAGES.filter((p) => p.name.startsWith(rest)).map((p) => page(p, rest !== '', rest.length));
  }
  if (typed.length < INTERNAL_MIN_CHARS) return [];
  if (SCHEME.startsWith(typed)) return INTERNAL_PAGES.map((p) => page(p, false, 0));
  return INTERNAL_PAGES.filter((p) => p.name.startsWith(typed)).map((p) => page(p, false, typed.length));
}
