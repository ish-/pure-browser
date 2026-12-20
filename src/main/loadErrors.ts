import { ipcMain, net, Session, WebContents } from 'electron';
import { shortcut } from './titleBarPage';

/**
 * Pages that failed to load, and certificate errors the user may step over.
 *
 * When a main-frame load fails, Chromium commits an empty error document
 * (chrome-error://chromewebdata/) in place of the page. It is an entry of the tab's history under
 * the failed URL, so Reload, back and forward retry the page itself. Electron ships no net error
 * pages, so the document stays blank, and it emits no did-navigate for it. preload-tab runs in it
 * and draws the error page (src/preload/errorPage.ts) from what main recorded at did-fail-load
 * ('load-error:get').
 *
 * Electron refuses every invalid certificate ('certificate-error'). The error page of a refused
 * main-frame certificate offers to proceed: that adds an exception for the host, that certificate
 * and that error, kept in memory until quit, and reloads. Subframes and subresources with an
 * invalid certificate are refused unless their host has such an exception. A host under HSTS gets
 * no way past the error, as in Chrome (hstsApplies).
 */

/** What the error page shows. Sent to preload-tab. */
export interface LoadErrorInfo {
  /** The page that failed: the tab's URL while the error page shows. */
  url: string;
  /** Chromium's net error code (negative). */
  code: number;
  /** Its name, as ERR_NAME_NOT_RESOLVED. */
  name: string;
  /** Set when the page failed on a certificate the user may accept anyway. */
  certificate?: CertificateErrorInfo;
  /** The hotkeys of Back and Reload, as the user bound them ('' for none), for the page's hints. */
  keys?: { back: string; reload: string };
}

export interface CertificateErrorInfo {
  /** As Chromium names it, as net::ERR_CERT_AUTHORITY_INVALID. */
  error: string;
  /** Host (with the port, if any) the certificate was presented for. */
  host: string;
  /** Common names of the certificate's subject and issuer. */
  subject: string;
  issuer: string;
  /** Validity, in seconds since the epoch. */
  validStart: number;
  validExpiry: number;
  /** As sha256/<base64>. */
  fingerprint: string;
  /**
   * The host is under HSTS (preloaded, or announced by the site earlier in this run): no way past
   * the error. Unknown (undefined) until hstsApplies answers; proceeding needs `false`.
   */
  hsts?: boolean;
}

/** Chromium's ERR_ABORTED: a stopped load, a download, a navigation replaced by another. No error page. */
const ERR_ABORTED = -3;

/** The error each tab shows; dropped when the tab starts or commits another page. */
const errors = new WeakMap<WebContents, LoadErrorInfo>();
/** Resolves once an error's details are complete (the HSTS check of a certificate error). */
const complete = new WeakMap<LoadErrorInfo, Promise<LoadErrorInfo>>();
/** The last refused main-frame certificate of each tab, until its did-fail-load. */
const refused = new WeakMap<WebContents, CertificateErrorInfo & { url: string }>();
/** An error page that asked before main saw its did-fail-load. */
const waiting = new WeakMap<WebContents, (info: LoadErrorInfo) => void>();
/** Certificates the user chose to proceed with: host|fingerprint|error. Until quit. */
const exceptions = new Set<string>();

/** How long an error page waits for its did-fail-load. */
const WAIT_MS = 2000;
/** How long the HSTS check may take; past that the host counts as under HSTS. */
const HSTS_CHECK_MS = 2000;

/**
 * Whether Chromium enforces HTTPS for the host (HSTS). Electron lets 'certificate-error' accept a
 * certificate even then, which Chrome never does, and has no API for the HSTS state, so this asks
 * the network stack: an http:// request to an HSTS host is redirected to https:// inside Chromium
 * (307, Non-Authoritative-Reason: HSTS) before any connection. Port 1 is one Chromium refuses to
 * connect to (ERR_UNSAFE_PORT), checked after HSTS, so the probe never reaches the network. Any
 * other outcome counts as HSTS: no way past the error is the safe side.
 */
function hstsApplies(ses: Session, hostname: string): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (hsts: boolean, why: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (hsts) console.log(`[LoadErrors] ${hostname}: no proceeding (${why})`);
      resolve(hsts);
    };
    const timer = setTimeout(() => finish(true, 'HSTS check timed out'), HSTS_CHECK_MS);
    try {
      const request = net.request({ url: `http://${hostname}:1/`, session: ses, redirect: 'manual', useSessionCookies: false });
      request.on('redirect', (_status, _method, _url, headers) => {
        const reason = Object.entries(headers).find(([k]) => k.toLowerCase() === 'non-authoritative-reason')?.[1]?.[0];
        finish(true, reason === 'HSTS' ? 'HSTS' : `unexpected redirect (${reason ?? 'no reason'})`);
        request.abort();
      });
      request.on('error', (e) => finish(!/ERR_UNSAFE_PORT/.test(e.message), `HSTS check: ${e.message}`));
      request.on('response', () => finish(true, 'unexpected response to the HSTS check'));
      request.end();
    } catch (e) {
      finish(true, `HSTS check failed: ${e}`);
    }
  });
}

const hostOf = (url: string) => {
  try { return new URL(url).host; } catch { return ''; }
};
const exceptionKey = (host: string, fingerprint: string, error: string) => `${host}|${fingerprint}|${error}`;

/** Whether the tab shows an error page (its title is then not a page to keep in history). */
export function showsLoadError(wc: WebContents): boolean {
  return errors.has(wc);
}

/**
 * Watch a tab's loads. `onFailed` runs when an error page replaces the page, after Chromium added
 * it to the tab's history.
 */
export function watchLoadErrors(wc: WebContents, onFailed: () => void): void {
  wc.on('certificate-error', (event, url, error, certificate, cb, isMainFrame) => {
    event.preventDefault();
    // Answer only once Electron has emitted the event on app too. It emits on the WebContents
    // first, then converts the URL again for app from the error handler that the callback owns:
    // answering here frees the handler, and that second conversion reads freed memory, at worst
    // a SIGSEGV of the whole browser (Electron 45.8, App::AllowCertificateError).
    const callback = (allow: boolean) => setImmediate(() => cb(allow));
    const host = hostOf(url);
    if (exceptions.has(exceptionKey(host, certificate.fingerprint, error))) {
      callback(true);
      return;
    }
    if (isMainFrame) {
      refused.set(wc, {
        url,
        error,
        host,
        subject: certificate.subject.commonName,
        issuer: certificate.issuer.commonName,
        validStart: certificate.validStart,
        validExpiry: certificate.validExpiry,
        fingerprint: certificate.fingerprint,
      });
    }
    callback(false);
  });

  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) errors.delete(wc);
  });
  wc.on('did-navigate', () => errors.delete(wc));

  wc.on('did-fail-load', (_e, code, name, url, isMainFrame) => {
    if (!isMainFrame || code === ERR_ABORTED) return;
    const cert = refused.get(wc);
    refused.delete(wc);
    const info: LoadErrorInfo = { url, code, name };
    let checked: Promise<LoadErrorInfo> = Promise.resolve(info);
    if (cert && cert.url === url) {
      const { url: _url, ...certificate } = cert;
      info.certificate = certificate;
      let hostname = '';
      try { hostname = new URL(url).hostname; } catch {}
      checked = hstsApplies(wc.session, hostname).then((hsts) => {
        certificate.hsts = hsts;
        return info;
      });
    }
    errors.set(wc, info);
    complete.set(info, checked);
    waiting.get(wc)?.(info);
    waiting.delete(wc);
    onFailed();
  });
}

/** IPC of the error page (src/preload/errorPage.ts). */
export function setupLoadErrors(): void {
  // Asked by preload-tab in every chrome-error:// document. Null when main knows of no error.
  ipcMain.handle('load-error:get', (event): LoadErrorInfo | null | Promise<LoadErrorInfo | null> => {
    const wc = event.sender;
    const withKeys = (i: LoadErrorInfo): LoadErrorInfo => ({ ...i, keys: { back: shortcut('nav.back'), reload: shortcut('page.reload') } });
    const whenComplete = (i: LoadErrorInfo) => (complete.get(i) ?? Promise.resolve(i)).then(withKeys);
    const info = errors.get(wc);
    if (info) return whenComplete(info);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { waiting.delete(wc); resolve(null); }, WAIT_MS);
      waiting.set(wc, (i) => { clearTimeout(timer); resolve(whenComplete(i)); });
    });
  });

  ipcMain.on('load-error:retry', (event) => {
    if (errors.has(event.sender)) event.sender.reload();
  });

  // Only the error page's own preload can send this (pages have no ipcRenderer), and only while
  // the tab shows a refused certificate of a host known not to be under HSTS.
  ipcMain.on('load-error:proceed', (event) => {
    const cert = errors.get(event.sender)?.certificate;
    if (!cert || cert.hsts !== false) return;
    exceptions.add(exceptionKey(cert.host, cert.fingerprint, cert.error));
    console.log(`[LoadErrors] proceeding to ${cert.host} despite ${cert.error}`);
    event.sender.reload();
  });
}
