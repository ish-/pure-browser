import { createSignal, createMemo, onMount, onCleanup, For, Show } from 'solid-js';
import { MoreVertical, Plus, Puzzle } from 'lucide-solid';
import {
  BUILTIN_SEARCH_ENGINES, MIXED_MIN_RUN, engineProblems, extensionKeywordProblem, findKeyword, newEngineId,
  type EngineField, type ExtensionKeyword, type KeywordTrigger, type SearchEngine,
} from '@/shared/searchEngines';
import { PARTITION } from '@/renderer/components/Extensions/extensionActions';
import type { ContextMenuItem } from '@/preload/preload-ui';
import { Marked, Row, SearchGroup, SearchUnit } from '@/renderer/components/Settings/settingsSearch';
import './SearchEngines.css';

/** The extension's icon; a puzzle piece for one without. */
function ExtensionIcon(props: { id: string }) {
  const [failed, setFailed] = createSignal(false);
  return (
    <Show when={!failed()} fallback={<Puzzle class="SearchEngines__ext-icon" size={16} />}>
      <img class="SearchEngines__ext-icon" src={extensionIcon(props.id)} alt="" onError={() => setFailed(true)} />
    </Show>
  );
}

/** The settings this section edits (src/shared/searchEngines.ts). */
export interface SearchSettings {
  searchEngines: SearchEngine[];
  defaultSearchEngine: string;
  searchKeywordTrigger: KeywordTrigger;
  searchExtensionKeywords: Record<string, string>;
  searchSuggestions: boolean;
}

type Draft = { name: string; keyword: string; url: string; suggestUrl: string };

/** The same columns in every table of the section, so that they line up. */
const Columns = () => (
  <colgroup>
    <col class="SearchEngines__col --name" />
    <col class="SearchEngines__col --keyword" />
    <col />
    <col class="SearchEngines__col --menu" />
  </colgroup>
);

/** Listed under Search engines; the rest, Wikipedia and what the user adds, under Site search. */
const BUILTIN_IDS = new Set(BUILTIN_SEARCH_ENGINES.map((e) => e.id));
const extensionIcon = (id: string) =>
  `crx://extension-icon/${id}/32/2?${new URLSearchParams({ tabId: '-1', partition: PARTITION })}`;

/**
 * browser://settings → Search Engines, as Chrome's Manage search engines and site search: the
 * default engine, the key that goes into a shortcut, the engines (Chrome's own, then the sites the
 * user added, Site search) with Make Default / Edit / Delete in a row's menu and an editor for Add
 * and Edit, and the shortcuts extensions add (chrome.omnibox, src/main/extensionOmnibox.ts), which
 * may be changed or taken away: an extension without one suggests in every search. The page's search
 * (settingsSearch.tsx) finds the settings, and engines and extensions by name, shortcut and URL.
 */
export function SearchEngines(props: {
  settings: SearchSettings;
  update: <K extends keyof SearchSettings>(key: K, value: SearchSettings[K]) => void;
}) {
  /** As main lists them; their shortcuts as in `searchExtensionKeywords` are `extensions()`. */
  const [listed, setListed] = createSignal<ExtensionKeyword[]>([]);
  /** The engine being edited, `null` for a new one; closed while undefined. */
  const [editing, setEditing] = createSignal<SearchEngine | null | undefined>(undefined);
  /** The extension whose shortcut is being edited. */
  const [editingExt, setEditingExt] = createSignal<ExtensionKeyword>();

  const ownKeywords = () => props.settings.searchExtensionKeywords ?? {};
  const extensions = createMemo(() =>
    listed().map((ext) => {
      const own = ownKeywords()[ext.extensionId];
      return { ...ext, keyword: typeof own === 'string' ? own : ext.defaultKeyword };
    }),
  );

  const engines = () => props.settings.searchEngines;
  const builtin = createMemo(() => engines().filter((e) => BUILTIN_IDS.has(e.id)));
  const siteSearch = createMemo(() => engines().filter((e) => !BUILTIN_IDS.has(e.id)));

  // Extensions come and go while the page is open: asked again whenever it is shown.
  const loadExtensions = () => window.browserAPI?.searchEngines?.().then((info) => setListed(info.extensions), () => {});
  onMount(() => {
    void loadExtensions();
    window.addEventListener('focus', loadExtensions);
    onCleanup(() => window.removeEventListener('focus', loadExtensions));
  });

  function save(draft: Draft) {
    const engine = { name: draft.name.trim(), keyword: draft.keyword.trim(), url: draft.url.trim(), suggestUrl: draft.suggestUrl.trim() };
    const current = editing();
    props.update(
      'searchEngines',
      current ? engines().map((e) => (e.id === current.id ? { ...e, ...engine } : e)) : [...engines(), { id: newEngineId(engines()), ...engine }],
    );
    setEditing(undefined);
  }

  function remove(engine: SearchEngine) {
    if (engine.id === props.settings.defaultSearchEngine) return;
    if (!confirm(`Delete ${engine.name}? Its shortcut “${engine.keyword}” stops working.`)) return;
    props.update('searchEngines', engines().filter((e) => e.id !== engine.id));
  }

  /** The row's menu, from its ⋮ button or a right click. */
  async function rowMenu(engine: SearchEngine, e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const isDefault = engine.id === props.settings.defaultSearchEngine;
    const items: ContextMenuItem[] = [
      { id: 'default', label: 'Make Default', enabled: !isDefault },
      { id: 'edit', label: 'Edit…' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete', enabled: !isDefault },
    ];
    const choice = await window.browserAPI?.showContextMenu(items);
    if (choice === 'default') props.update('defaultSearchEngine', engine.id);
    else if (choice === 'edit') setEditing(engine);
    else if (choice === 'delete') remove(engine);
  }

  /** Set an extension's shortcut; its manifest's own drops the setting, `''` is none. */
  function setExtensionKeyword(ext: ExtensionKeyword, keyword: string) {
    const { [ext.extensionId]: _, ...rest } = ownKeywords();
    props.update('searchExtensionKeywords', keyword === ext.defaultKeyword ? rest : { ...rest, [ext.extensionId]: keyword });
  }

  async function extensionMenu(ext: ExtensionKeyword, e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const items: ContextMenuItem[] = [
      { id: 'edit', label: 'Edit Shortcut…' },
      { id: 'reset', label: `Use Its Own Shortcut, “${ext.defaultKeyword}”`, enabled: ext.keyword !== ext.defaultKeyword },
      { id: 'none', label: 'Suggest in Every Search', enabled: ext.keyword !== '' },
      { type: 'separator' },
      { id: 'manage', label: 'Manage Extension' },
    ];
    const choice = await window.browserAPI?.showContextMenu(items);
    if (choice === 'edit') setEditingExt(ext);
    else if (choice === 'reset') setExtensionKeyword(ext, ext.defaultKeyword);
    else if (choice === 'none') setExtensionKeyword(ext, '');
    else if (choice === 'manage') window.browserAPI?.openUrl?.('browser://extensions');
  }

  /** Hidden while a search finds none of its rows; its head too, for the table it heads. */
  const EngineTable = (tableProps: { engines: SearchEngine[]; shown: boolean }) => (
    <table class="SearchEngines__table" classList={{ '--no-hits': !tableProps.shown }}>
      <Columns />
      <thead>
        <tr>
          <th class="SearchEngines__head">Name</th>
          <th class="SearchEngines__head">Shortcut</th>
          <th class="SearchEngines__head">URL</th>
          <th class="SearchEngines__head" />
        </tr>
      </thead>
      <tbody>
        <For each={tableProps.engines}>
          {(engine) => (
            <SearchUnit texts={[engine.name, engine.keyword, engine.url]}>
              <tr class="SearchEngines__row" onContextMenu={(e) => rowMenu(engine, e)} onDblClick={() => setEditing(engine)}>
                <td class="SearchEngines__name">
                  {engine.name}
                  <Show when={engine.id === props.settings.defaultSearchEngine}>
                    <span class="SearchEngines__tag">Default</span>
                  </Show>
                </td>
                <td class="SearchEngines__cell">
                  <kbd class="SearchEngines__keyword">{engine.keyword}</kbd>
                </td>
                <td class="SearchEngines__url" title={engine.url}>{engine.url}</td>
                <td class="SearchEngines__cell --menu">
                  <button class="SearchEngines__menu" title="Make default, edit, delete" onClick={(e) => rowMenu(engine, e)}>
                    <MoreVertical size={14} />
                  </button>
                </td>
              </tr>
            </SearchUnit>
          )}
        </For>
      </tbody>
    </table>
  );

  return (
    <div class="SearchEngines">
      <Row label="Search engine" desc="Searches what you type in the omnibar, unless it is an address">
        <select
          class="Settings__select"
          value={props.settings.defaultSearchEngine}
          onChange={(e) => props.update('defaultSearchEngine', e.currentTarget.value)}
        >
          <For each={engines()}>{(engine) => <option value={engine.id}>{engine.name}</option>}</For>
        </select>
      </Row>

      <Row
        label="Use a shortcut with"
        desc={
          'The key typed after a shortcut in the omnibar: “wi”, then Tab, searches Wikipedia for what comes next. With Space ' +
          'too, a first word that happens to be a shortcut (“go home”) searches with its engine, also in the tab search.'
        }
      >
        <select
          class="Settings__select"
          value={props.settings.searchKeywordTrigger}
          onChange={(e) => props.update('searchKeywordTrigger', e.currentTarget.value as KeywordTrigger)}
        >
          <option value="tab">Tab</option>
          <option value="space">Space or Tab</option>
        </select>
      </Row>

      <Row
        label="Search suggestions"
        desc="Suggests searches as you type in the omnibar. What you type, unless it is an address, goes to the search engine, without your cookies."
      >
        <div
          class={`Settings__toggle${props.settings.searchSuggestions ? ' --on' : ''}`}
          role="switch"
          aria-checked={props.settings.searchSuggestions}
          onClick={() => props.update('searchSuggestions', !props.settings.searchSuggestions)}
        />
      </Row>

      <SearchGroup title="Search engines">
        {(group) => (
          <>
            <Show when={group.shown()}>
              <h4 class="SearchEngines__title"><Marked text="Search engines" ranges={group.titleRanges()} /></h4>
              <p class="SearchEngines__intro">
                To search with another engine than the default, type its shortcut in the omnibar, then{' '}
                {props.settings.searchKeywordTrigger === 'space' ? 'Space or Tab' : 'Tab'}, then what to search for.
              </p>
            </Show>
            <EngineTable engines={builtin()} shown={group.shown()} />
          </>
        )}
      </SearchGroup>

      <SearchGroup title="Site search">
        {(group) => (
          <>
            <Show when={group.shown()}>
              <div class="SearchEngines__title-row">
                <h4 class="SearchEngines__title"><Marked text="Site search" ranges={group.titleRanges()} /></h4>
                <button class="Settings__btn Settings__btn--primary SearchEngines__add" onClick={() => setEditing(null)}>
                  <Plus size={14} />
                  Add
                </button>
              </div>
            </Show>
            <Show
              when={siteSearch().length > 0}
              fallback={
                <Show when={group.shown()}>
                  <p class="SearchEngines__empty">Add a site's search to search it from the omnibar: its shortcut, then what to search for.</p>
                </Show>
              }
            >
              <EngineTable engines={siteSearch()} shown={group.shown()} />
            </Show>
          </>
        )}
      </SearchGroup>

      <SearchGroup title="Extensions">
        {(group) => (
          <>
            <Show when={group.shown()}>
              <h4 class="SearchEngines__title"><Marked text="Extensions" ranges={group.titleRanges()} /></h4>
              <p class="SearchEngines__intro">
                Some extensions add a shortcut of their own: what you type after it goes to the extension, which suggests what to open.
                Without a shortcut, an extension suggests in every search of {MIXED_MIN_RUN} or more letters.
              </p>
            </Show>
            <Show
              when={extensions().length > 0}
              fallback={
                <Show when={group.shown()}>
                  <p class="SearchEngines__empty">None of your extensions adds one.</p>
                </Show>
              }
            >
              <table class="SearchEngines__table" classList={{ '--no-hits': !group.shown() }}>
                <Columns />
                <tbody>
                  <For each={extensions()}>
                    {(ext) => (
                      <SearchUnit texts={[ext.name, ext.keyword]}>
                        <tr class="SearchEngines__row" onContextMenu={(e) => extensionMenu(ext, e)} onDblClick={() => setEditingExt(ext)}>
                          <td class="SearchEngines__name">
                            <span class="SearchEngines__ext">
                              <ExtensionIcon id={ext.extensionId} />
                              {ext.name}
                            </span>
                          </td>
                          <td class="SearchEngines__cell">
                            <Show when={ext.keyword} fallback={<span class="SearchEngines__none">None</span>}>
                              <kbd class="SearchEngines__keyword">{ext.keyword}</kbd>
                            </Show>
                          </td>
                          <td class="SearchEngines__cell">
                            <Show
                              when={findKeyword(ext.keyword, engines())}
                              fallback={
                                <Show when={!ext.keyword}>
                                  <span class="SearchEngines__hint">Suggests in every search</span>
                                </Show>
                              }
                            >
                              {(engine) => <span class="SearchEngines__note">{engine().name} has it too, and wins</span>}
                            </Show>
                          </td>
                          <td class="SearchEngines__cell --menu">
                            <button class="SearchEngines__menu" title="Edit shortcut, manage extension" onClick={(e) => extensionMenu(ext, e)}>
                              <MoreVertical size={14} />
                            </button>
                          </td>
                        </tr>
                      </SearchUnit>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
          </>
        )}
      </SearchGroup>

      <Show when={editing() !== undefined}>
        <EngineEditor
          engine={editing() ?? null}
          others={[
            ...engines().filter((e) => e.id !== editing()?.id),
            ...extensions(),
          ]}
          onSave={save}
          onCancel={() => setEditing(undefined)}
        />
      </Show>

      <Show when={editingExt()}>
        {(ext) => (
          <ShortcutEditor
            extension={ext()}
            trigger={props.settings.searchKeywordTrigger}
            others={[...engines(), ...extensions().filter((x) => x.extensionId !== ext().extensionId)]}
            onSave={(keyword) => {
              setExtensionKeyword(ext(), keyword);
              setEditingExt(undefined);
            }}
            onCancel={() => setEditingExt(undefined)}
          />
        )}
      </Show>
    </div>
  );
}

/** Escape closes a dialog of the page. */
function closeOnEscape(onCancel: () => void) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };
  window.addEventListener('keydown', onKey);
  onCleanup(() => window.removeEventListener('keydown', onKey));
}

/** An extension's shortcut: another one, or none, so that it suggests in every search. */
function ShortcutEditor(props: {
  extension: ExtensionKeyword;
  trigger: KeywordTrigger;
  others: { name: string; keyword: string }[];
  onSave: (keyword: string) => void;
  onCancel: () => void;
}) {
  // The current shortcut; with none, the field is empty.
  const [keyword, setKeyword] = createSignal(props.extension.keyword);
  const problem = createMemo(() => extensionKeywordProblem(keyword(), props.others));
  let inputRef: HTMLInputElement | undefined;

  onMount(() => {
    inputRef?.select();
    closeOnEscape(props.onCancel);
  });

  return (
    <div class="SearchEngines__backdrop" onClick={(e) => e.target === e.currentTarget && props.onCancel()}>
      <form
        class="SearchEngines__dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem()) props.onSave(keyword().trim());
        }}
      >
        <h3 class="SearchEngines__dialog-title">
          <span class="SearchEngines__ext">
            <ExtensionIcon id={props.extension.extensionId} />
            {props.extension.name}
          </span>
        </h3>
        <label class="SearchEngines__field">
          <span class="SearchEngines__label">Shortcut</span>
          <input
            ref={inputRef}
            class={`SearchEngines__input --mono${problem() ? ' --invalid' : ''}`}
            type="text"
            spellcheck={false}
            placeholder="None"
            value={keyword()}
            onInput={(e) => setKeyword(e.currentTarget.value)}
          />
          <span class="SearchEngines__error">{problem() ?? ''}</span>
        </label>
        <p class="SearchEngines__help">
          {keyword().trim()
            ? `Type “${keyword().trim()}”, then ${props.trigger === 'space' ? 'Space or Tab' : 'Tab'}, then what to search for: ${props.extension.name} suggests.`
            : `Without a shortcut, ${props.extension.name} suggests in every search of ${MIXED_MIN_RUN} or more letters that is no address.`}{' '}
          Its own is “{props.extension.defaultKeyword}”.
        </p>
        <div class="SearchEngines__dialog-buttons">
          <button type="button" class="Settings__btn Settings__btn--ghost" onClick={() => props.onCancel()}>
            Cancel
          </button>
          <button type="submit" class="Settings__btn SearchEngines__save" disabled={!!problem()}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}

/** Chrome's Add / Edit search engine dialog: Name, Shortcut, URL with %s in place of query. */
function EngineEditor(props: {
  engine: SearchEngine | null;
  others: { name: string; keyword: string }[];
  onSave: (draft: Draft) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = createSignal<Draft>({
    name: props.engine?.name ?? '',
    keyword: props.engine?.keyword ?? '',
    url: props.engine?.url ?? '',
    suggestUrl: props.engine?.suggestUrl ?? '',
  });
  /** Fields left once: their problems show from then on, as do all of them after Save. */
  const [touched, setTouched] = createSignal<Set<EngineField>>(new Set());
  const problems = createMemo(() => engineProblems(draft(), props.others));
  const valid = () => Object.keys(problems()).length === 0;
  let nameRef: HTMLInputElement | undefined;

  const touch = (field: EngineField) => setTouched((t) => new Set(t).add(field));
  const submit = () => {
    setTouched(new Set<EngineField>(['name', 'keyword', 'url', 'suggestUrl']));
    if (valid()) props.onSave(draft());
  };

  onMount(() => {
    nameRef?.focus();
    closeOnEscape(props.onCancel);
  });

  const Field = (fieldProps: { field: EngineField; label: string; placeholder: string; ref?: (el: HTMLInputElement) => void }) => (
    <label class="SearchEngines__field">
      <span class="SearchEngines__label">{fieldProps.label}</span>
      <input
        ref={fieldProps.ref}
        class={`SearchEngines__input${fieldProps.field === 'name' ? '' : ' --mono'}${touched().has(fieldProps.field) && problems()[fieldProps.field] ? ' --invalid' : ''}`}
        type="text"
        spellcheck={false}
        placeholder={fieldProps.placeholder}
        value={draft()[fieldProps.field]}
        onInput={(e) => setDraft((d) => ({ ...d, [fieldProps.field]: e.currentTarget.value }))}
        onBlur={() => touch(fieldProps.field)}
      />
      <span class="SearchEngines__error">{touched().has(fieldProps.field) ? problems()[fieldProps.field] ?? '' : ''}</span>
    </label>
  );

  return (
    <div class="SearchEngines__backdrop" onClick={(e) => e.target === e.currentTarget && props.onCancel()}>
      <form
        class="SearchEngines__dialog"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h3 class="SearchEngines__dialog-title">{props.engine ? 'Edit search engine' : 'Add search engine'}</h3>
        <Field field="name" label="Name" placeholder="YouTube" ref={(el) => (nameRef = el)} />
        <Field field="keyword" label="Shortcut" placeholder="yt" />
        <Field field="url" label="URL with %s in place of query" placeholder="https://www.youtube.com/results?search_query=%s" />
        <Field
          field="suggestUrl"
          label="Suggestions URL with %s in place of query (optional)"
          placeholder="https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=%s"
        />
        <div class="SearchEngines__dialog-buttons">
          <button type="button" class="Settings__btn Settings__btn--ghost" onClick={() => props.onCancel()}>
            Cancel
          </button>
          <button type="submit" class="Settings__btn SearchEngines__save" disabled={!valid()}>
            {props.engine ? 'Save' : 'Add'}
          </button>
        </div>
      </form>
    </div>
  );
}
