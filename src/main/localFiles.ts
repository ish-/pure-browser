/**
 * Local files opened in Sygn: dropped on a window (src/preload/fileDrop.ts, `files:dropped`),
 * chosen with ⌘O (`tab.openFile`), or typed as a path (`/…`, `~/…`) or a file:// URL in the
 * omnibar or the Cmd+P box (src/renderer/search/resolveInput.ts → `open-url`).
 *
 * - Each file opens as its `file://` URL in a new tab next to the current one, which back in it
 *   returns to (TabManager.openFilesAndLinks). Chromium itself shows video (mp4 with H.264 or
 *   HEVC, webm, mkv), audio (mp3, m4a, wav, flac, ogg, opus), images (png, jpg, gif, bmp, svg),
 *   PDF and text (txt, md and json as plain text, source code, html).
 * - A file it does not show (mov, avi, aiff, heic, tiff, csv, yaml, rtf, docx…) becomes a download
 *   (measured on Electron 45). downloads.ts hands it here instead (`openLocalFile`): its tab, opened
 *   for it and never shown, closes, and the file is shown in Quick Look on macOS
 *   (`BrowserWindow.previewFile`), revealed in the file manager elsewhere. Never opened with its
 *   app: `shell.openPath` would run an .app or a .command.
 * - A folder does not open, a notice says so: Electron has no directory listing (file:///dir/ is
 *   an error page). A path that does not exist opens all the same, and Chromium's error page says
 *   it is not there.
 *
 * A page opened from file:// can read any other local file (fetch and XHR of file:///etc/hosts
 * succeeded on Electron 45, where Chrome refuses), which an https page cannot.
 */
import { BrowserWindow, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

export interface FilesAndLinks {
  /** file:// URLs of files. */
  files: string[];
  /** Names of folders, which do not open. */
  folders: string[];
  /** http(s) links (dropped from another app). */
  links: string[];
}

function isFolder(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

/** Absolute paths as tabs open them: files as file:// URLs, folders by name. A path that does not exist counts as a file. */
export function localPaths(paths: string[]): FilesAndLinks {
  const items: FilesAndLinks = { files: [], folders: [], links: [] };
  for (const filePath of paths) {
    if (!path.isAbsolute(filePath)) continue;
    if (isFolder(filePath)) items.folders.push(path.basename(filePath) || filePath);
    else items.files.push(pathToFileURL(filePath).href);
  }
  return items;
}

/** A file:// URL as tabs open it (localPaths), kept as typed; one with a host (file://server/…) as a file. */
export function fileUrlItems(url: string): FilesAndLinks {
  let filePath: string;
  try {
    filePath = fileURLToPath(url);
  } catch {
    return { files: [url], folders: [], links: [] };
  }
  const items = localPaths([filePath]);
  if (items.files.length) items.files = [url];
  return items;
}

/** The name of the local folder a file:// URL names, or null for anything else. */
export function localFolderName(url: string): string | null {
  if (!url.startsWith('file:')) return null;
  try {
    return fileUrlItems(url).folders[0] ?? null;
  } catch {
    return null;
  }
}

/** What a page's preload says was dropped, checked: absolute paths (localPaths), http(s) links. */
export function droppedItems(payload: unknown): FilesAndLinks {
  const p = payload as { paths?: unknown; urls?: unknown } | null;
  const paths = (Array.isArray(p?.paths) ? p!.paths : []).filter((x): x is string => typeof x === 'string');
  const items = localPaths(paths);
  for (const url of Array.isArray(p?.urls) ? p!.urls : []) {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) items.links.push(url);
  }
  return items;
}

/** Show a local file Chromium does not show: Quick Look on macOS, the file manager elsewhere. */
export function showLocalFile(win: BrowserWindow | null, filePath: string): void {
  if (process.platform === 'darwin' && win && !win.isDestroyed()) win.previewFile(filePath);
  else shell.showItemInFolder(filePath);
}
