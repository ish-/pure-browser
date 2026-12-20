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
import type { TaskEntry, TaskKind, TaskProcess } from '@/preload/preload-ui';
import { PARTITION } from '@/renderer/components/Extensions/extensionActions';
import { formatAccelerator, isMac } from '@/renderer/components/Hotkeys/hotkeyGroups';
import { isRemoveRowKey, removeRowAccelerator } from '@/shared/commands';
import './TaskManager.css';

/*
 * The task manager (overlay mode 'tasks', Shift+Esc): every process of the app with what runs in
 * it, as Chrome's lists them. The sample comes from src/main/tasks.ts once a second while open.
 * A process's numbers are on its first row; the rows under it share them.
 */

const REFRESH_MS = 1000;
const SORT_STORAGE_KEY = 'taskManagerSort';

type SortKey = 'task' | 'memory' | 'cpu' | 'js' | 'pid';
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
  { key: 'memory', label: 'Memory', title: 'Memory footprint. ≈: resident memory, for a process that cannot report its footprint' },
  { key: 'cpu', label: 'CPU', title: '% of one core' },
  { key: 'js', label: 'JavaScript', title: 'V8 heap: live / allocated' },
  { key: 'pid', label: 'PID', title: 'Process ID' },
];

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

/** "63.3 / 70.0 MB"; both units when they differ. */
function formatHeap(usedKb: number, allocatedKb: number): string {
  const used = formatKb(usedKb);
  const allocated = formatKb(allocatedKb);
  const unit = (s: string) => s.slice(s.lastIndexOf(' '));
  return unit(used) === unit(allocated) ? `${used.slice(0, used.lastIndexOf(' '))} / ${allocated}` : `${used} / ${allocated}`;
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
    case 'js':
      return p.js?.usedKb ?? -1;
    default:
      return p.pid;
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
    if (!q) return p.tasks;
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

  /** Rows in display order, for the arrow keys */
  const rows = createMemo(() => processes().flatMap((p) => visibleTasks(p).map((t) => ({ p, t }))));
  const current = () => rows().find((r) => r.t.id === selected());

  // A selected task that went away (its process ended) passes the selection to the row in its place
  createEffect(() => {
    const list = rows();
    const index = list.findIndex((r) => r.t.id === selected());
    if (index >= 0) lastIndex = index;
    else if (list.length) setSelected(list[Math.min(lastIndex, list.length - 1)].t.id);
  });

  const scrollToSelected = () =>
    requestAnimationFrame(() => {
      const id = selected();
      const el = id ? listRef?.querySelector(`[data-task="${CSS.escape(id)}"]`) : null;
      el?.scrollIntoView({ block: 'nearest' });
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

  const open = (task: ViewTask | undefined) => {
    if (task?.tab) window.browserAPI?.tasksOpen(task.tab.windowId, task.tab.tabId);
  };

  const flash = (text: string) => {
    setNotice(text);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => setNotice(''), 3000);
  };

  const endSelected = async () => {
    const row = current();
    if (!row) return;
    const p = row.p;
    if (!p.endable) {
      flash(p.tasks[0]?.kind === 'browser' ? 'The browser process cannot be ended' : 'This process runs the browser’s own pages');
      return;
    }
    if (pendingEnd() !== p.id) {
      setPendingEnd(p.id);
      return;
    }
    setPendingEnd(null);
    const ended = await window.browserAPI?.tasksEnd(p.pid, p.created);
    if (!ended) flash('The process could not be ended');
    void refresh();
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
        <Show when={loaded()}>
          <span class="TaskManager__count">
            {processes().length} {processes().length === 1 ? 'process' : 'processes'}
          </span>
        </Show>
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
                    onClick={() => select(task.id)}
                    onDblClick={() => open(task)}
                  >
                    <div class="TaskManager__task" title={task.title}>
                      <TaskIcon task={task} />
                      <Show when={KIND_LABEL[task.kind]}>
                        {(label) => <span class="TaskManager__kind">{label()}</span>}
                      </Show>
                      <span class="TaskManager__title">{task.title}</span>
                    </div>
                    <Show when={index() === 0} fallback={<><span /><span /><span /><span /></>}>
                      <span
                        class="TaskManager__value"
                        classList={{ '--resident': p.resident }}
                        title={p.resident ? 'Resident memory: this process cannot report its footprint' : 'Memory footprint'}
                      >
                        {p.resident ? '≈ ' : ''}
                        {formatKb(p.memoryKb)}
                      </span>
                      <span class="TaskManager__value">{p.cpu.toFixed(1)}</span>
                      <span class="TaskManager__value">
                        <Show when={p.js} fallback={<span class="TaskManager__dim">–</span>}>
                          {(js) => formatHeap(js().usedKb, js().allocatedKb)}
                        </Show>
                      </span>
                      <span class="TaskManager__value --pid">{p.pid}</span>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          )}
        </For>
      </div>

      <div class="TaskManager__footer">
        <Show
          when={pendingEnd()}
          fallback={
            <>
              <span><kbd>↵</kbd> go to tab</span>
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
