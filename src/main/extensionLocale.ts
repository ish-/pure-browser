import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

/** Reading an extension's own files: its manifest and its `_locales` messages. */

/** A JSON file of an extension, or null. Chrome accepts a leading BOM. */
export function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/**
 * Fills in `__MSG_key__` from the extension's `_locales`, as Chrome does for the
 * manifest's name, description and command descriptions: the app's locale first,
 * then its language, then `default_locale`. Messages are read on first use.
 */
export function localizer(dir: string, manifest: { default_locale?: string }): (text: string) => string {
  let messages: Record<string, string> | null = null;
  const load = () => {
    const found: Record<string, string> = {};
    const locale = app.getLocale(); // "en-US"
    for (const candidate of [locale.replace('-', '_'), locale.split('-')[0], manifest.default_locale]) {
      if (!candidate || candidate.includes('..')) continue;
      const json = readJson(path.join(dir, '_locales', candidate, 'messages.json'));
      for (const [key, value] of Object.entries(json ?? {})) {
        const message = (value as { message?: unknown })?.message;
        if (typeof message === 'string' && !(key.toLowerCase() in found)) found[key.toLowerCase()] = message;
      }
    }
    return found;
  };
  return (text) =>
    text.replace(/__MSG_(\w+)__/g, (whole, key: string) => {
      messages ??= load();
      return messages[key.toLowerCase()] ?? whole;
    });
}
