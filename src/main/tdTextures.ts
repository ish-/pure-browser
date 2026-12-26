import { session } from 'electron';
import { createRequire } from 'node:module';
import * as path from 'path';

/**
 * A test switch, off without the variable: SYGN_TD_TEXTURES names the `electron` folder of a td-web repository, whose
 * textures.cjs then gives td-web's pages, and no others, TouchDesigner's previews as textures
 * (docs/architecture/preloads.md). Before the first tab: it registers a session preload.
 */
export function setupTdTextures() {
  const folder = process.env.SYGN_TD_TEXTURES;
  if (!folder) return;
  const file = path.resolve(folder, 'textures.cjs');
  try {
    const { serveTextures } = createRequire(file)(file);
    if (serveTextures(session.defaultSession)) console.log(`[Main] td-web's pages get textures from ${file}`);
  } catch (err) {
    console.error('[Main] SYGN_TD_TEXTURES:', err);
  }
}
