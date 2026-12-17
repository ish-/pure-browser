import { nativeImage, Session } from 'electron';

/**
 * Page icons for the tab switcher. Electron reports only the icon URLs of a page
 * (`page-favicon-updated`); the image is fetched here, through the tab's session, and handed to the
 * overlay as a small data URL: the overlay's CSP allows `data:` images only, and the icon is saved
 * with the tab in session.json, so a restored tab shows it before it loads.
 */

/** Side of the icon kept, in px: twice the 16px the switcher draws. */
const SIZE = 32;
/** A response larger than this is not taken as an icon. */
const MAX_BYTES = 512 * 1024;
/** An image nativeImage cannot decode or shrink (SVG, GIF, WebP) is kept as it is up to this size. */
const MAX_RAW_BYTES = 32 * 1024;
const TIMEOUT_MS = 10_000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Icon URL → data URL, shared by all tabs; the oldest is dropped past CACHE_LIMIT. Failures are not kept. */
const cache = new Map<string, Promise<string | undefined>>();
const CACHE_LIMIT = 300;

/** The first of a page's icon URLs that gives an image, as a data URL; undefined if none does. */
export async function loadFavicon(session: Session, urls: string[]): Promise<string | undefined> {
  for (const url of urls) {
    const icon = await cached(session, url);
    if (icon) return icon;
  }
  return undefined;
}

function cached(session: Session, url: string): Promise<string | undefined> {
  let icon = cache.get(url);
  if (icon) {
    cache.delete(url); // move to the newest end
  } else {
    icon = fetchIcon(session, url);
    icon.then(result => { if (!result) cache.delete(url); });
  }
  cache.set(url, icon);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return icon;
}

async function fetchIcon(session: Session, url: string): Promise<string | undefined> {
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    if (comma === -1 || !url.startsWith('data:image/')) return undefined;
    const meta = url.slice(5, comma);
    const body = url.slice(comma + 1);
    const buf = meta.endsWith(';base64') ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body));
    return toDataUrl(buf, meta.split(';')[0]);
  }
  if (!/^https?:\/\//i.test(url)) return undefined;
  try {
    const res = await session.fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return undefined;
    if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) return undefined;
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    // An HTML error page served with 200 (soft 404, SPA fallback) is not an icon.
    if (type.startsWith('text/html')) return undefined;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) return undefined;
    return toDataUrl(buf, type);
  } catch {
    return undefined; // network error, timeout, aborted
  }
}

function toDataUrl(buf: Buffer, type: string): string | undefined {
  if (buf.length === 0) return undefined;
  if (isIco(buf)) return fromIco(buf);
  return fromBitmap(buf) ?? raw(buf, type);
}

/** PNG or JPEG, shrunk to SIZE; undefined for what nativeImage cannot decode. */
function fromBitmap(buf: Buffer): string | undefined {
  const image = nativeImage.createFromBuffer(buf);
  if (image.isEmpty()) return undefined;
  return (image.getSize().width > SIZE ? image.resize({ width: SIZE, quality: 'best' }) : image).toDataURL();
}

/** Any other image as it is (an `<img>` decodes it), if small enough. */
function raw(buf: Buffer, type: string): string | undefined {
  if (!type.startsWith('image/') || buf.length > MAX_RAW_BYTES) return undefined;
  return `data:${type};base64,${buf.toString('base64')}`;
}

function isIco(buf: Buffer): boolean {
  return buf.length >= 6 && buf.readUInt16LE(0) === 0 && buf.readUInt16LE(2) === 1 && buf.readUInt16LE(4) > 0;
}

/**
 * One image of an .ico, which may hold many sizes (some files run to 100 KB and more): the smallest
 * at least SIZE wide, else the largest. A PNG entry is shrunk like any PNG; a BMP entry is repacked
 * as a one-image .ico, which `<img>` decodes and nativeImage does not.
 */
function fromIco(buf: Buffer): string | undefined {
  const count = buf.readUInt16LE(4);
  let best: { entry: number; width: number; bpp: number; size: number; offset: number } | undefined;
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    if (entry + 16 > buf.length) break;
    const width = buf[entry] || 256;
    const bpp = buf.readUInt16LE(entry + 6);
    const size = buf.readUInt32LE(entry + 8);
    const offset = buf.readUInt32LE(entry + 12);
    if (size === 0 || offset + size > buf.length) continue;
    const better = !best
      || (width === best.width ? bpp > best.bpp
        : width >= SIZE ? best.width < SIZE || width < best.width
        : best.width < SIZE && width > best.width);
    if (better) best = { entry, width, bpp, size, offset };
  }
  if (!best) return undefined;
  const image = buf.subarray(best.offset, best.offset + best.size);
  if (image.subarray(0, 8).equals(PNG_SIGNATURE)) return fromBitmap(image);
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image
  buf.copy(header, 6, best.entry, best.entry + 12); // width, height, colours, planes, bpp, size
  header.writeUInt32LE(22, 18); // the image follows the header
  return `data:image/x-icon;base64,${Buffer.concat([header, image]).toString('base64')}`;
}
