import { createMemo, createSignal, For, Match, onMount, Show, Switch } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { Dynamic } from 'solid-js/web';
import { Download, File, FileArchive, FileImage, FileMusic, FileText, FileVideo, Search, X } from 'lucide-solid';
import type { DownloadAction, DownloadEntry } from '../../../preload/preload-ui';
import './Downloads.css';

/* browser://downloads: the list kept by src/main/downloads.ts, updated live while files arrive. */

const isMac = navigator.platform.startsWith('Mac');

/* ────── Formatting ────── */

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

function formatTimeLeft(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))} s left`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min left`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return minutes ? `${hours} h ${minutes} min left` : `${hours} h left`;
}

/** "12 s", "3 min 5 s", "1 h 20 min": how long a finished download took. */
function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return 'under a second';
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return seconds % 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds / 60} min`;
  const minutes = Math.round((seconds % 3600) / 60);
  return minutes ? `${Math.floor(seconds / 3600)} h ${minutes} min` : `${Math.floor(seconds / 3600)} h`;
}

/** The time of day a download started; its day is the heading above it. */
function timeOf(time: number): string {
  return new Date(time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** The time's tooltip: the full date, and for a finished file how long it took. */
function whenText(e: DownloadEntry): string {
  const started = new Date(e.startTime).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });
  if (e.state === 'completed' && e.endTime) return `Downloaded ${started}, in ${formatDuration(e.endTime - e.startTime)}`;
  return `Started ${started}`;
}

function progressText(e: DownloadEntry): string {
  return e.totalBytes > 0
    ? `${formatBytes(e.receivedBytes)} of ${formatBytes(e.totalBytes)}`
    : formatBytes(e.receivedBytes);
}

function statusText(e: DownloadEntry): string {
  switch (e.state) {
    case 'progressing': {
      const parts = [progressText(e)];
      if (e.speed) {
        parts.push(`${formatBytes(e.speed)}/s`);
        if (e.totalBytes > 0) parts.push(formatTimeLeft((e.totalBytes - e.receivedBytes) / e.speed));
      }
      return parts.join(' · ');
    }
    case 'paused':
      return `Paused · ${progressText(e)}`;
    case 'interrupted':
      return e.canResume ? `Interrupted · ${progressText(e)}` : 'Failed';
    case 'cancelled':
      return 'Cancelled';
    case 'completed':
      return e.missing ? 'Deleted' : formatBytes(e.totalBytes || e.receivedBytes);
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** Local midnight of the day `time` falls on. */
function dayOf(time: number): number {
  const d = new Date(time);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dayLabel(day: number): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (day === d.getTime()) return 'Today';
  d.setDate(d.getDate() - 1);
  if (day === d.getTime()) return 'Yesterday';
  const date = new Date(day);
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

const ARCHIVES = new Set(['zip', 'rar', '7z', 'gz', 'tgz', 'bz2', 'xz', 'tar', 'dmg', 'pkg', 'iso']);
const DOCUMENTS = new Set(['pdf', 'txt', 'md', 'doc', 'docx', 'rtf', 'odt', 'csv', 'xls', 'xlsx', 'ppt', 'pptx', 'epub']);

function iconFor(e: DownloadEntry): typeof File {
  const ext = e.filename.includes('.') ? e.filename.split('.').pop()!.toLowerCase() : '';
  if (e.mimeType.startsWith('image/')) return FileImage;
  if (e.mimeType.startsWith('video/')) return FileVideo;
  if (e.mimeType.startsWith('audio/')) return FileMusic;
  if (ARCHIVES.has(ext)) return FileArchive;
  if (e.mimeType.startsWith('text/') || DOCUMENTS.has(ext)) return FileText;
  return File;
}

/* ────── Page ────── */

export function Downloads() {
  const [store, setStore] = createStore<{ items: DownloadEntry[] }>({ items: [] });
  const [query, setQuery] = createSignal('');
  let byId = new Map<string, DownloadEntry>();
  let searchInput: HTMLInputElement | undefined;

  const commit = () =>
    setStore('items', reconcile([...byId.values()].sort((a, b) => b.startTime - a.startTime), { key: 'id' }));

  async function load() {
    try {
      const list = await window.browserAPI.downloadsList();
      byId = new Map(list.map((e) => [e.id, e]));
      commit();
    } catch (err) {
      console.warn('[Downloads] Failed to load the list', err);
    }
  }

  onMount(() => {
    window.browserAPI.onDownloadsChanged((delta) => {
      for (const e of delta.upsert) byId.set(e.id, e);
      for (const id of delta.remove) byId.delete(id);
      commit();
    });
    void load();
    // Read the list again when the tab comes back: a file deleted meanwhile then shows as Deleted
    window.addEventListener('focus', () => void load());
    searchInput?.focus();
  });

  const visible = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return store.items;
    return store.items.filter((e) => e.filename.toLowerCase().includes(q) || e.url.toLowerCase().includes(q));
  });

  const canClear = () => store.items.some((e) => e.state !== 'progressing' && e.state !== 'paused');
  const act = (id: string, action: DownloadAction) => window.browserAPI.downloadsAction(id, action);

  return (
    <div class="Downloads">
      <div class="Downloads__header">
        <Download size={18} class="text-gray-500" />
        <span class="Downloads__title">Downloads</span>
        <div class="Downloads__search">
          <Search size={14} class="Downloads__search-icon" />
          <input
            ref={searchInput}
            class="Downloads__search-input"
            placeholder="Search downloads"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query()) {
                e.preventDefault();
                setQuery('');
              }
            }}
          />
        </div>
        <button class="Downloads__clear" disabled={!canClear()} onClick={() => window.browserAPI.downloadsClear()}>
          Clear all
        </button>
        <div class="Downloads__close" onClick={() => window.browserAPI.closeCurrentTab()}>
          <X size={18} />
        </div>
      </div>

      <div class="Downloads__content">
        <div class="Downloads__list">
          <Show
            when={visible().length > 0}
            fallback={
              <div class="Downloads__empty">{query() ? 'No matching downloads' : 'Files you download appear here'}</div>
            }
          >
            <For each={visible()}>
              {(item, i) => (
                <>
                  <Show when={i() === 0 || dayOf(visible()[i() - 1].startTime) !== dayOf(item.startTime)}>
                    <div class="Downloads__day">{dayLabel(dayOf(item.startTime))}</div>
                  </Show>
                  <DownloadRow item={item} act={act} />
                </>
              )}
            </For>
          </Show>
        </div>
      </div>
    </div>
  );
}

/* ────── One download ────── */

function DownloadRow(props: { item: DownloadEntry; act: (id: string, action: DownloadAction) => void }) {
  const e = () => props.item;
  const act = (action: DownloadAction) => props.act(e().id, action);
  const running = () => e().state === 'progressing' || e().state === 'paused';
  const resumable = () => e().state === 'paused' || (e().state === 'interrupted' && !!e().canResume);
  const openable = () => e().state === 'completed' && !e().missing;
  const gone = () => !openable() && !running() && !resumable();
  const percent = () => (e().totalBytes > 0 ? Math.min(100, (e().receivedBytes / e().totalBytes) * 100) : 0);
  const open = () => {
    if (openable()) act('open');
  };

  return (
    <div class="Downloads__item">
      <div class={`Downloads__icon${openable() ? ' --link' : ''}`} onClick={open}>
        <Dynamic component={iconFor(e())} size={20} />
      </div>

      <div class="Downloads__main">
        <div
          class={`Downloads__name${openable() ? ' --link' : ''}${gone() ? ' --gone' : ''}`}
          title={e().savePath}
          onClick={open}
        >
          {e().filename}
        </div>
        <div class="Downloads__source">
          <span class="Downloads__host" title={e().url}>{hostOf(e().url)}</span>
          <span class="Downloads__time" title={whenText(e())}>{timeOf(e().startTime)}</span>
        </div>
        <Show when={running() || resumable()}>
          <div class="Downloads__bar">
            <div
              class={`Downloads__bar-fill${e().state !== 'progressing' ? ' --paused' : ''}${e().totalBytes > 0 ? '' : ' --indeterminate'}`}
              style={{ width: e().totalBytes > 0 ? `${percent()}%` : undefined }}
            />
          </div>
        </Show>
        <div class="Downloads__status">{statusText(e())}</div>
      </div>

      <div class="Downloads__actions">
        <Switch>
          <Match when={e().state === 'progressing'}>
            <button class="Downloads__btn" onClick={() => act('pause')}>Pause</button>
            <button class="Downloads__btn" onClick={() => act('cancel')}>Cancel</button>
          </Match>
          <Match when={resumable()}>
            <button class="Downloads__btn" onClick={() => act('resume')}>Resume</button>
            <button class="Downloads__btn" onClick={() => act('cancel')}>Cancel</button>
          </Match>
          <Match when={openable()}>
            <button class="Downloads__btn" onClick={() => act('show')}>
              {isMac ? 'Show in Finder' : 'Show in folder'}
            </button>
          </Match>
          <Match when={gone()}>
            <button class="Downloads__btn" onClick={() => act('retry')}>Retry</button>
          </Match>
        </Switch>
        <Show when={!running()}>
          <button class="Downloads__remove" title="Remove from list" onClick={() => act('remove')}>
            <X size={14} />
          </button>
        </Show>
      </div>
    </div>
  );
}
