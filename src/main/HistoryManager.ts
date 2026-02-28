import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';

export interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  visitTime: number; // Unix timestamp in ms
  visitCount: number;
}

interface HistoryData {
  entries: HistoryEntry[];
}

const HISTORY_FILE = path.join(app.getPath('userData'), 'history.json');
const MAX_HISTORY_ENTRIES = 10000;

export class HistoryManager {
  private entries: HistoryEntry[] = [];
  private saveTimeout: NodeJS.Timeout | null = null;

  constructor() {
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(HISTORY_FILE)) {
        const raw = fs.readFileSync(HISTORY_FILE, 'utf-8');
        const data: HistoryData = JSON.parse(raw);
        this.entries = data.entries || [];
        console.log(`[HistoryManager] Loaded ${this.entries.length} history entries.`);
      }
    } catch (err) {
      console.error('[HistoryManager] Failed to load history:', err);
      this.entries = [];
    }
  }

  private scheduleSave() {
    if (this.saveTimeout) clearTimeout(this.saveTimeout);
    this.saveTimeout = setTimeout(() => this.save(), 2000);
  }

  private save() {
    try {
      const data: HistoryData = { entries: this.entries };
      fs.writeFileSync(HISTORY_FILE, JSON.stringify(data), 'utf-8');
    } catch (err) {
      console.error('[HistoryManager] Failed to save history:', err);
    }
  }

  /**
   * Add or update a history entry. If an entry with the same URL
   * already has a visit within the last 30 seconds, update it in-place.
   * Otherwise create a new entry.
   */
  public addVisit(url: string, title: string) {
    // Skip internal/blank pages
    if (!url || url === 'about:blank' || url.startsWith('chrome://') || url.startsWith('devtools://')) {
      return;
    }

    const now = Date.now();

    // Check if we recently visited the same URL (within 30s) — update title instead of duplicating
    const recentIdx = this.entries.findIndex(
      (e) => e.url === url && now - e.visitTime < 30_000
    );

    if (recentIdx !== -1) {
      this.entries[recentIdx].title = title || this.entries[recentIdx].title;
      this.entries[recentIdx].visitTime = now;
      this.entries[recentIdx].visitCount += 1;
    } else {
      const entry: HistoryEntry = {
        id: `h-${now}-${Math.random().toString(36).slice(2, 8)}`,
        url,
        title: title || url,
        visitTime: now,
        visitCount: 1,
      };
      // Prepend (newest first)
      this.entries.unshift(entry);
    }

    // Trim to max size
    if (this.entries.length > MAX_HISTORY_ENTRIES) {
      this.entries = this.entries.slice(0, MAX_HISTORY_ENTRIES);
    }

    this.scheduleSave();
  }

  /**
   * Get all history entries, optionally filtered by a date range.
   */
  public getAll(startTime?: number, endTime?: number): HistoryEntry[] {
    let result = this.entries;
    if (startTime !== undefined) {
      result = result.filter((e) => e.visitTime >= startTime);
    }
    if (endTime !== undefined) {
      result = result.filter((e) => e.visitTime <= endTime);
    }
    return result;
  }

  /**
   * Search entries with simple substring match (fuzzy is done on renderer side with Fuse.js).
   * Returns up to `limit` entries.
   */
  public search(query: string, limit: number = 50): HistoryEntry[] {
    if (!query) return this.entries.slice(0, limit);
    const q = query.toLowerCase();
    const results: HistoryEntry[] = [];
    for (const e of this.entries) {
      if (results.length >= limit) break;
      if (e.title.toLowerCase().includes(q) || e.url.toLowerCase().includes(q)) {
        results.push(e);
      }
    }
    return results;
  }

  /**
   * Delete specific entries by their IDs.
   */
  public deleteByIds(ids: string[]) {
    const idSet = new Set(ids);
    this.entries = this.entries.filter((e) => !idSet.has(e.id));
    this.scheduleSave();
  }

  /**
   * Clear all history.
   */
  public clearAll() {
    this.entries = [];
    this.scheduleSave();
  }

  /**
   * Force save (call on quit).
   */
  public flush() {
    if (this.saveTimeout) {
      clearTimeout(this.saveTimeout);
      this.saveTimeout = null;
    }
    this.save();
  }
}
