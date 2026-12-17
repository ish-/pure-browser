import { contextBridge, ipcRenderer } from 'electron';

// ---------------------------------------------------------------------------
// A notice when a page asks for DRM it cannot get. Stock Electron has no Widevine CDM, so
// `navigator.requestMediaKeySystemAccess` rejects every key system but Clear Key, and players
// such as Spotify's then just leave Play disabled. Chromium tells the browser nothing (no
// permission request, no console message), so the only place to see it is the call itself.
//
// The method is wrapped in a Proxy in the page's main world: the page gets the very promise
// Chromium returned, and the Proxy only watches it. The first rejection asks main
// ('drm:unavailable'), which says whether this site was already told during this run.
// ---------------------------------------------------------------------------

const SHOW_MS = 9000;

export function watchProtectedContent(): void {
  let reported = false;
  const report = (keySystem: string) => {
    if (reported) return;
    reported = true;
    ipcRenderer.invoke('drm:unavailable', keySystem).then(
      (show: boolean) => { if (show) showNotice(); },
      () => {},
    );
  };

  contextBridge.executeInMainWorld({
    // Serialized and run in the main world: must not reference anything outside its body.
    func: (onUnavailable: (keySystem: string) => void) => {
      const proto = Navigator.prototype as any;
      const original = proto.requestMediaKeySystemAccess;
      if (typeof original !== 'function') return;
      proto.requestMediaKeySystemAccess = new Proxy(original, {
        apply(target, self, args) {
          const promise: Promise<unknown> = Reflect.apply(target as Function, self, args);
          const keySystem = String(args[0]);
          if (keySystem !== 'org.w3.clearkey' && promise && typeof promise.then === 'function') {
            promise.then(undefined, (e: unknown) => {
              if ((e as DOMException)?.name === 'NotSupportedError') onUnavailable(keySystem);
            });
          }
          return promise;
        },
      });
    },
    args: [report],
  });
}

function showNotice(): void {
  if (!document.documentElement) {
    document.addEventListener('DOMContentLoaded', showNotice, { once: true });
    return;
  }
  const host = document.createElement('div');
  // Inline !important beats any page rule that matches the host.
  host.style.cssText = 'all: initial !important; position: fixed !important; top: 12px !important;'
    + ' left: 0 !important; right: 0 !important; display: flex !important;'
    + ' justify-content: center !important; pointer-events: none !important;'
    + ' z-index: 2147483647 !important;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      .notice {
        max-width: 460px;
        padding: 10px 16px;
        border-radius: 10px;
        background: rgba(40, 40, 40, 0.94);
        border: 1px solid rgba(255, 255, 255, 0.14);
        color: rgba(255, 255, 255, 0.92);
        font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
        pointer-events: auto;
        cursor: default;
        opacity: 0;
        transform: translateY(-6px);
        transition: opacity 0.18s ease-out, transform 0.18s ease-out;
      }
      .notice--shown { opacity: 1; transform: none; }
      .title { font-weight: 600; color: #fff; }
    </style>
    <div class="notice" id="notice" role="alert">
      <div class="title">Protected content can’t play here</div>
      This site uses DRM (Widevine), which pure-browser doesn’t have, so its music and video won’t start.
    </div>
  `;
  const notice = shadow.getElementById('notice')!;
  document.documentElement.appendChild(host);
  requestAnimationFrame(() => notice.classList.add('notice--shown'));

  let timer = setTimeout(hide, SHOW_MS);
  notice.addEventListener('mouseenter', () => clearTimeout(timer));
  notice.addEventListener('mouseleave', () => { timer = setTimeout(hide, SHOW_MS / 3); });
  notice.addEventListener('click', hide);

  function hide() {
    clearTimeout(timer);
    notice.classList.remove('notice--shown');
    setTimeout(() => host.remove(), 200);
  }
}
