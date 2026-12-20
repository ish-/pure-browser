import type { WebContents } from 'electron';

/**
 * Chromium's memory-infra dump of every process, for the task manager (tasks.ts).
 *
 * `app.getAppMetrics()` gives only the resident set on macOS, and no API gives GPU memory. The
 * dump has both: each process's `private_footprint_bytes` (what Chrome's task manager and Activity
 * Monitor call memory), and the GPU process's allocations by client process.
 *
 * Electron's contentTracing writes Perfetto protobuf, so the dump goes through CDP instead: Tracing
 * on a page of ours (the overlay that asks) with a JSON stream. Tracing is browser-wide, so the
 * dump covers every process, not only that page's. Measured with 7 processes: 'background' ~25 ms
 * and ~250 KB (footprints, top-level allocators), 'light' ~90 ms and ~1.3 MB (with
 * `gpu/shared_images/client_<id>`, one dump per shared image under it). Fails (undefined) while
 * something else traces.
 */

export type DumpLevel = 'background' | 'light';

export interface ProcessDump {
  footprintKb?: number;
  /** Allocator dumps that `keep` chose, name → size in KB */
  allocators: Map<string, number>;
}

const TIMEOUT_MS = 3000;
/** The debugger stays attached between the task manager's samples, and goes after this. */
const DETACH_AFTER_MS = 5000;

/** Pages whose debugger we attached, with the timer that detaches it */
const ours = new WeakMap<WebContents, NodeJS.Timeout | undefined>();

function hexKb(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const bytes = parseInt(value, 16);
  return Number.isFinite(bytes) ? bytes / 1024 : undefined;
}

function scheduleDetach(wc: WebContents) {
  clearTimeout(ours.get(wc));
  ours.set(
    wc,
    setTimeout(() => {
      ours.delete(wc);
      if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    }, DETACH_AFTER_MS),
  );
}

/**
 * Every process's dump, by OS pid. `keep` picks the allocator dumps to return (a light dump has
 * thousands); undefined if the dump could not be taken.
 */
export async function dumpMemory(
  via: WebContents,
  level: DumpLevel,
  keep: (name: string) => boolean,
): Promise<Map<number, ProcessDump> | undefined> {
  if (via.isDestroyed()) return undefined;
  const dbg = via.debugger;
  try {
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
      ours.set(via, undefined);
    }
  } catch {
    return undefined;
  }
  // Ours to detach only if we attached it
  if (ours.has(via)) scheduleDetach(via);

  let onMessage: ((event: unknown, method: string, params: any) => void) | undefined;
  try {
    const complete = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('tracing timed out')), TIMEOUT_MS);
      onMessage = (_event, method, params) => {
        if (method !== 'Tracing.tracingComplete') return;
        clearTimeout(timer);
        if (params?.stream) resolve(params.stream);
        else reject(new Error('no trace stream'));
      };
      dbg.on('message', onMessage);
    });
    complete.catch(() => {});

    await dbg.sendCommand('Tracing.start', {
      traceConfig: {
        includedCategories: ['disabled-by-default-memory-infra'],
        excludedCategories: ['*'],
        memoryDumpConfig: { triggers: [] },
      },
      transferMode: 'ReturnAsStream',
      streamFormat: 'json',
    });
    let dumped = false;
    try {
      dumped = (await dbg.sendCommand('Tracing.requestMemoryDump', { deterministic: false, levelOfDetail: level }))?.success === true;
    } finally {
      await dbg.sendCommand('Tracing.end');
    }
    const stream = await complete;
    const chunks: string[] = [];
    for (;;) {
      const read = await dbg.sendCommand('IO.read', { handle: stream, size: 1 << 20 });
      chunks.push(read.base64Encoded ? Buffer.from(read.data, 'base64').toString('utf8') : read.data);
      if (read.eof) break;
    }
    await dbg.sendCommand('IO.close', { handle: stream }).catch(() => {});
    if (!dumped) return undefined;
    return parseTrace(chunks.join(''), keep);
  } catch (err) {
    console.warn('[memoryDump] failed:', (err as Error).message);
    return undefined;
  } finally {
    if (onMessage) dbg.off('message', onMessage);
  }
}

function parseTrace(text: string, keep: (name: string) => boolean): Map<number, ProcessDump> {
  const json = JSON.parse(text);
  const events: any[] = Array.isArray(json) ? json : (json.traceEvents ?? []);
  const processes = new Map<number, ProcessDump>();
  for (const event of events) {
    // One process's dump comes in several events: its totals, and its allocators
    const dumps = event?.ph === 'v' ? event.args?.dumps : undefined;
    if (!dumps || typeof event.pid !== 'number') continue;
    let dump = processes.get(event.pid);
    if (!dump) processes.set(event.pid, (dump = { allocators: new Map() }));
    const footprint = hexKb(dumps.process_totals?.private_footprint_bytes);
    if (footprint !== undefined) dump.footprintKb = footprint;
    for (const [name, allocator] of Object.entries<any>(dumps.allocators ?? {})) {
      if (!keep(name)) continue;
      const size = hexKb(allocator?.attrs?.size?.value);
      if (size !== undefined) dump.allocators.set(name, size);
    }
  }
  return processes;
}
