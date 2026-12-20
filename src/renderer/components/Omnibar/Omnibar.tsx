import { createSignal, onMount, onCleanup, createEffect, For, Show, createMemo, on, batch, untrack } from 'solid-js';
import { Search, Clock, ArrowUpRight, Puzzle } from 'lucide-solid';
import { PAGE_FIELDS, wordIndex, type Ranges } from '@/renderer/search/wordSearch';
import { pageAddress } from '@/renderer/search/pageAddress';
import { DEFAULT_SEARCH, fileUrlOfPath, loadSearchEngines, resolveInput, resolveTyped } from '@/renderer/search/resolveInput';
import { parseDescription, descriptionText, type DescriptionPart } from '@/renderer/search/omniboxDescription';
import {
  MIXED_MIN_RUN, engineHome, engineHost, findKeyword, searchUrl, type ExtensionKeyword, type SearchEngine,
} from '@/shared/searchEngines';
import { PARTITION } from '@/renderer/components/Extensions/extensionActions';
import type { OmniboxAnswer } from '@/preload/preload-ui';
import './Omnibar.css';

interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  visitTime: number;
  visitCount: number;
}

type SuggestResult = NonNullable<OmniboxAnswer['suggestions']>[number];

/**
 * The shortcut the omnibar is in (src/shared/searchEngines.ts): an engine's, whose search the typed
 * text goes to, or an extension's (chrome.omnibox, src/main/extensionOmnibox.ts), which suggests the
 * rows and gets what Enter chooses.
 */
type Keyword = { kind: 'engine'; engine: SearchEngine } | { kind: 'extension'; ext: ExtensionKeyword };

interface Suggestion {
  /** `keyword`: an engine's search; `extension`: an extension's row, the first one the typed text. */
  type: 'history' | 'search' | 'keyword' | 'extension';
  title: string;
  url: string;
  matchIndices?: { title?: Ranges; url?: Ranges };
  /** The second line, when it is not the URL. */
  detail?: string;
  /** An extension's row: the extension, its description, and what Enter hands the extension. */
  extensionId?: string;
  parts?: DescriptionPart[];
  content?: string;
}

/** The same row in another list, so that the selection stays on it when rows come in. */
const rowKey = (s: Suggestion) => `${s.type}\n${s.extensionId ?? ''}\n${s.content ?? s.url}`;

/** At most this many rows of each extension without a shortcut among the others. */
const MIXED_MAX_ROWS = 4;
/** Typing pauses this long before those extensions are asked. */
const MIXED_DELAY_MS = 150;

const isMac = navigator.platform.startsWith('Mac');
/** ⌘ on macOS, Ctrl elsewhere, held with Enter or a click: open in a background tab. */
const wantsBackground = (e: KeyboardEvent | MouseEvent) => (isMac ? e.metaKey : e.ctrlKey);

const keywordName = (k: Keyword) => (k.kind === 'engine' ? k.engine.name : k.ext.name);
const keywordWord = (k: Keyword) => (k.kind === 'engine' ? k.engine.keyword : k.ext.keyword);
const extensionIcon = (id: string) =>
  `crx://extension-icon/${id}/32/2?${new URLSearchParams({ tabId: '-1', partition: PARTITION })}`;

/** The extension's icon; a puzzle piece for one without (crx://extension-icon then answers an empty body). */
function ExtensionIcon(props: { id: string }) {
  const [failed, setFailed] = createSignal(false);
  return (
    <Show when={!failed()} fallback={<Puzzle class="Omnibar__ext-icon" size={16} />}>
      <img class="Omnibar__ext-icon" src={extensionIcon(props.id)} alt="" onError={() => setFailed(true)} />
    </Show>
  );
}

export function Omnibar(props: { initialUrl?: string, intent?: 'new-tab' | 'current-tab' }) {
  const [inputUrl, setInputUrl] = createSignal(props.initialUrl || '');
  const [suggestions, setSuggestions] = createSignal<Suggestion[]>([]);
  const [selectedIndex, setSelectedIndex] = createSignal(-1);
  const [historyEntries, setHistoryEntries] = createSignal<HistoryEntry[]>([]);
  const [search, setSearch] = createSignal(DEFAULT_SEARCH);
  const [keyword, setKeyword] = createSignal<Keyword | null>(null);
  /** An extension's setDefaultSuggestion, and its latest suggestions. */
  const [extDefault, setExtDefault] = createSignal<string | null>(null);
  const [extSuggestions, setExtSuggestions] = createSignal<SuggestResult[]>([]);
  /** Extensions without a shortcut (`searchExtensionKeywords`): id → their rows for the text typed. */
  const [mixed, setMixed] = createSignal<Record<string, SuggestResult[]>>({});
  /** The extension Enter went to: closing the omnibar then is no cancel for it. */
  let entered: string | null = null;
  /** Extensions without a shortcut told of this omnibar's text (onInputStarted), to cancel at the end. */
  const mixedStarted = new Set<string>();
  let inputRef: HTMLInputElement | undefined;
  let listRef: HTMLUListElement | undefined;

  /** The engine or extension whose shortcut `word` is; the engines' come first. */
  const keywordFor = (word: string): Keyword | null => {
    const engine = findKeyword(word, search().engines);
    if (engine) return { kind: 'engine', engine };
    const ext = findKeyword(word, search().extensions);
    return ext ? { kind: 'extension', ext } : null;
  };

  /** Put the caret at `at` once the input shows the new text. */
  const caretTo = (text: string, at: number) => {
    if (!inputRef) return;
    inputRef.value = text;
    inputRef.setSelectionRange(at, at);
  };

  /** Go into a shortcut, `rest` the text after it. An extension hears onInputStarted. */
  const enterKeyword = (k: Keyword, rest: string, caret = rest.length) => {
    batch(() => {
      setKeyword(k);
      setInputUrl(rest);
      setExtDefault(null);
      setExtSuggestions([]);
    });
    caretTo(rest, caret);
    if (k.kind === 'extension') {
      window.browserAPI?.omniboxStart?.(k.ext.extensionId).then((d) => {
        if (d !== null && keyword() === k) setExtDefault(d);
      }, () => {});
    }
  };

  /** Leave the shortcut; an extension hears onInputCancelled. */
  const leaveKeyword = () => {
    const k = keyword();
    if (k?.kind === 'extension') window.browserAPI?.omniboxCancel?.(k.ext.extensionId);
    setKeyword(null);
  };

  /** Backspace at the start: the shortcut becomes text again, the caret right after it. */
  const backOutOfKeyword = () => {
    const k = keyword();
    if (!k) return;
    const word = keywordWord(k);
    const text = inputUrl() ? `${word} ${inputUrl()}` : word;
    leaveKeyword();
    setInputUrl(text);
    caretTo(text, word.length);
  };

  // Load history for suggestions
  onMount(() => {
    createEffect(() => {
      const url = props.initialUrl || '';
      // Only initialUrl reruns this: going into a shortcut must not.
      untrack(() => keyword() && leaveKeyword());
      setInputUrl(url);

      if (inputRef) {
        setTimeout(() => {
          inputRef?.focus();
          if (url) {
            inputRef?.select();
          }
        }, 0);
      }
    });

    // Fetch history entries for autocomplete
    if (window.browserAPI?.historyGetAll) {
      window.browserAPI.historyGetAll().then((entries) => {
        setHistoryEntries(entries);
      });
    }

    loadSearchEngines(setSearch);
  });

  onCleanup(() => {
    const k = keyword();
    if (k?.kind === 'extension' && entered !== k.ext.extensionId) window.browserAPI?.omniboxCancel?.(k.ext.extensionId);
    for (const id of mixedStarted) if (entered !== id) window.browserAPI?.omniboxCancel?.(id);
  });

  // An extension's shortcut: every change of the text goes to it (onInputChanged), as in Chrome not
  // the empty text it starts with. Only the answer to the latest text is taken.
  let inputSeq = 0;
  let sentInput = false;
  createEffect(on([keyword, inputUrl], ([k, text]) => {
    if (k?.kind !== 'extension') {
      sentInput = false;
      return;
    }
    if (!text && !sentInput) return;
    sentInput = true;
    const mine = ++inputSeq;
    window.browserAPI?.omniboxInput?.(k.ext.extensionId, text).then((answer) => {
      if (mine !== inputSeq || keyword() !== k) return;
      if (answer.defaultDescription !== null) setExtDefault(answer.defaultDescription);
      if (answer.suggestions) setExtSuggestions(answer.suggestions);
    }, () => {});
  }));

  // Extensions without a shortcut suggest in every search, as in Chrome those of a shortcut do after
  // it: text with a run of MIXED_MIN_RUN characters that the default engine would search for (no
  // address, path or engine shortcut). Their rows stay until the next answer, so the list does not
  // jump while typing.
  const mixedExtensions = createMemo(() => search().extensions.filter((e) => !e.keyword));
  const mixedQuery = createMemo(() => {
    const text = inputUrl().trim();
    if (keyword() || !mixedExtensions().length || !new RegExp(`\\S{${MIXED_MIN_RUN}}`).test(text)) return null;
    const r = resolveTyped(text, search(), window.browserAPI?.homeDir());
    return r.engine && r.query === text ? text : null;
  });
  let mixedSeq = 0;
  createEffect(on([mixedQuery, mixedExtensions], ([text, exts]) => {
    const mine = ++mixedSeq;
    if (text === null) {
      setMixed({});
      return;
    }
    const timer = setTimeout(() => {
      for (const ext of exts) {
        const id = ext.extensionId;
        if (!mixedStarted.has(id)) {
          mixedStarted.add(id);
          window.browserAPI?.omniboxStart?.(id).catch(() => {});
        }
        window.browserAPI?.omniboxInput?.(id, text).then((answer) => {
          if (mine !== mixedSeq || !answer.suggestions) return;
          setMixed((m) => ({ ...m, [id]: answer.suggestions! }));
        }, () => {});
      }
    }, MIXED_DELAY_MS);
    onCleanup(() => clearTimeout(timer));
  }));

  const index = createMemo(() => wordIndex(historyEntries(), PAGE_FIELDS));

  /** The shortcut the text is, for the Tab hint. */
  const tabHint = createMemo(() => (keyword() ? null : keywordFor(inputUrl())));

  /**
   * Show `list`, `fallback` selected; while the text stays the same (rows of extensions coming in),
   * the selection stays on its row.
   */
  let shownFor: string | null = null;
  const show = (list: Suggestion[], fallback: number, shownText: string) => {
    const prev = untrack(() => suggestions()[selectedIndex()]);
    const kept = prev && shownFor === shownText ? list.findIndex((s) => rowKey(s) === rowKey(prev)) : -1;
    shownFor = shownText;
    batch(() => {
      setSuggestions(list);
      setSelectedIndex(kept >= 0 ? kept : fallback);
    });
  };

  // Compute suggestions reactively
  createEffect(() => {
    const k = keyword();
    const text = inputUrl();
    const query = text.trim();
    const shownText = `${k ? keywordWord(k) : ''}\n${text}`;

    if (k?.kind === 'engine') {
      const url = query ? searchUrl(k.engine.url, query) : engineHome(k.engine.url) ?? '';
      show([{
        type: 'keyword',
        title: query ? `Search ${k.engine.name} for "${query}"` : `Go to ${k.engine.name}`,
        url,
        detail: engineHost(k.engine.url),
      }], 0, shownText);
      return;
    }

    if (k?.kind === 'extension') {
      const def = extDefault();
      const typed: Suggestion = {
        type: 'extension',
        title: query || k.ext.name,
        url: '',
        extensionId: k.ext.extensionId,
        parts: def !== null ? parseDescription(def, text) : undefined,
        detail: def === null ? k.ext.name : undefined,
        content: text,
      };
      const rows = extSuggestions().map((s): Suggestion => ({
        type: 'extension',
        title: '',
        url: '',
        extensionId: k.ext.extensionId,
        parts: parseDescription(s.description),
        content: s.content,
      }));
      show([typed, ...rows], 0, shownText);
      return;
    }

    if (!query) {
      show([], -1, shownText);
      return;
    }

    const results = index().search(query, 8);

    // Deduplicate by URL
    const seen = new Set<string>();
    const historySuggestions: Suggestion[] = [];
    for (const r of results) {
      if (seen.has(r.item.url)) continue;
      seen.add(r.item.url);
      historySuggestions.push({
        type: 'history',
        title: r.item.title,
        url: r.item.url,
        matchIndices: { title: r.ranges[0], url: r.ranges[1] },
      });
    }

    // The rows of extensions without a shortcut, after history; none that history has.
    const extensionRows: Suggestion[] = [];
    if (mixedQuery() !== null) {
      const results = mixed();
      for (const ext of mixedExtensions()) {
        const rows = (results[ext.extensionId] ?? []).filter((s) => !seen.has(s.content)).slice(0, MIXED_MAX_ROWS);
        for (const s of rows) {
          extensionRows.push({
            type: 'extension',
            title: '',
            url: '',
            extensionId: ext.extensionId,
            parts: parseDescription(s.description),
            content: s.content,
            detail: ext.name,
          });
        }
      }
    }

    // Always add a "search" suggestion at the end
    const allSuggestions: Suggestion[] = [
      ...historySuggestions,
      ...extensionRows,
      { type: 'search', title: `${fileUrlOfPath(query, window.browserAPI?.homeDir()) ? 'Open' : 'Search'} "${query}"`, url: query },
    ];

    show(allSuggestions, historySuggestions.length > 0 ? 0 : allSuggestions.length - 1, shownText);
  });

  // Scroll selected into view
  createEffect(() => {
    const idx = selectedIndex();
    if (listRef && listRef.children[idx]) {
      (listRef.children[idx] as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  });

  const resolveUrl = (val: string): string => resolveInput(val, search(), window.browserAPI?.homeDir());

  const submit = (url: string, isHistoryUrl: boolean = false, background = false) => {
    if (!url || !window.browserAPI) return;
    const finalUrl = isHistoryUrl ? url : resolveUrl(url);
    if (background) {
      window.browserAPI.openUrlInBackground(finalUrl);
    } else if (props.intent === 'current-tab') {
      window.browserAPI.navigateActiveTab(finalUrl);
    } else {
      window.browserAPI.openUrl(finalUrl);
    }
    setInputUrl('');
    setSuggestions([]);
  };

  /** Enter or a click on a row; with ⌘ (Ctrl), or a middle click, in a background tab. */
  const choose = (sug: Suggestion | undefined, background = false) => {
    const k = keyword();
    const extensionId = k?.kind === 'extension' ? k.ext.extensionId : sug?.type === 'extension' ? sug.extensionId : undefined;
    if (extensionId) {
      entered = extensionId;
      const intent = background ? 'background-tab' : props.intent ?? 'new-tab';
      window.browserAPI?.omniboxEnter?.(extensionId, sug?.content ?? inputUrl(), intent);
    } else if (sug?.type === 'history' || sug?.type === 'keyword') {
      submit(sug.url, true, background);
    } else {
      submit(inputUrl(), false, background);
    }
  };

  /** The input's own text changes: a space typed right after a shortcut, or pasted text that starts with one, goes into it. */
  const onInput = (e: InputEvent & { currentTarget: HTMLInputElement }) => {
    const el = e.currentTarget;
    const value = el.value;
    if (!keyword() && search().trigger === 'space' && (e.inputType === 'insertText' || e.inputType === 'insertFromPaste')) {
      const m = /^(\S+)\s/.exec(value);
      const caret = el.selectionStart ?? value.length;
      const k = m && (e.inputType === 'insertFromPaste' || caret === m[0].length) ? keywordFor(m[1]) : null;
      if (m && k) {
        const rest = value.slice(m[0].length);
        enterKeyword(k, rest.trimStart(), Math.max(0, caret - m[0].length - (rest.length - rest.trimStart().length)));
        return;
      }
    }
    setInputUrl(value);
  };

  onMount(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const sugs = suggestions();
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.min(prev + 1, sugs.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.max(prev - 1, -1));
      } else if (e.key === 'Tab' && !e.shiftKey && tabHint() && inputRef?.selectionStart === inputRef?.value.length) {
        // The text is a shortcut: Tab goes into it, as in Chrome
        e.preventDefault();
        enterKeyword(tabHint()!, '');
      } else if (e.key === 'Tab' && sugs.length > 0) {
        e.preventDefault();
        // Autocomplete from selected suggestion
        const idx = selectedIndex();
        if (idx >= 0 && idx < sugs.length && sugs[idx].type === 'history') {
          setInputUrl(pageAddress(sugs[idx].url));
        }
      } else if (e.key === 'Backspace' && keyword() && inputRef?.selectionStart === 0 && inputRef?.selectionEnd === 0) {
        e.preventDefault();
        backOutOfKeyword();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const idx = selectedIndex();
        choose(idx >= 0 && idx < sugs.length ? sugs[idx] : undefined, wantsBackground(e));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    onCleanup(() => window.removeEventListener('keydown', handleKeyDown));
  });

  /** Render text with highlighted match portions */
  const HighlightedText = (props: { text: string; indices?: Ranges }) => {
    if (!props.indices || props.indices.length === 0) return <>{props.text}</>;
    const parts: Array<string | { match: string }> = [];
    let lastEnd = 0;
    for (const [start, end] of props.indices) {
      if (start > lastEnd) parts.push(props.text.slice(lastEnd, start));
      parts.push({ match: props.text.slice(start, end + 1) });
      lastEnd = end + 1;
    }
    if (lastEnd < props.text.length) parts.push(props.text.slice(lastEnd));
    return (
      <>
        <For each={parts}>
          {(part) =>
            typeof part === 'string' ? part : <mark>{part.match}</mark>
          }
        </For>
      </>
    );
  };

  /** An extension's description: its `<url>`, `<match>` and `<dim>` runs. */
  const Description = (props: { parts: DescriptionPart[] }) => (
    <For each={props.parts}>
      {(part) => (
        <span class={`Omnibar__desc${part.url ? ' --url' : ''}${part.match ? ' --match' : ''}${part.dim ? ' --dim' : ''}`}>{part.text}</span>
      )}
    </For>
  );

  const RowIcon = (props: { sug: Suggestion }) => {
    if (props.sug.extensionId) return <ExtensionIcon id={props.sug.extensionId} />;
    return props.sug.type === 'history' ? <Clock size={14} /> : <Search size={14} />;
  };

  return (
    <div class="Omnibar" onClick={(e) => e.stopPropagation()}>
      <div class="Omnibar__container">
        <Search class="Omnibar__icon" size={20} />
        <Show when={keyword()}>
          {(k) => (
            <span class="Omnibar__keyword" title={`${keywordWord(k())}: Backspace to leave`}>
              <Show when={(k() as { ext?: ExtensionKeyword }).ext}>
                {(ext) => <ExtensionIcon id={ext().extensionId} />}
              </Show>
              {k().kind === 'engine' ? `Search ${keywordName(k())}` : keywordName(k())}
            </span>
          )}
        </Show>
        <input
          ref={inputRef}
          type="text"
          class="Omnibar__input"
          placeholder={keyword() ? '' : 'Search or type a URL...'}
          value={inputUrl()}
          onInput={onInput}
        />
        <Show when={tabHint()}>
          {(k) => (
            <span class="Omnibar__hint">
              <kbd class="Omnibar__kbd">Tab</kbd>
              {k().kind === 'engine' ? `Search ${keywordName(k())}` : keywordName(k())}
            </span>
          )}
        </Show>
      </div>

      <Show when={suggestions().length > 0}>
        <ul class="Omnibar__suggestions" ref={listRef}>
          <For each={suggestions()}>
            {(sug, index) => (
              <li
                class={`Omnibar__suggestion ${index() === selectedIndex() ? '--selected' : ''}`}
                title={sug.parts && !sug.title ? descriptionText(sug.parts) : undefined}
                onClick={(e) => choose(sug, wantsBackground(e))}
                // Middle click: a background tab, without the page's autoscroll
                onMouseDown={(e) => e.button === 1 && e.preventDefault()}
                onAuxClick={(e) => e.button === 1 && choose(sug, true)}
              >
                <div class="Omnibar__suggestion-icon">
                  <RowIcon sug={sug} />
                </div>
                <div class="Omnibar__suggestion-body">
                  <span class="Omnibar__suggestion-title">
                    <Show when={sug.title} fallback={<Description parts={sug.parts ?? []} />}>
                      <HighlightedText text={sug.title} indices={sug.matchIndices?.title} />
                    </Show>
                  </span>
                  <Show when={sug.type === 'history'}>
                    <span class="Omnibar__suggestion-url">
                      <HighlightedText text={pageAddress(sug.url)} indices={sug.matchIndices?.url} />
                    </span>
                  </Show>
                  <Show when={sug.title && sug.parts}>
                    <span class="Omnibar__suggestion-url">
                      <Description parts={sug.parts!} />
                    </span>
                  </Show>
                  <Show when={sug.detail}>
                    <span class="Omnibar__suggestion-url">{sug.detail}</span>
                  </Show>
                </div>
                <Show when={sug.type === 'history'}>
                  <ArrowUpRight class="Omnibar__suggestion-go" size={14} />
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
