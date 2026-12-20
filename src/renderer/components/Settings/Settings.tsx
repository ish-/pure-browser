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
  Gauge,
  GalleryVerticalEnd,
  Pin,
  ArrowLeft,
  ArrowRight,
  RotateCw,
  Blocks,
  History,
  Puzzle,
  PanelTop,
} from 'lucide-solid';
import type { SitePermissionEntry } from '../../../preload/preload-ui';
import { commandAccelerator } from '@/shared/commands';
import { TITLE_BAR_BUTTONS, TitleBarButtonId } from '@/shared/titleBarButtons';
import { formatAccelerator } from '@/renderer/components/Hotkeys/hotkeyGroups';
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
  titleBarRevealPx: number; // 4 – 100, the hidden title bar's hover zone in the middle third of the width
  titleBarColor: 'system' | 'page' | 'custom';
  titleBarCustomColor: string; // #rrggbb, for 'custom'
  titleBarHiddenButtons: TitleBarButtonId[]; // unchecked in Title bar buttons
  pageBorderWidth: number; // 0 – 32 px around the page, 0: none
  pageBorderRadius: number; // 0 – 32 px, the page's corners inside the border
  pageBorderColor: 'titleBar' | 'system' | 'page' | 'custom';
  pageBorderCustomColor: string; // #rrggbb, for 'custom'
  pageColorTone: number; // 0 – 30 %, the title bar and border that match the page, lighter or darker
  pageColorToneDirection: 'auto' | 'darker' | 'lighter';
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

  // Performance: tabs not on screen (src/main/tabLifecycle.ts)
  tabSleepAfterMinutes: number; // the page is closed, 0: never
  tabSleepOnMemoryPressure: boolean; // sooner while the system is short of memory
  tabSleepWarnAfterMinutes: number; // …after this while macOS reports 'warn'
  tabFreeze: 'off' | 'battery' | 'always'; // the page stops running
  tabFreezeAfterMinutes: number;
  tabArchiveAfterHours: number; // closed into the archive (src/main/tabArchive.ts), 0: never
  tabKeepAwakeAudioMinutes: number; // after the page last played sound
  tabKeepAwakeBackgroundActivity: boolean; // a title or icon that changes while hidden
  tabKeepAwakeUnsavedInput: boolean; // text typed and not sent
  tabExemptSites: string[]; // hosts left alone, subdomains included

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
  titleBarRevealPx: 32,
  titleBarColor: 'system',
  titleBarCustomColor: '#2e3440',
  titleBarHiddenButtons: [],
  pageBorderWidth: 6,
  pageBorderRadius: 8,
  pageBorderColor: 'titleBar',
  pageBorderCustomColor: '#2e3440',
  pageColorTone: 0,
  pageColorToneDirection: 'auto',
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
  tabSleepAfterMinutes: 60,
  tabSleepOnMemoryPressure: true,
  tabSleepWarnAfterMinutes: 15,
  tabFreeze: 'off',
  tabFreezeAfterMinutes: 10,
  tabArchiveAfterHours: 0,
  tabKeepAwakeAudioMinutes: 5,
  tabKeepAwakeBackgroundActivity: true,
  tabKeepAwakeUnsavedInput: true,
  tabExemptSites: [],
  enableJavascript: true,
  enableImages: true,
  enableWebGL: true,
  hiddenRecommendations: [],
};

/* ────────────────────────────────────────────────────── */
/*  Helpers                                               */
/* ────────────────────────────────────────────────────── */

type Section = 'general' | 'appearance' | 'performance' | 'privacy' | 'permissions' | 'search' | 'downloads' | 'shortcuts' | 'about';

const NAV_ITEMS: { id: Section; label: string; icon: typeof SettingsIcon }[] = [
  { id: 'general', label: 'General', icon: SettingsIcon },
  { id: 'search', label: 'Search Engine', icon: Search },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'performance', label: 'Performance', icon: Gauge },
  { id: 'privacy', label: 'Privacy & Security', icon: Shield },
  { id: 'permissions', label: 'Site Permissions', icon: KeyRound },
  { id: 'downloads', label: 'Downloads', icon: Download },
  { id: 'shortcuts', label: 'Keyboard Shortcuts', icon: Keyboard },
  { id: 'about', label: 'About', icon: Info },
];

/* Choices of the Performance section (src/main/tabLifecycle.ts). */

/** The settings Reset to defaults in Performance puts back. */
const PERFORMANCE_KEYS = [
  'tabSleepAfterMinutes', 'tabSleepOnMemoryPressure', 'tabSleepWarnAfterMinutes', 'tabFreeze', 'tabFreezeAfterMinutes',
  'tabArchiveAfterHours', 'tabKeepAwakeAudioMinutes', 'tabKeepAwakeBackgroundActivity', 'tabKeepAwakeUnsavedInput', 'tabExemptSites',
] as const satisfies ReadonlyArray<keyof BrowserSettings>;

type NumericKey = 'tabSleepAfterMinutes' | 'tabSleepWarnAfterMinutes' | 'tabFreezeAfterMinutes' | 'tabArchiveAfterHours' | 'tabKeepAwakeAudioMinutes';

/** "After 15 minutes", "After 1 hour", "After 6 hours". */
const afterMinutes = (m: number) =>
  m === 1 ? 'After 1 minute' : m < 60 || m % 60 !== 0 ? `After ${m} minutes` : m === 60 ? 'After 1 hour' : `After ${m / 60} hours`;
const minutes = (values: number[]) => values.map(m => ({ value: m, label: afterMinutes(m) }));

const SLEEP_OPTIONS = [{ value: 0, label: 'Never' }, ...minutes([15, 30, 60, 120, 360, 720, 1440])];
const WARN_OPTIONS = minutes([5, 10, 15, 30, 60]);
const FREEZE_OPTIONS = minutes([5, 10, 15, 30, 60]);
const ARCHIVE_OPTIONS = [
  { value: 0, label: 'Never' },
  { value: 12, label: '12 hours' },
  { value: 24, label: '1 day' },
  { value: 72, label: '3 days' },
  { value: 168, label: '1 week' },
  { value: 720, label: '30 days' },
];
const AUDIO_OPTIONS = [
  { value: 0, label: 'Not after it stops' },
  { value: 1, label: 'For 1 minute' },
  { value: 5, label: 'For 5 minutes' },
  { value: 15, label: 'For 15 minutes' },
  { value: 60, label: 'For 1 hour' },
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
  { action: 'Show / hide the title bar', keys: `${mod} ⇧ B` },
  { action: 'New window', keys: `${mod} N` },
  ...(isMac ? [] : [{ action: 'Close window', keys: 'Ctrl ⇧ W' }]),
  { action: 'Developer tools', keys: `${mod} ⌥ I` },
];

/** The title bar's icons (src/main/titleBarPage.ts) as lucide components, for its list of buttons. */
const TITLE_BAR_ICONS: Record<TitleBarButtonId, Component<{ size?: number; class?: string }>> = {
  'tabs': GalleryVerticalEnd,
  'pin-tab': Pin,
  'back': ArrowLeft,
  'forward': ArrowRight,
  'reload': RotateCw,
  'extension-icons': Blocks,
  'search-tabs': Search,
  'history': History,
  'downloads': Download,
  'extensions': Puzzle,
  'settings': SettingsIcon,
  'pin-title-bar': PanelTop,
};


/* ────────────────────────────────────────────────────── */
/*  Component                                             */
/* ────────────────────────────────────────────────────── */

export function Settings() {
  const [section, setSection] = createSignal<Section>('general');
  const [settings, setSettings] = createSignal<BrowserSettings>({ ...DEFAULT_SETTINGS });
  const [permissions, setPermissions] = createSignal<SitePermissionEntry[]>([]);
  const [archivedCount, setArchivedCount] = createSignal(0);

  async function loadPermissions() {
    try {
      setPermissions((await window.browserAPI?.permissionsList?.()) ?? []);
    } catch (e) {
      console.warn('[Settings] Failed to load site permissions', e);
    }
  }

  /** Put the Performance section's settings back to their defaults. */
  function resetPerformance() {
    for (const key of PERFORMANCE_KEYS) update(key, DEFAULT_SETTINGS[key]);
  }

  // Load persisted settings on mount
  onMount(async () => {
    window.browserAPI?.archivedTabs?.().then(list => setArchivedCount(list.length), () => {});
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

  /** Show or leave out a title bar button (setting `titleBarHiddenButtons`). */
  function setTitleBarButtonShown(id: TitleBarButtonId, shown: boolean) {
    const hidden = settings().titleBarHiddenButtons.filter(h => h !== id);
    update('titleBarHiddenButtons', shown ? hidden : [...hidden, id]);
  }

  function handleClose() {
    window.browserAPI?.closeCurrentTab();
  }

  function handleClearData() {
    if (confirm('Clear all browsing data? This includes history, cookies, cache, local storage, downloads and archived tabs.')) {
      window.browserAPI?.settingsClearBrowsingData?.();
      setArchivedCount(0);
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
    /** Tooltip over the whole row */
    title?: string;
    children?: any;
  }> = (props) => (
    <div class="Settings__row" title={props.title}>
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

  /** The title bar or the page border takes the page's color, which Page color tone shifts. */
  const matchesPage = () => {
    const s = settings();
    return s.titleBarColor === 'page' || (s.pageBorderWidth > 0 && s.pageBorderColor === 'page');
  };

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

      <Row label="Show title bar" desc={`Window and navigation buttons, the page URL and title, extension icons and panel buttons above the page; drag it to move the window. Off, it slides down over the page when the pointer reaches the top of the window, unless ${isMac ? '⌥' : 'Alt'} is held. Toggle with ${mod} ⇧ B or the pin at the right end of the title bar`}>
        <Toggle value={settings().showWindowControls} onChange={v => update('showWindowControls', v)} />
      </Row>

      <Show when={!settings().showWindowControls}>
        <Row
          label="Title bar hover zone"
          desc="How near the top of the window the pointer brings the title bar, in the middle third of its width; the outer thirds take half"
          title={`Hold ${isMac ? '⌥' : 'Alt'} to reach the top of the page without the title bar. After you let go, it comes once the pointer leaves the top and returns.`}
        >
          <div class="flex items-center">
            <input
              class="Settings__range"
              type="range"
              min="4"
              max="100"
              step="2"
              value={settings().titleBarRevealPx}
              onInput={e => update('titleBarRevealPx', parseInt(e.currentTarget.value))}
            />
            <span class="Settings__range-value">{settings().titleBarRevealPx}px</span>
          </div>
        </Row>
      </Show>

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

      <Row label="Page border" desc="Space around the page; 0 for none. None in full screen">
        <div class="flex items-center">
          <input
            class="Settings__range"
            type="range"
            min="0"
            max="32"
            step="1"
            value={settings().pageBorderWidth}
            onInput={e => update('pageBorderWidth', parseInt(e.currentTarget.value))}
          />
          <span class="Settings__range-value">{settings().pageBorderWidth}px</span>
        </div>
      </Row>

      <Show when={settings().pageBorderWidth > 0}>
        <Row label="Page corners" desc="How round the page's corners are inside the border">
          <div class="flex items-center">
            <input
              class="Settings__range"
              type="range"
              min="0"
              max="32"
              step="1"
              value={settings().pageBorderRadius}
              onInput={e => update('pageBorderRadius', parseInt(e.currentTarget.value))}
            />
            <span class="Settings__range-value">{settings().pageBorderRadius}px</span>
          </div>
        </Row>

        <Row label="Border color">
          <div class="flex items-center gap-2">
            <Show when={settings().pageBorderColor === 'custom'}>
              <input
                class="Settings__color"
                type="color"
                value={settings().pageBorderCustomColor}
                onInput={e => update('pageBorderCustomColor', e.currentTarget.value)}
              />
            </Show>
            <select
              class="Settings__select"
              value={settings().pageBorderColor}
              onChange={e => update('pageBorderColor', e.currentTarget.value as BrowserSettings['pageBorderColor'])}
            >
              <option value="titleBar">Same as the title bar</option>
              <option value="system">System</option>
              <option value="page">Match the page</option>
              <option value="custom">Custom</option>
            </select>
          </div>
        </Row>
      </Show>

      <Show when={matchesPage()}>
        <Row
          label="Page color tone"
          desc="How much lighter or darker than the page the title bar and border are where they match it; 0% for the page's own color"
          title="Auto makes light pages darker and dark pages lighter"
        >
          <div class="flex items-center gap-2">
            <Show when={settings().pageColorTone > 0}>
              <select
                class="Settings__select"
                value={settings().pageColorToneDirection}
                onChange={e => update('pageColorToneDirection', e.currentTarget.value as BrowserSettings['pageColorToneDirection'])}
              >
                <option value="auto">Auto</option>
                <option value="darker">Darker</option>
                <option value="lighter">Lighter</option>
              </select>
            </Show>
            <input
              class="Settings__range"
              type="range"
              min="0"
              max="30"
              step="1"
              value={settings().pageColorTone}
              onInput={e => update('pageColorTone', parseInt(e.currentTarget.value))}
            />
            <span class="Settings__range-value">{settings().pageColorTone}%</span>
          </div>
        </Row>
      </Show>

      <div class="Settings__row --block">
        <div class="Settings__row-info">
          <span class="Settings__row-label">Title bar buttons</span>
          <span class="Settings__row-desc">Left to right. Hover a button in the title bar to see what it does and its shortcut</span>
        </div>
        <div class="Settings__tb-list">
          <For each={TITLE_BAR_BUTTONS}>
            {(b) => {
              const accelerator = () => (b.command ? commandAccelerator(b.command, isMac) : undefined);
              return (
                <label class="Settings__tb-item">
                  <input
                    type="checkbox"
                    class="Settings__tb-check"
                    checked={!settings().titleBarHiddenButtons.includes(b.id)}
                    onChange={e => setTitleBarButtonShown(b.id, e.currentTarget.checked)}
                  />
                  <Dynamic
                    component={TITLE_BAR_ICONS[b.id]}
                    size={14}
                    class={`Settings__tb-icon${b.id === 'pin-tab' ? ' --tilted' : ''}`}
                  />
                  <span class="Settings__tb-label">{b.label}</span>
                  <span class="Settings__tb-desc">{b.what}</span>
                  <Show when={accelerator()}>
                    {(acc) => (
                      <span class="Settings__tb-keys">
                        <For each={formatAccelerator(acc())}>{(key) => <kbd class="Settings__tb-key">{key}</kbd>}</For>
                      </span>
                    )}
                  </Show>
                </label>
              );
            }}
          </For>
        </div>
      </div>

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

      <Row label="Clear data on exit" desc="Automatically clear history, cookies, cache, downloads and archived tabs when quitting">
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

  /**
   * A number setting as a select. A value set in settings.json that is not among the choices is
   * listed too, labelled by `custom`, rather than showing an empty box.
   */
  const NumberSelect = (props: { key: NumericKey; options: { value: number; label: string }[]; custom: (value: number) => string }) => {
    const options = () => {
      const value = Number(settings()[props.key]);
      if (props.options.some(o => o.value === value)) return props.options;
      return [...props.options, { value, label: props.custom(value) }].sort((a, b) => a.value - b.value);
    };
    return (
      <select
        class="Settings__select"
        value={String(settings()[props.key])}
        onChange={e => update(props.key, Number(e.currentTarget.value))}
      >
        <For each={options()}>{o => <option value={String(o.value)}>{o.label}</option>}</For>
      </select>
    );
  };

  const PerformanceSection = () => (
    <div class="Settings__section">
      <h3 class="Settings__section-title">Performance</h3>

      <h4 class="Settings__subsection-title">Sleep</h4>
      <Row
        label="Put inactive tabs to sleep"
        desc="A sleeping tab gives its memory back and loads again when you switch to it, scrolled where you left it"
      >
        <NumberSelect key="tabSleepAfterMinutes" options={SLEEP_OPTIONS} custom={afterMinutes} />
      </Row>
      <Row
        label="Sooner when memory runs low"
        desc="When memory runs out, the tab unused longest sleeps at once"
      >
        <Toggle value={settings().tabSleepOnMemoryPressure} onChange={v => update('tabSleepOnMemoryPressure', v)} />
      </Row>
      <Show when={settings().tabSleepOnMemoryPressure}>
        <Row label="While memory is short" desc="When macOS reports memory pressure (yellow in Activity Monitor)">
          <NumberSelect key="tabSleepWarnAfterMinutes" options={WARN_OPTIONS} custom={afterMinutes} />
        </Row>
      </Show>

      <h4 class="Settings__subsection-title">Freeze</h4>
      <Row
        label="Freeze inactive tabs"
        desc="A frozen tab stops running and wakes at once, but keeps its memory. Its background work stops too: uploads, players, workers"
      >
        <select
          class="Settings__select"
          value={settings().tabFreeze}
          onChange={e => update('tabFreeze', e.currentTarget.value as BrowserSettings['tabFreeze'])}
        >
          <option value="off">Never</option>
          <option value="battery">On battery power</option>
          <option value="always">Always</option>
        </select>
      </Row>
      <Show when={settings().tabFreeze !== 'off'}>
        <Row label="Freeze after">
          <NumberSelect key="tabFreezeAfterMinutes" options={FREEZE_OPTIONS} custom={afterMinutes} />
        </Row>
      </Show>

      <h4 class="Settings__subsection-title">Archive</h4>
      <Row
        label="Archive tabs not opened for"
        desc="An archived tab is closed with its history; ⌘P finds it below the open tabs and opens it where you left it"
      >
        <NumberSelect key="tabArchiveAfterHours" options={ARCHIVE_OPTIONS} custom={h => `${h} hours`} />
      </Row>
      <Row label="Archived tabs" desc={archivedCount() === 1 ? '1 tab' : `${archivedCount()} tabs`}>
        <button
          class="Settings__btn Settings__btn--danger"
          disabled={archivedCount() === 0}
          onClick={() => {
            window.browserAPI?.clearArchivedTabs?.();
            setArchivedCount(0);
          }}
        >
          Clear
        </button>
      </Row>

      <h4 class="Settings__subsection-title">Keep tabs as they are</h4>
      <Row label="After a tab played sound" desc="Not while it plays, muted too">
        <NumberSelect key="tabKeepAwakeAudioMinutes" options={AUDIO_OPTIONS} custom={m => `For ${m} minutes`} />
      </Row>
      <Row label="Tabs that update in the background" desc="A title or icon that changes while hidden, like an unread count. Low memory still sleeps them">
        <Toggle value={settings().tabKeepAwakeBackgroundActivity} onChange={v => update('tabKeepAwakeBackgroundActivity', v)} />
      </Row>
      <Row label="Tabs with text you have not sent" desc="Typed into a field or editor of the page, not to sleep or archive">
        <Toggle value={settings().tabKeepAwakeUnsavedInput} onChange={v => update('tabKeepAwakeUnsavedInput', v)} />
      </Row>
      <Row label="These sites" desc="One per line, subdomains included">
        <textarea
          class="Settings__input Settings__textarea"
          rows={3}
          spellcheck={false}
          placeholder="mail.example.com"
          value={settings().tabExemptSites.join('\n')}
          onChange={e => update('tabExemptSites', e.currentTarget.value.split('\n').map(s => s.trim()).filter(Boolean))}
        />
      </Row>
      <div class="mt-2 px-1">
        <p class="text-xs text-gray-400">
          Always kept: tabs using the camera or microphone, with DevTools open, shared with an agent, and a
          popup under an hour old with the tab that opened it. Put Other Tabs to Sleep in the command
          palette sleeps the rest at once.
        </p>
      </div>

      <div class="mt-6">
        <button class="Settings__btn Settings__btn--ghost" onClick={resetPerformance}>
          <span class="inline-flex items-center gap-1.5">
            <RotateCcw size={14} />
            Reset to defaults
          </span>
        </button>
      </div>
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
      <h3 class="Settings__section-title">About Sygn</h3>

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
          <Show when={section() === 'performance'}><PerformanceSection /></Show>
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
