import { contextBridge, ipcRenderer } from 'electron';

// ---------------------------------------------------------------------------
// Passkey requests with nothing on screen.
//
// Chrome shows its own window while a page waits for a passkey or a security key (a QR code for a
// phone, iCloud Keychain, Cancel). Electron 45 has none of it, and Chromium keeps the request
// pending for at least 3 minutes whatever timeout the page asks (kMinRequestTimeout; 20 hours
// without one), counting on that window to let the user cancel. So the page just waits: GitHub's
// security-key step after sign-in, and Bitwarden's fallback to the browser when its own window is
// closed, which leads there.
//
// get() and create() are wrapped in the page's main world. A modal public-key request gets an
// AbortSignal of ours beside the page's, and main shows a sheet with Cancel while it waits
// ('webauthn:pending', closed by 'webauthn:settled'). Cancel aborts the request, and the page gets
// the NotAllowedError Chrome gives when its window is dismissed, not our abort, so it can offer
// another way in. Conditional requests (passkey autofill) wait without a word by design and are
// left alone, as are iframes: the preload runs in the main frame only.
// ---------------------------------------------------------------------------

export function watchPasskeyRequests(): void {
  /** Resolves to whether the user cancelled. */
  const onPending = (kind: string): Promise<boolean> =>
    ipcRenderer.invoke('webauthn:pending', kind).then(Boolean, () => false);
  const onSettled = () => ipcRenderer.send('webauthn:settled');

  contextBridge.executeInMainWorld({
    // Serialized and run in the main world: must not reference anything outside its body.
    func: (pending: (kind: string) => Promise<boolean>, settled: () => void) => {
      const proto = (window as any).CredentialsContainer?.prototype;
      if (!proto) return;
      // Chrome's text for a request whose window was dismissed or timed out.
      const NOT_ALLOWED = 'The operation either timed out or was not allowed. See: '
        + 'https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.';
      // Chromium serves one request of a page at a time and refuses the next at once
      // ("A request is already pending"): only the first gets a sheet.
      let active = false;
      for (const kind of ['get', 'create']) {
        const original = proto[kind];
        if (typeof original !== 'function') continue;
        proto[kind] = new Proxy(original, {
          apply(target, self, args) {
            const options = args[0];
            let pageSignal: AbortSignal | undefined;
            try {
              if (active || !options?.publicKey || options.mediation === 'conditional') {
                return Reflect.apply(target, self, args);
              }
              pageSignal = options.signal;
            } catch {
              return Reflect.apply(target, self, args);
            }
            if (pageSignal !== undefined && !(pageSignal instanceof AbortSignal)) {
              return Reflect.apply(target, self, args);
            }
            const ours = new AbortController();
            const signal = pageSignal ? AbortSignal.any([pageSignal, ours.signal]) : ours.signal;
            const promise: Promise<unknown> = Reflect.apply(target, self, [{ ...options, signal }, ...args.slice(1)]);
            active = true;
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              active = false;
              settled();
            };
            // An abort settles the promise only in a later task: a page that aborts and asks again at
            // once would find the first one still active.
            signal.addEventListener('abort', finish, { once: true });
            pending(kind).then((cancelled) => { if (cancelled && !done) ours.abort(); });
            return promise.then(
              (value) => { finish(); return value; },
              (error) => {
                finish();
                if (ours.signal.aborted && !pageSignal?.aborted) throw new DOMException(NOT_ALLOWED, 'NotAllowedError');
                throw error;
              },
            );
          },
        });
      }
    },
    args: [onPending, onSettled],
  });
}
