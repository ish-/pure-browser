import { BrowserWindow, clipboard, ClipboardItem, dialog, nativeImage, type MenuItemConstructorOptions, type NativeImage, type WebContents } from 'electron';
import { promises as fs } from 'fs';
import * as path from 'path';
import { downloadAsked, downloadFolder } from './downloads';
import { imageSearchUrl } from '../shared/searchEngines';

/*
 * A right-click on an image, a video, an audio or a canvas of a web page: Chrome's items for it,
 * after a link's (contextMenu.ts).
 *
 * - What Chromium does itself goes through Electron: the address, Copy Image (`copyImageAt`),
 *   Save … As… (a download with the save dialog, downloads.ts), and whether each item applies
 *   (`params.mediaFlags`).
 * - What Electron has no API for (Chrome's media player actions: Loop, Show All Controls,
 *   Picture-in-Picture, the video frame, a canvas saved) runs in the frame clicked, on demand:
 *   in the main frame in an isolated world of its own, which the page cannot see; in an iframe in
 *   the page's own world, as Electron runs scripts in no other there.
 * - A frame is read with a canvas, at the video's own size. A video of another site the page may
 *   not read (no CORS) is taken from the screen instead, at the size shown, with whatever lies over
 *   it (captions, the player's controls); in an iframe it cannot be, and a notice says so.
 */

export interface MediaMenuDeps {
  /** Open in a background tab, as Open Link in New Tab does. */
  openInNewTab: (url: string) => void;
  /** Open in a new tab and show it. */
  openInNewTabAndSwitch: (url: string) => void;
  /** A notice in the tab's window (toast.ts), for what could not be done. */
  notice: (text: string, detail?: string) => void;
  /** The default search engine: its name and search page (`%s` for the query). */
  searchEngine: () => { name: string; url: string };
}

type Item = MenuItemConstructorOptions;

/** Addresses a tab can open and a download can fetch: no blob: (MediaSource) or other schemes. */
const FETCHABLE = /^(https?|data|file):/i;

/** Not 0 (main world), 999 (Electron's), 1717 – 1720 (find, outline, close fade, element probe). */
const MEDIA_WORLD_ID = 1721;

export function mediaItems(wc: WebContents, params: Electron.ContextMenuParams, deps: MediaMenuDeps): Item[] {
  switch (params.mediaType) {
    case 'image': return imageItems(wc, params, deps);
    case 'video':
    case 'audio': return playerItems(wc, params, deps);
    case 'canvas': return [
      { label: 'Save Image As…', click: () => void saveFrame(wc, params, deps) },
      { label: 'Copy Image', click: () => wc.copyImageAt(params.x, params.y) },
    ];
    default: return [];
  }
}

function imageItems(wc: WebContents, params: Electron.ContextMenuParams, deps: MediaMenuDeps): Item[] {
  const src = params.srcURL;
  const engine = deps.searchEngine();
  const search = imageSearchUrl(engine.url, src);
  return [
    // A blob: image opens too: the new tab is of the same profile
    { label: 'Open Image in New Tab', enabled: !!src, click: () => deps.openInNewTab(src) },
    { label: 'Save Image As…', enabled: FETCHABLE.test(src), click: () => downloadAsked(wc, src, { saveAs: true }) },
    { label: 'Copy Image', enabled: params.hasImageContents, click: () => wc.copyImageAt(params.x, params.y) },
    { label: 'Copy Image Address', enabled: !!src, click: () => copyText(src) },
    ...(search ? [{ label: `Search ${engine.name} for Image`, click: () => deps.openInNewTabAndSwitch(search) }] : []),
  ];
}

function playerItems(wc: WebContents, params: Electron.ContextMenuParams, deps: MediaMenuDeps): Item[] {
  const src = params.srcURL;
  const flags = params.mediaFlags;
  const video = params.mediaType === 'video';
  const noun = video ? 'Video' : 'Audio';
  const toggle = (action: 'loop' | 'controls' | 'pip', failed: string) => () => {
    runOnMedia(wc, params, action).then(
      (result) => { if (isGone(result)) deps.notice(`The ${noun.toLowerCase()} is no longer on the page`); },
      (err) => deps.notice(failed, errorText(err)),
    );
  };
  const items: Item[] = [
    { label: 'Loop', type: 'checkbox', checked: flags.isLooping, enabled: flags.canLoop, click: toggle('loop', 'Could not loop it') },
    {
      label: 'Show All Controls', type: 'checkbox', checked: flags.isControlsVisible, enabled: flags.canToggleControls,
      click: toggle('controls', 'Could not change its controls'),
    },
    { type: 'separator' },
    { label: `Open ${noun} in New Tab`, enabled: FETCHABLE.test(src), click: () => deps.openInNewTab(src) },
  ];
  if (video) items.push({ label: 'Save Video Frame As…', enabled: !flags.inError, click: () => void saveFrame(wc, params, deps) });
  items.push({ label: `Save ${noun} As…`, enabled: flags.canSave && FETCHABLE.test(src), click: () => downloadAsked(wc, src, { saveAs: true }) });
  if (video) items.push({ label: 'Copy Video Frame', enabled: !flags.inError, click: () => void copyFrame(wc, params, deps) });
  items.push({ label: `Copy ${noun} Address`, enabled: !!src, click: () => copyText(src) });
  if (video) {
    items.push({
      label: 'Picture-in-Picture', type: 'checkbox', checked: flags.isShowingPictureInPicture,
      enabled: flags.canShowPictureInPicture, click: toggle('pip', 'Picture-in-Picture did not start'),
    });
  }
  return items;
}

function copyText(text: string) {
  // Electron 44+: clipboard.writeText returns a Promise
  clipboard.writeText(text).catch((err) => console.error('[mediaMenu] copy failed:', err));
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method[^:]*: /, '');

// ── In the page ──

/** In CSS px of the page's view (its DIP divided by its zoom factor), as elementProbe's. */
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a frame grab comes back with: the image, or where it shows, or why there is none. */
type Grab =
  | { dataURL: string; time?: number }
  | { rect: Rect; time?: number }
  | { error: 'gone' | 'empty' | 'unreadable' };

const isGone = (result: unknown) => (result as { error?: string } | null)?.error === 'gone';

/**
 * Runs in the frame clicked, serialized with `toString()`: it may reference nothing outside its
 * own body. Finds the element right-clicked: at the point in the main frame (`point`, in CSS px of
 * the view, pinch zoom undone as elementProbe does), else by its address, else the only one of its
 * kind; then does `action` to it.
 */
async function onMedia(kind: string, src: string, point: { x: number; y: number } | null, action: string): Promise<unknown> {
  const vv = window.visualViewport;
  const scale = vv?.scale ?? 1;
  let el: Element | null = null;
  if (point) {
    const x = (vv?.offsetLeft ?? 0) + point.x / scale;
    const y = (vv?.offsetTop ?? 0) + point.y / scale;
    el = document.elementFromPoint(x, y);
    for (let depth = 0; el?.shadowRoot && depth < 20; depth++) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (el?.localName !== kind) el = null;
  }
  if (!el) {
    const all = Array.from(document.querySelectorAll(kind));
    el = (src && all.find((m) => (m as HTMLMediaElement).currentSrc === src || (m as HTMLMediaElement).src === src))
      || (all.length === 1 ? all[0] : null);
  }
  if (!el) return { error: 'gone' };

  const media = el as HTMLVideoElement;
  switch (action) {
    case 'loop':
      media.loop = !media.loop;
      return {};
    case 'controls':
      media.controls = !media.controls;
      return {};
    case 'pip':
      if (document.pictureInPictureElement === media) await document.exitPictureInPicture();
      else await media.requestPictureInPicture();
      return {};
    case 'frame': {
      const time = kind === 'video' ? media.currentTime : undefined;
      if (kind === 'video' && (media.readyState < 2 || !media.videoWidth)) return { error: 'empty' };
      try {
        if (kind === 'canvas') return { dataURL: (el as HTMLCanvasElement).toDataURL('image/png') };
        const canvas = document.createElement('canvas');
        canvas.width = media.videoWidth;
        canvas.height = media.videoHeight;
        canvas.getContext('2d')!.drawImage(media, 0, 0);
        return { dataURL: canvas.toDataURL('image/png'), time };
      } catch {
        // Pixels of another site the page may not read: the part of the view it shows in
        if (!point) return { error: 'unreadable' };
        const r = el.getBoundingClientRect();
        const left = Math.max(0, (r.left - (vv?.offsetLeft ?? 0)) * scale);
        const top = Math.max(0, (r.top - (vv?.offsetTop ?? 0)) * scale);
        const right = Math.min((vv?.width ?? innerWidth) * scale, (r.right - (vv?.offsetLeft ?? 0)) * scale);
        const bottom = Math.min((vv?.height ?? innerHeight) * scale, (r.bottom - (vv?.offsetTop ?? 0)) * scale);
        if (right <= left || bottom <= top) return { error: 'empty' };
        return { rect: { x: left, y: top, width: right - left, height: bottom - top }, time };
      }
    }
  }
  return {};
}

const MEDIA_SOURCE = onMedia.toString();

/** Runs onMedia in the frame of the right-click, with a user gesture (Picture-in-Picture needs one). */
function runOnMedia(wc: WebContents, params: Electron.ContextMenuParams, action: string): Promise<unknown> {
  const frame = params.frame;
  const inMainFrame = !frame || !frame.parent;
  const zoom = wc.getZoomFactor();
  const point = inMainFrame ? { x: params.x / zoom, y: params.y / zoom } : null;
  const args = [params.mediaType, params.srcURL, point, action].map((a) => JSON.stringify(a)).join(', ');
  const code = `(${MEDIA_SOURCE})(${args})`;
  return inMainFrame
    ? wc.executeJavaScriptInIsolatedWorld(MEDIA_WORLD_ID, [{ code }], true)
    : frame.executeJavaScript(code, true);
}

/** The frame shown, or the canvas: an image, or why there is none, as a notice says it. */
async function grabFrame(wc: WebContents, params: Electron.ContextMenuParams): Promise<{ image: NativeImage; time?: number } | { problem: string; detail?: string }> {
  const what = params.mediaType === 'canvas' ? 'image' : 'video';
  let grab: Grab;
  try {
    grab = (await runOnMedia(wc, params, 'frame')) as Grab;
  } catch (err) {
    return { problem: 'Could not read the frame', detail: errorText(err) };
  }
  if ('dataURL' in grab) {
    const image = nativeImage.createFromDataURL(grab.dataURL);
    if (!image.isEmpty()) return { image, time: grab.time };
  } else if ('rect' in grab) {
    const zoom = wc.getZoomFactor();
    const r = grab.rect;
    const x = Math.round(r.x * zoom);
    const y = Math.round(r.y * zoom);
    const rect = { x, y, width: Math.round((r.x + r.width) * zoom) - x, height: Math.round((r.y + r.height) * zoom) - y };
    const image = await wc.capturePage(rect).catch(() => null);
    if (image && !image.isEmpty()) return { image, time: grab.time };
  } else if (grab.error === 'gone') {
    return { problem: `The ${what} is no longer on the page` };
  } else if (grab.error === 'unreadable') {
    return { problem: 'This frame cannot be read', detail: 'The video comes from another site, in a frame of the page' };
  }
  return { problem: what === 'video' ? 'The video shows no frame yet' : 'The image is empty' };
}

async function copyFrame(wc: WebContents, params: Electron.ContextMenuParams, deps: MediaMenuDeps) {
  const grab = await grabFrame(wc, params);
  if ('problem' in grab) return deps.notice(grab.problem, grab.detail);
  const png = new Blob([new Uint8Array(grab.image.toPNG())], { type: 'image/png' });
  await clipboard.write([new ClipboardItem({ 'image/png': png })])
    .catch((err) => deps.notice('Could not copy the frame', errorText(err)));
}

/** Into a file the save dialog asks for, opened in the downloads folder; not listed in browser://downloads. */
async function saveFrame(wc: WebContents, params: Electron.ContextMenuParams, deps: MediaMenuDeps) {
  const grab = await grabFrame(wc, params);
  if ('problem' in grab) return deps.notice(grab.problem, grab.detail);
  const win = BrowserWindow.fromWebContents(wc);
  const options = { defaultPath: path.join(downloadFolder(), frameFileName(params.srcURL, wc.getTitle(), grab.time)) };
  const { canceled, filePath } = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  if (canceled || !filePath) return;
  await fs.writeFile(filePath, grab.image.toPNG())
    .catch((err) => deps.notice('Could not save the frame', errorText(err)));
}

/**
 * A frame's file name: the video's own name without its extension, else the page's title, then
 * the time in it: "clip 1m05s.png".
 */
export function frameFileName(src: string, title: string, time?: number): string {
  let base = '';
  try {
    const url = new URL(src);
    if (/^(https?|file):$/.test(url.protocol)) base = decodeURIComponent(url.pathname.split('/').pop() ?? '').replace(/\.[^.]*$/, '');
  } catch {
    // no address, or not one: the title
  }
  base = (base || title || 'image').replace(/[/\\:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'image';
  if (time === undefined || !Number.isFinite(time)) return `${base}.png`;
  const seconds = Math.floor(time);
  const at = seconds >= 3600
    ? `${Math.floor(seconds / 3600)}h${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}m${String(seconds % 60).padStart(2, '0')}s`
    : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
  return `${base} ${at}.png`;
}
