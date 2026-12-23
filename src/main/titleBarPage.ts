/**
 * The page of the title bar strip (see windowControls.ts), as a data: URL.
 *
 * Left (on macOS, right of the traffic lights): Tabs (the tab switcher, like ⌘P), New Tab (a plus, like ⌘T) and
 * Pin Tab (a pin tilted like 📌, filled while the active tab is pinned), then back, forward, reload (stop
 * while the tab loads; Shift+click ignores the cache). Middle, right after those buttons: the active
 * tab's icon (a globe without one, a local file's kind, a braille spinner while it loads), its title, at most
 * half of the middle (none for a local file without a <title> of its own), and its URL, quieter than the title,
 * with the host brighter than the rest (a local file's name). A click on them
 * opens the omnibar on the current tab, like ⌘L; right of them, Close Tab (a cross, like ⌘W). Right: extension action icons with badges (the tooltip: the
 * action's title and the first three of the extension's hotkeys, ".." for more), then
 * Search Tabs, History, Downloads, Extensions, Settings and Pin Title Bar (⌘⇧D, for this
 * window only: a window whose top band is solid in the pinned strip,
 * dashed in the auto-hiding one), and outside macOS minimize, maximize (restore while maximized) and close.
 * The buttons, their tooltips (what each is for, with its hotkey) and which of them
 * Settings can hide are in src/shared/titleBarButtons.ts.
 *
 * Main pushes { url, title, favicon, file, loading, canGoBack, canGoForward, backClosesTab, pinned, color, maximized, hidden,
 * extensionKeys, hiddenExtensions, framed, stripHeight, fullScreen, downloads }
 * with update(), and between updates the Downloads button's state with showDownloads() (the running downloads'
 * progress under a bobbing arrow) and downloadStarted() (a file drops in).
 * color (null for the system light/dark grey) sets the background, and text and icons
 * switch to dark or white ink, whichever contrasts more with it. Clicks go
 * out through preload-ui (browserAPI.titleBarAction / titleBarExtensionPopup). Extension icons use the same
 * window.browserAction API as the Extensions overlay. Page-controlled text (URL, title,
 * extension titles and badges) goes in with textContent or title only. Loaded with the fragment #autohide,
 * the page is the auto-hiding strip (titleBarAutoHide.ts), which main slides in and out with reveal().
 */

import { CommandId, commandAccelerator } from '../shared/commands';
import { TITLE_BAR_BUTTONS, TitleBarButtonSpec } from '../shared/titleBarButtons';

/** Height of a standard macOS title bar; the traffic lights are centred in it. */
export const TITLE_BAR_HEIGHT = 28;

/** Height of the strip's buttons, and the room above and below them, centred as the traffic lights are. */
const BUTTON_HEIGHT = 20;
export const STRIP_PADDING = (TITLE_BAR_HEIGHT - BUTTON_HEIGHT) / 2;

/** How long the auto-hiding strip (titleBarAutoHide.ts) takes to slide in or out. */
export const TITLE_BAR_SLIDE_MS = 120;

/** macOS draws the window buttons itself (traffic lights); elsewhere the strip does. */
const IS_MAC = process.platform === 'darwin';

// Accelerators name ⌘ as CmdOrCtrl, or as Cmd where macOS and the others differ (view.downloads).
const MAC_MODIFIERS: [string, string][] = [['Ctrl', '⌃'], ['Alt', '⌥'], ['Shift', '⇧'], ['CmdOrCtrl', '⌘'], ['Cmd', '⌘']];

/** A command's hotkey for a tooltip: ⇧⌘E on macOS, Ctrl+Shift+E elsewhere; '' for none. */
export function shortcut(id: CommandId): string {
  const accelerator = commandAccelerator(id, IS_MAC) ?? '';
  if (!IS_MAC) return accelerator.replace('CmdOrCtrl', 'Ctrl');
  const parts = accelerator.split('+');
  const modifiers = MAC_MODIFIERS.filter(([name]) => parts.includes(name)).map(([, symbol]) => symbol);
  return modifiers.join('') + parts.filter((p) => !MAC_MODIFIERS.some(([name]) => name === p)).join('');
}

/** Spinner frames, one every SPINNER_MS while the active tab loads. */
const SPINNER_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const SPINNER_MS = 80;

/** Inner markup of lucide icons (ISC licence), the icon set of the rest of the UI. */
const ICONS = {
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  forward: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  reload: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  stop: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  minimize: '<path d="M5 12h14"/>',
  maximize: '<rect width="16" height="16" x="4" y="4" rx="2"/>',
  restore: '<rect width="13" height="13" x="8" y="8" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  // gallery-vertical-end: a stack of tabs
  tabs: '<path d="M7 2h10"/><path d="M5 6h14"/><rect width="18" height="12" x="3" y="10" rx="2"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  // The arrow apart, to move while files arrive
  downloads: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><g class="arrow"><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></g>',
  // panel-top-dashed, and panel-top with its band filled: Pin Title Bar while the bar slides in, and while it stays
  'bar-auto': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M14 9h1"/><path d="M19 9h2"/><path d="M3 9h2"/><path d="M9 9h1"/>',
  'bar-pinned': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4z" fill="currentColor"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  // A local file without an icon of its own, by kind (fileKind in src/shared/address.ts)
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  'file-video': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="m10 11 5 3-5 3v-6Z"/>',
  'file-audio': '<path d="M17.5 22h.5a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M2 19a2 2 0 1 1 4 0v1a2 2 0 1 1-4 0v-4a6 6 0 0 1 12 0v4a2 2 0 1 1-4 0v-1a2 2 0 1 1 4 0"/>',
  'file-image': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><circle cx="10" cy="12" r="2"/><path d="m20 17-1.296-1.296a2.41 2.41 0 0 0-3.408 0L9 22"/>',
  'file-text': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  // circle-arrow-up, shield-alert: extension updates waiting, extensions Google flagged
  update: '<circle cx="12" cy="12" r="10"/><path d="m16 12-4-4-4 4"/><path d="M12 16V8"/>',
  alert: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  extensions: '<path d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
};

/** What #page-icon shows without a favicon: a globe, or for a local file its kind's icon. */
const FALLBACK_ICONS = ['globe', 'file', 'file-video', 'file-audio', 'file-image', 'file-text'] as const;

/** A lucide icon as inline SVG, class `icon icon-<name>`. */
export const svg = (name: keyof typeof ICONS) =>
  `<svg class="icon icon-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

/** The strip's background in the system colours; the page border (pageBorder.ts) takes it too. */
export const STRIP_SYSTEM_BG = { light: '#e8e8e8', dark: '#2a2a2a' };

/**
 * Colours of a title bar strip, shared with the extension popups' (popupTitleBarPage.ts): the
 * system's light/dark greys, or a background set by applyColor() with ink that contrasts with it.
 */
export const STRIP_COLOR_CSS = `
  /* System colours. applyColor() sets --bg and a tint class for a custom or page colour. */
  :root {
    --bg: ${STRIP_SYSTEM_BG.light}; --edge: #d1d1d1; --fg: #262626; --muted: #8a8a8a;
    --hover: rgba(0, 0, 0, .08); --sep: rgba(0, 0, 0, .12);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: ${STRIP_SYSTEM_BG.dark}; --edge: #000; --fg: #e6e6e6; --muted: #8c8c8c;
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
  }`;

/** Page script defining applyColor(color), for STRIP_COLOR_CSS. No backticks: it goes into template literals. */
export const STRIP_COLOR_SCRIPT = `
  /** WCAG relative luminance of #rrggbb. */
  function luminance(hex) {
    const channel = (i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  }

  /** A set background (#rrggbb, anything else for the system colours), with whichever ink contrasts more. */
  function applyColor(color) {
    const root = document.documentElement;
    root.classList.remove('ink-dark', 'ink-light');
    if (!/^#[0-9a-f]{6}$/i.test(color || '')) { root.style.removeProperty('--bg'); return; }
    root.style.setProperty('--bg', color);
    // Black wins when (L + .05) / .05 >= 1.05 / (L + .05), i.e. for L >= ~.179.
    const L = luminance(color);
    root.classList.add((L + 0.05) / 0.05 >= 1.05 / (L + 0.05) ? 'ink-dark' : 'ink-light');
  }`;

/** id, tooltip (with the menu shortcut), icon. Buttons of TITLE_BAR_BUTTONS get their tooltip from TIPS. */
const button = (id: string, title: string, ...icons: (keyof typeof ICONS)[]) =>
  `<button id="${id}" class="btn" tabindex="-1" title="${title}">${icons.map(svg).join('')}</button>`;

/** "Back (⌘[)", then on a second line what the button is for. */
function tooltip(spec: TitleBarButtonSpec, on: boolean): string {
  const text = on && spec.on ? spec.on : spec;
  const command = on && spec.on?.command !== undefined ? spec.on.command : spec.command;
  const keys = command ? shortcut(command) : '';
  return `${text.label}${keys ? ` (${keys})` : ''}\n${text.what}`;
}

/**
 * The strip's texts that name hotkeys: per button of TITLE_BAR_BUTTONS its tooltip, and the one
 * for its state 'on' if it has one; the URL's and the agent badge's. Built again for every
 * update(): the user may rebind the keys (keyBindings.ts).
 */
export function titleBarTips() {
  const share = shortcut('agent.shareTab');
  const openUrl = shortcut('page.openUrl');
  return {
    buttons: Object.fromEntries(TITLE_BAR_BUTTONS.map((spec) => [
      spec.id,
      { off: tooltip(spec, false), on: spec.on ? tooltip(spec, true) : undefined },
    ])),
    openUrl: `Open URL or Search${openUrl ? ` (${openUrl})` : ''}\nRight-click: Site Settings, Copy URL`,
    agentPaused: `Shared with agents, but this site is not allowed: they cannot use the tab here.${share ? ` ${share} allows it.` : ''}`,
    agentOn: `Shared with agents: they can read and control this tab.${share ? ` ${share} stops sharing.` : ''}`,
  };
}

// No backticks in the page script below: it lives inside this template literal.
const HTML = `<!DOCTYPE html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; height: 100%; background: transparent; }
  ${STRIP_COLOR_CSS}
  #bar {
    position: relative;
    /* The buttons stay level with the traffic lights. Pinned above a page border, the strip ends
       sooner (--strip-height, from update()): the border takes the room under the buttons. */
    height: var(--strip-height, ${TITLE_BAR_HEIGHT}px); box-sizing: border-box;
    /* On macOS the left buttons go right of the traffic lights, which end at about 70px. */
    padding: ${STRIP_PADDING}px ${IS_MAC ? 8 : 4}px 0 ${IS_MAC ? 80 : 8}px;
    display: flex; align-items: flex-start; gap: 6px;
    app-region: drag; user-select: none; cursor: default;
    font: 12px -apple-system, system-ui, sans-serif; color: var(--muted);
    background: var(--bg); box-shadow: inset 0 -1px var(--edge);
    transition: background-color .2s;
  }
  /* Auto-hiding (URL fragment #autohide, titleBarAutoHide.ts): above the view until reveal(true) slides it down over the page. */
  :root.autohide #bar { transform: translateY(-100%); transition: background-color .2s, transform ${TITLE_BAR_SLIDE_MS}ms ease-out; }
  :root.autohide.revealed #bar { transform: none; }
  /* Full screen: the traffic lights are in macOS's menu bar, which slides down at the top edge. */
  :root.fullscreen #bar { padding-left: 8px; }
  /* Pinned above a page border (pageBorder.ts) of the same colour: no edge across it. */
  :root.framed:not(.autohide) #bar { box-shadow: none; }
  .group { flex: none; height: ${BUTTON_HEIGHT}px; display: flex; align-items: center; gap: 2px; }
  /* Buttons unchecked in Settings (update's info.hidden), and ext-notice and agent while there is nothing to show. */
  [hidden] { display: none !important; }
  #extension-icons { display: flex; align-items: center; gap: 2px; }
  #extension-icons:not(:empty) { margin-right: 4px; padding-right: 6px; box-shadow: inset -1px 0 var(--sep); }
  /* Tabs, New Tab and Pin Tab, apart from the arrows: they act on tabs, the arrows within one. */
  #tab-buttons { display: flex; align-items: center; gap: 2px; margin-right: 6px; }
  #tab-buttons:not(:has(.btn:not([hidden]))) { display: none; }
  #window { display: flex; align-items: center; gap: 2px; margin-left: 4px; padding-left: 6px; box-shadow: inset 1px 0 var(--sep); }
  #maximize .icon-restore, #maximize.maximized .icon-maximize { display: none; }
  #maximize.maximized .icon-restore { display: block; }
  #close:hover { background: #e5484d; color: #fff; }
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
  .pinned { color: var(--fg); }
  /* Pin Tab: a pin tilted like 📌, filled while the tab is pinned. */
  #pin-tab .icon { transform: rotate(45deg); }
  #pin-tab.pinned .icon { fill: currentColor; }
  /* Pin Title Bar: a window with a dashed top band while the bar slides in, a solid one while it stays. */
  #pin-title-bar .icon-bar-pinned, #pin-title-bar.pinned .icon-bar-auto { display: none; }
  #pin-title-bar.pinned .icon-bar-pinned { display: block; }
  /* Extension updates waiting, or extensions Google flagged (extensionUpdates.ts): opens browser://extensions */
  #ext-notice { color: var(--fg); }
  #ext-notice .icon-alert, #ext-notice.alert .icon-update { display: none; }
  #ext-notice.alert .icon-alert { display: block; }
  #ext-notice::after {
    content: ''; position: absolute; top: 1px; right: 5px; width: 6px; height: 6px;
    border-radius: 50%; background: #3b82f6; box-shadow: 0 0 0 1.5px var(--bg);
  }
  #ext-notice.alert::after { background: #e5484d; }
  /* Downloads (showDownloads): while files arrive the arrow bobs over a bar of their progress, which
     slides when no length is known and greys out while all are paused; a file just started drops in
     with a flash (downloadStarted). */
  #downloads.running .arrow { animation: dl-bob 1.2s ease-in-out infinite; }
  #downloads.running.paused .arrow { animation: none; }
  #downloads.started { animation: dl-flash .8s ease-out; }
  #downloads.started .arrow { animation: dl-drop .6s ease-out; }
  @keyframes dl-bob { 0%, 100% { transform: translateY(-2px); } 50% { transform: translateY(2px); } }
  @keyframes dl-drop { from { transform: translateY(-14px); opacity: 0; } 70% { transform: translateY(2px); opacity: 1; } to { transform: none; } }
  @keyframes dl-flash { from { background: rgba(59, 130, 246, .4); color: var(--fg); } }
  #dl-bar {
    position: absolute; left: 7px; right: 7px; bottom: 0; height: 2px;
    border-radius: 1px; background: var(--sep); overflow: hidden; display: none;
  }
  #downloads.running #dl-bar { display: block; }
  #dl-bar span { display: block; width: 0; height: 100%; border-radius: 1px; background: #3b82f6; transition: width .25s linear; }
  #downloads.paused #dl-bar span { background: var(--muted); }
  #downloads.indeterminate #dl-bar span { width: 40%; animation: dl-slide 1.2s ease-in-out infinite; }
  #downloads.indeterminate.paused #dl-bar span { animation-play-state: paused; }
  @keyframes dl-slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  .ext img { width: 16px; height: 16px; }
  .badge {
    position: absolute; right: 0; bottom: 0; min-width: 6px; padding: 0 2px;
    border-radius: 3px; color: #fff; font: 600 8px/10px -apple-system, system-ui, sans-serif;
  }
  /* Between the button groups: the page's icon, title and URL, then the agent badge. Sized by the bar, so the title can take half of it. */
  #middle { flex: 1; min-width: 0; height: ${BUTTON_HEIGHT}px; display: flex; align-items: center; container-type: inline-size; }
  /* Opens the omnibar (⌘L). Only the field is no-drag: the rest of the middle still moves the window. */
  .field {
    app-region: no-drag; min-width: 0; padding: 0 6px; border-radius: 5px; line-height: 20px;
    display: flex; align-items: center; overflow: hidden; white-space: nowrap;
  }
  .field:hover { background: var(--hover); }
  /* The title keeps up to half of the middle; the URL gives way first. */
  #title-text {
    flex: none; max-width: 50cqw; margin-left: 6px;
    overflow: hidden; text-overflow: ellipsis; color: var(--fg);
  }
  #title-text:empty { display: none; }
  /* Quieter than the title, its host brighter than the rest. All of it lights up on hover. */
  #url {
    flex: 0 1 auto; min-width: 0; margin-left: 10px;
    overflow: hidden; text-overflow: ellipsis; color: color-mix(in srgb, var(--muted) 75%, var(--bg));
  }
  #title-text:empty + #url { margin-left: 6px; }
  #url b { font-weight: normal; color: color-mix(in srgb, var(--fg) 75%, var(--muted)); }
  #url span { unicode-bidi: isolate; }
  /* A local file's name stays whole while it fits; its folder gives way from the start (rtl around an isolated ltr run). */
  #url.file { display: flex; }
  #url.file .dir { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; direction: rtl; }
  #url.file b { flex: none; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  .field:hover #url { color: var(--muted); }
  .field:hover #url b { color: var(--fg); }
  /* The page's icon, or a braille spinner in its place while the tab loads. */
  #page-icon { flex: none; display: flex; align-items: center; justify-content: center; width: 18px; height: 18px; }
  #page-icon img { width: 18px; height: 18px; }
  #page-icon .icon { width: 16px; height: 16px; }
  #page-icon .icon, #page-icon.globe img, #page-icon.loading img { display: none; }
  /* Without an icon: a globe, or a local file's kind. */
  #page-icon.globe:not(.loading) .icon.fallback { display: block; color: var(--muted); }
  #spin { font-size: 16px; line-height: 18px; color: var(--muted); }
  #spin:empty { display: none; }
  /* Shared with agents (agentAccess.ts). Follows the URL, which gives way first when space runs out. */
  #agent {
    flex: none; margin-left: 4px;
    padding: 0 6px; border-radius: 4px; white-space: nowrap; app-region: no-drag;
    font: 600 10px/16px -apple-system, system-ui, sans-serif; color: #fff; background: #7c3aed;
  }
  #agent.paused { color: var(--fg); background: transparent; box-shadow: inset 0 0 0 1px var(--muted); }
  /* Close Tab, right after the URL: stays while the URL gives way. */
  #close-tab { flex: none; width: 20px; margin-left: 2px; }
</style>
<div id="bar">
  <div id="nav" class="group">
    <div id="tab-buttons">
      ${button('tabs', '', 'tabs')}
      ${button('new-tab', '', 'plus')}
      ${button('pin-tab', '', 'pin')}
    </div>
    ${button('back', '', 'back')}
    ${button('forward', '', 'forward')}
    ${button('reload', '', 'reload', 'stop')}
  </div>
  <div id="middle">
    <div id="page" class="field" hidden>
      <span id="page-icon" class="globe"><img alt="" draggable="false">${FALLBACK_ICONS.map(svg).join('')}<span id="spin"></span></span>
      <span id="title-text"></span><span id="url"></span>
    </div>
    ${button('close-tab', '', 'close')}
    <span id="agent" hidden></span>
  </div>
  <div id="tools" class="group">
    <div id="extension-icons"></div>
    ${button('ext-notice', '', 'update', 'alert')}
    ${button('search-tabs', '', 'search')}
    ${button('history', '', 'history')}
    <button id="downloads" class="btn" tabindex="-1">${svg('downloads')}<span id="dl-bar"><span></span></span></button>
    ${button('extensions', '', 'extensions')}
    ${button('settings', '', 'settings')}
    ${button('pin-title-bar', '', 'bar-auto', 'bar-pinned')}
    ${IS_MAC ? '' : `<div id="window">
      ${button('minimize', 'Minimize', 'minimize')}
      ${button('maximize', 'Maximize', 'maximize', 'restore')}
      ${button('close', 'Close window (Ctrl+Shift+W)', 'close')}
    </div>`}
  </div>
</div>
<script>
  const FRAMES = '${SPINNER_FRAMES}';
  /** Texts that name hotkeys (titleBarTips); update() brings them again after the user rebinds a key. */
  let HINTS = ${JSON.stringify(titleBarTips())};
  let TIPS = HINTS.buttons;
  /** browserAction APIs take a session partition; '_self' is this page's own (default) session. */
  const PARTITION = '_self';
  const $ = (id) => document.getElementById(id);
  const spin = $('spin');
  const urlEl = $('url');
  let info = { url: '', loading: false, canGoBack: false, canGoForward: false };
  let timer = 0;
  let frame = 0;

  // Set before the first style, so the first reveal slides too.
  if (location.hash === '#autohide') document.documentElement.classList.add('autohide');
  /** The auto-hiding strip slides in (true) or out; main hides its view once it is out. */
  window.reveal = (on) => document.documentElement.classList.toggle('revealed', on);

  const send = (action) => window.browserAPI?.titleBarAction(action);
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  };

  /** A button's tooltip: what it is for, with its hotkey; on: the one for its other state, where it has one. */
  const tip = (id, on) => (on && TIPS[id].on) || TIPS[id].off;
  /** The tooltips of buttons whose state update() does not change; update() sets the others. */
  function showTips() {
    for (const id in TIPS) if ($(id)) $(id).title = tip(id, false);
    $('pin-title-bar').title = tip('pin-title-bar', location.hash !== '#autohide');
  }

  // The strip is pinned unless it is the auto-hiding one; the button flips the setting, which swaps strips.
  $('pin-title-bar').classList.toggle('pinned', location.hash !== '#autohide');
  showTips();

  $('back').onclick = () => send('back');
  $('forward').onclick = () => send('forward');
  $('reload').onclick = (e) => send(info.loading ? 'stop' : e.shiftKey ? 'hard-reload' : 'reload');
  // Search Tabs (⌘E) opens the same switcher as Tabs (⌘P).
  $('search-tabs').onclick = () => send('tabs');
  for (const id of ['tabs', 'new-tab', 'pin-tab', 'close-tab', 'history', 'downloads', 'extensions', 'settings', 'pin-title-bar']) $(id).onclick = () => send(id);
  $('ext-notice').hidden = true;
  $('ext-notice').onclick = () => send('extension-notice');
  // Window buttons exist outside macOS only.
  for (const id of ['minimize', 'maximize', 'close']) if ($(id)) $(id).onclick = () => send(id);
  $('page').onclick = () => send('open-url');
  // Site Settings, Copy URL… (main.ts, titlebar:page-menu)
  $('page').oncontextmenu = (e) => {
    e.preventDefault();
    window.browserAPI?.titleBarPageMenu();
  };
  // Keep clicks from focusing the buttons; main gives the focus back to the tab.
  document.addEventListener('mousedown', (e) => { if (e.target.closest('.btn, .field')) e.preventDefault(); });

  /** Title and URL in full, which may be cut off, above the hint. */
  function showTooltip(title, url) {
    $('page').title = [title, url, HINTS.openUrl].filter(Boolean).join('\\n');
  }

  /** A web address with its host bright; a local file's path (info.file) with its name bright. */
  function showUrl(url, file) {
    urlEl.classList.toggle('file', !!file);
    if (file) {
      const dir = document.createElement('span');
      dir.className = 'dir';
      dir.append(document.createElement('span'));
      dir.firstChild.textContent = url.slice(0, url.lastIndexOf('/') + 1);
      const name = document.createElement('b');
      name.textContent = url.slice(url.lastIndexOf('/') + 1);
      urlEl.replaceChildren(dir, name);
      return;
    }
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

  function showTitle(title) {
    $('title-text').textContent = title;
  }

  /** The page's icon (a data URL from favicon.ts), or a globe without one or if it fails to decode, as in the tab switcher. */
  const pageIcon = $('page-icon');
  const faviconImg = pageIcon.querySelector('img');
  faviconImg.onerror = () => pageIcon.classList.add('globe');
  function showIcon(src, file) {
    const fallback = file ? (file === 'file' ? 'icon-file' : 'icon-file-' + file) : 'icon-globe';
    for (const icon of pageIcon.querySelectorAll('.icon')) icon.classList.toggle('fallback', icon.classList.contains(fallback));
    // The same icon again keeps its state: an image that failed stays a globe.
    if ((faviconImg.getAttribute('src') || '') === (src || '')) return;
    if (src) faviconImg.src = src;
    else faviconImg.removeAttribute('src');
    pageIcon.classList.toggle('globe', !src);
  }

  ${STRIP_COLOR_SCRIPT}

  /** 'on', 'paused' or nothing: whether the tab is shared with agents. */
  function showAgent(state) {
    const el = $('agent');
    el.hidden = !state;
    el.classList.toggle('paused', state === 'paused');
    el.textContent = state === 'paused' ? 'Agent paused' : 'Agent';
    el.title = state === 'paused'
      ? HINTS.agentPaused
      : HINTS.agentOn;
  }

  /** { updates, flagged } or null: the button to browser://extensions, which lists those extensions first. */
  function showExtensionNotice(notice) {
    const el = $('ext-notice');
    el.hidden = !notice;
    if (!notice) return;
    el.classList.toggle('alert', notice.flagged > 0);
    const parts = [];
    if (notice.flagged) parts.push(notice.flagged === 1 ? 'Google flagged an extension' : 'Google flagged ' + notice.flagged + ' extensions');
    if (notice.updates) parts.push(notice.updates === 1 ? '1 extension update available' : notice.updates + ' extension updates available');
    el.title = parts.join('. ');
  }

  /** The Downloads button (DownloadsIndicator in downloads.ts): progress of the running downloads, -1 for none, 2 for a length not known. */
  function showDownloads(state) {
    if (!state) return;
    const el = $('downloads');
    const running = state.progress >= 0;
    el.classList.toggle('running', running);
    el.classList.toggle('paused', running && state.paused);
    el.classList.toggle('indeterminate', state.progress > 1);
    $('dl-bar').firstChild.style.width = running && state.progress <= 1 ? state.progress * 100 + '%' : '';
  }

  /** A download started from this window: a file drops into the button, which flashes. */
  function downloadStarted() {
    const el = $('downloads');
    el.classList.remove('started');
    void el.offsetWidth; // a new start plays the animation again
    el.classList.add('started');
  }
  // The flash outlasts the drop
  $('downloads').addEventListener('animationend', (e) => { if (e.animationName === 'dl-flash') $('downloads').classList.remove('started'); });

  window.update = (next) => {
    info = next;
    if (info.tips) {
      HINTS = info.tips;
      TIPS = HINTS.buttons;
      showTips();
    }
    const hidden = info.hidden || [];
    for (const id in TIPS) $(id).hidden = hidden.includes(id);
    showAgent(info.agent);
    showExtensionNotice(info.extensionNotice);
    showDownloads(info.downloads);
    extensionKeys = info.extensionKeys || {};
    const nextHidden = info.hiddenExtensions || [];
    if (nextHidden.join() !== hiddenExtensions.join()) {
      hiddenExtensions = nextHidden;
      renderActions(libraryState);
    }
    showExtensionTips();
    applyColor(info.color);
    document.documentElement.classList.toggle('framed', !!info.framed);
    document.documentElement.classList.toggle('fullscreen', !!info.fullScreen);
    // The auto-hiding strip slides over the page and keeps its full height.
    if (location.hash !== '#autohide' && info.stripHeight) document.documentElement.style.setProperty('--strip-height', info.stripHeight + 'px');
    showUrl(info.url, info.file);
    showTitle(info.title || '');
    showIcon(info.favicon, info.file);
    // Not :empty with the icon inside: hidden while there is no page, and Close Tab with it.
    $('page').hidden = !info.url && !info.title;
    if ($('page').hidden) $('close-tab').hidden = true;
    $('close-tab').title = tip('close-tab', info.pinned);
    showTooltip(info.title || '', info.url);
    pageIcon.classList.toggle('loading', !!info.loading);
    $('back').disabled = !info.canGoBack;
    $('back').title = tip('back', info.backClosesTab);
    $('forward').disabled = !info.canGoForward;
    const pin = $('pin-tab');
    pin.disabled = !info.url;
    pin.classList.toggle('pinned', !!info.pinned);
    pin.title = tip('pin-tab', info.pinned);
    const reload = $('reload');
    reload.disabled = !info.url;
    reload.classList.toggle('loading', info.loading);
    reload.title = tip('reload', info.loading);
    const maximize = $('maximize');
    if (maximize) {
      maximize.classList.toggle('maximized', !!info.maximized);
      maximize.title = info.maximized ? 'Restore' : 'Maximize';
    }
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
  /** As the library sent it, before hiding and sorting. */
  let libraryState = { actions: [] };
  /** Ids of the extensions hidden from the strip (extensionVisibility.ts); from update(). */
  let hiddenExtensions = [];
  /** Each extension's hotkeys (extensionKeys in extensionCommands.ts), those of a click first; from update(). */
  let extensionKeys = {};

  /** Per-tab values (title, badge, popup) override the extension-wide ones. */
  function tabValue(action, key) {
    const tabId = actionState.activeTabId;
    const perTab = tabId !== undefined ? action.tabs?.[tabId]?.[key] : undefined;
    return perTab ?? action[key];
  }

  /** "Bitwarden (⇧⌘Y, ⇧⌘L, ⇧⌘9, ..)": the extension's title and its first three hotkeys, ".." when it has more. */
  function extensionTip(action) {
    const title = tabValue(action, 'title') || '';
    const keys = extensionKeys[action.id] || [];
    if (keys.length === 0) return title;
    const shown = keys.slice(0, 3).join(', ') + (keys.length > 3 ? ', ..' : '');
    return title ? title + ' (' + shown + ')' : shown;
  }

  /** The hotkeys came after the icons were drawn, or changed. The icons are in the order of actionState. */
  function showExtensionTips() {
    const icons = $('extension-icons').children;
    actionState.actions.forEach((action, i) => { if (icons[i]) icons[i].title = extensionTip(action); });
  }

  function renderActions(state) {
    libraryState = state;
    // Without the hidden ones, and by id, not in the library's order: that is the order of loading,
    // and an extension loaded again (site access, extensionMenu.ts) would move to the end
    const shown = state.actions.filter((a) => !hiddenExtensions.includes(a.id));
    actionState = { ...state, actions: shown.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
    state = actionState;
    $('extension-icons').replaceChildren(...state.actions.map((action) => {
      const el = document.createElement('button');
      el.className = 'btn ext';
      el.tabIndex = -1;
      el.title = extensionTip(action);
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
        else window.browserAPI?.extensionsClick(action.id);
      };
      // Our menu, not the library's: site access, Options, Manage Extension (extensionMenu.ts)
      el.oncontextmenu = (e) => {
        e.preventDefault();
        window.browserAPI?.extensionMenu(action.id, rectOf(el));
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
