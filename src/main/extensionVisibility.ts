import { app } from 'electron';
import * as path from 'path';
import { readJson } from './extensionLocale';
import { writeFileAtomic } from './writeFileAtomic';

/**
 * Extensions whose icon the title bar strip leaves out: Hide from Title Bar in an extension's menu
 * (extensionMenu.ts), or its Show in title bar checkbox on browser://extensions. The Extensions
 * overlay (Cmd+Shift+E) still lists them. Saved in extension-title-bar.json, `{ hidden: [ids] }`.
 */

let hidden: Set<string> | null = null;
let onChange: (() => void) | null = null;

const file = () => path.join(app.getPath('userData'), 'extension-title-bar.json');

function load(): Set<string> {
  if (hidden) return hidden;
  const saved = readJson(file());
  hidden = new Set(Array.isArray(saved?.hidden) ? saved.hidden.filter((id: unknown): id is string => typeof id === 'string') : []);
  return hidden;
}

/** Ids of the extensions the strip leaves out. */
export function hiddenExtensions(): string[] {
  return [...load()];
}

export function isExtensionHidden(id: string): boolean {
  return load().has(id);
}

/** `onChange` runs after every change: the strips and browser://extensions follow. */
export function watchExtensionVisibility(callback: () => void) {
  onChange = callback;
}

export function setExtensionHidden(id: string, hide: boolean) {
  const set = load();
  if (set.has(id) === hide) return;
  if (hide) set.add(id);
  else set.delete(id);
  writeFileAtomic(file(), JSON.stringify({ hidden: [...set] }, null, 2));
  onChange?.();
}

/** An uninstalled extension: shown again if it comes back. */
export function forgetExtensionVisibility(id: string) {
  setExtensionHidden(id, false);
}
