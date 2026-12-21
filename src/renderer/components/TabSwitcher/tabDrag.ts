import { createSignal, onCleanup } from 'solid-js';

/*
 * Dragging rows of Cmd+P's tab list (TabSwitcher, with nothing typed) to reorder the tabs, as in
 * Arc's sidebar: dropped in the Pinned section a tab is pinned, dropped below it unpinned. The rows
 * reorder as the pointer passes the middle of the next one; the drop goes to main as one move
 * (TabManager.moveTab), and the order shown stays until main sends the new list.
 *
 * Pointer events, not HTML drag and drop: the list is redrawn on every reorder, which would end a
 * native drag with its source row, and the overlay around the box lets the pointer through
 * (pointer-events: none), so the list captures the pointer for the whole drag.
 *
 * Above the list, the row of spaces (SpaceBar.tsx) takes a tab too: dropped on another space's
 * icon, the tab moves to that space (targetAt, moveTo); dropped elsewhere on the row, it stays.
 */

/** Tab ids of the two sections, top to bottom. */
export interface TabSections {
  pinned: string[];
  others: string[];
}

/** A drag in progress: the order shown meanwhile. */
export interface TabDrag extends TabSections {
  id: string;
  /** The order when the drag started. */
  from: TabSections;
  /** Dropped: shown until main's new list arrives (listChanged), or DROPPED_MAX_MS. */
  dropped?: boolean;
  /**
   * Over the row of spaces (targetAt): the space the tab goes to on drop, or null where a drop
   * changes nothing. The rows show the order the drag started with meanwhile.
   */
  target?: string | null;
}

/** How far the pointer moves before a press on a row becomes a drag, not a click. */
const THRESHOLD_PX = 4;
/** Near the list's top or bottom edge the list scrolls, at most this much a frame. */
const EDGE_PX = 32;
const MAX_SCROLL_STEP_PX = 16;
const DROPPED_MAX_MS = 1000;

const same = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/** The id after `id` in its section, or null when it is last. */
function nextIn(sections: TabSections, id: string): string | null {
  const list = sections.pinned.includes(id) ? sections.pinned : sections.others;
  return list[list.indexOf(id) + 1] ?? null;
}

export interface TabDragOptions {
  /** The list element; rows carry `data-tab-id`, and `.TabSwitcher__divider` separates the sections. */
  list: () => HTMLElement | undefined;
  /** The sections as shown now. */
  sections: () => TabSections;
  /** Whether rows can be dragged now. */
  enabled: () => boolean;
  /** The drop: move the tab before `beforeId` (null: last in its section), pinned or not. */
  move: (id: string, beforeId: string | null, pinned: boolean) => void;
  /**
   * What lies under the pointer outside the list: undefined for nothing of note, a space's id to
   * drop the tab on, null for the rest of the row of spaces.
   */
  targetAt?: (x: number, y: number) => string | null | undefined;
  /** The drop on a space (targetAt). */
  moveTo?: (id: string, target: string) => void;
}

export function createTabDrag(opts: TabDragOptions) {
  const [drag, setDrag] = createSignal<TabDrag | null>(null);
  let press: { id: string; y: number; pointerId: number } | null = null;
  let pointerY = 0;
  let scrollFrame = 0;
  let clickSuppressed = false;
  let droppedTimer: ReturnType<typeof setTimeout> | undefined;

  const rowOf = (id: string) => opts.list()?.querySelector(`[data-tab-id="${CSS.escape(id)}"]`);
  const middle = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2;
  };

  /** Move the dragged row to where the pointer is. */
  const place = () => {
    const d = drag();
    const list = opts.list();
    if (!d || d.dropped || d.target !== undefined || !list) return;
    // Above the line between the sections is the Pinned section; with no such section yet, above
    // the list (the search box, which shows a drop target meanwhile).
    const divider = list.querySelector('.TabSwitcher__divider');
    const toPinned = pointerY < (divider ? middle(divider) : list.getBoundingClientRect().top);
    let index = 0;
    for (const id of toPinned ? d.pinned : d.others) {
      const row = id !== d.id ? rowOf(id) : null;
      if (row && pointerY > middle(row)) index++;
    }
    const pinned = d.pinned.filter((id) => id !== d.id);
    const others = d.others.filter((id) => id !== d.id);
    (toPinned ? pinned : others).splice(index, 0, d.id);
    if (!same(pinned, d.pinned) || !same(others, d.others)) setDrag({ ...d, pinned, others });
  };

  const scrollStep = () => {
    scrollFrame = 0;
    const list = opts.list();
    const d = drag();
    if (!list || !d || d.dropped || d.target !== undefined) return;
    const r = list.getBoundingClientRect();
    const over =
      pointerY < r.top + EDGE_PX ? pointerY - (r.top + EDGE_PX) : pointerY > r.bottom - EDGE_PX ? pointerY - (r.bottom - EDGE_PX) : 0;
    if (!over) return;
    const before = list.scrollTop;
    list.scrollTop += Math.max(-MAX_SCROLL_STEP_PX, Math.min(MAX_SCROLL_STEP_PX, over / 2));
    if (list.scrollTop === before) return;
    place();
    scrollFrame = requestAnimationFrame(scrollStep);
  };

  const stop = () => {
    press = null;
    cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
  };

  /** A press on a row (not on its buttons) may start a drag. */
  const onRowPointerDown = (e: PointerEvent, id: string) => {
    if (e.button !== 0 || !opts.enabled() || drag()) return;
    if ((e.target as Element).closest('button')) return;
    press = { id, y: e.clientY, pointerId: e.pointerId };
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return;
    pointerY = e.clientY;
    if (!drag()) {
      if (Math.abs(e.clientY - press.y) < THRESHOLD_PX) return;
      const from = opts.sections();
      if (!from.pinned.includes(press.id) && !from.others.includes(press.id)) return stop();
      setDrag({ id: press.id, pinned: from.pinned, others: from.others, from });
      try {
        opts.list()?.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is gone */
      }
    }
    const d = drag()!;
    const target = opts.targetAt?.(e.clientX, e.clientY);
    if (target !== undefined) {
      if (d.target !== target) setDrag({ ...d, pinned: d.from.pinned, others: d.from.others, target });
      return;
    }
    if (d.target !== undefined) setDrag({ ...d, target: undefined });
    place();
    if (!scrollFrame) scrollFrame = requestAnimationFrame(scrollStep);
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return;
    stop();
    const d = drag();
    if (!d || d.dropped) return;
    // The click that ends a drag is no click on a row.
    clickSuppressed = true;
    setTimeout(() => (clickSuppressed = false));
    if (d.target !== undefined) {
      if (!d.target || !opts.moveTo) return void setDrag(null);
      // The row stays where it was until main's list, without it, arrives.
      setDrag({ ...d, dropped: true });
      clearTimeout(droppedTimer);
      droppedTimer = setTimeout(() => setDrag(null), DROPPED_MAX_MS);
      opts.moveTo(d.id, d.target);
      return;
    }
    const pinned = d.pinned.includes(d.id);
    const beforeId = nextIn(d, d.id);
    if (pinned === d.from.pinned.includes(d.id) && beforeId === nextIn(d.from, d.id)) {
      setDrag(null);
      return;
    }
    setDrag({ ...d, dropped: true });
    clearTimeout(droppedTimer);
    droppedTimer = setTimeout(() => setDrag(null), DROPPED_MAX_MS);
    opts.move(d.id, beforeId, pinned);
  };

  const onPointerCancel = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return;
    stop();
    if (!drag()?.dropped) setDrag(null);
  };

  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  onCleanup(() => {
    stop();
    clearTimeout(droppedTimer);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
  });

  return {
    drag,
    onRowPointerDown,
    /** Main sent a new tab list: a dropped row now shows where main put it. */
    listChanged: () => {
      if (drag()?.dropped) {
        clearTimeout(droppedTimer);
        setDrag(null);
      }
    },
    /** True for the click that ended a drag. */
    clickSuppressed: () => clickSuppressed,
  };
}
