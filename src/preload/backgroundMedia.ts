import { contextBridge, ipcRenderer } from 'electron';

// ---------------------------------------------------------------------------
// Sound and video wait for their tab to come to the front, as in Chrome: a page in a tab opened
// behind (⌘-click, a link to a new tab, an extension's tab) starts no <video>, <audio> or Web
// Audio until the tab is shown. Chrome holds media elements back in the renderer
// (MediaLoadDeferrer), and its autoplay policy starts an AudioContext suspended until the user
// interacts with the page; Electron does neither, and plays in a hidden view too.
//
// - play() is wrapped in a Proxy in the page's main world. Held, it returns a promise that stays
//   pending and `paused` reads false, as in Chrome, while the element itself stays paused; the
//   tab coming to the front plays it and settles the promise with the real one. pause() rejects
//   it with AbortError, as it rejects a pending play() in Chrome. The `play` event would come too
//   late: play() starts the media pipeline at once, while the event waits for the page's busy
//   main thread (YouTube played ~0.2 s that way), and a play() that pause() interrupts is retried
//   by players.
// - A start without play() (`autoplay`) is caught at its `play` event and paused again.
// - An AudioContext made in the background is suspended at once, so it reads 'suspended', as one
//   made before a user gesture does in Chrome. Its resume() waits for the tab to be shown; then
//   the context runs, unless the page suspended or closed it meanwhile.
//
// The first start asks main whether the tab is in front ('tab:in-front', synchronous, so that
// the active tab's media is never delayed); 'tab:shown' says the tab came to the front. Once the
// document has played, nothing is held any more, in the background either (the next video of a
// playlist), as in Chrome.
//
// Not covered: iframes (this preload runs in the main frame only), and an `autoplay` element
// inside a shadow root (its `play` event does not leave the root).
// ---------------------------------------------------------------------------

export function holdMediaUntilShown(): void {
  let played = false;  // the document played media: nothing is held any more
  let behind = false;  // main said the tab is in the background, and has not shown it since
  let holding = false; // something waits for 'tab:shown'
  let release: (() => void) | undefined; // the main world's: starts what it held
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
      type Apply = (target: Function, self: any, args: any[]) => any;
      let free = false;

      /** Whether a start has to wait; once one may start, none waits any more. */
      const mustWait = () => {
        if (free) return false;
        if (wait()) return true;
        free = true;
        return false;
      };
      const settle = (pending: Pending[], result: Promise<unknown>) => result.then(
        () => { for (const p of pending) p.resolve(); },
        (e: unknown) => { for (const p of pending) p.reject(e); },
      );
      /** Wraps the method where it is defined on the prototype chain; returns the original. */
      const wrap = (proto: object, name: string, apply: Apply): Function | undefined => {
        let owner: any = proto;
        while (owner && !Object.prototype.hasOwnProperty.call(owner, name)) owner = Object.getPrototypeOf(owner);
        const original = owner?.[name];
        if (typeof original !== 'function') return undefined;
        owner[name] = new Proxy(original, { apply });
        return original;
      };

      /* ── <video>, <audio> ── */
      const mediaProto = HTMLMediaElement.prototype;
      const heldMedia = new Map<HTMLMediaElement, Pending[]>();

      const play = wrap(mediaProto, 'play', (target, self, args) => {
        if (!(self instanceof HTMLMediaElement) || !mustWait()) return Reflect.apply(target, self, args);
        return new Promise<void>((resolve, reject) => {
          const pending = heldMedia.get(self) || [];
          pending.push({ resolve, reject });
          heldMedia.set(self, pending);
        });
      });

      wrap(mediaProto, 'pause', (target, self, args) => {
        const pending = heldMedia.get(self);
        if (pending) {
          heldMedia.delete(self);
          const abort = new DOMException('The play() request was interrupted by a call to pause().', 'AbortError');
          for (const p of pending) p.reject(abort);
        }
        return Reflect.apply(target, self, args);
      });

      // A held element reads as playing (still waiting for data), as in Chrome. Read as paused,
      // it makes YouTube pause it, as a player out of step with its element.
      const pausedProp = Object.getOwnPropertyDescriptor(mediaProto, 'paused');
      if (pausedProp?.get) {
        Object.defineProperty(mediaProto, 'paused', {
          ...pausedProp,
          get: new Proxy(pausedProp.get, {
            apply: (target, self, args) => heldMedia.has(self) ? false : Reflect.apply(target, self, args),
          }),
        });
      }

      /* ── Web Audio ── */
      // run: whether the context would run if shown now (made, or resumed, and not suspended since).
      const heldAudio = new Map<object, { run: boolean; pending: Pending[] }>();
      const AudioContextClass = window.AudioContext;
      let audioResume: Function | undefined;
      let audioSuspend: Function | undefined;
      if (typeof AudioContextClass === 'function') {
        audioResume = wrap(AudioContextClass.prototype, 'resume', (target, self, args) => {
          const held = heldAudio.get(self);
          if (!held) return Reflect.apply(target, self, args);
          held.run = true;
          return new Promise<void>((resolve, reject) => held.pending.push({ resolve, reject }));
        });
        audioSuspend = wrap(AudioContextClass.prototype, 'suspend', (target, self, args) => {
          const held = heldAudio.get(self);
          if (held) held.run = false;
          return Reflect.apply(target, self, args);
        });
        wrap(AudioContextClass.prototype, 'close', (target, self, args) => {
          const held = heldAudio.get(self);
          if (held) {
            heldAudio.delete(self);
            const gone = new DOMException('The AudioContext was closed.', 'InvalidStateError');
            for (const p of held.pending) p.reject(gone);
          }
          return Reflect.apply(target, self, args);
        });
        window.AudioContext = new Proxy(AudioContextClass, {
          construct(target, args, newTarget) {
            const context = Reflect.construct(target, args, newTarget);
            if (audioSuspend && mustWait()) {
              heldAudio.set(context, { run: true, pending: [] });
              (Reflect.apply(audioSuspend, context, []) as Promise<void>).catch(() => {});
            }
            return context;
          },
        });
      }

      setRelease(() => {
        free = true;
        const media = [...heldMedia];
        heldMedia.clear();
        for (const [element, pending] of media) settle(pending, Reflect.apply(play!, element, []));
        const audio = [...heldAudio];
        heldAudio.clear();
        for (const [context, held] of audio) {
          if (held.run) settle(held.pending, Reflect.apply(audioResume!, context, []));
          else settle(held.pending, Promise.resolve());
        }
      });
    },
    args: [mustWait, (fn: () => void) => { release = fn; }],
  });

  ipcRenderer.on('tab:shown', () => {
    behind = false;
    if (!holding) return;
    holding = false;
    played = true;
    window.removeEventListener('play', onPlay, true);
    release?.();
    for (const media of autoplayed) media.play().catch(() => {});
    autoplayed.clear();
  });
}
