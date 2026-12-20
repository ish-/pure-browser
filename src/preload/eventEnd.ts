// ---------------------------------------------------------------------------
// Acting on an event of the page only once the page is done with it: after its listeners on
// every node of the event's path, so that the page decides first (preventDefault(), its own
// handling) and we read the outcome. Used where Sygn gives an event a default the page did not
// take: Alt+click on a link (altClick.ts), a drop of files or links (fileDrop.ts).
//
// "Where the event ends": on every node of its path, one listener of ours, added while the event is
// in capture at window, so after the page's own on that node, in both phases. The one that finds
// `cancelBubble` (the page stopped propagation there) runs `done`, or else the one on window.
//
// Not reached, so `done` never runs: an event whose propagation the page stops in a listener of
// window's capture phase or with stopImmediatePropagation() (which skips ours too). Nodes inside
// closed shadow roots are not on composedPath() as seen from window.
// ---------------------------------------------------------------------------

/** Call from a listener of window's capture phase: `done` runs where `e` ends, after the page. */
export function atEventEnd(e: Event, done: () => void): void {
  const path = e.composedPath();
  const forget = () => {
    for (const node of path) {
      node.removeEventListener(e.type, atEnd, true);
      node.removeEventListener(e.type, atEnd);
    }
  };
  function atEnd(event: Event) {
    // Deprecated, but the only way to read whether propagation was stopped.
    if (event !== e || !(e.cancelBubble || event.currentTarget === window)) return;
    forget();
    done();
  }
  for (const node of path) {
    // Window's capture listeners are past: the caller is running among them.
    if (node !== window) node.addEventListener(e.type, atEnd, true);
    node.addEventListener(e.type, atEnd);
  }
  // When none of ours ran (stopImmediatePropagation), none stays behind.
  setTimeout(forget);
}
