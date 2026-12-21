/**
 * Agents over MCP: what an agent can reach, and what the user is asked first (docs/AGENT_MCP.md,
 * "What the agent may do" and "Security model"). The agent here is a client of bin/sygn-mcp.cjs,
 * as Claude Code runs it; the prompts are stubbed (app.stubDialogs), Allow being button 0.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../bin/sygn-mcp.cjs');
const ALLOW = { response: 0 };
const DENY = { response: 1 };

/** An MCP client over the stdio script, newline-delimited JSON-RPC. */
class Agent {
  private child: ChildProcess;
  private buffer = '';
  private nextId = 1;
  private waiting = new Map<number, (message: any) => void>();
  exited: Promise<number | null>;

  constructor(profile: string) {
    this.child = spawn(process.execPath, [SCRIPT, `--user-data-dir=${profile}`], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdout!.setEncoding('utf8');
    this.child.stdout!.on('data', (chunk: string) => {
      this.buffer += chunk;
      let i;
      while ((i = this.buffer.indexOf('\n')) >= 0) {
        const message = JSON.parse(this.buffer.slice(0, i));
        this.buffer = this.buffer.slice(i + 1);
        this.waiting.get(message.id)?.(message);
        this.waiting.delete(message.id);
      }
    });
    this.exited = new Promise((resolve) => this.child.once('exit', resolve));
  }

  rpc(method: string, params: unknown, timeout = 15000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`${method}: no answer in ${timeout} ms`)); }, timeout);
      this.waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
      this.child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  /** A tool's text, and whether the server called it an error. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; error: boolean }> {
    const m = await this.rpc('tools/call', { name, arguments: args });
    if (m.error) throw new Error(`${name}: ${JSON.stringify(m.error)}`);
    return { text: m.result.content.map((c: any) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n'), error: !!m.result.isError };
  }

  /** The text of a call that must succeed. */
  async ok(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const r = await this.call(name, args);
    assert.equal(r.error, false, `${name} failed: ${r.text}`);
    return r.text;
  }

  /** The text of a call that must fail. */
  async refused(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const r = await this.call(name, args);
    assert.equal(r.error, true, `${name} should have failed: ${r.text}`);
    return r.text;
  }

  close() {
    this.child.stdin!.end();
    this.child.kill();
  }
}

let app: App;
let server: TestServer;
let agent: Agent;
let greeting: string;
let home: string;
let uploadFile: string;

before(async () => {
  server = await new TestServer().start();
  server.route('/opener', html('opener', `
    <a href="/slow-child" target="_blank">Same-site child</a>
    <a href="${server.otherOrigin('/p/cross-child')}" target="_blank">Cross-site child</a>`));
  // Answers late: the click on its link returns before the tab has a page, so before it has a site.
  server.route('/slow-child', (_req, res) => setTimeout(() => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(html('same-child'));
  }, 1500));
  server.route('/form', html('form', '<input type="file" id="f" aria-label="Attachment">'));
  app = await launch();
  home = (await app.state()).openOrder[0];
  uploadFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-e2e-upload-')), 'note.txt');
  fs.writeFileSync(uploadFile, 'hello');
  // The server listens once the app is ready: the script exits at once until it does.
  for (let tries = 0; ; tries++) {
    agent = new Agent(app.profile);
    const init = await Promise.race([
      agent.rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'test-agent' }, capabilities: {} }).catch(() => null),
      agent.exited.then(() => null),
    ]);
    if (init) { greeting = init.result.instructions; break; }
    agent.close();
    if (tries > 50) throw new Error('the MCP server never answered');
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(async () => {
  agent?.close();
  await app?.quit();
  await server?.stop();
  if (uploadFile) fs.rmSync(path.dirname(uploadFile), { recursive: true, force: true });
});

beforeEach(async () => {
  await app.command('agent.stopAll');
  await app.stubDialogs([]);
  await app.eval((ctx, home) => {
    const m = ctx.mgr();
    for (const id of [...m.openOrder]) if (id !== home) m.closeTab(id, true, false);
    m.switchToTab(home);
  }, home);
});

/** The webContents id agents know a tab by. */
const wcIdOf = (tabId: string) => app.eval((ctx, id) => ctx.wc(id)!.id, tabId);
/** The tab id (TabManager's) of a webContents id. */
const tabIdOf = (wcId: number) => app.eval((ctx, wcId) => [...ctx.mgr().tabs.values()].find((t: any) => t.view?.webContents?.id === wcId)?.id as string | undefined, wcId);

/** Opens a shared tab the way an agent does, the user allowing it. */
async function openShared(url: string): Promise<number> {
  await app.stubDialogs([ALLOW]);
  const text = await agent.ok('open_tab', { url, focus: true });
  const id = Number(/^Tab (\d+)/m.exec(text)?.[1]);
  assert.ok(id > 0, text);
  await app.waitForLoad((await tabIdOf(id))!);
  return id;
}

/** The ref of the snapshot line that matches. */
async function refOf(tabId: number, line: RegExp): Promise<string> {
  const snapshot = await agent.ok('snapshot', { tabId });
  const match = snapshot.split('\n').find((l) => line.test(l));
  const ref = match && /\[ref=((?:f\d+)?e\d+)\]/.exec(match)?.[1];
  assert.ok(ref, `${line} in:\n${snapshot}`);
  return ref;
}

describe('nothing is shared at first', () => {
  test('the greeting and list_tabs say so', async () => {
    assert.match(greeting, /No tab is shared with you yet/);
    assert.match(await agent.ok('list_tabs'), /No tab is shared with you yet/);
  });

  test('a tab the user has open is out of reach: no read, no input, no close', async () => {
    const tab = await app.openTab(server.url('/p/private'));
    const tabId = await wcIdOf(tab);
    for (const [tool, args] of [
      ['snapshot', {}], ['evaluate', { expression: 'document.cookie' }], ['screenshot', {}], ['find', { text: 'private' }],
      ['press_key', { key: 'Enter' }], ['navigate', { action: 'reload' }], ['close_tab', {}],
    ] as const) {
      assert.match(await agent.refused(tool, { tabId, ...args }), /No shared tab/, tool);
    }
    assert.ok((await app.state()).tabs.some((t) => t.id === tab), 'still open');
    assert.deepEqual(await app.dialogs(), [], 'no prompt either');
  });
});

describe('open_tab', () => {
  test('asks the user; Deny opens nothing, Allow opens a tab the agent can use', async () => {
    const count = (await app.state()).tabs.length;
    await app.stubDialogs([DENY]);
    assert.match(await agent.refused('open_tab', { url: server.url('/p/asked') }), /denied/);
    assert.equal((await app.state()).tabs.length, count);
    const [prompt] = await app.dialogs();
    assert.match(prompt.message, new RegExp(`^test-agent wants to open 127\\.0\\.0\\.1:${server.port}`));
    assert.deepEqual(prompt.buttons, ['Allow', 'Deny']);

    const tabId = await openShared(server.url('/p/asked'));
    assert.equal(await agent.ok('evaluate', { tabId, expression: 'document.title' }), 'asked');
    assert.match(await agent.ok('list_tabs'), new RegExp(`tabId ${tabId}.*\\n  allowed sites: 127\\.0\\.0\\.1:${server.port}`));
  });

  test('only http, https and file: no prompt for javascript:, browser:// or data:', async () => {
    for (const url of ['javascript:alert(1)', 'browser://settings', 'data:text/html,hi', 'chrome://gpu']) {
      assert.match(await agent.refused('open_tab', { url }), /Only http, https and file URLs|Not a URL/, url);
    }
    assert.deepEqual(await app.dialogs(), []);
  });
});

describe('sites', () => {
  test('a shared tab the user takes to another site is paused until the user allows that site', async () => {
    const tabId = await openShared(server.url('/p/start'));
    const tab = (await tabIdOf(tabId))!;
    // The user goes elsewhere in the tab.
    await app.eval((ctx, tab, url) => ctx.wc(tab)!.loadURL(url), tab, server.otherOrigin('/p/elsewhere'));
    await app.waitForLoad(tab);
    for (const [tool, args] of [['snapshot', {}], ['evaluate', { expression: 'document.cookie' }], ['screenshot', {}]] as const) {
      assert.match(await agent.refused(tool, { tabId, ...args }), /is paused/, tool);
    }
    assert.match(await agent.ok('list_tabs'), new RegExp(`PAUSED: now on localhost:${server.port}`));

    await app.stubDialogs([DENY]);
    assert.match(await agent.refused('request_access', { tabId }), /denied/);
    assert.match(await agent.refused('evaluate', { tabId, expression: '1' }), /is paused/);

    await app.stubDialogs([ALLOW]);
    await agent.ok('request_access', { tabId });
    assert.equal(await agent.ok('evaluate', { tabId, expression: 'location.host' }), `localhost:${server.port}`);
  });

  test('navigate: an allowed site at once, a new one after the user allows it, javascript: and browser:// never', async () => {
    const tabId = await openShared(server.url('/p/start'));
    const tab = (await tabIdOf(tabId))!;
    await app.stubDialogs([DENY]);
    await agent.ok('navigate', { tabId, url: server.url('/p/same-site') });
    assert.equal(await app.waitForLoad(tab), server.url('/p/same-site'));
    assert.deepEqual(await app.dialogs(), [], 'no prompt for an allowed site');

    assert.match(await agent.refused('navigate', { tabId, url: server.otherOrigin('/p/new-site') }), /denied/);
    assert.equal(await app.eval((ctx, tab) => ctx.wc(tab)!.getURL(), tab), server.url('/p/same-site'), 'stayed');
    for (const url of ['javascript:document.cookie', 'browser://settings']) {
      assert.match(await agent.refused('navigate', { tabId, url }), /Only http, https and file URLs|Not a URL/, url);
    }
    assert.equal((await app.dialogs()).length, 1, 'one prompt, for the new site');
  });

  test('a tab the shared page opens is shared with its sites; on another site it starts paused', async () => {
    const tabId = await openShared(server.url('/opener'));
    const same = await agent.ok('click', { tabId, ref: await refOf(tabId, /link "Same-site child"/) });
    const sameId = Number(/opened tab (\d+)/.exec(same)?.[1]);
    assert.match(same, /\(shared with you\)/);
    assert.equal(await agent.ok('evaluate', { tabId: sameId, expression: 'location.pathname' }), '/slow-child');

    const cross = await agent.ok('click', { tabId, ref: await refOf(tabId, /link "Cross-site child"/) });
    const crossId = Number(/opened tab (\d+)/.exec(cross)?.[1]);
    assert.match(cross, /It is paused: localhost:\d+ is not allowed/);
    assert.match(await agent.refused('snapshot', { tabId: crossId }), /is paused/);
  });
});

describe('the user\'s controls', () => {
  test('Share Tab with Agent shares the tab in front with its site, and again stops sharing it', async () => {
    const tab = await app.openTab(server.url('/p/mine'));
    const tabId = await wcIdOf(tab);
    await app.command('agent.shareTab');
    assert.match(await agent.ok('list_tabs'), new RegExp(`tabId ${tabId} \\(in front\\)`));
    assert.equal(await agent.ok('evaluate', { tabId, expression: 'document.title' }), 'mine');
    await app.command('agent.shareTab');
    assert.match(await agent.refused('evaluate', { tabId, expression: '1' }), /No shared tab/);
  });

  test('closing a window ends the grants of its tabs', async () => {
    await app.command('window.new');
    await app.waitFor((ctx) => ctx.windows().length === 2 && ctx.activeId(1) !== null, { what: 'the new window' });
    const tab = await app.eval((ctx, url) => ctx.mgr(1).openTab(url), server.url('/p/in-window'));
    const tabId = await app.eval((ctx, tab) => ctx.wc(tab, 1)!.id, tab);
    await app.waitFor((ctx, tab) => !ctx.wc(tab, 1)!.isLoading(), { what: 'the page' }, tab);
    await app.command('agent.shareTab', 1);
    assert.match(await agent.ok('list_tabs'), new RegExp(`tabId ${tabId}`));

    await app.eval((ctx) => ctx.win(1).close());
    await app.waitFor((ctx) => ctx.windows().length === 1, { what: 'the window to close' });
    assert.match(await agent.ok('list_tabs'), /No tab is shared with you yet/);
    app.assertNoUncaught();
  });

  test('browser:// pages are never shared', async () => {
    await app.command('view.settings');
    await app.waitFor((ctx) => ctx.activeWc()?.getURL().includes('settings'), { what: 'browser://settings in front' });
    await app.command('agent.shareTab');
    assert.match(await agent.ok('list_tabs'), /No tab is shared with you yet/);
  });

  test('Stop Sharing All Tabs with Agents unshares every tab', async () => {
    const a = await openShared(server.url('/p/a'));
    const b = await openShared(server.otherOrigin('/p/b'));
    assert.equal((await agent.ok('list_tabs')).match(/tabId \d+/g)?.length, 2);
    await app.command('agent.stopAll');
    assert.match(await agent.ok('list_tabs'), /No tab is shared with you yet/);
    for (const tabId of [a, b]) assert.match(await agent.refused('evaluate', { tabId, expression: '1' }), /No shared tab/);
  });
});

describe('files', () => {
  test('upload_file asks every time, listing the files; Deny gives the page nothing', async () => {
    const tabId = await openShared(server.url('/form'));
    const ref = await refOf(tabId, /Attachment/);
    await app.stubDialogs([DENY, ALLOW, DENY]);
    assert.match(await agent.refused('upload_file', { tabId, ref, paths: [uploadFile] }), /denied the upload/);
    assert.equal(await agent.ok('evaluate', { tabId, expression: 'f.files.length' }), '0');

    await agent.ok('upload_file', { tabId, ref, paths: [uploadFile] });
    assert.equal(await agent.ok('evaluate', { tabId, expression: 'f.files[0].name' }), 'note.txt');

    // Allowed once is not allowed again.
    await agent.refused('upload_file', { tabId, ref, paths: [uploadFile] });
    const prompts = await app.dialogs();
    assert.equal(prompts.length, 3);
    assert.match(prompts[0].message, new RegExp(`wants to upload a file to 127\\.0\\.0\\.1:${server.port}`));
    assert.ok(prompts[0].detail?.includes(`${uploadFile} (5 bytes)`), prompts[0].detail);
  });
});

// Last: it quits the app.
describe('quitting', () => {
  test('with a shared tab in front, the quit throws nothing', async () => {
    // The grant ends with the tab's page ('destroyed'), which redraws the title bar while the
    // window's views are going: it once read the page colour of a view whose page was gone, and
    // Electron's "Uncaught Exception" box held the quit until clicked.
    const tabId = await openShared(server.url('/p/last'));
    assert.match(await agent.ok('list_tabs'), new RegExp(`tabId ${tabId} \\(in front\\)`));
    agent.close();
    app = await app.restart(); // quit() fails on an exception in main
  });
});
