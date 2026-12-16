import { createSignal, createEffect, on, onMount, onCleanup, Show } from 'solid-js';
import { Search, Regex, CaseSensitive } from 'lucide-solid';
import type { FindResult } from '../../../preload/preload-ui';
import './FindBar.css';

const isMac = navigator.platform.startsWith('Mac');
const MOD = isMac ? '⌘' : 'Ctrl+';
const ALT = isMac ? '⌥' : 'Alt+';
const SHIFT = isMac ? '⇧' : 'Shift+';
const ENTER = isMac ? '⏎' : 'Enter';

const EMPTY: FindResult = { count: 0, active: 0, limited: false };

// Module level, so the query and the toggles survive closing the bar.
const [query, setQuery] = createSignal('');
const [regex, setRegex] = createSignal(false);
const [caseSensitive, setCaseSensitive] = createSignal(false);

/**
 * Find in page. Enter / Shift+Enter: next / previous match. Cmd/Ctrl+Enter: click
 * the active match. Cmd/Ctrl+Alt+R: regex. Cmd/Ctrl+Alt+C: case-sensitive.
 * Escape and backdrop clicks are handled by App.
 */
export function FindBar(props: { openCount: number }) {
  const [result, setResult] = createSignal<FindResult>(EMPTY);
  let inputRef: HTMLInputElement | undefined;

  // Engine calls run one at a time, in order. A query superseded by a newer one is
  // skipped, so a slow page never builds up a backlog of keystrokes.
  let chain: Promise<unknown> = Promise.resolve();
  let version = 0;
  const enqueue = (op: () => Promise<FindResult | null>) => {
    chain = chain.then(op).then((r) => { if (r) setResult(r); }, () => {});
  };

  const search = () => {
    const v = ++version;
    enqueue(async () => {
      if (v !== version) return null;
      const r = await window.browserAPI.findQuery(query(), { regex: regex(), caseSensitive: caseSensitive() });
      return v === version ? r : null;
    });
  };

  const step = (direction: 1 | -1) => enqueue(() => window.browserAPI.findStep(direction));

  const activate = () => enqueue(async () => {
    if (result().count > 0) await window.browserAPI.findActivate();
    return null;
  });

  const toggleRegex = () => { setRegex(!regex()); search(); };
  const toggleCase = () => { setCaseSensitive(!caseSensitive()); search(); };

  // Runs on mount and on every Cmd+F while the bar is already open.
  createEffect(on(() => props.openCount, () => {
    setTimeout(() => {
      inputRef?.focus();
      inputRef?.select();
    }, 0);
    if (query()) search();
    else setResult(EMPTY);
  }));

  onMount(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const mod = isMac ? e.metaKey : e.ctrlKey;
      // e.code, not e.key: on macOS Option turns R into ® and C into ç.
      if (e.key === 'Enter') {
        e.preventDefault();
        if (mod) activate();
        else step(e.shiftKey ? -1 : 1);
      } else if (mod && e.altKey && e.code === 'KeyR') {
        e.preventDefault();
        toggleRegex();
      } else if (mod && e.altKey && e.code === 'KeyC') {
        e.preventDefault();
        toggleCase();
      } else if (mod && !e.altKey && e.code === 'KeyG') {
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    onCleanup(() => window.removeEventListener('keydown', handleKeyDown));
  });

  const counter = () => {
    const r = result();
    if (!query() || r.error) return '';
    return `${r.active}/${r.count}${r.limited ? '+' : ''}`;
  };

  return (
    <div class="FindBar" onClick={(e) => e.stopPropagation()}>
      <div class="FindBar__row">
        <Search class="FindBar__icon" size={16} />
        <input
          ref={inputRef}
          type="text"
          class={`FindBar__input ${result().error ? '--invalid' : ''}`}
          placeholder={regex() ? 'Find (regex)' : 'Find in page'}
          spellcheck={false}
          value={query()}
          onInput={(e) => { setQuery(e.currentTarget.value); search(); }}
        />
        <span class={`FindBar__count ${query() && !result().error && result().count === 0 ? '--none' : ''}`}>
          {counter()}
        </span>
        <button
          class={`FindBar__toggle ${caseSensitive() ? '--active' : ''}`}
          title={`Match case (${MOD}${ALT}C)`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleCase}
        >
          <CaseSensitive size={16} />
        </button>
        <button
          class={`FindBar__toggle ${regex() ? '--active' : ''}`}
          title={`Regular expression (${MOD}${ALT}R)`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleRegex}
        >
          <Regex size={16} />
        </button>
      </div>
      <Show
        when={result().error}
        fallback={
          <div class="FindBar__hint">
            {ENTER} next · {SHIFT}{ENTER} previous · {MOD}{ENTER} click
          </div>
        }
      >
        <div class="FindBar__hint --error" title={result().error}>{result().error}</div>
      </Show>
    </div>
  );
}
