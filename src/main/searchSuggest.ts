import { ipcMain, session } from 'electron';
import { parseSuggestions, searchUrl, type EngineSuggestion, type SearchEngine } from '../shared/searchEngines';

/**
 * The search engine's suggestions as you type in the omnibar, as Chrome asks its default engine
 * (`search:suggest`; setting `searchSuggestions`, an engine's `suggestUrl`). Asked here, not by the
 * overlay, whose CSP allows no network. The overlay names the engine, never a URL: only the
 * settings' suggestion URLs are fetched, and only for text the omnibar would search for, which
 * Omnibar.tsx decides (no addresses, no paths).
 *
 * The requests go out from a session of their own, kept in memory (no `persist:`), with no
 * cookies: the engine cannot tie what is typed to the user's account, and the suggestions are not
 * personal. No extension sees them either (extensions live in the default session).
 *
 * An omnibar's newer request aborts its older one; an answer later than TIMEOUT_MS is dropped;
 * answers are kept for a while, so Backspace asks nothing again.
 */

const PARTITION = 'sygn-search-suggestions';
const TIMEOUT_MS = 1_500;
const CACHE_MS = 10 * 60_000;
const CACHE_MAX = 300;
const MAX_TEXT = 200;

/** Suggestion URL with the text → the suggestions, and when they came. */
const cache = new Map<string, { at: number; suggestions: EngineSuggestion[] }>();
/** The request of each omnibar (its webContents) still out. */
const inFlight = new Map<number, AbortController>();

async function fetchSuggestions(url: string, signal: AbortSignal): Promise<EngineSuggestion[] | null> {
  const response = await session.fromPartition(PARTITION).fetch(url, {
    signal,
    credentials: 'omit',
    cache: 'no-store',
    headers: { Accept: 'application/json, text/javascript;q=0.9, */*;q=0.1' },
  });
  if (!response.ok) return null;
  return parseSuggestions(JSON.parse(await response.text()));
}

/** `settings` gives main's current settings (browserSettings). */
export function setupSearchSuggest(settings: () => Record<string, any>) {
  ipcMain.handle('search:suggest', async (event, engineId: unknown, text: unknown): Promise<EngineSuggestion[] | null> => {
    const current = settings();
    if (current.searchSuggestions === false || typeof engineId !== 'string' || typeof text !== 'string') return null;
    const query = text.trim();
    if (!query || query.length > MAX_TEXT) return null;
    const engine = (current.searchEngines as SearchEngine[] | undefined)?.find((e) => e.id === engineId);
    if (!engine?.suggestUrl) return null;

    const url = searchUrl(engine.suggestUrl, query);
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.suggestions;

    const sender = event.sender.id;
    inFlight.get(sender)?.abort();
    const controller = new AbortController();
    inFlight.set(sender, controller);
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const suggestions = await fetchSuggestions(url, controller.signal);
      if (suggestions) {
        cache.delete(url);
        cache.set(url, { at: Date.now(), suggestions });
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
      }
      return suggestions;
    } catch {
      return null; // aborted, timed out, offline, not JSON
    } finally {
      clearTimeout(timer);
      if (inFlight.get(sender) === controller) inFlight.delete(sender);
    }
  });
}
