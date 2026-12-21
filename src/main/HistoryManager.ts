import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import Database from 'better-sqlite3';

export interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  visitTime: number; // Unix ms
  visitCount: number;
}

const DB_PATH = path.join(app.getPath('userData'), 'history.db');
const LEGACY_JSON_PATH = path.join(app.getPath('userData'), 'history.json');
const MAX_HISTORY_ENTRIES = 50_000;

export class HistoryManager {
  private db: Database.Database;

  // Prepared statements cached once at init
  private stmtUpsert!: Database.Statement;
  private stmtGetAll!: Database.Statement;
  private stmtGetRange!: Database.Statement;
  private stmtSearch!: Database.Statement;
  private stmtClear!: Database.Statement;
  private stmtTrim!: Database.Statement;
  private stmtLastVisit!: Database.Statement;

  constructor() {
    this.db = new Database(DB_PATH);
    this.init();
    this.migrateFromJson();
  }

  private init() {
    // Enable WAL mode for better concurrent read performance and crash safety
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('foreign_keys = ON');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS visits (
        id         TEXT PRIMARY KEY,
        url        TEXT NOT NULL,
        title      TEXT NOT NULL DEFAULT '',
        visit_time INTEGER NOT NULL,
        visit_count INTEGER NOT NULL DEFAULT 1
      );

      CREATE INDEX IF NOT EXISTS idx_visits_time ON visits(visit_time DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_visits_url ON visits(url);
    `);

    // Cache prepared statements
    this.stmtUpsert = this.db.prepare(`
      INSERT INTO visits (id, url, title, visit_time, visit_count)
      VALUES (@id, @url, @title, @visitTime, 1)
      ON CONFLICT(url) DO UPDATE SET
        title      = CASE WHEN excluded.title != '' THEN excluded.title ELSE title END,
        visit_time = excluded.visit_time,
        visit_count = visit_count + 1
    `);

    this.stmtGetAll = this.db.prepare(`
      SELECT id, url, title, visit_time AS visitTime, visit_count AS visitCount
      FROM visits
      ORDER BY visit_time DESC
      LIMIT 5000
    `);

    this.stmtGetRange = this.db.prepare(`
      SELECT id, url, title, visit_time AS visitTime, visit_count AS visitCount
      FROM visits
      WHERE visit_time >= @startTime AND visit_time <= @endTime
      ORDER BY visit_time DESC
      LIMIT 5000
    `);

    this.stmtSearch = this.db.prepare(`
      SELECT id, url, title, visit_time AS visitTime, visit_count AS visitCount
      FROM visits
      WHERE title LIKE @q OR url LIKE @q
      ORDER BY visit_time DESC
      LIMIT @limit
    `);

    this.stmtLastVisit = this.db.prepare(`
      SELECT visit_time AS time, visit_count AS count FROM visits WHERE url = ?
    `);

    this.stmtClear = this.db.prepare(`DELETE FROM visits`);

    this.stmtTrim = this.db.prepare(`
      DELETE FROM visits WHERE id IN (
        SELECT id FROM visits ORDER BY visit_time ASC LIMIT MAX(0, (SELECT COUNT(*) FROM visits) - @max)
      )
    `);

    console.log('[HistoryManager] SQLite database initialized at:', DB_PATH);
  }

  /** One-time migration: import legacy history.json and delete it. */
  private migrateFromJson() {
    if (!fs.existsSync(LEGACY_JSON_PATH)) return;
    try {
      const raw = fs.readFileSync(LEGACY_JSON_PATH, 'utf-8');
      const data = JSON.parse(raw) as { entries?: HistoryEntry[] };
      const entries = data.entries ?? [];
      if (entries.length > 0) {
        const insert = this.db.transaction((rows: HistoryEntry[]) => {
          for (const e of rows) {
            this.db.prepare(`
              INSERT OR IGNORE INTO visits (id, url, title, visit_time, visit_count)
              VALUES (?, ?, ?, ?, ?)
            `).run(e.id, e.url, e.title || e.url, e.visitTime, e.visitCount ?? 1);
          }
        });
        insert(entries);
        console.log(`[HistoryManager] Migrated ${entries.length} entries from history.json`);
      }
      fs.unlinkSync(LEGACY_JSON_PATH);
    } catch (err) {
      console.error('[HistoryManager] Migration from JSON failed:', err);
    }
  }

  /**
   * Add or update a visit. The UNIQUE index on `url` + ON CONFLICT handles dedup automatically.
   */
  public addVisit(url: string, title: string) {
    if (!this.db.open) return;
    if (!url || url === 'about:blank' || url.startsWith('chrome://') || url.startsWith('devtools://')) return;

    const id = `h-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.stmtUpsert.run({ id, url, title: title || url, visitTime: Date.now() });

    // Keep DB size bounded
    this.stmtTrim.run({ max: MAX_HISTORY_ENTRIES });
  }

  /**
   * Get recent entries (up to 5000) for the renderer's word search (src/renderer/search/wordSearch.ts).
   * Optionally filtered by date range.
   */
  public getAll(startTime?: number, endTime?: number): HistoryEntry[] {
    if (!this.db.open) return [];
    if (startTime !== undefined && endTime !== undefined) {
      return this.stmtGetRange.all({ startTime, endTime }) as HistoryEntry[];
    }
    if (startTime !== undefined) {
      return this.stmtGetRange.all({ startTime, endTime: Date.now() + 86400000 }) as HistoryEntry[];
    }
    return this.stmtGetAll.all() as HistoryEntry[];
  }

  /**
   * Server-side substring search (LIKE). Used for quick IPC lookups.
   * The renderer searches by words on its own (src/renderer/search/wordSearch.ts).
   */
  public search(query: string, limit: number = 100): HistoryEntry[] {
    if (!this.db.open) return [];
    if (!query) return this.stmtGetAll.all() as HistoryEntry[];
    return this.stmtSearch.all({ q: `%${query}%`, limit }) as HistoryEntry[];
  }

  /** The last visit to exactly `url` and how many there were, if it is in the history (linkHint.ts). */
  public lastVisit(url: string): { time: number; count: number } | undefined {
    if (!this.db.open) return undefined;
    return this.stmtLastVisit.get(url) as { time: number; count: number } | undefined;
  }

  /** Delete specific entries by ID. */
  public deleteByIds(ids: string[]) {
    if (ids.length === 0 || !this.db.open) return;
    // SQLite has no array binding — build a parameterized IN clause dynamically
    const placeholders = ids.map(() => '?').join(',');
    this.db.prepare(`DELETE FROM visits WHERE id IN (${placeholders})`).run(...ids);
  }

  /** Clear all history. */
  public clearAll() {
    if (!this.db.open) return;
    this.stmtClear.run();
  }

  /**
   * Close the database cleanly (call on quit). Every method is a no-op from then on: pages still
   * loading while the windows close go on reporting visits, and a write to the closed database
   * threw in their event handlers, which held the quit behind Electron's "Uncaught Exception" box.
   */
  public flush() {
    this.db.close();
  }
}
