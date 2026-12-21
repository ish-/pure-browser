/**
 * A right-click on an image, a video, an audio or a canvas (src/main/mediaMenu.ts,
 * docs/architecture/overlay.md#context-menus): the items, and what they do. No menu is shown:
 * Menu.prototype.popup keeps the menu for the test, which calls its items' click(). The clipboard
 * and the save dialog are stubbed, so the user's clipboard stays as it was; Copy Image (Chromium's
 * copyImageAt, straight to the system clipboard) is not clicked.
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { launch, needsScreen, sleep, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

// A 2 × 1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR42mP8z8DwnwEJAAAz9gH/JTJ6iQAAAABJRU5ErkJggg==', 'base64');

/** Half a second of a 440 Hz tone, 16-bit mono WAV. */
function wav(seconds = 0.5, rate = 8000): Buffer {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return b;
}

let app: App;
let server: TestServer;
let folder: string;
let home: string;
let page: string;
/** A green 64 × 36 WebM, recorded by the app itself in `before`. */
let clip: Buffer = Buffer.alloc(0);

const media = (type: string, body: () => Buffer) => (_req: unknown, res: any) => {
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body());
};

type Entry = { label: string; type: string; enabled: boolean; checked: boolean };

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-e2e-media-'));
  server = await new TestServer().start();
  server.route('/pixel.png', media('image/png', () => PNG));
  server.route('/clip.webm', media('video/webm', () => clip));
  server.route('/tone.wav', media('audio/wav', () => wav()));
  const box = 'display: block; margin: 0 0 10px; width: 160px; height: 90px';
  server.route('/media', html('media', `
    <style>body { margin: 0 } img, canvas, video, audio, iframe { ${box}; border: 0 }</style>
    <img id="img" src="/pixel.png" alt="Pixel">
    <a href="/p/target"><img id="linked" src="/pixel.png"></a>
    <canvas id="canvas" width="80" height="40"></canvas>
    <video id="video" src="/clip.webm" muted preload="auto"></video>
    <video id="foreign" src="${server.otherOrigin('/clip.webm')}" muted preload="auto"></video>
    <video id="twin" src="/clip.webm" muted preload="auto"></video>
    <audio id="audio" src="/tone.wav" controls preload="auto"></audio>
    <iframe id="frame" src="/framed" style="height: 190px"></iframe>
    <script>
      const c = document.getElementById('canvas').getContext('2d');
      c.fillStyle = '#ff0000';
      c.fillRect(0, 0, 80, 40);
    </script>`));
  // A page in a frame: a video of its own, and one of another site
  server.route('/framed', html('framed', `<style>body { margin: 0 } video { ${box} }</style>
    <video id="video" src="/clip.webm" muted preload="auto"></video>
    <video id="foreign" src="${server.otherOrigin('/clip.webm')}" muted preload="auto"></video>`));
  app = await launch({ settings: { downloadPath: folder } });
  home = (await app.state()).openOrder[0];

  // The clip: a canvas painted green, recorded
  const recorder = await app.openTab(server.url('/p/recorder'));
  const base64 = await app.inTab(recorder, async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const g = canvas.getContext('2d')!;
    const paint = () => { g.fillStyle = '#00ff00'; g.fillRect(0, 0, 64, 36); };
    paint();
    const rec = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm;codecs=vp8' });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const timer = setInterval(paint, 30);
    rec.start();
    await new Promise((r) => setTimeout(r, 700));
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.stop();
    await stopped;
    clearInterval(timer);
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let s = '';
    for (const byte of bytes) s += String.fromCharCode(byte);
    return btoa(s);
  });
  clip = Buffer.from(base64, 'base64');
  assert.ok(clip.length > 100, 'a clip recorded');

  // Menus kept, not shown; the clipboard and the save dialog stubbed
  await app.eval((ctx, folder) => {
    const g = globalThis as any;
    g.__e2eMenus = [];
    ctx.electron.Menu.prototype.popup = function (this: Electron.Menu) { g.__e2eMenus.push(this); };
    g.__e2eCopied = [];
    ctx.electron.clipboard.writeText = async (text: string) => { g.__e2eCopied.push({ text }); };
    ctx.electron.clipboard.write = async (items: Electron.ClipboardItem[]) => {
      for (const item of items) {
        const blob = (await item.getType('image/png')) as Blob;
        const image = ctx.electron.nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
        const { width, height } = image.getSize();
        // BGRA; the middle pixel
        const bitmap = image.toBitmap();
        const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
        g.__e2eCopied.push({ image: { width, height, rgb: [bitmap[at + 2], bitmap[at + 1], bitmap[at]] } });
      }
    };
    g.__e2eSaveDialogs = [];
    let n = 0;
    ctx.electron.dialog.showSaveDialog = async (...args: any[]) => {
      const options = args.find((a) => a && typeof a === 'object' && 'defaultPath' in a);
      const filePath = ctx.require('path').join(folder, `saved-${++n}.png`);
      g.__e2eSaveDialogs.push({ defaultPath: options?.defaultPath, filePath });
      return { canceled: false, filePath };
    };
  }, folder);
});

after(async () => {
  await app?.quit();
  await server?.stop();
  fs.rmSync(folder, { recursive: true, force: true });
});

beforeEach(async () => {
  await app.eval((ctx, home) => {
    const m = ctx.mgr();
    m.hideUi();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
    const g = globalThis as any;
    g.__e2eCopied.length = 0;
    g.__e2eSaveDialogs.length = 0;
  }, home);
  page = await app.openTab(server.url('/media'));
  // Notices kept instead of shown
  await app.eval((ctx) => {
    const g = globalThis as any;
    g.__e2eToasts = [];
    ctx.mgr().showToast = (text: string, detail?: string) => { g.__e2eToasts.push({ text, detail }); };
  });
  await app.inTab(page, () => Promise.all([
    ...Array.from(document.querySelectorAll('video, audio'), (m) => new Promise((r) => {
      const el = m as HTMLMediaElement;
      if (el.readyState >= 2) r(0);
      else el.addEventListener('loadeddata', r, { once: true });
    })),
    new Promise((r) => { const img = document.getElementById('img') as HTMLImageElement; img.complete ? r(0) : img.onload = r; }),
  ]));
});

/** The middle of `selector` in the tab's page, in the view's DIP. */
async function pointOf(selector: string): Promise<{ x: number; y: number }> {
  const zoom = await app.eval((ctx, page) => ctx.wc(page)!.getZoomFactor(), page);
  const p = await app.inTab(page, (s) => {
    const el = document.querySelector(s)!;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, selector);
  return { x: Math.round(p.x * zoom), y: Math.round(p.y * zoom) };
}

/**
 * Right-clicks `target` (a selector, or a point of the view) and returns the menu's items,
 * separators as '-'. Sent again while no menu comes: a page out of the screen drops a mouse down
 * for a while after it comes to the front (app.click).
 */
async function menuAt(target: string | { x: number; y: number }): Promise<Entry[]> {
  const point = typeof target === 'string' ? await pointOf(target) : target;
  const count = await app.eval(() => (globalThis as any).__e2eMenus.length as number);
  const deadline = Date.now() + 5000;
  for (;;) {
    await app.eval((ctx, page, p) => {
      const wc = ctx.wc(page)!;
      const base = { x: p.x, y: p.y, button: 'right', clickCount: 1 } as const;
      wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y });
      wc.sendInputEvent({ ...base, type: 'mouseDown' });
      wc.sendInputEvent({ ...base, type: 'mouseUp' });
    }, page, point);
    const sentAt = Date.now();
    while (Date.now() - sentAt < 500) {
      const items = await app.eval((ctx, count) => {
        const menus = (globalThis as any).__e2eMenus as Electron.Menu[];
        if (menus.length <= count) return null;
        return menus[menus.length - 1].items.map((i) => ({ label: i.type === 'separator' ? '-' : i.label, type: i.type, enabled: i.enabled, checked: i.checked }));
      }, count);
      if (items) return items;
      await sleep(25);
    }
    if (Date.now() > deadline) throw new Error(`No menu at ${JSON.stringify(target)} in 5 s`);
  }
}

/** Clicks the item `label` of the last menu. */
const choose = (label: string) => app.eval((ctx, label) => {
  const menus = (globalThis as any).__e2eMenus as Electron.Menu[];
  const item = menus[menus.length - 1].items.find((i) => i.label === label);
  if (!item) throw new Error(`no item ${label}`);
  (item as any).click();
}, label);

const labels = (items: Entry[]) => items.map((i) => i.label);
const item = (items: Entry[], label: string) => items.find((i) => i.label === label)!;
const toasts = () => app.eval(() => (globalThis as any).__e2eToasts as Array<{ text: string; detail?: string }>);
const copied = () => app.eval(() => (globalThis as any).__e2eCopied as Array<{ text?: string; image?: { width: number; height: number; rgb: number[] } }>);
const tabUrls = () => app.eval((ctx) => ctx.state().tabs.map((t: { url: string }) => t.url));
const greenish = ([r, g, b]: number[]) => g > 180 && r < 80 && b < 80;

/** The save dialog's default path and the file written, once it is there. */
async function saved(): Promise<{ defaultPath: string; filePath: string }> {
  const last = await app.poll(() => app.eval(() => (globalThis as any).__e2eSaveDialogs.at(-1)), { what: 'the save dialog' });
  await app.poll(() => fs.existsSync(last.filePath), { what: 'the file' });
  return last;
}

describe('an image', () => {
  test('its items, and its address copied and opened in a background tab', async () => {
    const items = await menuAt('#img');
    assert.deepEqual(labels(items), ['Open Image in New Tab', 'Save Image As…', 'Copy Image', 'Copy Image Address', 'Search Google for Image']);
    assert.ok(items.every((i) => i.enabled));

    await choose('Copy Image Address');
    await app.poll(async () => (await copied()).length === 1, { what: 'the address copied' });
    assert.deepEqual(await copied(), [{ text: server.url('/pixel.png') }]);

    await choose('Open Image in New Tab');
    await app.poll(async () => (await tabUrls()).includes(server.url('/pixel.png')), { what: 'the image in a tab' });
    assert.equal(await app.eval((ctx) => ctx.activeId()), page, 'in the background');
  });

  test('in a link: the link\'s items first', async () => {
    const items = await menuAt('#linked');
    assert.deepEqual(labels(items), [
      'Open Link in New Tab', 'Open Link in New Tab and Switch', 'Open Link in New Window', 'Copy Link Address', 'Download Link', '-',
      'Open Image in New Tab', 'Save Image As…', 'Copy Image', 'Copy Image Address', 'Search Google for Image',
    ]);
  });

  test('Save Image As… asks where, even with "Ask where to save" off; Download Link does not', async () => {
    await app.eval((ctx, folder) => {
      const g = globalThis as any;
      g.__e2eDownloads = [];
      g.__e2eOnDownload ??= (_e: unknown, item: Electron.DownloadItem) => {
        g.__e2eDownloads.push({ url: item.getURL(), dialog: item.getSaveDialogOptions().defaultPath ?? null, savePath: item.getSavePath() });
        // Instead of the dialog, which no test can answer
        if (!item.getSavePath()) item.setSavePath(ctx.require('path').join(folder, `dialog-${g.__e2eDownloads.length}.png`));
      };
      ctx.electron.session.defaultSession.on('will-download', g.__e2eOnDownload);
    }, folder);
    try {
      await menuAt('#linked');
      await choose('Save Image As…');
      await app.waitFor(() => (globalThis as any).__e2eDownloads.length === 1, { what: 'the download' });
      await choose('Download Link');
      await app.waitFor(() => (globalThis as any).__e2eDownloads.length === 2, { what: 'the second download' });
      const [saveAs, link] = await app.eval(() => (globalThis as any).__e2eDownloads);
      assert.equal(saveAs.url, server.url('/pixel.png'));
      assert.equal(saveAs.dialog, path.join(folder, 'pixel.png'));
      assert.equal(saveAs.savePath, '', 'no path before the dialog');
      assert.equal(link.url, server.url('/p/target'));
      assert.notEqual(link.savePath, '', 'straight into the folder');
    } finally {
      await app.eval((ctx) => ctx.electron.session.defaultSession.off('will-download', (globalThis as any).__e2eOnDownload));
    }
  });

  test('Search … for Image only with an engine that searches by image', async () => {
    const set = (id: string) => app.eval((ctx, id) => { ctx.electron.ipcMain.emit('settings:set', {}, 'defaultSearchEngine', id); }, id);
    try {
      await set('bing');
      assert.equal(labels(await menuAt('#img')).at(-1), 'Search Bing for Image');
      await set('duckduckgo');
      assert.ok(!labels(await menuAt('#img')).some((l) => l.startsWith('Search')));
    } finally {
      await set('google');
    }
  });
});

describe('a canvas', () => {
  test('Save Image As… writes its pixels where the dialog says', async () => {
    const items = await menuAt('#canvas');
    assert.deepEqual(labels(items), ['Save Image As…', 'Copy Image']);
    await choose('Save Image As…');
    const { defaultPath, filePath } = await saved();
    assert.equal(defaultPath, path.join(folder, 'media.png'), 'named after the page');
    const size = await app.eval((ctx, file) => ctx.electron.nativeImage.createFromPath(file).getSize(), filePath);
    assert.deepEqual(size, { width: 80, height: 40 });
  });
});

describe('a video', () => {
  test('its items; Loop and Show All Controls flip, as the next menu shows', async () => {
    let items = await menuAt('#video');
    assert.deepEqual(labels(items), [
      'Loop', 'Show All Controls', '-', 'Open Video in New Tab', 'Save Video Frame As…', 'Save Video As…', 'Copy Video Frame',
      'Copy Video Address', 'Picture-in-Picture',
    ]);
    assert.equal(item(items, 'Loop').checked, false);
    assert.equal(item(items, 'Show All Controls').checked, false);
    for (const label of labels(items).filter((l) => l !== '-')) assert.ok(item(items, label).enabled, label);

    await choose('Loop');
    await app.poll(() => app.inTab(page, () => (document.getElementById('video') as HTMLVideoElement).loop), { what: 'loop on' });
    await choose('Show All Controls');
    await app.poll(() => app.inTab(page, () => (document.getElementById('video') as HTMLVideoElement).controls), { what: 'controls on' });
    items = await menuAt('#video');
    assert.equal(item(items, 'Loop').checked, true);
    assert.equal(item(items, 'Show All Controls').checked, true);
    await choose('Loop');
    await app.poll(() => app.inTab(page, () => !(document.getElementById('video') as HTMLVideoElement).loop), { what: 'loop off' });
  });

  test('the video clicked, of two with one address, at another page zoom', async () => {
    await app.eval((ctx, page) => ctx.wc(page)!.setZoomFactor(1.5), page);
    try {
      await menuAt('#twin');
      await choose('Loop');
      await app.poll(() => app.inTab(page, () => (document.getElementById('twin') as HTMLVideoElement).loop), { what: 'loop on' });
      assert.equal(await app.inTab(page, () => (document.getElementById('video') as HTMLVideoElement).loop), false, 'not the first with the address');
    } finally {
      await app.eval((ctx, page) => ctx.wc(page)!.setZoomFactor(1), page);
    }
  });

  test('Copy Video Frame: the frame at the video\'s own size; another site\'s, from the screen', async () => {
    await menuAt('#video');
    await choose('Copy Video Frame');
    await app.poll(async () => (await copied()).length === 1, { what: 'the frame copied' });
    const [own] = await copied();
    assert.deepEqual([own.image!.width, own.image!.height], [64, 36]);
    assert.ok(greenish(own.image!.rgb), `green: ${own.image!.rgb}`);

    await menuAt('#foreign');
    await choose('Copy Video Frame');
    await app.poll(async () => (await copied()).length === 2, { what: 'the other site\'s frame copied' });
    const shown = (await copied())[1].image!;
    const scale = await app.eval((ctx) => ctx.electron.screen.getDisplayMatching(ctx.win().getBounds()).scaleFactor);
    assert.deepEqual([shown.width, shown.height], [160 * scale, 90 * scale], 'as shown');
    assert.ok(greenish(shown.rgb), `green: ${shown.rgb}`);
  });

  test('Save Video Frame As…: named after the video and the time', async () => {
    await menuAt('#video');
    await choose('Save Video Frame As…');
    const { defaultPath, filePath } = await saved();
    assert.equal(defaultPath, path.join(folder, 'clip 0m00s.png'));
    const size = await app.eval((ctx, file) => ctx.electron.nativeImage.createFromPath(file).getSize(), filePath);
    assert.deepEqual(size, { width: 64, height: 36 });
  });

  test('in a frame: Loop, the frame, and another site\'s video, which a frame cannot give', async () => {
    const at = (y: number) => app.inTab(page, (y) => {
      const frame = document.getElementById('frame')!;
      frame.scrollIntoView({ block: 'center' });
      const r = frame.getBoundingClientRect();
      return { x: Math.round(r.left + 80), y: Math.round(r.top + y) };
    }, y);
    const inFrame = (code: string) => app.eval((ctx, page, code) => ctx.wc(page)!.mainFrame.frames[0].executeJavaScript(code), page, code);
    await app.poll(() => inFrame(`[...document.querySelectorAll('video')].every((v) => v.readyState >= 2)`), { what: 'the frame\'s videos' });

    let items = await menuAt(await at(45));
    assert.equal(labels(items)[0], 'Loop', 'a video\'s menu');
    await choose('Loop');
    await app.poll(() => inFrame(`document.getElementById('video').loop`), { what: 'loop on in the frame' });
    items = await menuAt(await at(45));
    assert.equal(item(items, 'Loop').checked, true);
    await choose('Copy Video Frame');
    await app.poll(async () => (await copied()).length === 1, { what: 'the frame copied' });
    const [frame] = await copied();
    assert.deepEqual([frame.image!.width, frame.image!.height], [64, 36]);

    await menuAt(await at(145));
    await choose('Copy Video Frame');
    await app.poll(async () => (await toasts()).length === 1, { what: 'the notice' });
    assert.equal((await toasts())[0].text, 'This frame cannot be read');
    assert.equal((await copied()).length, 1, 'nothing more copied');
  });

  test('Picture-in-Picture: offered', async () => {
    const items = await menuAt('#video');
    assert.equal(item(items, 'Picture-in-Picture').enabled, true);
    assert.equal(item(items, 'Picture-in-Picture').checked, false);
  });

  test('Picture-in-Picture: it starts and ends', { skip: needsScreen }, async () => {
    await menuAt('#video');
    await choose('Picture-in-Picture');
    await app.poll(() => app.inTab(page, () => document.pictureInPictureElement?.id === 'video'), { what: 'in Picture-in-Picture' });
    const items = await menuAt('#video');
    assert.equal(item(items, 'Picture-in-Picture').checked, true);
    await choose('Picture-in-Picture');
    await app.poll(() => app.inTab(page, () => !document.pictureInPictureElement), { what: 'out of Picture-in-Picture' });
  });
});

describe('an audio', () => {
  test('its items', async () => {
    const items = await menuAt('#audio');
    assert.deepEqual(labels(items), ['Loop', 'Show All Controls', '-', 'Open Audio in New Tab', 'Save Audio As…', 'Copy Audio Address']);
    assert.equal(item(items, 'Show All Controls').checked, true);
    await choose('Copy Audio Address');
    await app.poll(async () => (await copied()).length === 1, { what: 'the address copied' });
    assert.deepEqual(await copied(), [{ text: server.url('/tone.wav') }]);
  });
});
