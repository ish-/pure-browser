/**
 * Tab ids, unique across all windows of the app and kept in the session, so a tab keeps its id
 * when it moves to another window and across restarts. They used to be counted per window: each
 * window had its own `tab-0`, and a session saved before then still has such duplicates, which
 * `uniqueTabIds` renames when the session is loaded.
 */
import type { TabManagerState } from './TabManager';

const PREFIX = 'tab-';
let next = 0;

/** A tab id no tab of this run has had, nor any noted with `noteTabIds`. */
export function newTabId(): string {
  return `${PREFIX}${next++}`;
}

/** Ids read from disk: `newTabId` never gives them out. */
export function noteTabIds(ids: Iterable<string>): void {
  for (const id of ids) {
    const n = id.startsWith(PREFIX) ? Number(id.slice(PREFIX.length)) : NaN;
    if (Number.isInteger(n) && n >= next) next = n + 1;
  }
}

/**
 * `state` with new ids for its tabs whose ids are in `taken`, in its orderings, its active tab
 * and its tabs' openers too; adds its ids to `taken`. Openers count only within the state: ids
 * were per window when the session was saved. Call `noteTabIds` with every id of the session
 * first, so a new id cannot be one that a later state has.
 */
export function uniqueTabIds<T extends TabManagerState>(state: T, taken: Set<string>): T {
  const renamed = new Map<string, string>();
  for (const tab of state.tabs) {
    if (taken.has(tab.id)) renamed.set(tab.id, newTabId());
  }
  const rename = (id: string) => renamed.get(id) ?? id;
  const result = renamed.size === 0 ? state : {
    ...state,
    tabs: state.tabs.map((tab) => ({
      ...tab,
      id: rename(tab.id),
      ...(tab.openerId ? { openerId: rename(tab.openerId) } : {}),
    })),
    openOrder: state.openOrder?.map(rename),
    switchHistory: state.switchHistory?.map(rename),
    activeTabId: state.activeTabId && rename(state.activeTabId),
  };
  for (const tab of result.tabs) taken.add(tab.id);
  return result;
}
