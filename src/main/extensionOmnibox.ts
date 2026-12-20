import { BrowserWindow, ipcMain, session } from 'electron';
import type { ExtensionKeyword } from '../shared/searchEngines';
import { BROWSER_SCHEME } from './TabManager';
import type { ExtensionsHost } from './extensions';

/**
 * chrome.omnibox, which neither Electron 45 nor electron-chrome-extensions has. An extension whose
 * manifest names `omnibox.keyword` (Raindrop.io: `rd`) gets that shortcut in the omnibar
 * (Omnibar.tsx), as in Chrome: the shortcut, then Tab (or Space), and the text after it goes to the
 * extension (`onInputChanged`), whose `suggest` callback fills the list; Enter hands it the text, or
 * the chosen row's `content` (`onInputEntered`), and the extension opens what it likes with
 * chrome.tabs. browser://settings → Search Engines lists these shortcuts (`search:engines`).
 *
 * preload-extension-compat.ts gives such an extension `chrome.omnibox`. Its events are events of
 * the library's router (the first listener subscribes with `crx-add-listener`, main sends
 * `crx-omnibox.onInputChanged`…), its calls go to the router's handlers registered here (`crx-msg`).
 * Like extensionInstallEvents.ts, this uses the library's internals (`ctx.router`), not public API.
 *
 * The user may change the shortcut, or take it away (browser://settings → Search Engines,
 * `searchExtensionKeywords`): then the omnibar sends every search typed (a run of MIXED_MIN_RUN
 * characters, no address) to the extension as well, and its rows come among the others. The
 * extension cannot tell: it gets the same events as after its shortcut.
 *
 * Not done: `deletable` suggestions (`onDeleteSuggestion`), the `<dim>`/`<match>`/`<url>` styles
 * beyond what Omnibar.tsx draws of them, and the shortcut in Cmd+P's Search row.
 */

export interface SuggestResult {
  content: string;
  /** Chrome's markup: text with `<url>`, `<match>`, `<dim>`, entities escaped (omniboxDescription.ts). */
  description: string;
}

/** What the omnibar gets back for what was typed (`omnibox:input`). */
export interface OmniboxAnswer {
  /** Null when the extension did not answer in time, or something newer was typed. */
  suggestions: SuggestResult[] | null;
  /** setDefaultSuggestion's description, `%s` for the typed text; null when not set. */
  defaultDescription: string | null;
}

type Disposition = 'currentTab' | 'newForegroundTab' | 'newBackgroundTab';

/** The parts of electron-chrome-extensions' internals used here (`#ctx.router`), not public API. */
interface Router {
  listeners?: Map<string, Array<{ extensionId: string }>>;
  sendEvent(extensionId: string, eventName: string, ...args: unknown[]): void;
  handle(name: string, callback: (event: { extension?: Electron.Extension }, ...args: unknown[]) => unknown): void;
}

/** How long the extension has to call suggest (Raindrop.io asks its server first). */
const SUGGEST_TIMEOUT_MS = 8_000;
/** How long a stopped worker has to start and add its listeners. */
const LISTEN_TIMEOUT_MS = 3_000;
/** Chrome shows no more of an extension's rows. */
const MAX_SUGGESTIONS = 10;

let router: Router | null = null;
/** Extension id → setDefaultSuggestion's description. Its worker sets it again whenever it starts. */
const defaults = new Map<string, string>();
let nextRequestId = 1;
/** Requests waiting for suggest: request id → the extension and the omnibar's promise. */
const pending = new Map<number, { extensionId: string; resolve: (s: SuggestResult[] | null) => void; timer: NodeJS.Timeout }>();

/**
 * The extensions that are on and name `omnibox.keyword`, with that shortcut; the user's own
 * (`searchExtensionKeywords`) are applied by searchEnginesInfo in searchEngines.ts.
 */
export function extensionKeywords(): ExtensionKeyword[] {
  const keywords: ExtensionKeyword[] = [];
  for (const ext of session.defaultSession.extensions.getAllExtensions()) {
    const keyword = (ext.manifest as { omnibox?: { keyword?: unknown } }).omnibox?.keyword;
    if (typeof keyword !== 'string' || !keyword.trim() || /\s/.test(keyword.trim())) continue;
    keywords.push({ extensionId: ext.id, name: ext.name, keyword: keyword.trim(), defaultKeyword: keyword.trim() });
  }
  return keywords.sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether the extension takes omnibox input: it names a shortcut, whatever the user made of it. */
const hasOmnibox = (id: string) => extensionKeywords().some((k) => k.extensionId === id);

function settle(requestId: number, suggestions: SuggestResult[] | null) {
  const request = pending.get(requestId);
  if (!request) return;
  pending.delete(requestId);
  clearTimeout(request.timer);
  request.resolve(suggestions);
}

/** suggest's argument, as the omnibar may take it: strings only, at most MAX_SUGGESTIONS. */
function suggestResults(value: unknown): SuggestResult[] {
  if (!Array.isArray(value)) return [];
  const results: SuggestResult[] = [];
  for (const item of value) {
    const { content, description } = (item ?? {}) as Record<string, unknown>;
    if (typeof content !== 'string' || !content || typeof description !== 'string') continue;
    results.push({ content, description });
    if (results.length === MAX_SUGGESTIONS) break;
  }
  return results;
}

/** Whether the extension listens for `eventName`; starts its worker and waits a while if not yet. */
async function whenListening(extensionId: string, eventName: string): Promise<boolean> {
  const listening = () => router?.listeners?.get(eventName)?.some((l) => l.extensionId === extensionId) ?? false;
  if (listening()) return true;
  const ext = session.defaultSession.extensions.getExtension(extensionId);
  const manifest = ext?.manifest as { background?: { service_worker?: string } } | undefined;
  if (!ext) return false;
  if (manifest?.background?.service_worker) {
    session.defaultSession.serviceWorkers.startWorkerForScope(`chrome-extension://${extensionId}/`).catch(() => {});
  }
  const deadline = Date.now() + LISTEN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
    if (listening()) return true;
  }
  return false;
}

/** Send an omnibox event to the extension once it listens; false if it does not. */
async function send(extensionId: string, eventName: string, ...args: unknown[]): Promise<boolean> {
  if (!router || !(await whenListening(extensionId, eventName))) return false;
  router.sendEvent(extensionId, eventName, ...args);
  return true;
}

/**
 * Register chrome.omnibox's calls with the library's router. Call right after the library is made,
 * before any extension loads: a worker calls setDefaultSuggestion as it starts.
 */
export function setupExtensionOmnibox(library: unknown, host: ExtensionsHost) {
  router = (library as { ctx?: { router?: Router } } | null)?.ctx?.router ?? null;
  if (!router || typeof router.handle !== 'function' || typeof router.sendEvent !== 'function') {
    console.error("[Extensions] chrome.omnibox not set up: electron-chrome-extensions' internals changed");
    router = null;
    return;
  }

  router.handle('omnibox.setDefaultSuggestion', ({ extension }, suggestion) => {
    const description = (suggestion as { description?: unknown } | null)?.description;
    if (!extension || typeof description !== 'string') throw new Error('omnibox.setDefaultSuggestion: no description');
    defaults.set(extension.id, description);
  });

  router.handle('omnibox.suggest', ({ extension }, requestId, results) => {
    const request = pending.get(Number(requestId));
    if (!extension || request?.extensionId !== extension.id) return;
    settle(Number(requestId), suggestResults(results));
  });

  const windowOf = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(event.sender);

  // The omnibar went into the extension's shortcut. Its worker may have stopped: start it now.
  ipcMain.handle('omnibox:start', async (_event, extensionId: unknown): Promise<string | null> => {
    const id = String(extensionId);
    if (!hasOmnibox(id)) return null;
    await send(id, 'omnibox.onInputStarted');
    return defaults.get(id) ?? null;
  });

  // Typed text: the extension's suggestions, once it calls suggest. An older request of the same
  // extension still waiting is answered with null.
  ipcMain.handle('omnibox:input', (_event, extensionId: unknown, text: unknown): Promise<OmniboxAnswer> => {
    const id = String(extensionId);
    const answer = (suggestions: SuggestResult[] | null): OmniboxAnswer => ({ suggestions, defaultDescription: defaults.get(id) ?? null });
    if (!hasOmnibox(id) || typeof text !== 'string') return Promise.resolve(answer(null));
    for (const [requestId, request] of pending) if (request.extensionId === id) settle(requestId, null);
    const requestId = nextRequestId++;
    return new Promise<SuggestResult[] | null>((resolve) => {
      pending.set(requestId, { extensionId: id, resolve, timer: setTimeout(() => settle(requestId, null), SUGGEST_TIMEOUT_MS) });
      void send(id, 'omnibox.onInputChanged', text, requestId).then((sent) => sent || settle(requestId, null));
    }).then(answer);
  });

  // Enter: the typed text or the chosen row's content. A current-tab omnibar (⌘L) on a browser://
  // page opens a new tab instead, as navigateActiveTab does; ⌘Enter, ⌘-click or middle-click a
  // background tab (Omnibar.tsx), which the extension opens with tabs.create({ active: false }).
  ipcMain.on('omnibox:enter', (event, extensionId: unknown, text: unknown, intent: unknown) => {
    const id = String(extensionId);
    const win = windowOf(event);
    if (!win || !hasOmnibox(id) || typeof text !== 'string') return;
    const manager = host.getManager(win);
    const internal = manager?.activeTabInfo()?.url.startsWith(`${BROWSER_SCHEME}://`) ?? true;
    const disposition: Disposition =
      intent === 'background-tab' ? 'newBackgroundTab' : intent === 'current-tab' && !internal ? 'currentTab' : 'newForegroundTab';
    manager?.hideUi();
    void send(id, 'omnibox.onInputEntered', text, disposition);
  });

  // Left the shortcut without Enter (Backspace, Escape, the omnibar closed).
  ipcMain.on('omnibox:cancel', (_event, extensionId: unknown) => {
    const id = String(extensionId);
    for (const [requestId, request] of pending) if (request.extensionId === id) settle(requestId, null);
    if (hasOmnibox(id) && router?.listeners?.get('omnibox.onInputCancelled')?.some((l) => l.extensionId === id)) {
      router.sendEvent(id, 'omnibox.onInputCancelled');
    }
  });
}
