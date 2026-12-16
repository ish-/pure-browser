import { createSignal, createMemo, createEffect, onMount, onCleanup, For, Show } from 'solid-js';
import { Puzzle, Store } from 'lucide-solid';
import type { BrowserActionState, ExtensionActionState, ExtensionInfo } from '../../../preload/preload-ui';
import './Extensions.css';

const CHROME_WEB_STORE_URL = 'https://chromewebstore.google.com/';
/** browserAction APIs take a session partition; '_self' is the overlay's own (default) session. */
const PARTITION = '_self';

type Row =
  | { kind: 'extension'; ext: ExtensionInfo; action?: ExtensionActionState }
  | { kind: 'store' };

function iconUrl(id: string, tabId: number | undefined, modified?: number) {
  const params = new URLSearchParams({ tabId: `${tabId ?? -1}`, partition: PARTITION });
  if (modified) params.append('t', `${modified}`);
  return `crx://extension-icon/${id}/32/2?${params}`;
}

export function Extensions() {
  const [extensions, setExtensions] = createSignal<ExtensionInfo[]>([]);
  const [actionState, setActionState] = createSignal<BrowserActionState>({ actions: [] });
  const [query, setQuery] = createSignal('');
  const [selectedIndex, setSelectedIndex] = createSignal(0);
  /** Extension id waiting for a second ⌘⌫ to confirm removal. */
  const [pendingRemoval, setPendingRemoval] = createSignal<string | null>(null);
  let rootRef: HTMLDivElement | undefined;
  let inputRef: HTMLInputElement | undefined;
  let listRef: HTMLUListElement | undefined;

  const actionFor = (id: string) => actionState().actions.find((a) => a.id === id);

  /** Per-tab action values (title, badge, popup) override the extension-wide ones. */
  const tabValue = <K extends 'title' | 'popup' | 'text' | 'color' | 'iconModified'>(action: ExtensionActionState | undefined, key: K) => {
    if (!action) return undefined;
    const tabId = actionState().activeTabId;
    const perTab = tabId !== undefined ? action.tabs?.[tabId]?.[key] : undefined;
    return perTab ?? action[key];
  };

  const rows = createMemo<Row[]>(() => {
    const q = query().trim().toLowerCase();
    const items = extensions()
      .filter((ext) => !q || ext.name.toLowerCase().includes(q))
      .map((ext): Row => ({ kind: 'extension', ext, action: actionFor(ext.id) }))
      .sort((a, b) => {
        if (a.kind !== 'extension' || b.kind !== 'extension') return 0;
        if (a.ext.hasAction !== b.ext.hasAction) return a.ext.hasAction ? -1 : 1;
        return a.ext.name.localeCompare(b.ext.name);
      });
    return [...items, { kind: 'store' }];
  });

  const refreshActions = async () => {
    try {
      const state = await window.browserAction?.getState(PARTITION);
      if (state) setActionState(state);
    } catch (err) {
      console.error('[Extensions] browserAction.getState failed', err);
    }
  };

  const activate = (row: Row) => {
    if (row.kind === 'store') {
      window.browserAPI?.openUrl(CHROME_WEB_STORE_URL);
      return;
    }
    if (!row.ext.hasAction) return;
    const popup = tabValue(row.action, 'popup');
    if (popup) {
      // A window that opens where the palette is: below its top-left corner.
      const rect = rootRef?.getBoundingClientRect();
      const anchorRect = { x: rect?.left ?? 0, y: (rect?.top ?? 0) - 5, width: 0, height: 0 };
      window.browserAPI?.extensionsOpenPopup(row.ext.id, popup, anchorRect, 'bottom right');
      return;
    }
    // No popup: the click goes to chrome.action.onClicked.
    window.browserAction?.activate(PARTITION, {
      eventType: 'click',
      extensionId: row.ext.id,
      tabId: actionState().activeTabId ?? -1,
      anchorRect: { x: 0, y: 0, width: 0, height: 0 },
    });
    window.browserAPI?.hideUi();
  };

  const remove = async (row: Row) => {
    if (row.kind !== 'extension') return;
    if (pendingRemoval() !== row.ext.id) {
      setPendingRemoval(row.ext.id);
      return;
    }
    setPendingRemoval(null);
    const next = await window.browserAPI?.extensionsRemove(row.ext.id);
    if (next) setExtensions(next);
    await refreshActions();
    setSelectedIndex((i) => Math.min(i, rows().length - 1));
  };

  onMount(async () => {
    inputRef?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setPendingRemoval(null);
        setSelectedIndex((i) => Math.min(i + 1, rows().length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setPendingRemoval(null);
        setSelectedIndex((i) => Math.max(i - 1, 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const row = rows()[selectedIndex()];
        if (row) activate(row);
      } else if (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        const row = rows()[selectedIndex()];
        if (row) remove(row);
      }
    };

    const onUpdate = (state: BrowserActionState) => setActionState(state);
    window.browserAction?.addEventListener('update', onUpdate);
    window.browserAction?.addObserver(PARTITION);
    window.addEventListener('keydown', handleKeyDown);
    onCleanup(() => {
      window.removeEventListener('keydown', handleKeyDown);
      window.browserAction?.removeEventListener('update', onUpdate);
      window.browserAction?.removeObserver(PARTITION);
    });

    const list = await window.browserAPI?.extensionsList();
    if (list) setExtensions(list);
    await refreshActions();
  });

  // Keep the selected row visible
  createEffect(() => {
    const el = listRef?.children[selectedIndex()] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  });

  return (
    <div class="Extensions" ref={rootRef} onClick={(e) => e.stopPropagation()}>
      <div class="Extensions__header">
        <Puzzle class="Extensions__icon" size={20} />
        <input
          ref={inputRef}
          type="text"
          class="Extensions__input"
          placeholder="Extensions…"
          value={query()}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            setSelectedIndex(0);
            setPendingRemoval(null);
          }}
        />
      </div>

      <ul class="Extensions__list" ref={listRef}>
        <For each={rows()}>
          {(row, index) => (
            <li
              class={`Extensions__item ${index() === selectedIndex() ? '--selected' : ''} ${
                row.kind === 'extension' && !row.ext.hasAction ? '--inert' : ''
              }`}
              onMouseEnter={() => setSelectedIndex(index())}
              onClick={(e) => {
                e.stopPropagation();
                activate(row);
              }}
            >
              <Show
                when={row.kind === 'extension' ? row : undefined}
                fallback={
                  <>
                    <div class="Extensions__item-icon">
                      <Store size={16} />
                    </div>
                    <div class="Extensions__item-content">
                      <span class="Extensions__item-title">Get extensions…</span>
                      <span class="Extensions__item-meta">Chrome Web Store</span>
                    </div>
                  </>
                }
              >
                {(ext) => {
                  const [iconFailed, setIconFailed] = createSignal(false);
                  const badge = () => tabValue(ext().action, 'text');
                  return (
                    <>
                      <div class="Extensions__item-icon">
                        <Show when={!iconFailed()} fallback={<Puzzle size={16} />}>
                          <img
                            src={iconUrl(ext().ext.id, actionState().activeTabId, tabValue(ext().action, 'iconModified'))}
                            alt=""
                            onError={() => setIconFailed(true)}
                          />
                        </Show>
                        <Show when={badge()}>
                          <span class="Extensions__badge" style={{ 'background-color': tabValue(ext().action, 'color') || '#666' }}>
                            {badge()}
                          </span>
                        </Show>
                      </div>
                      <div class="Extensions__item-content">
                        <span class="Extensions__item-title">{tabValue(ext().action, 'title') || ext().ext.name}</span>
                        <span class="Extensions__item-meta">
                          <Show
                            when={pendingRemoval() === ext().ext.id}
                            fallback={<>{ext().ext.version}{ext().ext.hasAction ? '' : ' · no action'}</>}
                          >
                            <span class="Extensions__confirm">Press ⌘⌫ again to remove</span>
                          </Show>
                        </span>
                      </div>
                    </>
                  );
                }}
              </Show>
            </li>
          )}
        </For>
      </ul>

      <div class="Extensions__footer">
        <span><kbd>↵</kbd> open</span>
        <span><kbd>⌘⌫</kbd> remove</span>
        <span><kbd>esc</kbd> close</span>
      </div>
    </div>
  );
}
