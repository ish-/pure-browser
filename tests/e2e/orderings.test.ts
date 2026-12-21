/**
 * Both orderings under random use (docs/architecture/tabs.md#orderings). Whatever a run of
 * opening, closing, reopening, switching, pinning, moving, sleeping, archiving, going back and
 * popups does, after each step openOrder and switchHistory hold the window's tabs once each,
 * the active tab is first in switchHistory and the pinned tabs come first in openOrder.
 *
 * The runs are seeded: a failure names its seed and step, and `SYGN_E2E_SEED=<n>` runs that
 * seed alone. Loads, popups and closes finish between the steps, so a seed does not replay the
 * same interleaving twice.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { launch, type App } from './lib/app.ts';
import { html, TestServer } from './lib/server.ts';

const SEEDS = process.env.SYGN_E2E_SEED ? [Number(process.env.SYGN_E2E_SEED)] : [1, 2, 3, 4];
const STEPS = 150;
/** Past this many tabs the run closes more than it opens. */
const CROWDED = 10;

/** Operations and how often each is picked. */
const OPS = {
  open: 4, openNext: 2, openBackground: 3, popup: 2, navigate: 2,
  close: 4, closeForReal: 2, closeActive: 2, back: 3, reopen: 3,
  switch: 4, byNumber: 2, pin: 2, move: 3, keepAwake: 1, sleep: 2, archive: 2, restore: 1,
} satisfies Record<string, number>;
type Op = keyof typeof OPS;

let app: App;
let server: TestServer;

before(async () => {
  server = await new TestServer().start();
  // A page that opens a popup when the test asks it to, with a user gesture.
  server.route('/opener', html('opener', '<p>opener</p>'));
  app = await launch();
});

after(async () => {
  await app?.quit();
  await server?.stop();
});

beforeEach(async () => {
  // One tab left, nothing to reopen: as tabs.test.ts.
  await app.eval((ctx) => {
    const m = ctx.mgr();
    const closeAllButOne = () => {
      for (const id of [...m.openOrder].slice(1)) m.closeTab(id, true, false);
      for (const t of [...m.tabs.values()]) { m.setPinned(t.id, false); m.setKeepAwake(t.id, false); }
    };
    closeAllButOne();
    while (m.reopenClosedTab()) closeAllButOne();
    m.switchToTab(m.openOrder[0]);
  });
});

/** mulberry32: a small seeded generator, enough to pick operations. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickOp(r: number, crowded: boolean): Op {
  const weights = Object.entries(OPS).map(([op, w]) => [op as Op, crowded && /^open|popup|reopen|restore/.test(op) ? 0 : w] as const);
  let x = r * weights.reduce((sum, [, w]) => sum + w, 0);
  for (const [op, w] of weights) if ((x -= w) < 0) return op;
  return 'switch';
}

for (const seed of SEEDS) {
  test(`seed ${seed}: ${STEPS} random steps keep both orderings whole`, async (t) => {
    const rand = random(seed);
    const log: string[] = [];
    let tabs = 1;
    for (let step = 0; step < STEPS; step++) {
      const op = pickOp(rand(), tabs >= CROWDED);
      const [a, b] = [rand(), rand()];
      const url = server.url(`/p/s${seed}-${step}`);
      const result = await app.eval((ctx, op: Op, a: number, b: number, url: string, opener: string) => {
        const m = ctx.mgr();
        const check = () => {
          const ids = [...m.tabs.keys()].sort();
          const sameTabs = (xs: string[]) => JSON.stringify([...xs].sort()) === JSON.stringify(ids);
          const problems: string[] = [];
          if (!ids.length) problems.push('no tab');
          if (!sameTabs(m.openOrder)) problems.push(`openOrder ${JSON.stringify(m.openOrder)}`);
          if (!sameTabs(m.switchHistory)) problems.push(`switchHistory ${JSON.stringify(m.switchHistory)}`);
          if (m.activeTabId !== m.switchHistory[0]) problems.push(`active ${m.activeTabId}, first in switchHistory ${m.switchHistory[0]}`);
          const firstUnpinned = m.openOrder.findIndex((id: string) => !m.tabs.get(id)?.pinned);
          if (firstUnpinned !== -1 && m.openOrder.slice(firstUnpinned).some((id: string) => m.tabs.get(id)?.pinned)) {
            problems.push(`a pinned tab after an unpinned one in ${JSON.stringify(m.openOrder)}`);
          }
          return problems.length ? `${problems.join('; ')} (tabs ${JSON.stringify(ids)})` : null;
        };
        const before = check();
        if (before) return { problem: `before the step: ${before}`, tabs: m.tabs.size, did: '' };

        const order: string[] = m.openOrder;
        const pick = (r: number) => order[Math.floor(r * order.length)];
        const id = pick(a);
        let did: string = op;
        switch (op) {
          case 'open': m.openTab(url); break;
          case 'openNext': m.openTab(url, true, m.activeTabId); break;
          case 'openBackground': m.openTabInBackground(url, id); did += ` from ${id}`; break;
          case 'popup': {
            // A popup with an opener: opened from the page, as a user's click does.
            const wc = ctx.activeWc();
            if (wc && /^http/.test(wc.getURL())) wc.executeJavaScript(`window.open(${JSON.stringify(opener)}, '_blank', 'popup'); 0`, true).catch(() => {});
            else did += ' (not a web page: none)';
            break;
          }
          case 'navigate': m.navigateActiveTab(url); break;
          case 'close': m.closeTabOrUnload(id); did += ` ${id}`; break;
          case 'closeForReal': m.closeTab(id); did += ` ${id}`; break;
          case 'closeActive': m.closeCurrentTab(); break;
          case 'back': { const n = m.tabs.size; did += !m.goBack() ? ' (nothing)' : m.tabs.size < n ? ' (closed to the opener)' : ''; break; }
          case 'reopen': did += m.reopenClosedTab() ? '' : ' (nothing)'; break;
          case 'switch': m.switchToTab(id); did += ` ${id}`; break;
          case 'byNumber': { const n = 1 + Math.floor(b * 9); did += ` ${n}${m.selectTabByNumber(n) ? '' : ' (none)'}`; break; }
          case 'pin': m.setPinned(id, b < 0.6); did += ` ${id} ${b < 0.6}`; break;
          case 'move': {
            const beforeId = b < 0.3 ? null : pick(b);
            const pinned = b < 0.15 ? !m.tabs.get(id)?.pinned : !!m.tabs.get(id)?.pinned;
            m.moveTab(id, beforeId, pinned, b > 0.9);
            did += ` ${id} before ${beforeId} pinned ${pinned}`;
            break;
          }
          case 'keepAwake': m.setKeepAwake(id, b < 0.5); did += ` ${id} ${b < 0.5}`; break;
          case 'sleep': did += ` ${id}${m.sleepTab(id) ? '' : ' (refused)'}`; break;
          case 'archive': did += ` ${id}${m.archiveTab(id) ? '' : ' (refused)'}`; break;
          case 'restore': m.restoreArchivedTab({ id: 'e2e', url, title: 'restored', lastSeenAt: Date.now(), archivedAt: Date.now() }); break;
        }
        return { problem: check(), tabs: m.tabs.size, did };
      }, op, a, b, url, server.url('/opener'));
      log.push(`${step}: ${result.did}`);
      assert.equal(result.problem, null, `seed ${seed}, step ${step}, after:\n${log.slice(-12).join('\n')}`);
      tabs = result.tabs;
      // Now and then let loads, popups and closes finish before the next step, now and then not:
      // the steps meet the app's own work at different points.
      if (rand() < 0.15) await new Promise((r) => setTimeout(r, 30));
    }

    // What the run did, for a reader who wonders whether a path was taken at all.
    const counts: Record<string, number> = {};
    for (const line of log) { const what = line.replace(/^\d+: (\w+).*?(\((.+)\))?$/, (_, op, __, note) => note ? `${op} (${note})` : op); counts[what] = (counts[what] ?? 0) + 1; }
    t.diagnostic(Object.entries(counts).sort().map(([k, n]) => `${k}: ${n}`).join(', '));

    // Once everything has loaded, still whole.
    await app.waitFor((ctx) => [...ctx.mgr().tabs.values()].every((t: any) => !t.view?.webContents?.isLoading()), { what: 'every tab loaded' });
    const s = await app.state();
    const ids = s.tabs.map((t) => t.id).sort();
    assert.deepEqual([...s.openOrder].sort(), ids, `seed ${seed}: openOrder at the end`);
    assert.deepEqual([...s.switchHistory].sort(), ids, `seed ${seed}: switchHistory at the end`);
    assert.equal(s.switchHistory[0], s.activeTabId, `seed ${seed}: the active tab at the end`);
  });
}
