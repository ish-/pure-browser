/**
 * Lets Node load modules of src/ as they are written for Vite: `@/…` is src/, and relative
 * imports leave out `.ts` / `.tsx`. Loaded with `--import` before the tests (npm run test:unit).
 */
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const SRC = new URL('../../src/', import.meta.url);

registerHooks({
  resolve(specifier, context, next) {
    let spec = specifier.startsWith('@/') ? new URL(specifier.slice(2), SRC).href : specifier;
    const relative = spec.startsWith('.') || spec.startsWith('file:');
    if (relative && context.parentURL && !/\.[cm]?[jt]sx?$/.test(spec)) {
      const base = new URL(spec, context.parentURL).href;
      const found = ['.ts', '.tsx', '/index.ts'].map((ext) => base + ext).find((url) => existsSync(fileURLToPath(url)));
      if (found) spec = found;
    }
    return next(spec, context);
  },
  // src/ is ES modules (no "type" in the root package.json says so): no detection, no warning.
  load(url, context, next) {
    if (url.startsWith(SRC.href) && url.endsWith('.ts')) return next(url, { ...context, format: 'module-typescript' });
    return next(url, context);
  },
});
