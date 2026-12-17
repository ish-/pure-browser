import { ipcMain } from 'electron';

/** Sites already shown the notice during this run (in memory only). */
const notified = new Set<string>();

/**
 * A tab's page was refused a DRM key system (see src/preload/drmNotice.ts). Answers whether the
 * tab should show its notice: once per site per run, because some pages only probe for DRM, and
 * a single-page player may ask again on every track.
 */
export function setupDrmNotice(): void {
  ipcMain.handle('drm:unavailable', (event, keySystem: unknown) => {
    let site: string;
    try {
      site = new URL(event.sender.getURL()).host;
    } catch {
      return false;
    }
    if (!site || notified.has(site)) return false;
    notified.add(site);
    console.log(`[DRM] ${site} asked for ${String(keySystem)}, which this build of Electron lacks`);
    return true;
  });
}
