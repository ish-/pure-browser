import { app, BrowserWindow, dialog, type WebContents } from 'electron';
import type { TabManager } from './TabManager';

/*
 * Which tabs an AI agent connected over MCP (mcpServer.ts) may read and control.
 *
 * Nothing is shared until the user says so, in one of two ways:
 * - the Share Tab with Agent hotkey (command `agent.shareTab`) in the tab in front;
 * - Allow in the prompt an agent's request shows: open a page (open_tab), go to
 *   another site in a shared tab (navigate), or take back a paused tab (request_access).
 *
 * Access is per tab and per site. A shared tab that moves to a site not allowed in
 * it (a link, a redirect, the user typing an address) is paused: the agent sees its
 * URL and nothing else until the user allows that site too. A tab that a shared tab's
 * page opens (a popup, a link to a new tab) is shared with the same sites. Grants are
 * kept in memory only, so they end with the tab or with the app.
 *
 * Every connected agent sees the same shared tabs: an MCP client's name is
 * self-reported, so there is nothing to tell agents apart by.
 */

export type AgentTabState = 'on' | 'paused';

/** A web tab with a live view, as TabManager.agentTabs lists it. */
export interface AgentTab {
  webContents: WebContents;
  title: string;
  url: string;
  /** The tab in front in its window. */
  active: boolean;
}

/** A shared tab, as list_tabs and the MCP greeting describe it. */
export interface SharedTab extends AgentTab {
  state: AgentTabState;
  sites: string[];
}

/** A refusal or failure the agent should read as text (a tool result with isError). */
export class AgentError extends Error {}

interface Grant {
  /** Sites (siteOf) the user allowed in this tab. */
  sites: Set<string>;
}

const grants = new Map<WebContents, Grant>();
/** Tabs whose 'destroyed' listener is installed, so toggling does not stack listeners. */
const watched = new WeakSet<WebContents>();
const revokeListeners = new Set<(wc: WebContents) => void>();
/** Every space (spaces.ts), whether a window shows it or not. */
let managers: () => readonly TabManager[] = () => [];

export function setupAgentAccess(spaces: () => readonly TabManager[]) {
  managers = spaces;
}

/** Called when a tab stops being shared, so the agent's debugger can let go of it. */
export function onAgentAccessRevoked(listener: (wc: WebContents) => void) {
  revokeListeners.add(listener);
}

/* ────── Sites ────── */

/**
 * The unit of access. For the web, the host without a leading `www.` (port kept,
 * scheme dropped: http and https of one host share their cookies anyway). For a
 * local file, the file itself: allowing one file must not open the whole disk.
 * null for anything an agent never gets (about:, data:, chrome-extension:, …).
 */
export function siteOf(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol === 'http:' || u.protocol === 'https:') return u.host.replace(/^www\./, '') || null;
  if (u.protocol === 'file:') return `file://${u.pathname}`;
  return null;
}

/** What an agent may ask to open: http(s) and file URLs. A bare host gets https://, as in TabManager.openTab. */
export function normalizeAgentUrl(input: string): string {
  const raw = input.trim();
  const withScheme = raw.includes('://') ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new AgentError(`Not a URL: ${raw}`);
  }
  if (!['http:', 'https:', 'file:'].includes(url.protocol)) {
    throw new AgentError(`Only http, https and file URLs can be opened, not ${url.protocol}`);
  }
  return url.href;
}

/* ────── State ────── */

/** undefined: not shared. Cheap: TabManager calls it on every title bar and switcher update. */
export function agentTabState(wc: WebContents): AgentTabState | undefined {
  const grant = grants.get(wc);
  if (!grant || wc.isDestroyed()) return undefined;
  const site = siteOf(wc.getURL());
  return site && grant.sites.has(site) ? 'on' : 'paused';
}

function allTabs(): AgentTab[] {
  return managers().flatMap((m) => m.agentTabs());
}

export function sharedTabs(): SharedTab[] {
  return allTabs().flatMap((tab) => {
    const state = agentTabState(tab.webContents);
    const grant = grants.get(tab.webContents);
    return state && grant ? [{ ...tab, state, sites: [...grant.sites] }] : [];
  });
}

/**
 * A shared tab by the id agents know it by (its webContents id).
 * @param needAccess Also require the tab to be on an allowed site (not paused).
 */
export function sharedTab(tabId: number, needAccess: boolean): SharedTab {
  const tab = sharedTabs().find((t) => t.webContents.id === tabId);
  if (!tab) throw new AgentError(`No shared tab ${tabId}. Call list_tabs for the tabs you can use.`);
  if (needAccess && tab.state !== 'on') {
    throw new AgentError(
      `Tab ${tabId} is paused: it is on ${siteLabel(siteOf(tab.url))}, which the user has not allowed in it. ` +
        'Call request_access to ask the user.'
    );
  }
  return tab;
}

/** How a site reads in prompts and to agents. */
export function siteLabel(site: string | null): string {
  if (!site) return 'a page agents cannot use';
  return site.startsWith('file://') ? site.slice('file://'.length) : site;
}

function allow(wc: WebContents, site: string) {
  const grant = grants.get(wc);
  if (grant) grant.sites.add(site);
  else grants.set(wc, { sites: new Set([site]) });
  if (!watched.has(wc)) {
    watched.add(wc);
    wc.once('destroyed', () => {
      if (grants.delete(wc)) refreshIndicators();
    });
  }
  refreshIndicators();
}

function revoke(wc: WebContents) {
  if (!grants.delete(wc)) return;
  for (const listener of revokeListeners) listener(wc);
  refreshIndicators();
}

/** The title bar and the tab switcher show which tabs are shared. */
function refreshIndicators() {
  for (const manager of managers()) manager.refreshAgentState();
}

/* ────── The hotkey ────── */

/** What Share Tab with Agent did: the command (commands.ts) tells it in a notice. */
export type AgentShareResult =
  | { result: 'shared'; site: string }
  | { result: 'stopped' }
  /** A browser:// page, which is never shared, or a page without a site (about:blank, data:). */
  | { result: 'unavailable' };

/**
 * Share Tab with Agent, on the tab in front, or on the page `wc` (a tab's menu in the switcher):
 * stop sharing a tab the agent can use; share a tab that is not shared, or allow the site a paused
 * tab moved to.
 */
export function toggleAgentAccess(manager: TabManager, wc?: WebContents): AgentShareResult {
  const tab = manager.agentTabs().find((t) => (wc ? t.webContents === wc : t.active));
  const site = tab ? siteOf(tab.webContents.getURL()) : null;
  if (!tab) return { result: 'unavailable' };
  if (agentTabState(tab.webContents) === 'on') {
    revoke(tab.webContents);
    return { result: 'stopped' };
  }
  if (!site) return { result: 'unavailable' };
  allow(tab.webContents, site);
  return { result: 'shared', site };
}

/** Stop Sharing All Tabs with Agents (command `agent.stopAll`). Returns how many tabs were shared. */
export function stopAllAgentAccess(): number {
  const shared = [...grants.keys()];
  for (const wc of shared) revoke(wc);
  return shared.length;
}

/**
 * A shared tab's page opened another tab (TabManager's window open handler): share it with
 * the same sites, so the agent can follow a sign-in popup or a link to a new tab. On a site
 * not among them it starts paused, and the agent asks with request_access.
 */
export function shareOpenedTab(opener: WebContents, opened: WebContents) {
  const grant = grants.get(opener);
  if (!grant || agentTabState(opener) !== 'on' || opened.isDestroyed()) return;
  for (const site of grant.sites) allow(opened, site);
}

/* ────── Requests from agents ────── */

/** One prompt at a time, as for site permissions. */
let promptQueue: Promise<boolean> = Promise.resolve(true);

function ask(win: BrowserWindow | undefined, message: string, detail: string): Promise<boolean> {
  const result = promptQueue.then(async () => {
    // The user is likely in the agent's terminal: ask for attention without taking focus.
    if (!BrowserWindow.getFocusedWindow()) app.dock?.bounce('informational');
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      message,
      detail,
      // Deny is the default: the prompt can appear while the user types in the page.
      buttons: ['Allow', 'Deny'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const { response } = win && !win.isDestroyed()
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options);
    return response === 0;
  });
  promptQueue = result.catch((err) => {
    console.error('[Agent] Prompt failed:', err);
    return false;
  });
  return promptQueue;
}

const CONSEQUENCE = 'with your cookies and logins';

/** The window that shows the tab's space; none for a space no window shows (the prompt goes without a parent). */
function windowOf(wc: WebContents): BrowserWindow | undefined {
  return managers().find((m) => m.hasTabWebContents(wc.id))?.window() ?? undefined;
}

/** The window an agent's new tab goes to, and the space it shows: the focused browser window, else any. */
function targetManager(): [BrowserWindow, TabManager] | undefined {
  const focused = BrowserWindow.getFocusedWindow();
  const shown = managers().filter((m) => m.window());
  const manager = shown.find((m) => m.window() === focused) ?? shown[0];
  const win = manager?.window();
  return win && manager ? [win, manager] : undefined;
}

/** open_tab: ask, then open the page in a new shared tab. */
export async function requestOpenTab(agent: string, input: string, focus: boolean): Promise<WebContents> {
  const url = normalizeAgentUrl(input);
  const site = siteOf(url)!;
  const target = targetManager();
  if (!target) throw new AgentError('No browser window is open.');
  const allowed = await ask(
    target[0],
    `${agent} wants to open ${siteLabel(site)} and control it`,
    `${url}\n\nIt will see and act on ${siteLabel(site)} in a new tab, ${CONSEQUENCE}.`
  );
  if (!allowed) throw new AgentError('The user denied opening this page. Do not ask again for the same page unless they tell you to.');
  // The window may have closed while the prompt was up.
  const [, manager] = targetManager() ?? [];
  const wc = manager?.openTabForExtension(url, focus);
  if (!wc) throw new AgentError('The tab could not be opened.');
  allow(wc, site);
  return wc;
}

/** navigate to a URL: on an allowed site at once, elsewhere only after the user allows that site in this tab. */
export async function requestNavigate(agent: string, wc: WebContents, input: string): Promise<string> {
  const url = normalizeAgentUrl(input);
  const site = siteOf(url)!;
  const grant = grants.get(wc);
  if (!grant) throw new AgentError('The tab is not shared any more.');
  if (!grant.sites.has(site)) {
    const allowed = await ask(
      windowOf(wc),
      `${agent} wants to open ${siteLabel(site)} in a shared tab`,
      `${url}\n\nIt will see and act on ${siteLabel(site)} in the tab “${wc.getTitle()}”, ${CONSEQUENCE}.`
    );
    if (!allowed) throw new AgentError(`The user denied ${siteLabel(site)} in this tab.`);
    if (!grants.has(wc) || wc.isDestroyed()) throw new AgentError('The tab was closed or unshared meanwhile.');
    allow(wc, site);
  }
  return url;
}

/** request_access: a paused tab, back on the user's say-so for the site it is on now. */
export async function requestSiteAccess(agent: string, wc: WebContents): Promise<void> {
  if (agentTabState(wc) === 'on') return;
  const url = wc.getURL();
  const site = siteOf(url);
  if (!site) throw new AgentError(`Agents cannot use this page (${url}).`);
  const allowed = await ask(
    windowOf(wc),
    `${agent} wants to control ${siteLabel(site)}`,
    `The shared tab “${wc.getTitle()}” is now on\n${url}\n\nIt will see and act on ${siteLabel(site)} in this tab, ${CONSEQUENCE}.`
  );
  if (!allowed) throw new AgentError(`The user denied ${siteLabel(site)} in this tab.`);
  // The tab may have moved on while the prompt was up: allow what was asked about.
  if (grants.has(wc) && !wc.isDestroyed()) allow(wc, site);
}

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ['KB', 'MB', 'GB'];
  let n = bytes / 1024;
  let unit = 0;
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit++;
  }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[unit]}`;
}

/**
 * upload_file: ask before a page gets files from the disk. The user allowed the site, not
 * the files, and a page could talk an agent into sending any file it can read.
 */
export async function requestUpload(agent: string, wc: WebContents, files: { path: string; size: number }[]): Promise<void> {
  const site = siteOf(wc.getURL());
  const list = files.map((f) => `${f.path} (${fileSize(f.size)})`).join('\n');
  const allowed = await ask(
    windowOf(wc),
    `${agent} wants to upload ${files.length === 1 ? 'a file' : `${files.length} files`} to ${siteLabel(site)}`,
    `${list}\n\nThe page “${wc.getTitle()}” will get ${files.length === 1 ? 'this file' : 'these files'}.`
  );
  if (!allowed) throw new AgentError('The user denied the upload. Do not ask again for the same files unless they tell you to.');
  // The answer is for the site the prompt named.
  if (agentTabState(wc) !== 'on' || siteOf(wc.getURL()) !== site) {
    throw new AgentError('The tab moved to another site or was unshared meanwhile, so nothing was uploaded.');
  }
}

/** close_tab, for a shared tab. */
export function closeSharedTab(wc: WebContents) {
  for (const manager of managers()) {
    if (manager.hasTabWebContents(wc.id)) {
      manager.closeTabByWebContentsId(wc.id);
      return;
    }
  }
}
