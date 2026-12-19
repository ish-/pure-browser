import { ipcRenderer } from 'electron';

/*
 * Answers main's questions before it freezes, puts to sleep or archives the tab
 * (src/main/tabLifecycle.ts). Nothing reaches the page.
 *
 * - 'unsaved-input': whether the page holds text the user typed and has not sent. Remembers the
 *   fields and editable boxes that got trusted `input` events; one holds unsent text while it is
 *   still in the document and not empty, and for a field, differs from its default value. Main
 *   frame only: an iframe's fields are not seen.
 * - 'web-locks': whether the page holds or waits for a Web Lock. Frozen, it would keep its site's
 *   other tabs from getting it. `navigator.locks.query()` lists the whole origin's locks with
 *   their holder's client id; the page's own id is the holder of a probe lock taken for the
 *   moment of the question. The probe shows in the page's own query() meanwhile.
 */

/** Field types whose text is worth keeping. */
const TEXT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

const typedInto: WeakRef<Element>[] = [];
const seen = new WeakSet<Element>();

/** The field, or the editing host of an editable box, that the event came from. */
function editableOf(target: EventTarget | undefined): Element | null {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target;
  if (!(target instanceof Node)) return null;
  let el = target instanceof HTMLElement ? target : target.parentElement;
  if (!el?.isContentEditable) return null;
  while (el.parentElement?.isContentEditable) el = el.parentElement;
  return el;
}

function holdsText(el: Element): boolean {
  if (!el.isConnected) return false;
  if (el instanceof HTMLTextAreaElement) return el.value !== '' && el.value !== el.defaultValue;
  if (el instanceof HTMLInputElement) return TEXT_TYPES.has(el.type) && el.value !== '' && el.value !== el.defaultValue;
  return (el.textContent ?? '').trim() !== '';
}

function holdsUnsavedInput(): boolean {
  return typedInto.some((ref) => {
    const el = ref.deref();
    return el !== undefined && holdsText(el);
  });
}

async function usesWebLocks(): Promise<boolean> {
  if (!navigator.locks) return false;
  const probe = `sygn-probe-${Math.random().toString(36).slice(2)}`;
  return navigator.locks.request(probe, { ifAvailable: true }, async () => {
    const { held = [], pending = [] } = await navigator.locks.query();
    const me = held.find((lock) => lock.name === probe)?.clientId;
    if (!me) return true; // cannot tell: the careful answer
    return held.some((lock) => lock.clientId === me && lock.name !== probe) || pending.some((lock) => lock.clientId === me);
  });
}

export function answerLifecycleQuestions() {
  window.addEventListener('input', (event) => {
    if (!event.isTrusted) return;
    const el = editableOf(event.composedPath()[0]);
    if (!el || seen.has(el)) return;
    seen.add(el);
    typedInto.push(new WeakRef(el));
  }, true);

  ipcRenderer.on('tab:lifecycle-ask', async (_event, id: number, question: string) => {
    let yes = true;
    try {
      if (question === 'unsaved-input') yes = holdsUnsavedInput();
      else if (question === 'web-locks') yes = await usesWebLocks();
    } catch {
      yes = true;
    }
    ipcRenderer.send('tab:lifecycle-answer', id, yes);
  });
}
