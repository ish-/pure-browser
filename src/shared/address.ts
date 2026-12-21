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

/** What a local file is, for its icon where it has none of its own. */
export type FileKind = 'video' | 'audio' | 'image' | 'text' | 'file';

const KINDS: Record<Exclude<FileKind, 'file'>, string[]> = {
  video: ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'avi', 'ogv', 'wmv', 'flv', 'mpg', 'mpeg', '3gp', 'm2ts', 'mts'],
  audio: ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'oga', 'opus', 'aac', 'aiff', 'aif', 'wma', 'caf', 'mid', 'midi'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp', 'avif', 'heic', 'heif', 'tiff', 'tif', 'ico'],
  // Documents and source code; `.ts` is TypeScript here, not an MPEG stream.
  text: ['txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'xml', 'yaml', 'yml', 'toml', 'ini', 'conf', 'env',
    'html', 'htm', 'xhtml', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'c', 'h', 'cpp',
    'hpp', 'java', 'kt', 'swift', 'sh', 'zsh', 'bash', 'sql', 'srt', 'vtt', 'tex',
    'pdf', 'doc', 'docx', 'rtf', 'odt', 'pages', 'epub'],
};
const KIND_OF = new Map(Object.entries(KINDS).flatMap(([kind, exts]) => exts.map(ext => [ext, kind as FileKind])));

/** The last part of a local file's path, as it was in the URL (percent-escapes kept); null for anything else. */
function rawFileName(url: string): string | null {
  if (!url.startsWith('file:')) return null;
  try {
    const { host, pathname } = new URL(url);
    return host ? null : pathname.slice(pathname.lastIndexOf('/') + 1);
  } catch {
    return null;
  }
}

/** A local file's kind by its extension (`16_9.mov.mp4` is a video); null for anything but a local file. */
export function fileKind(url: string): FileKind | null {
  const name = rawFileName(url);
  if (name === null) return null;
  const dot = name.lastIndexOf('.');
  return (dot > 0 && KIND_OF.get(name.slice(dot + 1).toLowerCase())) || 'file';
}

/**
 * Whether a local file's title says nothing its path does not: the address itself, or its file
 * name, which Chromium shows for a page without <title> (with %20 decoded, %23 not:
 * `my file %231.txt`), and for an image with its size (`i.png (320×240)`). A local .html page's
 * own <title> and a PDF's title from its metadata say more.
 */
export function titleIsFileName(url: string, title: string): boolean {
  const raw = rawFileName(url);
  if (raw === null) return false;
  if (!title || title === url) return true;
  const names = [raw];
  for (const decode of [decodeURI, decodeURIComponent]) {
    try {
      names.push(decode(raw));
    } catch {
      // A malformed escape: the raw name only.
    }
  }
  return names.some(name => title === name || (title.startsWith(name) && /^ \(\d+×\d+\)$/.test(title.slice(name.length))));
}

/**
 * An address of one of the system's apps (mail, phone, messages), not of a page. Typed in the
 * omnibar, it goes to that app, as in Chrome, and no tab changes (openedOutside in main.ts).
 */
export function isOutsideAddress(url: string): boolean {
  return /^(mailto|tel|sms):/i.test(url);
}

/**
 * The URL a tab loads for an address: as it is with a scheme (`https://…`, `about:blank`, a
 * `data:` URL), with https:// in front of a bare host (`example.com/a`).
 */
export function withScheme(url: string): string {
  return url.includes('://') || /^(about|data):/i.test(url) ? url : `https://${url}`;
}
