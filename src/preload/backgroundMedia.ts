import { contextBridge, ipcRenderer } from 'electron';

// ---------------------------------------------------------------------------
// Media waits for its tab to come to the front, as in Chrome: a page in a tab opened behind
// (⌘-click, a link to a new tab, an extension's tab) starts no <video> or <audio> until the tab
// is shown. Chrome holds the media back in the renderer (MediaLoadDeferrer); Electron does not,
// and to Chromium a tab under the active one is visible anyway: all tab views stay in the window.
//
// - play() is wrapped in a Proxy in the page's main world. Held, it returns a promise that stays
//   pending and `paused` reads false, as in Chrome, while the element itself stays paused; the
//   tab coming to the front plays it and settles the promise with the real one. pause() rejects
//   it with AbortError, as it rejects a pending play() in Chrome. The `play` event would come too late: play() starts the
//   media pipeline at once, while the event waits for the page's busy main thread (YouTube
//   played ~0.2 s that way), and a play() that pause() interrupts is retried by players.
// - A start without play() (`autoplay`) is caught at its `play` event and paused again.
//
// The first start asks main whether the tab is in front ('tab:in-front', synchronous, so that
// the active tab's media is never delayed); 'tab:shown' says the tab came to the front. Once the
// document has played, nothing is held any more, in the background either (the next video of a
// playlist), as in Chrome.
//
// Not covered: media in iframes (this preload runs in the main frame only), and an `autoplay`
// element inside a shadow root (its `play` event does not leave the root).
// ---------------------------------------------------------------------------

export function holdMediaUntilShown(): void {
  let played = false;  // the document played media: nothing is held any more
  let behind = false;  // main said the tab is in the background, and has not shown it since
  let holding = false; // something waits for 'tab:shown'
  let releasePlays: (() => void) | undefined; // the main world's: plays what play() held
  const autoplayed = new Set<HTMLMediaElement>(); // started without play(), paused again

  /** Whether a start of playback has to wait for the tab to be shown. */
  const mustWait = (): boolean => {
    if (played) return false;
    if (!behind && ipcRenderer.sendSync('tab:in-front') !== false) {
      played = true;
      window.removeEventListener('play', onPlay, true);
      return false;
    }
    behind = true;
    holding = true;
    return true;
  };

  const onPlay = (event: Event) => {
    const media = event.target;
    if (!(media instanceof HTMLMediaElement) || !mustWait()) return;
    autoplayed.add(media);
    media.pause();
  };
  // Capture: `play` does not bubble.
  window.addEventListener('play', onPlay, true);

  contextBridge.executeInMainWorld({
    // Serialized and run in the main world: must not reference anything outside its body.
    func: (wait: () => boolean, setRelease: (release: () => void) => void) => {
      type Pending = { resolve: (value: void) => void; reject: (reason: unknown) => void };
      const proto = HTMLMediaElement.prototype;
      const play = proto.play;
      const pause = proto.pause;
      const held = new Map<HTMLMediaElement, Pending[]>();
      let free = false;

      proto.play = new Proxy(play, {
        apply(target, self, args) {
          if (free || !(self instanceof HTMLMediaElement)) return Reflect.apply(target, self, args);
          if (!wait()) {
            free = true;
            return Reflect.apply(target, self, args);
          }
          return new Promise<void>((resolve, reject) => {
            const pending = held.get(self) || [];
            pending.push({ resolve, reject });
            held.set(self, pending);
          });
        },
      });

      // A held element reads as playing (still waiting for data), as in Chrome. Read as paused,
      // it makes YouTube pause it, as a player out of step with its element.
      const pausedProp = Object.getOwnPropertyDescriptor(proto, 'paused');
      if (pausedProp?.get) {
        Object.defineProperty(proto, 'paused', {
          ...pausedProp,
          get: new Proxy(pausedProp.get, {
            apply(target, self, args) {
              return held.has(self) ? false : Reflect.apply(target, self, args);
            },
          }),
        });
      }

      proto.pause = new Proxy(pause, {
        apply(target, self, args) {
          const pending = held.get(self);
          if (pending) {
            held.delete(self);
            const abort = new DOMException('The play() request was interrupted by a call to pause().', 'AbortError');
            for (const p of pending) p.reject(abort);
          }
          return Reflect.apply(target, self, args);
        },
      });

      setRelease(() => {
        free = true;
        const all = [...held];
        held.clear();
        for (const [media, pending] of all) {
          (Reflect.apply(play, media, []) as Promise<void>).then(
            () => { for (const p of pending) p.resolve(); },
            (e: unknown) => { for (const p of pending) p.reject(e); },
          );
        }
      });
    },
    args: [mustWait, (release: () => void) => { releasePlays = release; }],
  });

  ipcRenderer.on('tab:shown', () => {
    behind = false;
    if (!holding) return;
    holding = false;
    played = true;
    window.removeEventListener('play', onPlay, true);
    releasePlays?.();
    for (const media of autoplayed) media.play().catch(() => {});
    autoplayed.clear();
  });
}
