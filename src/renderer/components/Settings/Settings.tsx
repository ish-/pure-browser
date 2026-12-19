import { createSignal, onMount, For, Show, type Component } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import {
  Settings as SettingsIcon,
  Search,
  Shield,
  Download,
  Keyboard,
  Info,
  X,
  Palette,
  RotateCcw,
  KeyRound,
} from 'lucide-solid';
import type { SitePermissionEntry } from '../../../preload/preload-ui';
import './Settings.css';

/* ────────────────────────────────────────────────────── */
/*  Types                                                 */
/* ────────────────────────────────────────────────────── */

export interface BrowserSettings {
  // Search
  searchEngine: string;
  customSearchUrl: string;

  // Startup
  startupBehavior: 'restore' | 'home' | 'blank';

  // Appearance
  theme: 'system' | 'light' | 'dark';
  pageZoom: number; // 50 – 200, percentage
  showWindowControls: boolean; // macOS: traffic lights + drag strip
  titleBarColor: 'system' | 'page' | 'custom';
  titleBarCustomColor: string; // #rrggbb, for 'custom'
  pageLoadEffect: 'blur' | 'fade' | 'off'; // the page in front while the next one loads
  pageLoadBlurPx: number; // 1 – 40, for 'blur'
  pageLoadTintColor: string; // #rrggbb, laid over the blurred page
  pageLoadTintOpacity: number; // 0 – 100 %
  pageLoadDimMs: number; // 0 – 1000
  overlayBackdropType: 'shade' | 'blur' | 'both' | 'off'; // behind the overlay's dialogs
  overlayBackdropColor: string; // #rrggbb, the shade
  overlayBackdropBlurPx: number; // 1 – 40, the page's blur
  overlayBackdropOpacity: number; // 0 – 100 %
  overlayBackdropMs: number; // 0 – 1000, fade-in

  // Privacy
  doNotTrack: boolean;
  blockThirdPartyCookies: boolean;
  clearDataOnExit: boolean;
  extensionsMinimumReleaseAge: number; // days, 0 – 365: how long Auto-update waits (src/main/extensionUpdates.ts)

  // Downloads
  downloadPath: string;
  askBeforeDownload: boolean;

  // Tabs
  switchToNewTab: boolean;

  // Content
  enableJavascript: boolean;
  enableImages: boolean;
  enableWebGL: boolean;

  // Home
  hiddenRecommendations: string[]; // extension IDs whose card is hidden on browser://home
}

export const DEFAULT_SETTINGS: BrowserSettings = {
  searchEngine: 'google',
  customSearchUrl: '',
  startupBehavior: 'restore',
  theme: 'system',
  pageZoom: 100,
  showWindowControls: false,
  titleBarColor: 'system',
  titleBarCustomColor: '#2e3440',
  pageLoadEffect: 'blur',
  pageLoadBlurPx: 8,
  pageLoadTintColor: '#000000',
  pageLoadTintOpacity: 0,
  pageLoadDimMs: 150,
  overlayBackdropType: 'shade',
  overlayBackdropColor: '#000000',
  overlayBackdropBlurPx: 8,
  overlayBackdropOpacity: 30,
  overlayBackdropMs: 150,
  doNotTrack: false,
  blockThirdPartyCookies: false,
  clearDataOnExit: false,
  extensionsMinimumReleaseAge: 10,
  downloadPath: '',
  askBeforeDownload: true,
  switchToNewTab: true,
  enableJavascript: true,
  enableImages: true,
  enableWebGL: true,
  hiddenRecommendations: [],
};

/* ────────────────────────────────────────────────────── */
/*  Helpers                                               */
/* ────────────────────────────────────────────────────── */

type Section = 'general' | 'appearance' | 'privacy' | 'permissions' | 'search' | 'downloads' | 'shortcuts' | 'about';

const NAV_ITEMS: { id: Section; label: string; icon: typeof SettingsIcon }[] = [
  { id: 'general', label: 'General', icon: SettingsIcon },
  { id: 'search', label: 'Search Engine', icon: Search },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'privacy', label: 'Privacy & Security', icon: Shield },
  { id: 'permissions', label: 'Site Permissions', icon: KeyRound },
  { id: 'downloads', label: 'Downloads', icon: Download },
  { id: 'shortcuts', label: 'Keyboard Shortcuts', icon: Keyboard },
  { id: 'about', label: 'About', icon: Info },
];

const SEARCH_ENGINES: { value: string; label: string; url: string }[] = [
  { value: 'google', label: 'Google', url: 'https://www.google.com/search?q=%s' },
  { value: 'duckduckgo', label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  { value: 'bing', label: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  { value: 'brave', label: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  { value: 'ecosia', label: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' },
  { value: 'startpage', label: 'Startpage', url: 'https://www.startpage.com/do/dsearch?query=%s' },
  { value: 'custom', label: 'Custom', url: '' },
];

const isMac = navigator.platform.toLowerCase().includes('mac');
const mod = isMac ? '⌘' : 'Ctrl';

const SHORTCUTS: { action: string; keys: string }[] = [
  { action: 'New tab', keys: `${mod} T` },
  { action: 'Close tab', keys: `${mod} W` },
  { action: 'Reopen closed tab', keys: `${mod} ⇧ T` },
  { action: 'Address bar / Search', keys: `${mod} L` },
  { action: 'Switch tab', keys: `${mod} P` },
  { action: 'Search tabs', keys: `${mod} E` },
  { action: 'Next tab', keys: 'Ctrl Tab' },
  { action: 'Previous tab', keys: 'Ctrl ⇧ Tab' },
  { action: 'Back', keys: `${mod} [` },
  { action: 'Forward', keys: `${mod} ]` },
  { action: 'Reload', keys: `${mod} R` },
  { action: 'Force reload', keys: `${mod} ⇧ R` },
  { action: 'History', keys: `${mod} Y` },
  { action: 'Settings', keys: `${mod} ,` },
  { action: 'Zoom in', keys: `${mod} +` },
  { action: 'Zoom out', keys: `${mod} −` },
  { action: 'Reset zoom', keys: `${mod} 0` },
  { action: 'Toggle full screen', keys: isMac ? 'Ctrl ⌘ F' : 'F11' },
  { action: 'Show / hide window controls', keys: `${mod} ⇧ B` },
  { action: 'New window', keys: `${mod} N` },
  ...(isMac ? [] : [{ action: 'Close window', keys: 'Ctrl ⇧ W' }]),
  { action: 'Developer tools', keys: `${mod} ⌥ I` },
];

/* ────────────────────────────────────────────────────── */
/*  Component                                             */
/* ────────────────────────────────────────────────────── */

export function Settings() {
  const [section, setSection] = createSignal<Section>('general');
  const [settings, setSettings] = createSignal<BrowserSettings>({ ...DEFAULT_SETTINGS });
  const [permissions, setPermissions] = createSignal<SitePermissionEntry[]>([]);

  async function loadPermissions() {
    try {
      setPermissions((await window.browserAPI?.permissionsList?.()) ?? []);
    } catch (e) {
      console.warn('[Settings] Failed to load site permissions', e);
    }
  }

  // Load persisted settings on mount
  onMount(async () => {
    if (window.browserAPI?.settingsGet) {
      try {
        const saved = await window.browserAPI.settingsGet();
        if (saved && typeof saved === 'object') {
          setSettings({ ...DEFAULT_SETTINGS, ...saved });
        }
      } catch (e) {
        console.warn('[Settings] Failed to load settings', e);
      }
    }

    // Listen for download path changes from the main process dialog
    if (window.browserAPI?.onDownloadPathChosen) {
      window.browserAPI.onDownloadPathChosen((newPath) => {
        setSettings(prev => ({ ...prev, downloadPath: newPath }));
      });
    }

    // Changes made elsewhere, e.g. window controls toggled from the View menu
    window.browserAPI?.onSettingChanged?.((key, value) => {
      setSettings(prev => ({ ...prev, [key]: value }));
    });

    // Sites decide in prompts while this page is open
    void loadPermissions();
    window.browserAPI?.onPermissionsChanged?.(() => void loadPermissions());
  });

  /* Persist a key immediately */
  function update<K extends keyof BrowserSettings>(key: K, value: BrowserSettings[K]) {
    setSettings(prev => ({ ...prev, [key]: value }));
    window.browserAPI?.settingsSet?.(key, value);
  }

  function handleClose() {
    window.browserAPI?.closeCurrentTab();
  }

  function handleClearData() {
    if (confirm('Clear all browsing data? This includes history, cookies, cache and local storage.')) {
      window.browserAPI?.settingsClearBrowsingData?.();
    }
  }

  function handleResetSettings() {
    if (confirm('Reset all settings to their defaults?')) {
      const fresh = { ...DEFAULT_SETTINGS };
      setSettings(fresh);
      window.browserAPI?.settingsReset?.();
    }
  }

  function handleChooseDownloadPath() {
    window.browserAPI?.settingsChooseDownloadPath?.();
  }

  function handleClearPermissions() {
    if (confirm('Forget all site permissions? Sites will ask again.')) {
      window.browserAPI?.permissionsClear?.();
    }
  }

  /* ── Render helpers ── */

  const Toggle: Component<{ value: boolean; onChange: (v: boolean) => void }> = (props) => (
    <div
      class={`Settings__toggle${props.value ? ' --on' : ''}`}
      onClick={() => props.onChange(!props.value)}
    />
  );

  const Row: Component<{
    label: string;
    desc?: string;
    children?: any;
  }> = (props) => (
    <div class="Settings__row">
      <div class="Settings__row-info">
        <span class="Settings__row-label">{props.label}</span>
        <Show when={props.desc}>
          <span class="Settings__row-desc">{props.desc}</span>
        </Show>
      </div>
      {props.children}
    </div>
  );

  /* ────────── Sections ────────── */

  const GeneralSection = () => (
    <div class="Settings__section">
      <h3 class="Settings__section-title">General</h3>

      <Row label="On startup" desc="What to show when the browser opens">
        <select
          class="Settings__select"
          value={settings().startupBehavior}
          onChange={e => update('startupBehavior', e.currentTarget.value as BrowserSettings['startupBehavior'])}
        >
          <option value="restore">Continue where you left off</option>
          <option value="home">Open home page</option>
          <option value="blank">Open a blank page</option>
        </select>
      </Row>

      <Row label="Switch to new tabs immediately" desc="Focus new tabs when they are opened">
        <Toggle value={settings().switchToNewTab} onChange={v => update('switchToNewTab', v)} />
      </Row>

      <Show when={settings().hiddenRecommendations.length > 0}>
        <Row
          label="Hidden recommendations"
          desc={`${settings().hiddenRecommendations.length} recommended extension${settings().hiddenRecommendations.length === 1 ? '' : 's'} hidden on the home page`}
        >
          <button class="Settings__btn Settings__btn--primary" onClick={() => update('hiddenRecommendations', [])}>
            Show again
          </button>
        </Row>
      </Show>

      <div class="mt-6">
        <button class="Settings__btn Settings__btn--ghost" onClick={handleResetSettings}>
          <span class="inline-flex items-center gap-1.5">
            <RotateCcw size={14} />
            Reset all settings
          </span>
        </button>
      </div>
    </div>
  );

  const SearchSection = () => (
    <div class="Settings__section">
      <h3 class="Settings__section-title">Search Engine</h3>

      <Row label="Default search engine" desc="Used when typing in the address bar">
        <select
          class="Settings__select"
          value={settings().searchEngine}
          onChange={e => update('searchEngine', e.currentTarget.value)}
        >
          <For each={SEARCH_ENGINES}>
            {engine => <option value={engine.value}>{engine.label}</option>}
          </For>
        </select>
      </Row>

      <Show when={settings().searchEngine === 'custom'}>
        <Row label="Custom search URL" desc="Use %s for the query placeholder">
          <input
            class="Settings__input"
            type="text"
            placeholder="https://example.com/search?q=%s"
            value={settings().customSearchUrl}
            onInput={e => update('customSearchUrl', e.currentTarget.value)}
          />
        </Row>
      </Show>

      <div class="mt-4 px-1">
        <p class="text-xs text-gray-400">
          Searches are sent to the selected engine when you type a query in the address bar.
        </p>
      </div>
    </div>
  );

  const AppearanceSection = () => (
    <div class="Settings__section">
      <h3 class="Settings__section-title">Appearance</h3>

      <Row label="Theme" desc="Control color scheme of the browser UI">
        <select
          class="Settings__select"
          value={settings().theme}
          onChange={e => update('theme', e.currentTarget.value as BrowserSettings['theme'])}
        >
          <option value="system">System default</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </Row>

      <Row label="Page zoom" desc="Default zoom level for web pages">
        <div class="flex items-center">
          <input
            class="Settings__range"
            type="range"
            min="50"
            max="200"
            step="10"
            value={settings().pageZoom}
            onInput={e => update('pageZoom', parseInt(e.currentTarget.value))}
          />
          <span class="Settings__range-value">{settings().pageZoom}%</span>
        </div>
      </Row>

      <Row label="Show window controls" desc={`Title bar with the window and navigation buttons, the page URL, extension icons and panel buttons; drag it to move the window. Toggle with ${mod} ⇧ B`}>
        <Toggle value={settings().showWindowControls} onChange={v => update('showWindowControls', v)} />
      </Row>

      <Row label="Title bar color" desc="Text and icons switch to dark or white, whichever reads better on it">
        <div class="flex items-center gap-2">
          <Show when={settings().titleBarColor === 'custom'}>
            <input
              class="Settings__color"
              type="color"
              value={settings().titleBarCustomColor}
              onInput={e => update('titleBarCustomColor', e.currentTarget.value)}
            />
          </Show>
          <select
            class="Settings__select"
            value={settings().titleBarColor}
            onChange={e => update('titleBarColor', e.currentTarget.value as BrowserSettings['titleBarColor'])}
          >
            <option value="system">System</option>
            <option value="page">Match the page</option>
            <option value="custom">Custom</option>
          </select>
        </div>
      </Row>

      <Row label="While a page loads" desc="The page you are leaving for another site, or the tab a new tab opened from, until the next page appears">
        <select
          class="Settings__select"
          value={settings().pageLoadEffect}
          onChange={e => update('pageLoadEffect', e.currentTarget.value as BrowserSettings['pageLoadEffect'])}
        >
          <option value="blur">Blur</option>
          <option value="fade">Fade to 50%</option>
          <option value="off">Nothing</option>
        </select>
      </Row>

      <Show when={settings().pageLoadEffect === 'blur'}>
        <Row label="Blur radius" desc="How strongly the page blurs">
          <div class="flex items-center">
            <input
              class="Settings__range"
              type="range"
              min="1"
              max="40"
              step="1"
              value={settings().pageLoadBlurPx}
              onInput={e => update('pageLoadBlurPx', parseInt(e.currentTarget.value))}
            />
            <span class="Settings__range-value">{settings().pageLoadBlurPx}px</span>
          </div>
        </Row>

        <Row label="Blur tint" desc="A colour laid over the blurred page; 0% for none">
          <div class="flex items-center gap-2">
            <input
              class="Settings__color"
              type="color"
              value={settings().pageLoadTintColor}
              onInput={e => update('pageLoadTintColor', e.currentTarget.value)}
            />
            <input
              class="Settings__range"
              type="range"
              min="0"
              max="100"
              step="5"
              value={settings().pageLoadTintOpacity}
              onInput={e => update('pageLoadTintOpacity', parseInt(e.currentTarget.value))}
            />
            <span class="Settings__range-value">{settings().pageLoadTintOpacity}%</span>
          </div>
        </Row>
      </Show>

      <Show when={settings().pageLoadEffect !== 'off'}>
        <Row label="Blur and fade duration" desc="How long the page takes to blur or fade">
          <div class="flex items-center">
            <input
              class="Settings__range"
              type="range"
              min="0"
              max="1000"
              step="50"
              value={settings().pageLoadDimMs}
              onInput={e => update('pageLoadDimMs', parseInt(e.currentTarget.value))}
            />
            <span class="Settings__range-value">{settings().pageLoadDimMs}ms</span>
          </div>
        </Row>
      </Show>

      <Row label="Dialog backdrop" desc="Behind the address bar, tab switcher, history and other dialogs (not the find bar)">
        <select
          class="Settings__select"
          value={settings().overlayBackdropType}
          onChange={e => update('overlayBackdropType', e.currentTarget.value as BrowserSettings['overlayBackdropType'])}
        >
          <option value="shade">Shade</option>
          <option value="blur">Blur the page</option>
          <option value="both">Blur and shade</option>
          <option value="off">Nothing</option>
        </select>
      </Row>

      <Show when={settings().overlayBackdropType === 'shade' || settings().overlayBackdropType === 'both'}>
        <Row label="Backdrop shade" desc="Colour and opacity of the shade">
          <div class="flex items-center gap-2">
            <input
              class="Settings__color"
              type="color"
              value={settings().overlayBackdropColor}
              onInput={e => update('overlayBackdropColor', e.currentTarget.value)}
            />
            <input
              class="Settings__range"
              type="range"
              min="0"
              max="100"
              step="5"
              value={settings().overlayBackdropOpacity}
              onInput={e => update('overlayBackdropOpacity', parseInt(e.currentTarget.value))}
            />
            <span class="Settings__range-value">{settings().overlayBackdropOpacity}%</span>
          </div>
        </Row>
      </Show>

      <Show when={settings().overlayBackdropType === 'blur' || settings().overlayBackdropType === 'both'}>
        <Row label="Backdrop blur radius" desc="How strongly the page behind a dialog blurs">
          <div class="flex items-center">
            <input
              class="Settings__range"
              type="range"
              min="1"
              max="40"
              step="1"
              value={settings().overlayBackdropBlurPx}
              onInput={e => update('overlayBackdropBlurPx', parseInt(e.currentTarget.value))}
            />
            <span class="Settings__range-value">{settings().overlayBackdropBlurPx}px</span>
          </div>
        </Row>
      </Show>

      <Show when={settings().overlayBackdropType !== 'off'}>
        <Row label="Backdrop fade-in" desc="How long the backdrop takes to appear when a dialog opens">
          <div class="flex items-center">
            <input
              class="Settings__range"
              type="range"
              min="0"
              max="1000"
              step="50"
              value={settings().overlayBackdropMs}
              onInput={e => update('overlayBackdropMs', parseInt(e.currentTarget.value))}
            />
            <span class="Settings__range-value">{settings().overlayBackdropMs}ms</span>
          </div>
        </Row>
      </Show>
    </div>
  );

  const PrivacySection = () => (
    <div class="Settings__section">
      <h3 class="Settings__section-title">Privacy & Security</h3>

      <Row label="Send &quot;Do Not Track&quot; request" desc="Ask websites not to track you. While on, extensions cannot block requests">
        <Toggle value={settings().doNotTrack} onChange={v => update('doNotTrack', v)} />
      </Row>

      <Row label="Block third-party cookies" desc="Prevent cross-site tracking cookies. While on, extensions cannot block requests">
        <Toggle
          value={settings().blockThirdPartyCookies}
          onChange={v => update('blockThirdPartyCookies', v)}
        />
      </Row>

      <Row label="Clear data on exit" desc="Automatically clear history, cookies and cache when quitting">
        <Toggle value={settings().clearDataOnExit} onChange={v => update('clearDataOnExit', v)} />
      </Row>

      <Row
        label="Extension updates wait"
        desc="Updates are only offered on browser://extensions. An extension with Auto-update on installs a new version once the Web Store has offered it this long with no newer one, unless it asks for more permissions"
      >
        <div class="flex items-center">
          <input
            class="Settings__input Settings__input--days"
            type="number"
            min="0"
            max="365"
            value={settings().extensionsMinimumReleaseAge}
            onChange={e => {
              const days = Math.min(365, Math.max(0, Math.round(Number(e.currentTarget.value) || 0)));
              e.currentTarget.value = String(days);
              update('extensionsMinimumReleaseAge', days);
            }}
          />
          <span class="Settings__range-value">days</span>
        </div>
      </Row>

      <div class="Settings__section mt-6">
        <h3 class="Settings__section-title">Content</h3>

        <Row label="Enable JavaScript" desc="Allow websites to run JavaScript">
          <Toggle value={settings().enableJavascript} onChange={v => update('enableJavascript', v)} />
        </Row>

        <Row label="Load images" desc="Display images on web pages. While off, extensions cannot block requests">
          <Toggle value={settings().enableImages} onChange={v => update('enableImages', v)} />
        </Row>

        <Row label="Hardware acceleration (WebGL)" desc="Use GPU for rendering when available">
          <Toggle value={settings().enableWebGL} onChange={v => update('enableWebGL', v)} />
        </Row>
      </div>

      <div class="mt-4">
        <button class="Settings__btn Settings__btn--danger" onClick={handleClearData}>
          Clear browsing data…
        </button>
      </div>
    </div>
  );

  /** https is the norm: show the scheme only when it is something else. */
  const siteLabel = (origin: string) => origin.replace(/^https:\/\//, '');

  const PermissionsSection = () => (
    <div class="Settings__section">
      <h3 class="Settings__section-title">Site Permissions</h3>

      <p class="Settings__perm-intro">
        Sites ask before they use your camera, microphone, location, notifications and a few other features.
        Your answers are listed here. Forget one and the site asks again.
      </p>

      <Show
        when={permissions().length > 0}
        fallback={<p class="Settings__perm-empty">No site has asked yet.</p>}
      >
        <table class="Settings__perm-table">
          <thead>
            <tr>
              <th class="Settings__perm-head">Site</th>
              <th class="Settings__perm-head">Permission</th>
              <th class="Settings__perm-head">Access</th>
              <th class="Settings__perm-head" />
            </tr>
          </thead>
          <tbody>
            <For each={permissions()}>
              {(p, i) => (
                <tr class="Settings__perm-row">
                  <td class="Settings__perm-site" title={p.origin}>
                    {i() === 0 || permissions()[i() - 1].origin !== p.origin ? siteLabel(p.origin) : ''}
                  </td>
                  <td class="Settings__perm-cell">
                    {p.title}
                    <Show when={!p.remembered}>
                      <span class="Settings__perm-tag" title="Decided with “Remember” unchecked">until quit</span>
                    </Show>
                  </td>
                  <td class="Settings__perm-cell">
                    <select
                      class="Settings__select"
                      value={p.decision}
                      onChange={e => window.browserAPI?.permissionsSet?.(p.origin, p.key, e.currentTarget.value as 'allow' | 'block')}
                    >
                      <option value="allow">Allow</option>
                      <option value="block">Block</option>
                    </select>
                  </td>
                  <td class="Settings__perm-cell">
                    <div
                      class="Settings__perm-remove"
                      title="Forget: the site asks again"
                      onClick={() => window.browserAPI?.permissionsSet?.(p.origin, p.key, null)}
                    >
                      <X size={14} />
                    </div>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>

        <div class="mt-4">
          <button class="Settings__btn Settings__btn--ghost" onClick={handleClearPermissions}>
            Forget all…
          </button>
        </div>
      </Show>
    </div>
  );

  const DownloadsSection = () => (
    <div class="Settings__section">
      <h3 class="Settings__section-title">Downloads</h3>

      <Row label="Download location" desc={settings().downloadPath || 'Default system downloads folder'}>
        <button class="Settings__btn Settings__btn--primary" onClick={handleChooseDownloadPath}>
          Choose…
        </button>
      </Row>

      <Row label="Ask where to save each file" desc="Show a file picker before every download">
        <Toggle value={settings().askBeforeDownload} onChange={v => update('askBeforeDownload', v)} />
      </Row>
    </div>
  );

  const ShortcutsSection = () => (
    <div class="Settings__section">
      <h3 class="Settings__section-title">Keyboard Shortcuts</h3>

      <div class="Settings__shortcut-grid mt-2">
        <For each={SHORTCUTS}>
          {s => (
            <>
              <span class="Settings__shortcut-action">{s.action}</span>
              <span class="Settings__shortcut-keys">{s.keys}</span>
            </>
          )}
        </For>
      </div>
    </div>
  );

  const AboutSection = () => (
    <div class="Settings__section">
      <h3 class="Settings__section-title">About Pure Browser</h3>

      <div class="Settings__about mt-2">
        <div class="Settings__about-row">
          <span class="Settings__about-label">Version</span>
          <span>1.0.0</span>
        </div>
        <div class="Settings__about-row">
          <span class="Settings__about-label">Engine</span>
          <span>Chromium (Electron)</span>
        </div>
        <div class="Settings__about-row">
          <span class="Settings__about-label">UI</span>
          <span>SolidJS + Tailwind CSS</span>
        </div>
        <div class="Settings__about-row mt-3">
          <a
            class="Settings__about-link"
            onClick={() => window.browserAPI?.openUrl('https://github.com/vlavad/pure-browser')}
          >
            View source on GitHub ↗
          </a>
        </div>
      </div>

      <div class="mt-6 text-xs text-gray-400">
        <p>A minimal, keyboard-driven browser crafted for focus.</p>
        <p class="mt-1">Inspired by Arc and Chromium — distilled to the essentials.</p>
      </div>
    </div>
  );

  /* ────────── Main render ────────── */

  return (
    <div class="Settings">
      {/* ── Header ── */}
      <div class="Settings__header">
        <SettingsIcon size={18} class="text-gray-500" />
        <span class="Settings__title">Settings</span>
        <div class="Settings__close" onClick={handleClose}>
          <X size={18} />
        </div>
      </div>

      {/* ── Body ── */}
      <div class="Settings__body">
        {/* Sidebar */}
        <nav class="Settings__nav">
          <For each={NAV_ITEMS}>
            {item => (
              <div
                class={`Settings__nav-item${section() === item.id ? ' --active' : ''}`}
                onClick={() => setSection(item.id)}
              >
                <Dynamic component={item.icon} size={16} class="Settings__nav-icon" />
                {item.label}
              </div>
            )}
          </For>
        </nav>

        {/* Content */}
        <div class="Settings__content">
          <Show when={section() === 'general'}><GeneralSection /></Show>
          <Show when={section() === 'search'}><SearchSection /></Show>
          <Show when={section() === 'appearance'}><AppearanceSection /></Show>
          <Show when={section() === 'privacy'}><PrivacySection /></Show>
          <Show when={section() === 'permissions'}><PermissionsSection /></Show>
          <Show when={section() === 'downloads'}><DownloadsSection /></Show>
          <Show when={section() === 'shortcuts'}><ShortcutsSection /></Show>
          <Show when={section() === 'about'}><AboutSection /></Show>
        </div>
      </div>
    </div>
  );
}
