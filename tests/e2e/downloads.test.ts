/**
 * Downloads (docs/architecture/downloads-and-files.md): where files go and the list on
 * browser://downloads. Saved without asking, into a folder of the test's own.
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
let folder: string;

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-e2e-downloads-'));
  server = await new TestServer().start();
  server.route('/report.txt', (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="report.txt"' });
    res.end('the report');
  });
  server.route('/links', html('links', '<a id="dl" href="/report.txt">download</a>'));
  app = await launch({ settings: { askBeforeDownload: false, downloadPath: folder } });
});

after(async () => {
  await app?.quit();
  await server?.stop();
  fs.rmSync(folder, { recursive: true, force: true });
});

type Entry = { id: string; url: string; filename: string; savePath: string; state: string; receivedBytes: number };
const list = (): Promise<Entry[]> => app.inOverlay(() => (window as any).browserAPI.downloadsList());

describe('downloads', () => {
  test('a link to an attachment saves into the download folder and is listed', async () => {
    const t = await app.openTab(server.url('/links'));
    await app.click(t, '#dl');
    const entry = await app.poll(async () => (await list()).find((e) => e.filename === 'report.txt' && e.state === 'completed'), { what: 'the completed download' });
    assert.equal(entry.savePath, path.join(folder, 'report.txt'));
    assert.equal(fs.readFileSync(entry.savePath, 'utf8'), 'the report');
    assert.equal(entry.url, server.url('/report.txt'));
    // The page stays: a download commits no navigation.
    assert.equal(await app.eval((ctx, t) => ctx.wc(t)!.getURL(), t), server.url('/links'));
    await app.poll(() => app.readProfileJson<Entry[]>('downloads.json')?.some((e) => e.id === entry.id), { what: 'downloads.json' });
  });

  test('the same name again gets a free name instead of overwriting', async () => {
    const t = await app.openTab(server.url('/links'));
    await app.click(t, '#dl');
    const second = await app.poll(async () => (await list()).find((e) => e.filename !== 'report.txt' && e.state === 'completed'), { what: 'the second download' });
    assert.notEqual(second.savePath, path.join(folder, 'report.txt'));
    assert.equal(path.dirname(second.savePath), folder);
    assert.equal(fs.readFileSync(second.savePath, 'utf8'), 'the report');
    assert.equal(fs.readFileSync(path.join(folder, 'report.txt'), 'utf8'), 'the report', 'the first file is untouched');
  });

  test('Clear empties the list but keeps the files', async () => {
    const files = fs.readdirSync(folder).length;
    await app.inOverlay(() => (window as any).browserAPI.downloadsClear());
    await app.poll(async () => (await list()).length === 0, { what: 'an empty list' });
    assert.equal(fs.readdirSync(folder).length, files);
  });
});
