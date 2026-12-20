import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { Dynamic } from 'solid-js/web';
import {
  Activity,
  AppWindow,
  Box,
  ChevronDown,
  ChevronUp,
  Frame,
  Globe,
  MonitorCog,
  Network,
  PanelTop,
  Puzzle,
  ServerCog,
  SquareCode,
  Workflow,
} from 'lucide-solid';
import type { ContextMenuItem, TaskEntry, TaskKind, TaskProcess } from '@/preload/preload-ui';
import { PARTITION } from '@/renderer/components/Extensions/extensionActions';
import { formatAccelerator, isMac } from '@/renderer/components/Hotkeys/hotkeyGroups';
import { isRemoveRowKey, removeRowAccelerator } from '@/shared/commands';
import { pageAddress } from '@/renderer/search/pageAddress';
import './TaskManager.css';

/*
 * The task manager (overlay mode 'tasks', Shift+Esc): every process of the app with what runs in
 * it, as Chrome's lists them. The sample comes from src/main/tasks.ts once a second while open.
 * A process's numbers are on its first row; the rows under it share them. A click on a row (→ / ←
 * for the selected one) unfolds a second line with its address, pid and the rest. The last row adds
 * up the processes shown. A right click on a row opens the row's actions (the overlay has no default
 * menu outside text fields, see src/main/contextMenu.ts).
 */

const REFRESH_MS = 1000;
const SORT_STORAGE_KEY = 'taskManagerSort';

type SortKey = 'task' | 'memory' | 'cpu' | 'gpu' | 'js';
interface Sort {
  key: SortKey;
  desc: boolean;
}

interface ViewTask extends TaskEntry {
  /** Stable across samples, so the selection and the row's DOM survive a refresh */
  id: string;
}

interface ViewProcess extends Omit<TaskProcess, 'tasks'> {
  /** pid + creation time: pids are reused */
  id: string;
  tasks: ViewTask[];
}

const KIND_LABEL: Partial<Record<TaskKind, string>> = {
  tab: 'Tab',
  subframe: 'Subframe',
  extension: 'Extension',
  worker: 'Service worker',
  devtools: 'DevTools',
  ui: 'Browser',
  utility: 'Utility',
  page: 'Page',
};

const KIND_ICON: Record<TaskKind, typeof Globe> = {
  browser: AppWindow,
  gpu: MonitorCog,
  utility: ServerCog,
  renderer: Box,
  ui: PanelTop,
  tab: Globe,
  subframe: Frame,
  extension: Puzzle,
  worker: Workflow,
  devtools: SquareCode,
  page: Globe,
};

const COLUMNS: { key: SortKey; label: string; title?: string }[] = [
  { key: 'task', label: 'Task' },
  { key: 'memory', label: 'Memory', title: 'Memory footprint. ≈: resident memory, while Chromium’s memory dump is not available' },
  { key: 'cpu', label: 'CPU', title: '% of one core' },
  {
    key: 'gpu',
    label: 'GPU',
    title: 'GPU memory the GPU process holds for this process. The GPU process’s own row has the rest: the driver, WebGL textures, the window compositor',
  },
  { key: 'js', label: 'JavaScript', title: 'V8 heap: live / allocated' },
];

/** Chromium's process types as an unfolded row names them */
const PROCESS_TYPE: Record<string, string> = { Tab: 'Renderer', GPU: 'GPU process', Browser: 'Browser process' };

function loadSort(): Sort {
  try {
    const saved = JSON.parse(localStorage.getItem(SORT_STORAGE_KEY) ?? 'null');
    if (saved && COLUMNS.some((c) => c.key === saved.key) && typeof saved.desc === 'boolean') return saved;
  } catch {
    // Not JSON: the default
  }
  return { key: 'memory', desc: true };
}

/** 812 KB, 4.32 MB, 48.6 MB, 347 MB, 1.21 GB: three significant digits, as Chrome writes them. */
function formatKb(kb: number): string {
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb < 100 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb < 10 ? gb.toFixed(2) : gb.toFixed(1)} GB`;
}

/** GPU memory: a plain 0 for none, which most processes have. */
function formatGpu(kb: number): string {
  return kb < 0.5 ? '0' : formatKb(kb);
}

/** "63.3 / 70.0 MB"; both units when they differ. */
function formatHeap(usedKb: number, allocatedKb: number): string {
  const used = formatKb(usedKb);
  const allocated = formatKb(allocatedKb);
  const unit = (s: string) => s.slice(s.lastIndexOf(' '));
  return unit(used) === unit(allocated) ? `${used.slice(0, used.lastIndexOf(' '))} / ${allocated}` : `${used} / ${allocated}`;
}

/** "3 min ago", "2 h ago" */
function since(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return `${Math.round(s)} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** What an unfolded row tells beside the columns: its process. */
function processDetails(p: ViewProcess): string {
  const { info } = p;
  const type = info.type === 'Utility' && info.service ? `Utility: ${info.service}` : (PROCESS_TYPE[info.type] ?? info.type);
  const started = new Date(p.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const parts = [`Process ${p.pid}`, `${type}${info.sandboxed ? ', sandboxed' : ''}`, `started ${started}, ${since(p.created)}`];
  if (info.cpuSeconds !== undefined) {
    parts.push(`CPU time ${info.cpuSeconds < 60 ? `${info.cpuSeconds.toFixed(1)} s` : `${(info.cpuSeconds / 60).toFixed(1)} min`}`);
  }
  parts.push(`${Math.round(info.idleWakeups)} idle wake-ups/s`);
  parts.push(
    p.resident
      ? `resident ${formatKb(info.residentKb)}, peak ${formatKb(info.peakResidentKb)} (its footprint is not known)`
      : `resident ${formatKb(info.residentKb)}, peak ${formatKb(info.peakResidentKb)}`,
  );
  if (p.tasks.length > 1) parts.push(`${p.tasks.length} tasks`);
  return parts.join(' · ');
}

function toView(processes: TaskProcess[]): ViewProcess[] {
  return processes.map((p) => {
    const id = `${p.pid}:${p.created}`;
    const counts = new Map<string, number>();
    const tasks = p.tasks.map((task) => {
      const where = task.tab ? `${task.tab.windowId}:${task.tab.tabId}` : '';
      // A tab keeps its id when its page moves to another process
      let taskId = task.kind === 'tab' ? `tab|${where}` : `${id}|${task.kind}|${where}|${task.extensionId ?? task.title}`;
      const n = counts.get(taskId) ?? 0;
      counts.set(taskId, n + 1);
      if (n) taskId += `#${n}`;
      return { ...task, id: taskId };
    });
    return { ...p, id, tasks };
  });
}

function sortValue(p: ViewProcess, key: SortKey): number {
  switch (key) {
    case 'memory':
      return p.memoryKb;
    case 'cpu':
      return p.cpu;
    case 'gpu':
      return p.gpuKb ?? -1;
    case 'js':
      return p.js?.usedKb ?? -1;
    default:
      return 0;
  }
}

function TaskIcon(props: { task: ViewTask }) {
  const [failed, setFailed] = createSignal(false);
  const src = () => {
    if (failed()) return undefined;
    if (props.task.favicon) return props.task.favicon;
    if (props.task.extensionId) {
      const params = new URLSearchParams({ tabId: '-1', partition: PARTITION });
      return `crx://extension-icon/${props.task.extensionId}/32/2?${params}`;
    }
    return undefined;
  };
  const icon = () => (props.task.kind === 'utility' && /network/i.test(props.task.title) ? Network : KIND_ICON[props.task.kind]);
  return (
    <span class="TaskManager__task-icon">
      <Show when={src()} fallback={<Dynamic component={icon()} size={14} />}>
        {(url) => <img class={props.task.favicon ? 'TaskManager__favicon' : ''} src={url()} alt="" onError={() => setFailed(true)} />}
      </Show>
    </span>
  );
}

export function TaskManager() {
  const [state, setState] = createStore<{ processes: ViewProcess[] }>({ processes: [] });
  const [loaded, setLoaded] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [sort, setSort] = createSignal<Sort>(loadSort());
  /** A task id */
  const [selected, setSelected] = createSignal<string | null>(null);
  /** The task whose row shows its details: one at a time */
  const [expanded, setExpanded] = createSignal<string | null>(null);
  /** A process id waiting for a second ⌘⌫ */
  const [pendingEnd, setPendingEnd] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal('');
  let inputRef: HTMLInputElement | undefined;
  let listRef: HTMLDivElement | undefined;
  let sampling = false;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Where the selection was, for when its task goes away */
  let lastIndex = 0;

  const refresh = async () => {
    if (sampling || !window.browserAPI) return;
    sampling = true;
    try {
      const sample = await window.browserAPI.tasksSample();
      setState('processes', reconcile(toView(sample), { key: 'id' }));
      setLoaded(true);
    } catch (err) {
      console.error('[TaskManager] tasksSample failed', err);
    } finally {
      sampling = false;
    }
  };

  const visibleTasks = (p: ViewProcess): ViewTask[] => {
    const q = query().trim().toLowerCase();
    // Digits find a process by its pid, which only an unfolded row shows
    if (!q || (/^\d+$/.test(q) && String(p.pid).startsWith(q))) return p.tasks;
    return p.tasks.filter((t) => t.title.toLowerCase().includes(q) || (KIND_LABEL[t.kind] ?? '').toLowerCase().includes(q));
  };

  const processes = createMemo(() => {
    const { key, desc } = sort();
    const list = state.processes.filter((p) => visibleTasks(p).length > 0);
    const sign = desc ? -1 : 1;
    return list.sort((a, b) => {
      const order =
        key === 'task'
          ? a.tasks[0].title.localeCompare(b.tasks[0].title)
          : sortValue(a, key) - sortValue(b, key);
      return sign * order || a.pid - b.pid;
    });
  });

  /** The processes shown, added up */
  const totals = createMemo(() => {
    let memoryKb = 0, cpu = 0, gpuKb: number | undefined, usedKb: number | undefined, allocatedKb = 0;
    let resident = false;
    for (const p of processes()) {
      memoryKb += p.memoryKb;
      resident ||= p.resident;
      cpu += p.cpu;
      if (p.gpuKb !== undefined) gpuKb = (gpuKb ?? 0) + p.gpuKb;
      if (p.js) {
        usedKb = (usedKb ?? 0) + p.js.usedKb;
        allocatedKb += p.js.allocatedKb;
      }
    }
    return { count: processes().length, memoryKb, resident, cpu, gpuKb, js: usedKb === undefined ? undefined : { usedKb, allocatedKb } };
  });

  /** Rows in display order, for the arrow keys */
  const rows = createMemo(() => processes().flatMap((p) => visibleTasks(p).map((t) => ({ p, t }))));
  const current = () => rows().find((r) => r.t.id === selected());

  // It opens on the active tab. A selected task that went away (its process ended) passes the
  // selection to the row in its place.
  createEffect(() => {
    const list = rows();
    if (selected() === null && list.length) {
      const active = list.find((r) => r.t.active);
      setSelected((active ?? list[0]).t.id);
      scrollToSelected('center');
      return;
    }
    const index = list.findIndex((r) => r.t.id === selected());
    if (index >= 0) lastIndex = index;
    else if (list.length) setSelected(list[Math.min(lastIndex, list.length - 1)].t.id);
  });

  const scrollToSelected = (block: ScrollLogicalPosition = 'nearest') =>
    requestAnimationFrame(() => {
      const id = selected();
      const el = id ? listRef?.querySelector(`[data-task="${CSS.escape(id)}"]`) : null;
      el?.scrollIntoView({ block });
    });

  const select = (id: string) => {
    if (id !== selected()) setPendingEnd(null);
    setSelected(id);
  };

  const move = (delta: number) => {
    const list = rows();
    if (!list.length) return;
    const index = list.findIndex((r) => r.t.id === selected());
    const next = Math.max(0, Math.min(list.length - 1, index < 0 ? 0 : index + delta));
    select(list[next].t.id);
    scrollToSelected();
  };

  /** A click unfolds a row, or folds it again; the second click of a double click does neither. */
  const clickRow = (e: MouseEvent, id: string) => {
    if (e.detail > 1) return;
    const fold = selected() === id && expanded() === id;
    select(id);
    setExpanded(fold ? null : id);
    if (!fold) scrollToSelected();
  };

  const open = (task: ViewTask | undefined) => {
    if (task?.tab) window.browserAPI?.tasksOpen(task.tab.windowId, task.tab.tabId);
  };

  const flash = (text: string) => {
    setNotice(text);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => setNotice(''), 3000);
  };

  /** End a process; from the keys only on the second press (`confirmed` from the menu). */
  const endProcess = async (p: ViewProcess, confirmed: boolean) => {
    if (!p.endable) {
      flash(p.tasks[0]?.kind === 'browser' ? 'The browser process cannot be ended' : 'This process runs the browser’s own pages');
      return;
    }
    if (!confirmed && pendingEnd() !== p.id) {
      setPendingEnd(p.id);
      return;
    }
    setPendingEnd(null);
    const ended = await window.browserAPI?.tasksEnd(p.pid, p.created);
    if (!ended) flash('The process could not be ended');
    void refresh();
  };

  const endSelected = () => {
    const row = current();
    if (row) void endProcess(row.p, false);
  };

  /** The row's actions, on a right click */
  const showMenu = async (e: MouseEvent, p: ViewProcess, task: ViewTask) => {
    e.preventDefault();
    select(task.id);
    const items: ContextMenuItem[] = [{ id: 'open', label: 'Go to Tab', enabled: !!task.tab, accelerator: 'Enter' }];
    if (task.kind === 'tab') items.push({ id: 'close', label: 'Close Tab' });
    items.push(
      { type: 'separator' },
      { id: 'end', label: 'End Process', enabled: p.endable, accelerator: removeRowAccelerator(isMac) },
      { type: 'separator' },
      { id: 'copy-pid', label: 'Copy Process ID' },
    );
    // A subframe's title is its origin, a service worker's its scope
    const address = task.url ?? (task.kind === 'subframe' || task.kind === 'worker' ? task.title : undefined);
    if (address) items.push({ id: 'copy-address', label: 'Copy Address' });
    const choice = await window.browserAPI?.showContextMenu(items);
    if (choice === 'open') open(task);
    else if (choice === 'close' && task.tab) {
      window.browserAPI.tasksCloseTab(task.tab.windowId, task.tab.tabId);
      setTimeout(() => void refresh(), 250);
    } else if (choice === 'end') void endProcess(p, true);
    else if (choice === 'copy-pid') void navigator.clipboard.writeText(String(p.pid));
    else if (choice === 'copy-address' && address) void navigator.clipboard.writeText(address);
  };

  const sortBy = (key: SortKey) => {
    const now = sort();
    const next = now.key === key ? { key, desc: !now.desc } : { key, desc: key !== 'task' };
    setSort(next);
    localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(next));
    scrollToSelected();
  };

  onMount(() => {
    inputRef?.focus();
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        move(e.key === 'ArrowDown' ? 1 : -1);
      } else if (e.key === 'PageDown' || e.key === 'PageUp') {
        e.preventDefault();
        move(e.key === 'PageDown' ? 10 : -10);
      } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
        // → / ← unfold and fold the selected row while the caret is at the end of the search
        const input = inputRef;
        const atEnd = !input || (input.selectionStart === input.value.length && input.selectionEnd === input.value.length);
        const id = selected();
        if (!atEnd || !id) return;
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          setExpanded(id);
          scrollToSelected();
        } else if (expanded() === id) {
          e.preventDefault();
          setExpanded(null);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        open(current()?.t);
      } else if (isRemoveRowKey(e, isMac)) {
        e.preventDefault();
        void endSelected();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    onCleanup(() => {
      clearInterval(timer);
      clearTimeout(noticeTimer);
      window.removeEventListener('keydown', handleKeyDown);
    });
  });

  const endKeys = formatAccelerator(removeRowAccelerator(isMac)).join(isMac ? '' : '+');

  return (
    <div class="TaskManager" onClick={(e) => e.stopPropagation()}>
      <div class="TaskManager__header">
        <Activity class="TaskManager__icon" size={20} />
        <input
          ref={inputRef}
          type="text"
          class="TaskManager__input"
          placeholder="Task manager…"
          value={query()}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            setPendingEnd(null);
            scrollToSelected();
          }}
        />
      </div>

      <div class="TaskManager__columns">
        <For each={COLUMNS}>
          {(column) => (
            <button
              type="button"
              class={`TaskManager__column --${column.key} ${sort().key === column.key ? '--active' : ''}`}
              title={column.title}
              onClick={() => sortBy(column.key)}
            >
              {column.label}
              <Show when={sort().key === column.key}>
                <Dynamic component={sort().desc ? ChevronDown : ChevronUp} size={12} />
              </Show>
            </button>
          )}
        </For>
      </div>

      <div class="TaskManager__list" ref={listRef}>
        <Show when={loaded() && rows().length === 0}>
          <div class="TaskManager__empty">{query().trim() ? 'No tasks match' : 'No processes'}</div>
        </Show>
        <For each={processes()}>
          {(p) => (
            <div
              class="TaskManager__group"
              classList={{ '--current': current()?.p.id === p.id, '--ending': pendingEnd() === p.id }}
            >
              <For each={visibleTasks(p)}>
                {(task, index) => (
                  <div
                    class="TaskManager__row"
                    classList={{ '--selected': selected() === task.id }}
                    data-task={task.id}
                    onClick={(e) => clickRow(e, task.id)}
                    onDblClick={() => open(task)}
                    onContextMenu={(e) => void showMenu(e, p, task)}
                  >
                    <div class="TaskManager__task">
                      <TaskIcon task={task} />
                      <Show when={KIND_LABEL[task.kind]}>
                        {(label) => <span class="TaskManager__kind">{label()}</span>}
                      </Show>
                      <span class="TaskManager__title">{task.title}</span>
                    </div>
                    <Show when={index() === 0} fallback={<><span /><span /><span /><span /></>}>
                      <span class="TaskManager__value" classList={{ '--resident': p.resident }}>
                        {p.resident ? '≈ ' : ''}
                        {formatKb(p.memoryKb)}
                      </span>
                      <span class="TaskManager__value">{p.cpu.toFixed(1)}</span>
                      <span class="TaskManager__value" classList={{ '--zero': p.gpuKb !== undefined && p.gpuKb < 0.5 }}>
                        <Show when={p.gpuKb !== undefined} fallback={<span class="TaskManager__dim">–</span>}>
                          {formatGpu(p.gpuKb!)}
                        </Show>
                      </span>
                      <span class="TaskManager__value">
                        <Show when={p.js} fallback={<span class="TaskManager__dim">–</span>}>
                          {(js) => formatHeap(js().usedKb, js().allocatedKb)}
                        </Show>
                      </span>
                    </Show>
                    <Show when={expanded() === task.id}>
                      <div class="TaskManager__details">
                        <Show when={task.url && task.url !== task.title}>
                          <div class="TaskManager__details-url">{pageAddress(task.url!)}</div>
                        </Show>
                        <div>{processDetails(p)}</div>
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          )}
        </For>
      </div>

      <Show when={loaded()}>
        <div class="TaskManager__total">
          <span class="TaskManager__total-label">
            Total
            <span class="TaskManager__total-count">
              {totals().count} {totals().count === 1 ? 'process' : 'processes'}
              {query().trim() ? ' shown' : ''}
            </span>
          </span>
          <span class="TaskManager__value" classList={{ '--resident': totals().resident }}>
            {totals().resident ? '≈ ' : ''}
            {formatKb(totals().memoryKb)}
          </span>
          <span class="TaskManager__value">{totals().cpu.toFixed(1)}</span>
          <span class="TaskManager__value">
            <Show when={totals().gpuKb !== undefined} fallback={<span class="TaskManager__dim">–</span>}>
              {formatGpu(totals().gpuKb!)}
            </Show>
          </span>
          <span class="TaskManager__value">
            <Show when={totals().js} fallback={<span class="TaskManager__dim">–</span>}>
              {(js) => formatHeap(js().usedKb, js().allocatedKb)}
            </Show>
          </span>
        </div>
      </Show>

      <div class="TaskManager__footer">
        <Show
          when={pendingEnd()}
          fallback={
            <>
              <span><kbd>↵</kbd> go to tab</span>
              <span><kbd>→</kbd> details</span>
              <span><kbd>{endKeys}</kbd> end process</span>
              <span><kbd>esc</kbd> close</span>
            </>
          }
        >
          <span class="TaskManager__confirm">
            Press {endKeys} again to end this process
            {(() => {
              const n = state.processes.find((p) => p.id === pendingEnd())?.tasks.length ?? 0;
              return n > 1 ? ` and its ${n} tasks` : '';
            })()}
          </span>
        </Show>
        <Show when={notice()}>
          <span class="TaskManager__notice">{notice()}</span>
        </Show>
      </div>
    </div>
  );
}
