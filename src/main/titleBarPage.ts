/**
 * The page of the title bar strip (see windowControls.ts), as a data: URL.
 *
 * Left, right of the traffic lights: back, forward, reload (stop while the tab
 * loads; Shift+click ignores the cache). Middle: the active tab's URL, host
 * emphasised, with a braille spinner while it loads. Right: extension action
 * icons with badges, then Search Tabs, History, Extensions and Settings. The
 * URL is kept centred between the two button groups whatever their widths.
 *
 * Main pushes { url, loading, canGoBack, canGoForward, backClosesTab, color } with update(); color
 * (null for the system light/dark grey) sets the background, and text and icons
 * switch to dark or white ink, whichever contrasts more with it. Clicks go
 * out through preload-ui (browserAPI.titleBarAction / titleBarExtensionPopup). Extension icons use the same
 * window.browserAction API as the Extensions overlay. Page-controlled text (URL,
 * extension titles and badges) goes in with textContent only.
 */

/** Height of a standard macOS title bar; the traffic lights are centred in it. */
export const TITLE_BAR_HEIGHT = 28;

/** Spinner frames, one every SPINNER_MS while the active tab loads. */
const SPINNER_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const SPINNER_MS = 80;

/** Inner markup of lucide icons (ISC licence), the icon set of the rest of the UI. */
const ICONS = {
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  forward: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  reload: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  stop: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  tabs: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  extensions: '<path d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
};

const svg = (name: keyof typeof ICONS) =>
  `<svg class="icon icon-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

/** id, tooltip (with the menu shortcut), icon. */
const button = (id: string, title: string, ...icons: (keyof typeof ICONS)[]) =>
  `<button id="${id}" class="btn" tabindex="-1" title="${title}">${icons.map(svg).join('')}</button>`;

// No backticks in the page script below: it lives inside this template literal.
const HTML = `<!DOCTYPE html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; height: 100%; background: transparent; }
  /* System colours. update() sets --bg and a tint class for a custom or page colour. */
  :root {
    --bg: #e8e8e8; --edge: #d1d1d1; --fg: #262626; --muted: #8a8a8a;
    --hover: rgba(0, 0, 0, .08); --sep: rgba(0, 0, 0, .12);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #2a2a2a; --edge: #000; --fg: #e6e6e6; --muted: #8c8c8c;
      --hover: rgba(255, 255, 255, .1); --sep: rgba(255, 255, 255, .12);
    }
  }
  /* Text and icons for contrast with a set background: dark ink on light, white on dark. */
  :root.ink-dark {
    --fg: rgba(0, 0, 0, .87); --muted: rgba(0, 0, 0, .58); --edge: rgba(0, 0, 0, .14);
    --hover: rgba(0, 0, 0, .1); --sep: rgba(0, 0, 0, .16);
  }
  :root.ink-light {
    --fg: #fff; --muted: rgba(255, 255, 255, .72); --edge: rgba(0, 0, 0, .3);
    --hover: rgba(255, 255, 255, .16); --sep: rgba(255, 255, 255, .24);
  }
  #bar {
    position: relative;
    height: ${TITLE_BAR_HEIGHT}px; box-sizing: border-box;
    /* Overwritten by layout(): symmetric, so the URL stays centred. */
    padding: 0 170px;
    display: flex; align-items: center; justify-content: center;
    app-region: drag; user-select: none; cursor: default;
    font: 12px -apple-system, system-ui, sans-serif; color: var(--muted);
    background: var(--bg); box-shadow: inset 0 -1px var(--edge);
    transition: background-color .2s;
  }
  .group { position: absolute; top: 0; height: 100%; display: flex; align-items: center; gap: 2px; }
  /* Right of the traffic lights, which end at about 70px. */
  #nav { left: 80px; }
  #tools { right: 8px; }
  #actions { display: flex; align-items: center; gap: 2px; }
  #actions:not(:empty) { margin-right: 4px; padding-right: 6px; box-shadow: inset -1px 0 var(--sep); }
  .btn {
    app-region: no-drag; position: relative;
    display: flex; align-items: center; justify-content: center;
    width: 26px; height: 20px; padding: 0; border: 0; border-radius: 5px;
    background: transparent; color: inherit; cursor: default;
  }
  .btn:hover:not(:disabled) { background: var(--hover); color: var(--fg); }
  .btn:disabled { opacity: .35; }
  .icon { width: 14px; height: 14px; }
  #reload .icon-stop, #reload.loading .icon-reload { display: none; }
  #reload.loading .icon-stop { display: block; }
  .ext img { width: 16px; height: 16px; }
  .badge {
    position: absolute; right: 0; bottom: 0; min-width: 6px; padding: 0 2px;
    border-radius: 3px; color: #fff; font: 600 8px/10px -apple-system, system-ui, sans-serif;
  }
  #title { position: relative; min-width: 0; }
  #url { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  #url b { font-weight: normal; color: var(--fg); }
  #url span { unicode-bidi: isolate; }
  /* Hangs left of the URL, so starting and stopping does not move it. */
  #spin { position: absolute; right: 100%; margin-right: 6px; }
  /* Shared with agents (agentAccess.ts). Hangs right of the URL, like the spinner on the left. */
  #agent {
    position: absolute; left: 100%; top: 50%; transform: translateY(-50%); margin-left: 8px;
    padding: 0 6px; border-radius: 4px; white-space: nowrap; app-region: no-drag;
    font: 600 10px/16px -apple-system, system-ui, sans-serif; color: #fff; background: #7c3aed;
  }
  #agent.paused { color: var(--fg); background: transparent; box-shadow: inset 0 0 0 1px var(--muted); }
  #agent[hidden] { display: none; }
</style>
<div id="bar">
  <div id="nav" class="group">
    ${button('back', 'Back (⌘[)', 'back')}
    ${button('forward', 'Forward (⌘])', 'forward')}
    ${button('reload', 'Reload (⌘R)', 'reload', 'stop')}
  </div>
  <div id="title"><span id="spin"></span><span id="url"></span><span id="agent" hidden></span></div>
  <div id="tools" class="group">
    <div id="actions"></div>
    ${button('tabs', 'Search tabs (⌘E)', 'tabs')}
    ${button('history', 'History (⌘Y)', 'history')}
    ${button('extensions', 'Extensions (⇧⌘E)', 'extensions')}
    ${button('settings', 'Settings (⌘,)', 'settings')}
  </div>
</div>
<script>
  const FRAMES = '${SPINNER_FRAMES}';
  /** browserAction APIs take a session partition; '_self' is this page's own (default) session. */
  const PARTITION = '_self';
  const $ = (id) => document.getElementById(id);
  const spin = $('spin');
  const urlEl = $('url');
  let info = { url: '', loading: false, canGoBack: false, canGoForward: false };
  let timer = 0;
  let frame = 0;

  const send = (action) => window.browserAPI?.titleBarAction(action);
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  };

  $('back').onclick = () => send('back');
  $('forward').onclick = () => send('forward');
  $('reload').onclick = (e) => send(info.loading ? 'stop' : e.shiftKey ? 'hard-reload' : 'reload');
  for (const id of ['tabs', 'history', 'extensions', 'settings']) $(id).onclick = () => send(id);
  // Keep clicks from focusing the buttons; main gives the focus back to the tab.
  document.addEventListener('mousedown', (e) => { if (e.target.closest('.btn')) e.preventDefault(); });

  /** Centre the URL: pad both sides by the wider of the two button groups. */
  function layout() {
    const bar = $('bar');
    const left = $('nav').getBoundingClientRect().right;
    const right = bar.clientWidth - $('tools').getBoundingClientRect().left;
    const pad = Math.ceil(Math.max(left, right) + 12) + 'px';
    bar.style.paddingLeft = pad;
    bar.style.paddingRight = pad;
  }
  new ResizeObserver(layout).observe($('tools'));
  window.addEventListener('resize', layout);
  layout();

  function showUrl(url) {
    let host = '';
    try { host = new URL(url).host; } catch {}
    const at = host ? url.indexOf(host) : -1;
    if (at < 0) { urlEl.textContent = url; return; }
    let rest = url.slice(at + host.length);
    try { rest = decodeURI(rest); } catch {}
    const hostEl = document.createElement('b');
    hostEl.textContent = host;
    const restEl = document.createElement('span');
    restEl.textContent = rest;
    urlEl.replaceChildren(url.slice(0, at), hostEl, restEl);
  }

  /** WCAG relative luminance of #rrggbb. */
  function luminance(hex) {
    const channel = (i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  }

  /** A set background (or null for the system colours), with whichever ink contrasts more. */
  function applyColor(color) {
    const root = document.documentElement;
    root.classList.remove('ink-dark', 'ink-light');
    if (!color) { root.style.removeProperty('--bg'); return; }
    root.style.setProperty('--bg', color);
    // Black wins when (L + .05) / .05 >= 1.05 / (L + .05), i.e. for L >= ~.179.
    const L = luminance(color);
    root.classList.add((L + 0.05) / 0.05 >= 1.05 / (L + 0.05) ? 'ink-dark' : 'ink-light');
  }

  /** 'on', 'paused' or nothing: whether the tab is shared with agents. */
  function showAgent(state) {
    const el = $('agent');
    el.hidden = !state;
    el.classList.toggle('paused', state === 'paused');
    el.textContent = state === 'paused' ? 'Agent paused' : 'Agent';
    el.title = state === 'paused'
      ? 'Shared with agents, but this site is not allowed: they cannot use the tab here. ⇧⌘A allows it.'
      : 'Shared with agents: they can read and control this tab. ⇧⌘A stops sharing.';
  }

  window.update = (next) => {
    info = next;
    showAgent(info.agent);
    applyColor(/^#[0-9a-f]{6}$/i.test(info.color || '') ? info.color : null);
    showUrl(info.url);
    $('back').disabled = !info.canGoBack;
    $('back').title = info.backClosesTab ? 'Close Tab and Return to Its Opener (⌘[)' : 'Back (⌘[)';
    $('forward').disabled = !info.canGoForward;
    const reload = $('reload');
    reload.disabled = !info.url;
    reload.classList.toggle('loading', info.loading);
    reload.title = info.loading ? 'Stop' : 'Reload (⌘R, Shift: ignore cache)';
    if (info.loading && !timer) {
      spin.textContent = FRAMES[frame = 0];
      timer = setInterval(() => { spin.textContent = FRAMES[++frame % FRAMES.length]; }, ${SPINNER_MS});
    } else if (!info.loading && timer) {
      clearInterval(timer);
      timer = 0;
      spin.textContent = '';
    }
  };

  /* ── Extension actions, as in the Extensions overlay ── */
  let actionState = { actions: [] };

  /** Per-tab values (title, badge, popup) override the extension-wide ones. */
  function tabValue(action, key) {
    const tabId = actionState.activeTabId;
    const perTab = tabId !== undefined ? action.tabs?.[tabId]?.[key] : undefined;
    return perTab ?? action[key];
  }

  function activate(action, eventType, el) {
    window.browserAction?.activate(PARTITION, {
      eventType,
      extensionId: action.id,
      tabId: actionState.activeTabId ?? -1,
      anchorRect: rectOf(el),
    });
  }

  function renderActions(state) {
    actionState = state;
    $('actions').replaceChildren(...state.actions.map((action) => {
      const el = document.createElement('button');
      el.className = 'btn ext';
      el.tabIndex = -1;
      el.title = tabValue(action, 'title') || '';
      const img = document.createElement('img');
      const params = new URLSearchParams({ tabId: String(state.activeTabId ?? -1), partition: PARTITION });
      const modified = tabValue(action, 'iconModified');
      if (modified) params.append('t', String(modified));
      img.src = 'crx://extension-icon/' + action.id + '/32/2?' + params;
      el.append(img);
      const text = tabValue(action, 'text');
      if (text) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = text;
        badge.style.backgroundColor = tabValue(action, 'color') || '#666';
        el.append(badge);
      }
      el.onclick = () => {
        const popup = tabValue(action, 'popup');
        // Our own popup window, anchored below the icon; without a popup the click goes to chrome.action.onClicked.
        if (popup) window.browserAPI?.titleBarExtensionPopup(action.id, popup, rectOf(el));
        else activate(action, 'click', el);
      };
      el.oncontextmenu = (e) => {
        e.preventDefault();
        activate(action, 'contextmenu', el);
      };
      return el;
    }));
  }

  if (window.browserAction) {
    window.browserAction.addEventListener('update', renderActions);
    window.browserAction.addObserver(PARTITION);
    window.browserAction.getState(PARTITION).then(renderActions, () => {});
  }
</script>`;

export const TITLE_BAR_PAGE_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(HTML);
