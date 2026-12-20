/**
 * An address as Sygn shows it, in the title bar, the omnibar, the lists and the link hint: a local
 * file as its path, with the home folder as `~` (`~/Downloads/clip.mp4`, not
 * `file:///Users/me/Downloads/clip.mp4`); anything else as it is. The omnibar takes such a path
 * back (fileUrlOfPath in src/renderer/search/resolveInput.ts). Imported by main and the renderer.
 *
 * Kept as the URL: a file:// URL with a host (file://server/share), a Windows path outside the
 * home folder (the omnibar would not take it back), and one whose decoded path would bring in
 * control, invisible or bidi characters, which could hide or reorder what it says.
 */
export function addressText(url: string, homeDir?: string): string {
  if (!url.startsWith('file:')) return url;
  let parsed: URL;
  let path: string;
  try {
    parsed = new URL(url);
    if (parsed.host) return url;
    path = decodeURIComponent(parsed.pathname);
  } catch {
    return url;
  }
  if (UNSAFE.test(path)) return url;
  // /C:/Users/me on Windows: C:/Users/me, as the home folder is written.
  if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  const home = homeDir?.replace(/\\/g, '/').replace(/\/$/, '');
  const rest = parsed.search + parsed.hash;
  if (home && (path === home || path.startsWith(`${home}/`))) return `~${path.slice(home.length)}${rest}`;
  return path.startsWith('/') ? path + rest : url;
}

/** Control and invisible characters, bidi marks and overrides (as linkHint.ts keeps encoded). */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;
