import { createSignal, For, onMount, Show, type Component } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import {
  Activity, AppWindow, Bell, Cable, Camera, Clipboard, Cookie, CreditCard, Database, ExternalLink, FolderOpen,
  Gamepad2, HardDrive, KeyRound, Keyboard, Layers, MapPin, Maximize, Mic, MousePointer2, Network, Piano,
  RefreshCw, ScanEye, ScreenShare, ShieldCheck, Sun, Type, Usb, X,
} from 'lucide-solid';
import type { Decision, PermissionDefault, SiteDataInfo, SiteDataKind, SiteDetails, SitePermissionRow } from '../../../preload/preload-ui';
import { siteSettingsOriginOf } from '../../../shared/siteSettings';
import './SiteSettings.css';

/*
 * browser://site-settings?site=<origin> (src/shared/siteSettings.ts): one site's permissions, every
 * one Sygn knows, and its cookies, cache and storage. Opened from the right-click menu of the
 * title bar's URL and from the palette (Site Settings).
 */

type IconComponent = Component<{ size?: number; class?: string }>;

const ICONS: Record<string, IconComponent> = {
  geolocation: MapPin,
  camera: Camera,
  microphone: Mic,
  sensors: Activity,
  notifications: Bell,
  'background-sync': RefreshCw,
  midi: Piano,
  usb: Usb,
  serial: Cable,
  hid: Gamepad2,
  fileSystem: FolderOpen,
  mediaKeySystem: ShieldCheck,
  'clipboard-read': Clipboard,
  'payment-handler': CreditCard,
  'storage-access': Layers,
  'idle-detection': ScanEye,
  'window-management': AppWindow,
  'local-fonts': Type,
  'local-network': Network,
  'display-capture': ScreenShare,
  fullscreen: Maximize,
  pointerLock: MousePointer2,
  keyboardLock: Keyboard,
  'screen-wake-lock': Sun,
  'persistent-storage': HardDrive,
};

const iconOf = (key: string): IconComponent => ICONS[key] ?? (key.startsWith('openExternal:') ? ExternalLink : KeyRound);

const DEFAULT_TEXT: Record<PermissionDefault, string> = { ask: 'Ask', allow: 'Allow', block: 'Block' };
const DECISION_TEXT: Record<Decision, string> = { allow: 'Allow', block: 'Block' };
/** A row that cannot be changed: what it is. */
const FIXED_TEXT: Record<PermissionDefault, string> = { ask: 'Asks', allow: 'Allowed', block: 'Blocked' };

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function SiteSettings() {
  const origin = siteSettingsOriginOf(window.location.hash);
  // A store reconciled by permission key: a reload keeps the rows, and the focus in their selects.
  const [state, setState] = createStore<{ details: SiteDetails | null }>({ details: null });
  const details = () => state.details;
  const [failed, setFailed] = createSignal(!origin);
  /** What the last button did, under the buttons. */
  const [status, setStatus] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  async function load() {
    if (!origin) return;
    try {
      const next = await window.browserAPI.siteDetails(origin);
      setState('details', reconcile(next, { key: 'key' }));
      setFailed(!next);
    } catch (err) {
      console.warn('[SiteSettings] failed to load', err);
      setFailed(true);
    }
  }

  onMount(() => {
    void load();
    // A prompt answered in another tab, or Settings → Site Permissions
    window.browserAPI.onPermissionsChanged(() => void load());
    // Cookies the site set meanwhile
    window.addEventListener('focus', () => void load());
  });

  const setData = (data: SiteDataInfo | null) => {
    if (state.details) setState('details', 'data', data);
  };

  async function clear(kinds: SiteDataKind[], ask: string | null, done: (before: SiteDataInfo, after: SiteDataInfo) => string) {
    // A copy: the store's object would read the new values once they arrive
    const data = details()?.data;
    const before = data ? { ...data } : null;
    if (!origin || !before || busy()) return;
    if (ask && !confirm(ask)) return;
    setBusy(true);
    setStatus('');
    try {
      const after = await window.browserAPI.siteClear(origin, kinds);
      if (after) {
        setData(after);
        setStatus(done(before, after));
      }
    } catch (err) {
      console.warn('[SiteSettings] clearing failed', err);
      setStatus('Could not clear the data.');
    } finally {
      setBusy(false);
    }
  }

  const deletedCookies = (before: SiteDataInfo, after: SiteDataInfo) =>
    `Deleted ${plural(Math.max(0, before.cookies - after.cookies), 'cookie', 'cookies')}`;

  const clearCookies = () => {
    const site = details()!.data!.cookieDomain;
    void clear(['cookies'], `Delete the cookies of ${site} and its subdomains? You will be signed out of it.`,
      (before, after) => `${deletedCookies(before, after)}.`);
  };
  const clearCache = () => void clear(['cache'], null, () => 'Cache cleared.');
  const clearStorage = () =>
    void clear(['storage'], `Delete the data ${details()!.label} keeps in this browser (local storage, IndexedDB, offline files, service workers)?`,
      () => 'Stored data deleted.');
  const clearAll = () => {
    const d = details()!;
    void clear(['cookies', 'cache', 'storage'], `Delete all data of ${d.label}: cookies of ${d.data!.cookieDomain}, cache and stored data? You will be signed out of it.`,
      (before, after) => `${deletedCookies(before, after)}, cleared the cache and stored data.`);
  };

  function resetPermissions() {
    if (origin && confirm(`Reset every permission of ${details()?.label ?? origin}? It will ask again.`)) {
      window.browserAPI.siteResetPermissions(origin);
    }
  }

  const changed = () => details()?.permissions.some((p) => p.decision !== null) ?? false;

  const setDecision = (row: SitePermissionRow, value: string) => {
    if (!origin) return;
    window.browserAPI.permissionsSet(origin, row.key, value === 'allow' || value === 'block' ? value : null);
  };

  return (
    <div class="SiteSettings">
      <div class="SiteSettings__header">
        <span class="SiteSettings__title">Site Settings</span>
        <Show when={details()}>
          <span class="SiteSettings__site" title={details()!.origin}>{details()!.label}</span>
        </Show>
        <div class="SiteSettings__close" title="Close" onClick={() => window.browserAPI.closeCurrentTab()}>
          <X size={18} />
        </div>
      </div>

      <div class="SiteSettings__content">
        <div class="SiteSettings__body">
          <Show when={!failed()} fallback={<p class="SiteSettings__empty">This page has no site settings.</p>}>
            <Show when={details()?.data}>
              {(data) => (
                <section class="SiteSettings__section">
                  <h2 class="SiteSettings__section-title">Data</h2>
                  <div class="SiteSettings__usage">
                    <span class="SiteSettings__usage-item" title={`Cookies of ${data().cookieDomain} and its subdomains`}>
                      <Cookie size={15} />
                      {plural(data().cookies, 'cookie', 'cookies')}
                    </span>
                    <Show when={data().storageBytes !== null}>
                      <span
                        class="SiteSettings__usage-item"
                        title="IndexedDB, Cache Storage, service workers and file systems of this origin"
                      >
                        <Database size={15} />
                        {formatBytes(data().storageBytes!)} stored
                      </span>
                    </Show>
                  </div>
                  <p class="SiteSettings__note">
                    Cookies belong to {data().cookieDomain} and its subdomains, stored data to {details()!.origin}. The
                    cache holds what its server sent: files its pages load from other servers (CDNs) stay.
                  </p>
                  <div class="SiteSettings__actions">
                    <button class="SiteSettings__btn" disabled={busy() || data().cookies === 0} onClick={clearCookies}>
                      Clear Cookies
                    </button>
                    <button
                      class="SiteSettings__btn"
                      disabled={busy()}
                      title={`Files ${details()!.origin} sent, on every site; not those of other servers`}
                      onClick={clearCache}
                    >
                      Clear Cache
                    </button>
                    <button class="SiteSettings__btn" disabled={busy()} onClick={clearStorage}>
                      Clear Stored Data
                    </button>
                    <button class="SiteSettings__btn --danger" disabled={busy()} onClick={clearAll}>
                      Delete All Site Data
                    </button>
                  </div>
                  <Show when={status()}>
                    <p class="SiteSettings__status">{status()}</p>
                  </Show>
                </section>
              )}
            </Show>

            <Show when={details()}>
              <section class="SiteSettings__section">
                <div class="SiteSettings__section-head">
                  <h2 class="SiteSettings__section-title">Permissions</h2>
                  <button class="SiteSettings__btn --ghost" disabled={!changed()} onClick={resetPermissions}>
                    Reset Permissions
                  </button>
                </div>
                <div class="SiteSettings__perms">
                  <For each={details()!.permissions}>
                    {(row) => {
                      const Icon = iconOf(row.key);
                      return (
                        <div class={`SiteSettings__perm${row.choices.length === 0 ? ' --fixed' : ''}`}>
                          <Icon size={18} class="SiteSettings__perm-icon" />
                          <div class="SiteSettings__perm-text">
                            <div class="SiteSettings__perm-title">
                              {row.title}
                              <Show when={row.decision !== null && !row.remembered}>
                                <span class="SiteSettings__tag" title="Decided with “Remember” unchecked">until quit</span>
                              </Show>
                            </div>
                            <div class="SiteSettings__perm-desc">{row.description}</div>
                          </div>
                          <Show
                            when={row.choices.length > 0}
                            fallback={<span class="SiteSettings__perm-fixed">{FIXED_TEXT[row.default]}</span>}
                          >
                            <select
                              class={`SiteSettings__select${row.decision ? ` --${row.decision}` : ''}`}
                              value={row.decision ?? 'default'}
                              onChange={(e) => setDecision(row, e.currentTarget.value)}
                            >
                              <option value="default">{DEFAULT_TEXT[row.default]} (default)</option>
                              <For each={row.choices}>
                                {(choice) => <option value={choice}>{DECISION_TEXT[choice]}</option>}
                              </For>
                            </select>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </section>
            </Show>
          </Show>
        </div>
      </div>
    </div>
  );
}
