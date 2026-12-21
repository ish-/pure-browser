/**
 * Downloads (docs/architecture/downloads-and-files.md): where files go, the list on
 * browser://downloads and the title bar's Downloads button. Saved without asking (the default),
 * into a folder of the test's own.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

let app: App;
let server: TestServer;
let folder: string;
/** Lets the slow downloads' second half go. */
let release = () => {};

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-e2e-downloads-'));
  server = await new TestServer().start();
  server.route('/report.txt', (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="report.txt"' });
    res.end('the report');
  });
  // Half of the bytes, then the rest when the test releases them; with a length and without one
  const slow = (length: boolean) => (_req: any, res: any) => {
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${length ? 'slow' : 'stream'}.bin"`,
      ...(length ? { 'content-length': '200000' } : {}),
    });
    res.write(Buffer.alloc(100000));
    new Promise<void>((r) => { const previous = release; release = () => { previous(); r(); }; }).then(() => res.end(Buffer.alloc(100000)));
  };
  server.route('/slow.bin', slow(true));
  server.route('/stream.bin', slow(false));
  server.route('/links', html('links', '<a id="dl" href="/report.txt">download</a><a id="slow" href="/slow.bin">slow</a><a id="stream" href="/stream.bin">stream</a>'));
  app = await launch({ settings: { downloadPath: folder } });
  // Count the files landing on the pinned strip's Downloads button (titleBarPage.ts)
  await app.waitFor((ctx) => ctx.win().webContents.executeJavaScript(`typeof downloadStarted === 'function'`), { what: 'the strip' });
  await app.eval((ctx) => ctx.win().webContents.executeJavaScript(`
    window.started = 0;
    const original = downloadStarted;
    downloadStarted = () => { window.started++; original(); };
    true;
  `));
});

after(async () => {
  release();
  await app?.quit();
  await server?.stop();
  fs.rmSync(folder, { recursive: true, force: true });
});

type Entry = {
  id: string; url: string; filename: string; savePath: string; state: string; receivedBytes: number;
  startTime: number; opened?: boolean; unseen?: boolean;
};
const list = (): Promise<Entry[]> => app.inOverlay(() => (window as any).browserAPI.downloadsList());

type Button = { classes: string[]; bar: string; started: number };
/** The pinned strip's Downloads button: its state classes, the progress bar's width, the files that landed on it. */
const button = (): Promise<Button> => app.eval((ctx) => ctx.win().webContents.executeJavaScript(`({
  classes: [...document.getElementById('downloads').classList],
  bar: document.getElementById('dl-bar').firstChild.style.width,
  started: window.started,
})`));
const waitForButton = (what: string, ok: (b: Button) => boolean) => app.poll(async () => { const b = await button(); return ok(b) && b; }, { what });

/** `com.apple.lastuseddate#PS`, as macOS writes it when it opens a file (src/main/lastUsedDate.ts). */
function setLastUsed(file: string, time: number) {
  const bytes = Buffer.alloc(16);
  bytes.writeBigInt64LE(BigInt(Math.floor(time / 1000)));
  bytes.writeBigInt64LE(BigInt((time % 1000) * 1e6), 8);
  execFileSync('/usr/bin/xattr', ['-wx', 'com.apple.lastuseddate#PS', bytes.toString('hex'), file]);
}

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

  test('the file lands on the Downloads button, whose dot stays until the list is seen', async () => {
    const b = await waitForButton('the dot', (b) => b.classes.includes('unseen'));
    assert.equal(b.started, 2, 'one landing per download so far');
    assert.ok(!b.classes.includes('running'));
    const entries = await list();
    assert.ok(entries.every((e) => e.unseen && !e.opened));
    await app.inOverlay(() => (window as any).browserAPI.downloadsSeen());
    await waitForButton('no dot', (b) => !b.classes.includes('unseen'));
    assert.ok((await list()).every((e) => !e.unseen && !e.opened), 'seen, still not opened');
  });

  test('opened by macOS after it was downloaded: no longer new', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
    const [newer, older] = await list();
    setLastUsed(newer.savePath, Date.now());
    // A date from before the download is of another file that had the name
    setLastUsed(older.savePath, older.startTime - 60_000);
    const entries = await list();
    assert.equal(entries.find((e) => e.id === newer.id)?.opened, true);
    assert.ok(!entries.find((e) => e.id === older.id)?.opened);
    await app.poll(() => app.readProfileJson<Entry[]>('downloads.json')?.find((e) => e.id === newer.id)?.opened === true, { what: 'opened saved' });
  });

  test('while bytes arrive, the button shows their progress, sliding while no length is known', async () => {
    const t = await app.openTab(server.url('/links'));
    await app.click(t, '#stream');
    let b = await waitForButton('a length not known', (b) => b.classes.includes('running') && b.classes.includes('indeterminate'));
    assert.equal(b.bar, '');
    // The downloads with a length make the bar, as on the Dock icon
    await app.click(t, '#slow');
    b = await waitForButton('half of slow.bin', (b) => b.bar === '50%');
    assert.ok(b.classes.includes('running') && !b.classes.includes('indeterminate'));
    release();
    b = await waitForButton('the downloads done', (b) => !b.classes.includes('running'));
    assert.ok(b.classes.includes('unseen'));
    assert.equal(b.started, 4);
    const done = (await list()).filter((e) => e.filename.endsWith('.bin'));
    assert.deepEqual(done.map((e) => e.state), ['completed', 'completed']);
  });

  test('with the title bar unpinned, a notice says the download started', async () => {
    await app.hotkey('view.windowControls');
    await app.waitFor((ctx) => ctx.win().contentView.children.some((v: any) => v.webContents?.getURL().endsWith('#autohide') && !v.webContents.isLoading()), { what: 'the auto-hiding strip' });
    const t = await app.openTab(server.url('/links'));
    await app.click(t, '#dl');
    const notice = await app.waitForToast('Downloading report');
    assert.match(notice.text, /^Downloading report \(\d\)\.txt$/);
    await app.hotkey('view.windowControls');
  });

  test('Clear empties the list but keeps the files', async () => {
    const files = fs.readdirSync(folder).length;
    await app.inOverlay(() => (window as any).browserAPI.downloadsClear());
    await app.poll(async () => (await list()).length === 0, { what: 'an empty list' });
    assert.equal(fs.readdirSync(folder).length, files);
  });
});
