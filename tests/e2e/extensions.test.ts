/**
 * Chrome extensions (docs/EXTENSIONS.md), with a probe of our own: an MV3 extension with a key (so
 * it loads as an installed one), a content script on 127.0.0.1 and a worker that answers the
 * content script's messages with chrome.tabs, chrome.storage and declarativeNetRequest. The page
 * talks to the content script with postMessage.
 */
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { TestServer } from './lib/server.ts';

const NAME = 'E2E Probe';

const CONTENT = `
document.documentElement.dataset.e2eProbe = 'ran';
window.addEventListener('message', async (e) => {
  if (e.source !== window || !e.data || e.data.to !== 'probe') return;
  let reply;
  try { reply = await chrome.runtime.sendMessage(e.data); } catch (err) { reply = { error: String(err) }; }
  window.postMessage({ from: 'probe', id: e.data.id, reply }, '*');
});`;

const WORKER = `
chrome.runtime.onInstalled.addListener((details) => chrome.storage.local.set({ installed: details }));
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg.cmd) {
      case 'whoami': return { tabId: sender.tab && sender.tab.id };
      case 'installed': return (await chrome.storage.local.get('installed')).installed || null;
      case 'query': return (await chrome.tabs.query({ active: true, currentWindow: true })).map((t) => ({ id: t.id, url: t.url, active: t.active }));
      case 'create': return { id: (await chrome.tabs.create({ url: msg.url, active: true })).id };
      case 'remove': await chrome.tabs.remove(msg.tabId); return true;
      case 'block':
        await chrome.declarativeNetRequest.updateSessionRules({
          removeRuleIds: [1],
          addRules: [{ id: 1, priority: 1, action: { type: 'block' }, condition: { urlFilter: '/blocked.txt', resourceTypes: ['xmlhttprequest'] } }],
        });
        return true;
    }
  })().then(reply, (err) => reply({ error: String(err) }));
  return true;
});`;

/** A key, and the id Chrome derives from it (the first 16 bytes of its SHA-256, 0–f as a–p). */
function newKey(): { key: string; id: string } {
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const hex = crypto.createHash('sha256').update(der).digest().subarray(0, 16).toString('hex');
  return { key: der.toString('base64'), id: [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('') };
}

/** Puts the probe at `version` into the profile's Extensions folder, where installed ones are. */
function writeProbe(profile: string, id: string, key: string, version: string) {
  const root = path.join(profile, 'Extensions', id);
  fs.rmSync(root, { recursive: true, force: true });
  const dir = path.join(root, `${version}_0`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name: NAME,
    version,
    key,
    background: { service_worker: 'sw.js' },
    permissions: ['tabs', 'storage', 'declarativeNetRequest'],
    host_permissions: ['http://127.0.0.1/*'],
    content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['content.js'] }],
  }));
  fs.writeFileSync(path.join(dir, 'content.js'), CONTENT);
  fs.writeFileSync(path.join(dir, 'sw.js'), WORKER);
}

let app: App;
let server: TestServer;
let profile: string;
let probe: { key: string; id: string };
let home: string;

before(async () => {
  server = await new TestServer().start();
  server.route('/blocked.txt', 'not blocked', 'text/plain');
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-e2e-ext-'));
  probe = newKey();
  writeProbe(profile, probe.id, probe.key, '1.0');
  // Not the first run, which records the extensions there are and tells them nothing.
  fs.writeFileSync(path.join(profile, 'extension-installs.json'), '{}');
  app = await launch({ profile });
  home = (await app.state()).openOrder[0];
});

after(async () => {
  await app?.quit();
  await server?.stop();
  if (profile && !process.env.SYGN_E2E_KEEP) fs.rmSync(profile, { recursive: true, force: true });
});

beforeEach(async () => {
  await app.eval((ctx, home) => {
    const m = ctx.mgr();
    m.hideUi();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
  }, home);
});

/** Asks the probe's worker, through its content script in tab `tab`. */
function ask<T = any>(tab: string, msg: Record<string, unknown>): Promise<T> {
  return app.inTab(tab, (msg) => new Promise((resolve) => {
    const id = Math.random();
    const timer = setTimeout(() => resolve({ error: 'no answer from the probe' }), 5000);
    addEventListener('message', function on(e) {
      if (e.data?.from !== 'probe' || e.data.id !== id) return;
      clearTimeout(timer);
      removeEventListener('message', on);
      resolve(e.data.reply);
    });
    postMessage({ ...msg, to: 'probe', id }, '*');
  }), msg) as Promise<T>;
}

/** A tab on 127.0.0.1, where the content script runs, once it has. */
async function probedTab(name = 'probed'): Promise<string> {
  const t = await app.openTab(server.url(`/p/${name}`));
  await app.poll(() => app.inTab(t, () => document.documentElement.dataset.e2eProbe === 'ran'), { what: 'the content script' });
  return t;
}

const wcIdOf = (tab: string) => app.eval((ctx, tab) => ctx.wc(tab)!.id, tab);

test('an extension in the profile loads at start and is listed in the overlay', async () => {
  const loaded = await app.eval((ctx) => ctx.electron.session.defaultSession.extensions.getAllExtensions().map((e) => ({ id: e.id, name: e.name })));
  assert.deepEqual(loaded.filter((e) => e.name === NAME), [{ id: probe.id, name: NAME }]);
  const listed = await app.inOverlay(() => (window as any).browserAPI.extensionsList());
  assert.ok(JSON.stringify(listed).includes(NAME), JSON.stringify(listed));
});

test('its content script runs on the sites it names, not on others', async () => {
  await probedTab();
  const other = await app.openTab(server.otherOrigin('/p/other'));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await app.inTab(other, () => document.documentElement.dataset.e2eProbe ?? null), null);
});

test('the worker gets the content script\'s messages, from the tab (its webContents id)', async () => {
  const t = await probedTab();
  assert.deepEqual(await ask(t, { cmd: 'whoami' }), { tabId: await wcIdOf(t) });
});

test('runtime.onInstalled: install, for an id extension-installs.json has not seen', async () => {
  const t = await probedTab();
  const installed = await app.poll(async () => { const r = await ask(t, { cmd: 'installed' }); return r && r; }, { what: 'onInstalled' });
  assert.deepEqual(installed, { reason: 'install' });
});

test('chrome.tabs.query gives the tab in front', async () => {
  const t = await probedTab();
  assert.deepEqual(await ask(t, { cmd: 'query' }), [{ id: await wcIdOf(t), url: server.url('/p/probed'), active: true }]);
});

test('chrome.tabs.create and remove go through the window\'s tabs, both orderings whole', async () => {
  const t = await probedTab();
  const { id } = await ask<{ id: number }>(t, { cmd: 'create', url: server.url('/p/made') });
  const s = await app.poll(async () => { const s = await app.state(); return s.tabs.length === 3 && s; }, { what: 'the new tab' });
  const made = s.activeTabId!;
  assert.equal(await wcIdOf(made), id);
  assert.deepEqual(s.openOrder, [home, t, made]);
  assert.deepEqual(s.switchHistory, [made, t, home]);

  await ask(t, { cmd: 'remove', tabId: id });
  const after = await app.poll(async () => { const s = await app.state(); return s.tabs.length === 2 && s; }, { what: 'the tab closed' });
  assert.deepEqual(after.openOrder, [home, t]);
  assert.deepEqual(after.switchHistory, [t, home]);
});

test('a declarativeNetRequest rule blocks while no webRequest listener is on (Do Not Track off)', async () => {
  const t = await probedTab();
  assert.equal(await ask(t, { cmd: 'block' }), true);
  const load = () => app.inTab(t, () => fetch('/blocked.txt').then((r) => r.text(), () => 'blocked'));
  // A change of the listeners holds for pages loaded after it (their request factories).
  const reload = async () => { await app.eval((ctx, t) => ctx.wc(t)!.reload(), t); await app.waitForLoad(t); };
  assert.equal(await load(), 'blocked');

  // Do Not Track sends its header through a session.webRequest listener, which turns DNR off for
  // every extension (electron#55700). If this starts to block, Electron fixed it: update
  // docs/EXTENSIONS.md (Known gaps) and the note on the three settings.
  const set = (on: boolean) => app.eval((ctx, on) => { ctx.electron.ipcMain.emit('settings:set', {}, 'doNotTrack', on); }, on);
  await set(true);
  try {
    await reload();
    assert.equal(await load(), 'not blocked', 'with the listener on');
  } finally {
    await set(false);
  }
  await reload();
  assert.equal(await load(), 'blocked', 'with the listener gone again');
});

// Last: it restarts the app.
test('a new version at the next start: onInstalled update, with the version before', async () => {
  writeProbe(profile, probe.id, probe.key, '1.1');
  app = await app.restart();
  home = (await app.state()).openOrder[0];
  const t = await probedTab('after-update');
  const installed = await app.poll(async () => { const r = await ask(t, { cmd: 'installed' }); return r?.reason === 'update' && r; }, { what: 'onInstalled update' });
  assert.deepEqual(installed, { reason: 'update', previousVersion: '1.0' });
});
