import { app, BrowserWindow, ipcMain, session, webContents, WebContents } from 'electron';
import type { TabManager } from './TabManager';
import { dumpMemory, ProcessDump } from './memoryDump';

/**
 * The task manager (overlay mode 'tasks', src/renderer/components/TaskManager): every process of
 * the app, with what runs in it, as in Chrome's.
 *
 * - `app.getAppMetrics()` lists the processes with their CPU and resident memory.
 * - Their owners come from the windows (overlay, title bar, tabs), the out-of-process iframes of
 *   each page (`frame.osProcessId`), the other webContents (extension popups, DevTools) and the
 *   running service workers.
 * - On macOS the resident set counts shared pages: an empty renderer is ~75 MB resident and ~17 MB
 *   footprint, which Chrome shows. The footprint of every process comes from Chromium's memory
 *   dump (memoryDump.ts). Without one (something else is tracing) a renderer with one of our
 *   preloads tells its own (below), and any other process shows its resident set, marked.
 * - GPU memory: what the GPU process holds for each client process (`gpu/shared_images/client_<id>`
 *   and `gpu/transfer_memory/client_<id>` of a 'light' dump, taken every GPU_DUMP_EVERY_MS; the
 *   client id is Chromium's child process id). The GPU process's row has the rest (the driver,
 *   ANGLE, the display compositor), so the column adds up to all of it. WebGL textures are ANGLE
 *   allocations, not a client's: they count in the GPU process's row.
 * - Every renderer with one of our preloads answers `tasks:measure` with its V8 heap (and footprint)
 *   (preload-tab, preload-ui, preload-extension-compat for extension pages and service workers).
 * - A service worker's process has no webContents: its OS pid comes from the worker's own answer.
 */

export type TaskKind =
  | 'browser'
  | 'gpu'
  | 'utility'
  | 'renderer'
  | 'ui'
  | 'tab'
  | 'subframe'
  | 'extension'
  | 'worker'
  | 'devtools'
  | 'page';

export interface TaskEntry {
  kind: TaskKind;
  title: string;
  /** The page's icon as a data URL (tabs) */
  favicon?: string;
  /** For the extension's icon (crx://) */
  extensionId?: string;
  /** The tab Enter switches to: a tab's own page, or the page of a subframe or DevTools */
  tab?: { windowId: number; tabId: string };
  /** The page's address, where the title is not it (tabs, other pages) */
  url?: string;
  /** The tab in front of the window that asked: the task manager opens on it */
  active?: boolean;
}

/** What the row's tooltip tells beside the columns */
export interface TaskProcessInfo {
  /** Chromium's process type: Browser, Tab (any renderer), GPU, Utility… */
  type: string;
  /** A utility process's service: Network Service, Audio Service… */
  service?: string;
  /** Resident set and its peak, in KB; memoryKb is the footprint */
  residentKb: number;
  peakResidentKb: number;
  /** CPU time since the process started, in seconds */
  cpuSeconds?: number;
  /** Wake-ups from idle a second, since the previous sample (0 on Windows) */
  idleWakeups: number;
  /** Sandboxed by the OS (macOS and Windows only) */
  sandboxed?: boolean;
}

export interface TaskProcess {
  pid: number;
  /** With pid, names the process for tasks:end (pids are reused) */
  created: number;
  /** In KB: the footprint, or the resident set when `resident` */
  memoryKb: number;
  resident: boolean;
  /** GPU memory in KB (see above); undefined until a dump has told */
  gpuKb?: number;
  /** % of one core since the previous sample */
  cpu: number;
  /** V8 heap in KB, when the process answered */
  js?: { allocatedKb: number; usedKb: number };
  /** False for the browser process and processes of the browser's own UI */
  endable: boolean;
  info: TaskProcessInfo;
  tasks: TaskEntry[];
}

/** What TabManager.taskPages gives for a window. */
export interface TaskPages {
  /** None for a tab set no window shows (TabManager.detach). */
  overlay?: WebContents;
  /** The window's own webContents (the pinned strip, or blank), and the auto-hiding strip's view */
  titleBars: WebContents[];
  /** The view of the window's notices (toast.ts), once made */
  notices?: WebContents;
  /** The view of the window's link hint (linkHint.ts), once made */
  linkHint?: WebContents;
  tabs: { id: string; title: string; url: string; favicon?: string; webContents: WebContents }[];
  activeTabId: string | null;
}

/** What a renderer tells about its own process (the `tasks:measure` handler in each preload). */
interface ProcessReport {
  pid: number;
  footprintKb?: number;
  jsAllocatedKb?: number;
  jsUsedKb?: number;
}

const MEASURE_TIMEOUT_MS = 400;
/** CPU % is an average since the previous getAppMetrics(); one older than this starts a new interval first. */
const STALE_METRICS_MS = 2000;
const PRIMED_INTERVAL_MS = 300;

const EXTENSION_URL = /^chrome-extension:\/\/([a-p]{32})\//;

/** A 'light' dump (with GPU memory by client) at most this often; 'background' ones in between */
const GPU_DUMP_EVERY_MS = 3000;
/** GPU memory older than this is not shown */
const GPU_STALE_MS = 10_000;
const GPU_CLIENT = /^gpu\/(?:shared_images|transfer_memory)\/client_(0x[0-9a-f]+|\d+)$/i;
const keepAllocator = (name: string) => name === 'gpu' || GPU_CLIENT.test(name);

/** The last light dump's GPU memory: Chromium child process id → KB, and the GPU process's total */
let gpuMemory: { at: number; clients: Map<number, number>; totalKb: number } | undefined;

let nextRequest = 1;
const pending = new Map<number, { senderId: number; finish: (report?: ProcessReport) => void }>();
let lastMetricsAt = 0;
let inflight: Promise<TaskProcess[]> | null = null;
/** The last sample's processes, which tasks:end checks a request against. */
let lastSample = new Map<number, TaskProcess>();

ipcMain.on('tasks:measured', (event, id: unknown, report: unknown) => {
  const request = pending.get(Number(id));
  if (request && request.senderId === event.sender.id) request.finish(toReport(report));
});

function toReport(value: unknown): ProcessReport | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined);
  const pid = num(v.pid);
  if (!pid) return undefined;
  return { pid, footprintKb: num(v.footprintKb), jsAllocatedKb: num(v.jsAllocatedKb), jsUsedKb: num(v.jsUsedKb) };
}

function askPage(wc: WebContents): Promise<ProcessReport | undefined> {
  return new Promise((resolve) => {
    const id = nextRequest++;
    let timer: NodeJS.Timeout | undefined = undefined;
    const finish = (report?: ProcessReport) => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(report);
    };
    timer = setTimeout(finish, MEASURE_TIMEOUT_MS);
    pending.set(id, { senderId: wc.id, finish });
    try {
      wc.send('tasks:measure', id);
    } catch {
      finish();
    }
  });
}

function askWorker(worker: Electron.ServiceWorkerMain): Promise<ProcessReport | undefined> {
  return new Promise((resolve) => {
    const id = nextRequest++;
    let timer: NodeJS.Timeout | undefined = undefined;
    const onReply = (_event: unknown, replyId: unknown, report: unknown) => {
      if (Number(replyId) === id) finish(toReport(report));
    };
    const finish = (report?: ProcessReport) => {
      clearTimeout(timer);
      worker.ipc.off('tasks:measured', onReply);
      resolve(report);
    };
    timer = setTimeout(finish, MEASURE_TIMEOUT_MS);
    worker.ipc.on('tasks:measured', onReply);
    try {
      worker.send('tasks:measure', id);
    } catch {
      finish();
    }
  });
}

function extensionName(id: string): string {
  return session.defaultSession.extensions.getExtension(id)?.name ?? id;
}

function liveContents(wc: WebContents | undefined): wc is WebContents {
  return !!wc && !wc.isDestroyed() && !wc.isCrashed();
}

/** The task of a process nothing of ours runs in. */
function processTask(metric: Electron.ProcessMetric): TaskEntry {
  switch (metric.type) {
    case 'Browser':
      return { kind: 'browser', title: 'Browser' };
    case 'GPU':
      return { kind: 'gpu', title: 'GPU process' };
    case 'Utility':
      return { kind: 'utility', title: metric.name || metric.serviceName || 'Utility' };
    case 'Tab':
      return { kind: 'renderer', title: 'Renderer' };
    default:
      return { kind: 'utility', title: metric.name || metric.type };
  }
}

/**
 * One page's iframes in one process: Chrome lists them by site. Site isolation gives a process one
 * site, so their hosts share a registrable domain, e.g. MDN's playgrounds on <hash>.mdnplay.dev.
 * Without a public suffix list that domain is the hosts' common labels, if at least two; anything
 * else (sites sharing a process past the process limit) is listed origin by origin.
 */
function subframeTitles(origins: Set<string>): string[] {
  if (origins.size === 1) return [...origins];
  const urls = [...origins].map((origin) => new URL(origin));
  const labels = urls.map((url) => url.hostname.split('.').reverse());
  const common: string[] = [];
  for (let i = 0; labels.every((l) => i < l.length && l[i] === labels[0][i]); i++) common.push(labels[0][i]);
  const scheme = urls[0].protocol;
  if (common.length < 2 || !urls.every((url) => url.protocol === scheme)) return [...origins];
  return [`${scheme}//${common.reverse().join('.')}`];
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Every process with its tasks, memory and CPU. Concurrent calls share one sample. The memory dump
 * goes through `via`'s debugger: the overlay that asks.
 */
export async function sampleTasks(managers: ReadonlyMap<number, TabManager>, via?: WebContents): Promise<TaskProcess[]> {
  inflight ??= collect(managers, via).finally(() => {
    inflight = null;
  });
  const processes = await inflight;
  // The active tab of the asking window, marked for that window only: callers share the sample
  const windowId = via && !via.isDestroyed() ? BrowserWindow.fromWebContents(via)?.id : undefined;
  const activeTabId = windowId === undefined ? undefined : managers.get(windowId)?.taskPages().activeTabId;
  if (!activeTabId) return processes;
  const isActive = (task: TaskEntry) => task.kind === 'tab' && task.tab?.windowId === windowId && task.tab?.tabId === activeTabId;
  return processes.map((p) => (p.tasks.some(isActive) ? { ...p, tasks: p.tasks.map((t) => (isActive(t) ? { ...t, active: true } : t)) } : p));
}

/** The GPU process's memory by client, from a light dump. */
function readGpuMemory(dump: Map<number, ProcessDump>, gpuPid: number | undefined) {
  const gpu = gpuPid === undefined ? undefined : dump.get(gpuPid);
  const totalKb = gpu?.allocators.get('gpu');
  if (!gpu || totalKb === undefined) return undefined;
  const clients = new Map<number, number>();
  for (const [name, kb] of gpu.allocators) {
    const id = GPU_CLIENT.exec(name)?.[1];
    if (id !== undefined) clients.set(Number(id), (clients.get(Number(id)) ?? 0) + kb);
  }
  return { at: Date.now(), clients, totalKb };
}

async function collect(managers: ReadonlyMap<number, TabManager>, via?: WebContents): Promise<TaskProcess[]> {
  const started = Date.now();
  const primed = started - lastMetricsAt > STALE_METRICS_MS;
  if (primed) app.getAppMetrics();
  const dumpLevel = !gpuMemory || started - gpuMemory.at >= GPU_DUMP_EVERY_MS ? 'light' : 'background';
  const dumping = via ? dumpMemory(via, dumpLevel, keepAllocator) : Promise.resolve(undefined);

  /** OS pid → what runs in it */
  const tasks = new Map<number, TaskEntry[]>();
  /** OS pid → a page of ours that reports for it */
  const reporters = new Map<number, WebContents>();
  /** Processes of the browser's own UI: ending one leaves the window without its overlay or title bar */
  const browserUi = new Set<number>();
  /** Chromium's child process id → OS pid, for the service workers */
  const osPid = new Map<number, number>();
  const seen = new Set<number>();

  const add = (pid: number, task: TaskEntry) => {
    if (pid <= 0) return;
    const list = tasks.get(pid);
    if (list) list.push(task);
    else tasks.set(pid, [task]);
  };

  const addPage = (wc: WebContents, task: TaskEntry, reports: boolean): number => {
    seen.add(wc.id);
    const pid = wc.getOSProcessId();
    if (pid <= 0) return 0;
    osPid.set(wc.getProcessId(), pid);
    add(pid, task);
    // No preload runs in a blank page (the hidden title bar): asking it would only wait for the timeout
    const url = wc.getURL();
    if (reports && url && url !== 'about:blank' && !reporters.has(pid)) reporters.set(pid, wc);
    // Out-of-process iframes, by process
    const frameOrigins = new Map<number, Set<string>>();
    try {
      for (const frame of wc.mainFrame.framesInSubtree) {
        const framePid = frame.osProcessId;
        if (framePid <= 0) continue;
        osPid.set(frame.processId, framePid);
        if (framePid === pid || !frame.origin || frame.origin === 'null') continue;
        const origins = frameOrigins.get(framePid);
        if (origins) origins.add(frame.origin);
        else frameOrigins.set(framePid, new Set([frame.origin]));
      }
    } catch {
      // A frame went away meanwhile
    }
    for (const [framePid, origins] of frameOrigins) {
      for (const title of subframeTitles(origins)) add(framePid, { kind: 'subframe', title, tab: task.tab });
    }
    return pid;
  };

  /** DevTools webContents id → the tab it inspects */
  const devTools = new Map<number, TaskEntry>();
  for (const [windowId, manager] of managers) {
    const pages = manager.taskPages();
    if (liveContents(pages.overlay)) browserUi.add(addPage(pages.overlay, { kind: 'ui', title: 'Overlay' }, true));
    for (const wc of pages.titleBars) if (liveContents(wc)) browserUi.add(addPage(wc, { kind: 'ui', title: 'Title bar' }, true));
    if (liveContents(pages.notices)) browserUi.add(addPage(pages.notices, { kind: 'ui', title: 'Notices' }, true));
    if (liveContents(pages.linkHint)) browserUi.add(addPage(pages.linkHint, { kind: 'ui', title: 'Link hint' }, true));
    for (const tab of pages.tabs) {
      if (!liveContents(tab.webContents)) continue;
      const task: TaskEntry = { kind: 'tab', title: tab.title || tab.url, url: tab.url, favicon: tab.favicon, tab: { windowId, tabId: tab.id } };
      addPage(tab.webContents, task, true);
      const inspector = tab.webContents.devToolsWebContents;
      if (inspector && !inspector.isDestroyed()) devTools.set(inspector.id, { kind: 'devtools', title: task.title, tab: task.tab });
    }
  }

  // Extension popups and pages outside tabs, DevTools
  for (const wc of webContents.getAllWebContents()) {
    if (seen.has(wc.id) || !liveContents(wc)) continue;
    const url = wc.getURL();
    const extensionId = EXTENSION_URL.exec(url)?.[1];
    if (extensionId) addPage(wc, { kind: 'extension', title: extensionName(extensionId), extensionId }, true);
    else if (url.startsWith('devtools://')) addPage(wc, devTools.get(wc.id) ?? { kind: 'devtools', title: 'DevTools' }, false);
    else addPage(wc, { kind: 'page', title: wc.getTitle() || url || 'Page', url }, true);
  }

  // Service workers: in a page's process, or in their own, whose pid only the worker can tell
  const ses = session.defaultSession;
  const workerReports: Promise<ProcessReport | undefined>[] = [];
  for (const [versionId, info] of Object.entries(ses.serviceWorkers.getAllRunning())) {
    const extensionId = EXTENSION_URL.exec(info.scope)?.[1];
    const task: TaskEntry = extensionId
      ? { kind: 'extension', title: extensionName(extensionId), extensionId }
      : { kind: 'worker', title: info.scope };
    const pid = osPid.get(info.renderProcessId);
    if (pid) {
      add(pid, task);
      continue;
    }
    const worker = ses.serviceWorkers.getWorkerFromVersionID(Number(versionId));
    if (!worker || worker.isDestroyed()) continue;
    workerReports.push(
      askWorker(worker).then((report) => {
        if (report) add(report.pid, task);
        return report;
      }),
    );
  }

  const pageReports = [...reporters.values()].map(askPage);
  const reports = new Map<number, ProcessReport>();
  for (const report of await Promise.all([...pageReports, ...workerReports])) {
    if (!report) continue;
    const known = reports.get(report.pid);
    // A worker reports its heap only; a page of the same process knows the footprint too
    if (!known || (known.footprintKb === undefined && report.footprintKb !== undefined)) reports.set(report.pid, report);
  }

  const [browserMemory, browserHeap] = await Promise.all([
    process.getProcessMemoryInfo().catch(() => undefined),
    Promise.resolve(process.getHeapStatistics()),
  ]);
  reports.set(process.pid, {
    pid: process.pid,
    footprintKb: browserMemory?.private,
    jsAllocatedKb: browserHeap.totalHeapSize,
    jsUsedKb: browserHeap.usedHeapSize,
  });

  const dump = await dumping;
  const wait = PRIMED_INTERVAL_MS - (Date.now() - started);
  if (primed && wait > 0) await delay(wait);
  const metrics = app.getAppMetrics();
  lastMetricsAt = Date.now();

  const gpuPid = metrics.find((m) => m.type === 'GPU')?.pid;
  if (dump && dumpLevel === 'light') gpuMemory = readGpuMemory(dump, gpuPid) ?? gpuMemory;
  /** OS pid → GPU memory; undefined while no dump has told */
  let gpuByPid: Map<number, number> | undefined;
  if (gpuMemory && Date.now() - gpuMemory.at < GPU_STALE_MS) {
    gpuByPid = new Map();
    let attributed = 0;
    for (const [client, kb] of gpuMemory.clients) {
      const pid = osPid.get(client);
      if (pid === undefined || pid === gpuPid) continue;
      gpuByPid.set(pid, (gpuByPid.get(pid) ?? 0) + kb);
      attributed += kb;
    }
    // The rest is the GPU process's own; the current dump's total is newer than the light one's
    const totalKb = (gpuPid !== undefined ? dump?.get(gpuPid)?.allocators.get('gpu') : undefined) ?? gpuMemory.totalKb;
    if (gpuPid !== undefined) gpuByPid.set(gpuPid, Math.max(0, totalKb - attributed));
  }

  const processes = metrics.map((metric): TaskProcess => {
    const report = reports.get(metric.pid);
    const footprint = dump?.get(metric.pid)?.footprintKb ?? report?.footprintKb;
    return {
      pid: metric.pid,
      created: metric.creationTime,
      memoryKb: footprint ?? metric.memory.workingSetSize,
      resident: footprint === undefined,
      gpuKb: gpuByPid ? (gpuByPid.get(metric.pid) ?? 0) : undefined,
      cpu: metric.cpu.percentCPUUsage,
      js:
        report?.jsAllocatedKb !== undefined && report.jsUsedKb !== undefined
          ? { allocatedKb: report.jsAllocatedKb, usedKb: report.jsUsedKb }
          : undefined,
      endable: metric.type !== 'Browser' && !browserUi.has(metric.pid),
      info: {
        type: metric.type,
        service: metric.name || undefined,
        residentKb: metric.memory.workingSetSize,
        peakResidentKb: metric.memory.peakWorkingSetSize,
        cpuSeconds: metric.cpu.cumulativeCPUUsage,
        idleWakeups: metric.cpu.idleWakeupsPerSecond,
        sandboxed: metric.sandboxed,
      },
      tasks: tasks.get(metric.pid) ?? [processTask(metric)],
    };
  });
  lastSample = new Map(processes.map((p) => [p.pid, p]));
  return processes;
}

/**
 * End a process of the last sample, as Chrome's End Process does. A renderer goes through its
 * webContents, so its tabs see a crash (tabCrash.ts: the active one asks, the others reload when
 * switched to); any other process is killed, and Chromium starts the GPU and utility ones again.
 */
export function endTaskProcess(pid: number, created: number, managers: ReadonlyMap<number, TabManager>): boolean {
  const known = lastSample.get(pid);
  if (!known || known.created !== created || !known.endable) return false;
  // The browser's UI may have moved into this process since the sample
  for (const manager of managers.values()) {
    const { overlay, titleBars, notices, linkHint } = manager.taskPages();
    if ([overlay, ...titleBars, ...(notices ? [notices] : []), ...(linkHint ? [linkHint] : [])].some((wc) => liveContents(wc) && wc.getOSProcessId() === pid)) return false;
  }
  const host = webContents.getAllWebContents().find((wc) => liveContents(wc) && wc.getOSProcessId() === pid);
  if (host) {
    host.forcefullyCrashRenderer();
    return true;
  }
  // Still the same child of ours: the pid may have gone to another process since the sample.
  // Gone already (an idle service worker stops by itself) is as good as ended.
  const now = app.getAppMetrics().find((m) => m.pid === pid);
  lastMetricsAt = Date.now();
  if (!now) return true;
  if (now.creationTime !== created) return false;
  try {
    process.kill(pid, 'SIGKILL');
    return true;
  } catch {
    return false;
  }
}
