import { Component, createMemo, createSignal, For, onMount, Show } from 'solid-js';
import { Bookmark, Check, KeyRound, ShieldBan, X } from 'lucide-solid';
import type { ExtensionDetails } from '../../../preload/preload-ui';
import './Recommendations.css';

/*
 * Extensions recommended on browser://home for what Sygn leaves out on purpose:
 * bookmarks, saved passwords and ad blocking. "Add" opens the extension's Web Store page, whose
 * install goes through electron-chrome-web-store; the card follows installs, removals
 * and on/off through `extensions:changed`. A card's ✕ adds its ID to the
 * `hiddenRecommendations` setting; browser://settings → General shows them again.
 */

const CHROME_WEB_STORE_URL = 'https://chromewebstore.google.com/';
const HIDDEN_SETTING = 'hiddenRecommendations';

interface Recommendation {
  /** Chrome Web Store ID */
  id: string;
  name: string;
  /** What it stands in for */
  topic: string;
  description: string;
  icon: typeof Bookmark;
}

const RECOMMENDATIONS: Recommendation[] = [
  {
    id: 'ldgfbffkinooeloadekpmfoklnobpien',
    name: 'Raindrop.io',
    topic: 'Bookmarks',
    description: 'Sygn has no bookmarks. Save, tag and search pages, synced across devices.',
    icon: Bookmark,
  },
  {
    id: 'nngceckbapebfimnlniiiahkandclblb',
    name: 'Bitwarden',
    topic: 'Passwords',
    description: 'Sygn does not keep passwords. An open-source vault, synced across devices.',
    icon: KeyRound,
  },
  {
    // Full uBlock Origin is MV2, gone from the Web Store, and installChromeWebStore takes MV3 only.
    // Its static filter lists block nothing until electron#55729 lands (docs/EXTENSIONS.md, Known gaps)
    id: 'ddkjiahejlhfcafbddmgiahcphecmpfh',
    name: 'uBlock Origin Lite',
    topic: 'Ad blocking',
    description: 'Sygn blocks no ads. Filter lists against ads, trackers and malware sites.',
    icon: ShieldBan,
  },
];

export const Recommendations: Component = () => {
  // Both undefined until the first answer: nothing is drawn that might vanish a moment later
  const [installed, setInstalled] = createSignal<Map<string, ExtensionDetails>>();
  const [hidden, setHidden] = createSignal<string[]>();

  async function loadInstalled() {
    try {
      const list = await window.browserAPI.extensionsInstalled();
      setInstalled(new Map(list.map((e) => [e.id, e])));
    } catch (err) {
      console.warn('[Recommendations] Failed to load installed extensions', err);
      setInstalled(new Map());
    }
  }

  async function loadHidden() {
    try {
      const value = (await window.browserAPI.settingsGet())[HIDDEN_SETTING];
      setHidden(Array.isArray(value) ? value : []);
    } catch (err) {
      console.warn('[Recommendations] Failed to load settings', err);
      setHidden([]);
    }
  }

  onMount(() => {
    window.browserAPI.onExtensionsChanged(() => void loadInstalled());
    window.browserAPI.onSettingChanged((key, value) => {
      if (key === HIDDEN_SETTING && Array.isArray(value)) setHidden(value);
    });
    // "Reset all settings" sends nothing
    window.addEventListener('focus', () => {
      void loadInstalled();
      void loadHidden();
    });
    void loadInstalled();
    void loadHidden();
  });

  const visible = createMemo(() => {
    const ids = hidden();
    return ids ? RECOMMENDATIONS.filter((r) => !ids.includes(r.id)) : [];
  });

  const hide = (id: string) => {
    const ids = [...(hidden() ?? []), id];
    setHidden(ids);
    window.browserAPI.settingsSet(HIDDEN_SETTING, ids);
  };

  return (
    <Show when={visible().length > 0}>
      <section class="Recommendations">
        <h2 class="Recommendations__title">Recommended extensions</h2>
        <div class="Recommendations__list">
          <For each={visible()}>
            {(rec) => (
              <RecommendationCard
                rec={rec}
                details={installed()?.get(rec.id)}
                loaded={!!installed()}
                onChange={loadInstalled}
                onHide={() => hide(rec.id)}
              />
            )}
          </For>
        </div>
      </section>
    </Show>
  );
};

const RecommendationCard: Component<{
  rec: Recommendation;
  details: ExtensionDetails | undefined;
  loaded: boolean;
  onChange: () => Promise<void>;
  onHide: () => void;
}> = (props) => {
  const [busy, setBusy] = createSignal(false);
  const Icon = props.rec.icon;

  const turnOn = async () => {
    setBusy(true);
    try {
      await window.browserAPI.extensionsSetEnabled(props.rec.id, true);
    } catch (err) {
      console.warn('[Recommendations] Failed to turn on', props.rec.name, err);
    } finally {
      setBusy(false);
      void props.onChange();
    }
  };

  return (
    <div class="Recommendations__card">
      <div class="Recommendations__icon">
        <Icon size={18} />
      </div>
      <div class="Recommendations__heading">
        <div class="Recommendations__name">{props.rec.name}</div>
        <div class="Recommendations__topic">{props.rec.topic}</div>
      </div>
      <div class="Recommendations__action">
        <Show when={props.loaded}>
          <Show
            when={props.details}
            fallback={
              <button
                class="Recommendations__btn"
                title="Open in the Chrome Web Store"
                onClick={() => window.browserAPI.openUrl(`${CHROME_WEB_STORE_URL}detail/${props.rec.id}`)}
              >
                Add
              </button>
            }
          >
            {(details) => (
              <Show
                when={details().enabled}
                fallback={
                  <button class="Recommendations__btn" disabled={busy()} title="Installed but off" onClick={turnOn}>
                    Turn on
                  </button>
                }
              >
                <button
                  class="Recommendations__installed"
                  title="Manage in browser://extensions"
                  onClick={() => window.browserAPI.openUrl('browser://extensions')}
                >
                  <Check size={13} />
                  Installed
                </button>
              </Show>
            )}
          </Show>
        </Show>
      </div>
      <button
        class="Recommendations__hide"
        title="Hide (Settings → General shows it again)"
        aria-label={`Hide ${props.rec.name}`}
        onClick={() => props.onHide()}
      >
        <X size={14} />
      </button>
      <p class="Recommendations__description">{props.rec.description}</p>
    </div>
  );
};
