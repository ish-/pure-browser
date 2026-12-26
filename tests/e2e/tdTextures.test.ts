/**
 * SYGN_TD_TEXTURES, the test switch for td-web's textures (docs/architecture/preloads.md), with a
 * stand-in for td-web's textures.cjs. The real one needs TouchDesigner: tried by hand.
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from './lib/app.ts';
import { TestServer } from './lib/server.ts';

let server: TestServer;
let folder: string;

before(async () => {
  server = await new TestServer().start();
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-e2e-textures-'));
  fs.writeFileSync(path.join(folder, 'textures.cjs'), `
    exports.serveTextures = (session) => {
      session.registerPreloadScript({ id: 'td-textures', type: 'frame', filePath: require('node:path').join(__dirname, 'preload.cjs') });
      return true;
    };`);
  fs.writeFileSync(path.join(folder, 'preload.cjs'),
    `require('electron').contextBridge.exposeInMainWorld('tdTextures', { from: 'the folder' });`);
});

after(async () => {
  await server?.stop();
  fs.rmSync(folder, { recursive: true, force: true });
});

/** What a page of an instance started with `value` in SYGN_TD_TEXTURES has as `window.tdTextures`, and what main printed. */
async function pageWith(value: string): Promise<{ given: unknown; output: string }> {
  const app = await launch({ env: { SYGN_TD_TEXTURES: value } });
  try {
    const id = await app.openTab(server.url('/p/td-web'));
    const given = await app.inTab(id, () => (window as unknown as { tdTextures?: unknown }).tdTextures ?? null);
    return { given, output: app.output };
  } finally {
    await app.quit();
  }
}

test('the folder it names serves the tabs of the first window on', async () => {
  const { given, output } = await pageWith(folder);
  assert.deepEqual(given, { from: 'the folder' });
  assert.match(output, /td-web's pages get textures from /);
});

test('without it pages get nothing', async () => {
  const { given, output } = await pageWith('');
  assert.equal(given, null);
  assert.doesNotMatch(output, /get textures|SYGN_TD_TEXTURES/);
});

test('a folder without the module is named in the log, and Sygn starts all the same', async () => {
  const { given, output } = await pageWith(path.join(folder, 'nowhere'));
  assert.equal(given, null);
  assert.match(output, /SYGN_TD_TEXTURES: .*Cannot find module/);
});
