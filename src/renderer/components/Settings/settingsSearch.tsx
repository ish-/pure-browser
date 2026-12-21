import { createContext, createMemo, createSignal, For, onCleanup, Show, useContext, type Accessor, type JSX } from 'solid-js';
import { wordIndex, type Ranges } from '@/renderer/search/wordSearch';

/**
 * The search of browser://settings: what is typed in its header, and what of the page it shows.
 *
 * Whatever can be searched for (a row, a button, an item of a list) is a unit, in a scope: a
 * section, or a group under a heading of one. A unit shows while nothing is typed, while the title
 * of its scope or of one around it matches ("downloads" shows all of Downloads), or while its own
 * texts do: every word of the query found in one of them (wordSearch.ts), its matches marked. A
 * scope shows while one of its units does or its title matches. Units stay mounted while hidden,
 * so that a scope still counts them: hide a scope's own markup (its heading, a table head) with
 * its `shown`, never the units in it.
 */

export interface SearchScope {
  query: Accessor<string>;
  /** The title of this scope, or of one around it, matches: everything in it shows. */
  whole: Accessor<boolean>;
  /** Something in it shows, or nothing is typed. */
  shown: Accessor<boolean>;
  /** The matches in its title. */
  titleRanges: Accessor<Ranges>;
  /** Count a unit in while it shows, until the calling component goes. */
  add(shown: Accessor<boolean>): void;
}

const ScopeContext = createContext<SearchScope>();

/** The scope a component is in; undefined outside browser://settings. */
export const useSettingsSearch = () => useContext(ScopeContext);

export const SearchScopeProvider = ScopeContext.Provider;

/** Matched ranges of each text when every word of `query` is in one of them; null for none or no query. */
export function matchTexts(query: string, texts: ReadonlyArray<string | undefined>): Ranges[] | null {
  if (!query.trim()) return null;
  const fields = texts.map((_, i) => ({ text: (t: ReadonlyArray<string | undefined>) => t[i] }));
  return wordIndex([texts], fields).search(query)[0]?.ranges ?? null;
}

/** A scope titled `title` (none: it shows by its units alone), in `parent` if there is one. */
export function createSearchScope(query: Accessor<string>, title?: string, parent?: SearchScope): SearchScope {
  const units = new Set<Accessor<boolean>>();
  const [version, setVersion] = createSignal(0);
  const titleMatch = createMemo(() => (title ? matchTexts(query(), [title]) : null));
  const whole = createMemo(() => !!parent?.whole() || titleMatch() !== null);
  const hits = createMemo(() => {
    version();
    let n = 0;
    for (const shown of units) if (shown()) n++;
    return n;
  });
  const scope: SearchScope = {
    query,
    whole,
    shown: createMemo(() => !query().trim() || whole() || hits() > 0),
    titleRanges: () => titleMatch()?.[0] ?? [],
    add(shown) {
      units.add(shown);
      setVersion((v) => v + 1);
      onCleanup(() => {
        units.delete(shown);
        setVersion((v) => v + 1);
      });
    },
  };
  parent?.add(scope.shown);
  return scope;
}

/** A unit of the scope the component is in: whether it shows, and the matches in each of `texts`. */
export function useSearchUnit(texts: () => ReadonlyArray<string | undefined>): { shown: Accessor<boolean>; ranges: Accessor<Ranges[]> } {
  const scope = useSettingsSearch();
  if (!scope) return { shown: () => true, ranges: () => [] };
  const ranges = createMemo(() => matchTexts(scope.query(), texts()));
  const shown = createMemo(() => !scope.query().trim() || scope.whole() || ranges() !== null);
  scope.add(shown);
  return { shown, ranges: () => ranges() ?? [] };
}

/** Markup shown while a unit with these texts is. */
export function SearchUnit(props: { texts: ReadonlyArray<string | undefined>; children: JSX.Element }) {
  const unit = useSearchUnit(() => props.texts);
  return <Show when={unit.shown()}>{props.children}</Show>;
}

/**
 * A group under a heading (or none) in the scope the component is in. `children` gets the group's
 * scope: show its heading while `shown`, its heading's matches in `titleRanges`.
 */
export function SearchGroup(props: { title?: string; children: (group: SearchScope) => JSX.Element }) {
  const parent = useSettingsSearch();
  const group = createSearchScope(parent?.query ?? (() => ''), props.title, parent);
  return <SearchScopeProvider value={group}>{props.children(group)}</SearchScopeProvider>;
}

/** `text` with the `ranges` of a match marked. */
export function Marked(props: { text: string; ranges?: Ranges }) {
  const parts = createMemo(() => {
    const out: Array<{ text: string; mark?: boolean }> = [];
    let at = 0;
    for (const [start, end] of props.ranges ?? []) {
      if (start > at) out.push({ text: props.text.slice(at, start) });
      out.push({ text: props.text.slice(start, end + 1), mark: true });
      at = end + 1;
    }
    if (at < props.text.length) out.push({ text: props.text.slice(at) });
    return out;
  });
  return <For each={parts()}>{(part) => (part.mark ? <mark class="Settings__mark">{part.text}</mark> : part.text)}</For>;
}

/** A setting: its label and description, matches marked, and its control. */
export function Row(props: {
  label: string;
  desc?: string;
  /** Tooltip over the whole row; searched too. */
  title?: string;
  /** Words it is also found by, not shown: "dark" for Theme. */
  keywords?: string;
  class?: string;
  children?: JSX.Element;
}) {
  const unit = useSearchUnit(() => [props.label, props.desc, props.title, props.keywords]);
  return (
    <Show when={unit.shown()}>
      <div class={`Settings__row${props.class ? ` ${props.class}` : ''}`} title={props.title}>
        <div class="Settings__row-info">
          <span class="Settings__row-label"><Marked text={props.label} ranges={unit.ranges()[0]} /></span>
          <Show when={props.desc}>
            {(desc) => <span class="Settings__row-desc"><Marked text={desc()} ranges={unit.ranges()[1]} /></span>}
          </Show>
        </div>
        {props.children}
      </div>
    </Show>
  );
}
