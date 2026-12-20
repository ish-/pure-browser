import { BUILTIN_SEARCH_ENGINES, SEARCH_DEFAULTS, sanitizeEngines, type SearchEnginesInfo } from '../shared/searchEngines';
import { extensionKeywords } from './extensionOmnibox';

/**
 * The search engine settings in settings.json (src/shared/searchEngines.ts): `searchEngines`,
 * `defaultSearchEngine`, `searchKeywordTrigger`, `searchExtensionKeywords`, `searchSuggestions`.
 */

/**
 * settings.json from before shortcuts had one engine: `searchEngine`, an id of the built-in ones or
 * 'custom' with `customSearchUrl`. Turned into the list, in place; run on the file's own contents,
 * before DEFAULT_SETTINGS is merged in. Saved with the next change of any setting.
 */
export function migrateSearchSettings(saved: Record<string, any>): void {
  if (!('searchEngine' in saved) && !('customSearchUrl' in saved)) return;
  if (saved.searchEngines === undefined) {
    const custom = typeof saved.customSearchUrl === 'string' ? saved.customSearchUrl.trim() : '';
    if (saved.searchEngine === 'custom' && custom) {
      saved.searchEngines = [...SEARCH_DEFAULTS.searchEngines, { id: 'custom', name: 'Custom', keyword: 'custom', url: custom }];
      saved.defaultSearchEngine = 'custom';
    } else if (BUILTIN_SEARCH_ENGINES.some((e) => e.id === saved.searchEngine)) {
      saved.defaultSearchEngine = saved.searchEngine;
    }
  }
  delete saved.searchEngine;
  delete saved.customSearchUrl;
}

/**
 * Make the search settings usable, in place: valid engines (the built-in ones if none), a default
 * among them, extensions' shortcuts without spaces (`''` for none). An extension's shortcut that an
 * engine has too stays: the engine wins (searchEnginesInfo).
 */
export function normalizeSearchSettings(settings: Record<string, any>): void {
  const engines = sanitizeEngines(settings.searchEngines);
  settings.searchEngines = engines.length ? engines : SEARCH_DEFAULTS.searchEngines.map((e) => ({ ...e }));
  if (!settings.searchEngines.some((e: { id: string }) => e.id === settings.defaultSearchEngine)) {
    settings.defaultSearchEngine = settings.searchEngines[0].id;
  }
  if (settings.searchKeywordTrigger !== 'space') settings.searchKeywordTrigger = 'tab';

  const saved = settings.searchExtensionKeywords;
  const keywords: Record<string, string> = {};
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    for (const [id, keyword] of Object.entries(saved)) {
      if (typeof keyword === 'string' && !/\s/.test(keyword.trim())) keywords[id] = keyword.trim();
    }
  }
  settings.searchExtensionKeywords = keywords;
  settings.searchSuggestions = settings.searchSuggestions !== false;
}

/** For the omnibar, the Cmd+P box and browser://settings (`search:engines`). */
export function searchEnginesInfo(settings: Record<string, any>): SearchEnginesInfo {
  return {
    engines: settings.searchEngines,
    defaultId: settings.defaultSearchEngine,
    trigger: settings.searchKeywordTrigger,
    extensions: extensionKeywords().map((ext) => {
      const own = settings.searchExtensionKeywords?.[ext.extensionId];
      return typeof own === 'string' ? { ...ext, keyword: own } : ext;
    }),
    suggest: settings.searchSuggestions !== false,
  };
}
