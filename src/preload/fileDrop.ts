import { ipcRenderer, webUtils } from 'electron';
import { atEventEnd } from './eventEnd';

// ---------------------------------------------------------------------------
// Files and links dropped on a page that does not take them open in new tabs (main's
// `files:dropped` → TabManager.openFilesAndLinks), as Chrome opens what is dropped on its tab strip.
// Electron's own `navigateOnDragDrop` (off by default) would load one file in place of the page, as
// Chrome's content area does; in a test with CDP drops it loaded neither a .txt nor a .png.
//
// The page decides first, as in Chrome: a page that takes files (an upload area, Gmail, Drive)
// cancels `dragover` and `drop` itself, and keeps them. Only a drop nothing prevented, read where
// the event ends (eventEnd.ts), is ours. For a drop to happen at all, `dragover` must be cancelled:
// ours cancels it, on window after the page's listeners there, when the page did not.
//
// Left to the page and to Chromium, as Chrome leaves them:
// - a drag that started in this document (a link or an image dragged within the page);
// - links dropped on a text field, which inserts them, and anything dropped on <input type=file>,
//   which takes the files;
// - drops on an iframe (this preload runs in the main frame only).
// The page sees `dragover` cancelled where it did not cancel it; nothing else changes for it.
// ---------------------------------------------------------------------------

/** What a drop carries that Sygn opens: files (from Finder) or links (from another app). */
function carries(e: DragEvent): { files: boolean; links: boolean } {
  const types = e.dataTransfer?.types ?? [];
  return { files: types.includes('Files'), links: types.includes('text/uri-list') };
}

/** Whether the element under the pointer takes the drop itself. */
function takenByField(e: DragEvent, files: boolean): boolean {
  const target = e.composedPath()[0];
  if (target instanceof HTMLInputElement && target.type === 'file') return true;
  // A text field inserts a dropped link as text; files it does not take.
  if (files) return false;
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
    || (target instanceof HTMLElement && target.isContentEditable);
}

/** http(s) links of a `text/uri-list` (RFC 2483: one per line, `#` starts a comment). */
function linksOf(list: string): string[] {
  return list.split(/\r?\n/).map(l => l.trim()).filter(l => /^https?:\/\//i.test(l));
}

export function openDroppedFiles(): void {
  // A drag that started here: Chromium too opens nothing dropped back on its own document.
  let draggingFromHere = false;
  window.addEventListener('dragstart', (e) => { if (e.isTrusted) draggingFromHere = true; }, true);
  window.addEventListener('dragend', () => { draggingFromHere = false; }, true);

  const ours = (e: DragEvent) => {
    if (!e.isTrusted || draggingFromHere) return false;
    const { files, links } = carries(e);
    return (files || links) && !takenByField(e, files);
  };

  // Bubble phase on window: after the page's listeners on the nodes below.
  window.addEventListener('dragover', (e) => {
    if (e.defaultPrevented || !ours(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
  });

  window.addEventListener('drop', (e) => {
    if (!ours(e)) return;
    atEventEnd(e, () => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      const dt = e.dataTransfer!;
      // '' for a File not backed by a file on disk.
      const paths = Array.from(dt.files).map(f => webUtils.getPathForFile(f)).filter(Boolean);
      const urls = paths.length ? [] : linksOf(dt.getData('text/uri-list'));
      if (paths.length || urls.length) ipcRenderer.send('files:dropped', { paths, urls });
    });
  }, true);
}
