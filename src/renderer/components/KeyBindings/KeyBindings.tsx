import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { RotateCcw, Search, X } from 'lucide-solid';
import {
  COMMANDS,
  CommandId,
  KeyBindingResult,
  commandSpec,
  defaultAccelerator,
  normalizeAccelerator,
} from '@/shared/commands';
import { accelerator } from '@/renderer/keyBindings';
import { formatAccelerator, isMac, keysText } from '@/renderer/components/Hotkeys/hotkeyGroups';
import { searchWords, type WordField } from '@/renderer/search/wordSearch';
import { useSettingsSearch } from '@/renderer/components/Settings/settingsSearch';
import './KeyBindings.css';

/**
 * browser://settings → Keyboard Shortcuts: every command of src/shared/commands.ts with its keys,
 * which a click records anew (src/main/keyBindings.ts holds the keys back from the page and the menu
 * meanwhile). Keys another command had are taken from it; the menu's role keys and the overlays' own
 * keys are refused. Palette-only commands can get keys too. While the page's search (settingsSearch.tsx)
 * has text, it filters the commands instead of the box of their own, which then hides.
 */

const COMMAND_IDS = (Object.keys(COMMANDS) as CommandId[]).filter((id) => !commandSpec(id).macOnly || isMac);
const CATEGORIES = [...new Set(COMMAND_IDS.map((id) => commandSpec(id).category))];

interface Item {
  id: CommandId;
  title: string;
  category: string;
  keys: string;
}

const FIELDS: ReadonlyArray<WordField<Item>> = [
  { text: (item) => item.title },
  { text: (item) => item.category },
  { text: (item) => item.keys },
];

/** Keys differ from the table's (none counts). */
function isChanged(id: CommandId): boolean {
  const now = accelerator(id);
  const def = defaultAccelerator(id, isMac);
  if (!now || !def) return now !== def;
  return normalizeAccelerator(now, isMac) !== normalizeAccelerator(def, isMac);
}

/** Below a row: what setting its keys did, or why it did not. */
interface Note {
  id: CommandId;
  text: string;
  error?: boolean;
}

function Keycaps(props: { accelerator: string }) {
  return (
    <span class="KeyBindings__keycaps">
      <For each={formatAccelerator(props.accelerator)}>{(key) => <kbd class="KeyBindings__key">{key}</kbd>}</For>
    </span>
  );
}

export function KeyBindings() {
  const api = window.browserAPI;
  const [query, setQuery] = createSignal('');
  const search = useSettingsSearch();
  /** The page's search, unless it matches the section's title: then every command shows. */
  const pageQuery = () => (search && !search.whole() ? search.query().trim() : '');
  const [recording, setRecording] = createSignal<CommandId | null>(null);
  const [note, setNote] = createSignal<Note | null>(null);

  const groups = createMemo(() => {
    const items: Item[] = COMMAND_IDS.map((id) => {
      const acc = accelerator(id);
      return { id, title: commandSpec(id).title, category: commandSpec(id).category, keys: acc ? keysText(acc) : '' };
    });
    const q = pageQuery() || query().trim();
    const found = q ? searchWords(items, q, FIELDS) : items;
    return CATEGORIES.map((category) => ({ category, items: found.filter((i) => i.category === category) })).filter(
      (g) => g.items.length > 0,
    );
  });
  const anyChanged = createMemo(() => COMMAND_IDS.some(isChanged));
  search?.add(() => groups().length > 0);

  function report(id: CommandId, keys: string | null, result: KeyBindingResult) {
    const text = keys ? keysText(keys) : '';
    if (result.ok) {
      setNote(result.tookFrom ? { id, text: `${text} was ${commandSpec(result.tookFrom).title}'s, which has no shortcut now` } : null);
    } else if (result.error === 'reserved') {
      setNote({ id, error: true, text: `${text} is ${result.owner}` });
    } else if (result.error === 'modifier') {
      setNote({ id, error: true, text: `${text}: hold ${isMac ? '⌘, ⌃ or ⌥' : 'Ctrl or Alt'} with the key, or use an F key` });
    } else {
      setNote({ id, error: true, text: `${text || 'These keys'} cannot be a shortcut` });
    }
  }

  async function record(id: CommandId) {
    if (!api?.keyBindingRecord || !api.keyBindingSet) return;
    setNote(null);
    setRecording(id);
    const keys = await api.keyBindingRecord();
    // Another row started recording, or this one was cancelled
    if (recording() !== id) return;
    setRecording(null);
    if (!keys) return;
    report(id, keys, await api.keyBindingSet(id, keys));
  }

  function cancel() {
    if (!recording()) return;
    setRecording(null);
    api?.keyBindingRecordCancel?.();
  }

  async function remove(id: CommandId) {
    cancel();
    if (api?.keyBindingSet) report(id, null, await api.keyBindingSet(id, null));
  }

  async function reset(id?: CommandId) {
    cancel();
    if (!api?.keyBindingReset) return;
    const result = await api.keyBindingReset(id);
    if (id) report(id, defaultAccelerator(id, isMac) ?? null, result);
    else setNote(null);
  }

  onMount(() => window.addEventListener('blur', cancel));
  onCleanup(() => {
    window.removeEventListener('blur', cancel);
    cancel();
  });

  return (
    <div class="KeyBindings">
      <Show when={!pageQuery()}>
        <p class="KeyBindings__hint">
          Click a shortcut, then press the new keys; Esc cancels. Keys another command has are moved here. The Edit
          menu's keys ({isMac ? '⌘C, ⌘V, ⌘Z…' : 'Ctrl+C, Ctrl+V, Ctrl+Z…'}), zoom and the keys of the find bar and lists stay
          as they are.
        </p>

        <div class="KeyBindings__toolbar">
          <label class="KeyBindings__search">
            <Search size={14} class="KeyBindings__search-icon" />
            <input
              class="KeyBindings__search-input"
              type="text"
              placeholder="Search commands or keys"
              spellcheck={false}
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
          </label>
          <Show when={anyChanged()}>
            <button class="Settings__btn Settings__btn--ghost" onClick={() => reset()}>
              Reset all
            </button>
          </Show>
        </div>
      </Show>

      <For each={groups()} fallback={<div class="KeyBindings__empty">No commands match</div>}>
        {(group) => (
          <section class="KeyBindings__group">
            <h4 class="KeyBindings__group-title">{group.category}</h4>
            <For each={group.items}>
              {(item) => {
                const keys = () => accelerator(item.id);
                const def = defaultAccelerator(item.id, isMac);
                return (
                  <div class="KeyBindings__item">
                    <div class="KeyBindings__row">
                      <span class="KeyBindings__title">{item.title}</span>
                      <Show when={isChanged(item.id)}>
                        <span class="KeyBindings__default">{def ? `Default ${keysText(def)}` : 'No default'}</span>
                      </Show>
                      <div class="KeyBindings__actions">
                        <Show when={isChanged(item.id)}>
                          <button class="KeyBindings__icon" title="Back to the default" onClick={() => reset(item.id)}>
                            <RotateCcw size={13} />
                          </button>
                        </Show>
                        <Show when={keys() && recording() !== item.id}>
                          <button class="KeyBindings__icon --on-hover" title="Remove the shortcut" onClick={() => remove(item.id)}>
                            <X size={13} />
                          </button>
                        </Show>
                      </div>
                      <button
                        class={`KeyBindings__keys ${recording() === item.id ? '--recording' : ''} ${keys() ? '' : '--none'}`}
                        title={recording() === item.id ? 'Press the new keys, or Esc' : 'Change the shortcut'}
                        onClick={() => (recording() === item.id ? cancel() : record(item.id))}
                      >
                        <Show when={recording() !== item.id} fallback={<span>Press keys…</span>}>
                          <Show when={keys()} fallback={<span>Add</span>}>
                            {(acc) => <Keycaps accelerator={acc()} />}
                          </Show>
                        </Show>
                      </button>
                    </div>
                    <Show when={note()?.id === item.id}>
                      <div class={`KeyBindings__note ${note()!.error ? '--error' : ''}`}>{note()!.text}</div>
                    </Show>
                  </div>
                );
              }}
            </For>
          </section>
        )}
      </For>
    </div>
  );
}
