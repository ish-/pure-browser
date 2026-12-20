import { ipcRenderer } from 'electron';
import type { LoadErrorInfo, CertificateErrorInfo } from '../main/loadErrors';

// ---------------------------------------------------------------------------
// The page a tab shows when its page failed to load (see src/main/loadErrors.ts).
//
// Chromium commits an empty chrome-error://chromewebdata/ document under the failed URL, and this
// preload runs in it like in any page. No page script and no content script runs there, so the
// page is drawn straight into that document. Reload retries the failed URL; a refused certificate
// can be accepted for this run ('load-error:proceed'), as Chrome's "Proceed (unsafe)" does.
// ---------------------------------------------------------------------------

const MAC = process.platform === 'darwin';
const KEY = MAC ? '⌘' : 'Ctrl+';

export function drawLoadErrorPage(): void {
  if (location.protocol !== 'chrome-error:') return;
  ipcRenderer.invoke('load-error:get').then(
    (info: LoadErrorInfo | null) => {
      if (!info) return;
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => render(info), { once: true });
      else render(info);
    },
    () => {},
  );
}

interface Copy {
  title: string;
  text: string;
  /** What the user may try, under the text. */
  hint?: string;
}

const UNREACHABLE = "This site can't be reached";
const NOT_WORKING = "This page isn't working";
const NOT_SECURE = "This site can't provide a secure connection";

/** Chrome's wording for the common net errors. */
function describe(info: LoadErrorInfo, host: string): Copy {
  switch (info.name) {
    case 'ERR_NAME_NOT_RESOLVED':
    case 'ERR_NAME_RESOLUTION_FAILED':
      return { title: UNREACHABLE, text: `The server IP address of ${host} could not be found.`, hint: 'Check the address for typos.' };
    case 'ERR_INTERNET_DISCONNECTED':
      return { title: 'No internet', text: 'This computer is offline.', hint: 'Check the network cables, modem and router, or reconnect to Wi-Fi.' };
    case 'ERR_NETWORK_CHANGED':
      return { title: 'Your connection was interrupted', text: 'A network change was detected.' };
    case 'ERR_CONNECTION_REFUSED':
      return { title: UNREACHABLE, text: `${host} refused to connect.` };
    case 'ERR_CONNECTION_TIMED_OUT':
    case 'ERR_TIMED_OUT':
      return { title: UNREACHABLE, text: `${host} took too long to respond.` };
    case 'ERR_CONNECTION_RESET':
      return { title: UNREACHABLE, text: 'The connection was reset.' };
    case 'ERR_CONNECTION_CLOSED':
    case 'ERR_EMPTY_RESPONSE':
      return { title: NOT_WORKING, text: `${host} didn't send any data.` };
    case 'ERR_ADDRESS_UNREACHABLE':
      return { title: UNREACHABLE, text: `${host} is unreachable.` };
    case 'ERR_UNSAFE_PORT':
      return { title: UNREACHABLE, text: `Browsers do not connect to the port of ${host}.` };
    case 'ERR_PROXY_CONNECTION_FAILED':
      return { title: 'No internet', text: 'The proxy server is refusing connections.' };
    case 'ERR_TOO_MANY_REDIRECTS':
      return { title: NOT_WORKING, text: `${host} redirected you too many times.`, hint: 'Clearing its cookies may help.' };
    case 'ERR_INVALID_RESPONSE':
    case 'ERR_INVALID_HTTP_RESPONSE':
      return { title: NOT_WORKING, text: `${host} sent an invalid response.` };
    case 'ERR_HTTP_RESPONSE_CODE_FAILURE':
      return { title: NOT_WORKING, text: `${host} answered with an error and no page.` };
    case 'ERR_BLOCKED_BY_CLIENT':
      return { title: 'This page has been blocked', text: `An extension or a setting of this browser blocked ${host}.` };
    case 'ERR_BLOCKED_BY_RESPONSE':
      return { title: 'This page has been blocked', text: `${host} does not allow being shown this way.` };
    case 'ERR_FILE_NOT_FOUND':
      return { title: "Your file couldn't be accessed", text: 'It may have been moved, edited or deleted.' };
    case 'ERR_ACCESS_DENIED':
      return { title: "Your file couldn't be accessed", text: 'Access to it was denied.' };
    case 'ERR_SSL_PROTOCOL_ERROR':
      return { title: NOT_SECURE, text: `${host} sent an invalid response.` };
    case 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH':
      return { title: NOT_SECURE, text: `${host} uses an unsupported protocol.` };
  }
  if (info.name.startsWith('ERR_CERT_') || info.name.startsWith('ERR_SSL_')) {
    return { title: NOT_SECURE, text: `The certificate of ${host} could not be checked.` };
  }
  return { title: "This page can't be loaded", text: `Loading ${host} failed.` };
}

const formatDate = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

/** Why the certificate was refused, as Chrome says it. */
function certificateProblem(cert: CertificateErrorInfo): string {
  const now = Date.now() / 1000;
  switch (cert.error) {
    case 'net::ERR_CERT_AUTHORITY_INVALID':
      return `its certificate is not trusted by this computer's operating system.`;
    case 'net::ERR_CERT_DATE_INVALID':
      return now > cert.validExpiry
        ? `its certificate expired on ${formatDate(cert.validExpiry)}.`
        : `its certificate is not valid until ${formatDate(cert.validStart)}.`;
    case 'net::ERR_CERT_COMMON_NAME_INVALID':
      return `its certificate is for ${cert.subject || 'another name'}.`;
    case 'net::ERR_CERT_REVOKED':
      return 'its certificate has been revoked.';
    default:
      return `its certificate has an error (${cert.error.replace('net::', '')}).`;
  }
}

const STYLE = `
:host { all: initial; }
.page {
  box-sizing: border-box; min-height: 100vh; padding: 18vh 32px 48px;
  font: 15px/1.55 system-ui, -apple-system, 'Segoe UI', sans-serif;
  color: #3c4043; background: #fff;
}
.column { max-width: 560px; margin: 0 auto; }
.icon { width: 44px; height: 44px; color: #80868b; margin-bottom: 28px; }
.--cert .icon { color: #d93025; }
h1 { font-size: 26px; line-height: 1.25; font-weight: 500; color: #202124; margin: 0 0 16px; }
p { margin: 0 0 12px; overflow-wrap: anywhere; }
.code { font: 12px ui-monospace, Menlo, monospace; color: #80868b; margin-top: 20px; text-transform: uppercase; }
.actions { display: flex; gap: 12px; align-items: center; margin-top: 36px; }
button {
  font: inherit; font-size: 14px; border-radius: 8px; padding: 8px 18px; cursor: pointer;
  border: 1px solid #dadce0; background: transparent; color: #1a73e8;
}
button.primary { background: #1a73e8; border-color: #1a73e8; color: #fff; }
button:focus-visible { outline: 2px solid #1a73e8; outline-offset: 2px; }
.keys { font-size: 13px; color: #80868b; }
.details { margin-top: 28px; padding-top: 20px; border-top: 1px solid #dadce0; font-size: 14px; }
.details[hidden] { display: none; }
.details dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 16px 0 20px; font-size: 13px; }
.details dt { color: #80868b; }
.details dd { margin: 0; overflow-wrap: anywhere; }
.danger { color: #d93025; border-color: transparent; padding-left: 0; text-decoration: underline; }
@media (prefers-color-scheme: dark) {
  .page { color: #bdc1c6; background: #202124; }
  h1 { color: #e8eaed; }
  .icon, .code, .keys, .details dt { color: #9aa0a6; }
  .--cert .icon, .danger { color: #f28b82; }
  button { border-color: #5f6368; color: #8ab4f8; }
  button.primary { background: #8ab4f8; border-color: #8ab4f8; color: #202124; }
  .details { border-color: #3c4043; }
}
`;

const ICON_OFFLINE = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.8a15 15 0 0 1 4.2-2.6M9.8 5.1A15 15 0 0 1 22 8.8M5 12.4a10 10 0 0 1 4.3-2.2M14.5 10.4A10 10 0 0 1 19 12.4M8.5 15.9a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r=".6" fill="currentColor"/><path d="M3 3l18 18"/></svg>`;
const ICON_LOCK = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7"/><path d="M12 14v2.5"/></svg>`;

/** Elements from markup that holds no page data; text goes in with textContent. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

function render(info: LoadErrorInfo): void {
  let host = '';
  try { host = new URL(info.url).host; } catch {}
  const label = host || info.url;
  const cert = info.certificate;

  document.title = label;
  document.documentElement.style.colorScheme = 'light dark';
  document.body.style.margin = '0';

  const shadow = document.body.appendChild(el('div')).attachShadow({ mode: 'closed' });
  shadow.appendChild(el('style', {}, STYLE));
  const page = shadow.appendChild(el('div', { class: cert ? 'page --cert' : 'page' }));
  const column = page.appendChild(el('div', { class: 'column' }));
  column.insertAdjacentHTML('beforeend', cert ? ICON_LOCK : ICON_OFFLINE);

  const actions = el('div', { class: 'actions' });
  const button = (text: string, onClick: () => void, cls = '') => {
    const b = actions.appendChild(el('button', cls ? { class: cls } : {}, text));
    b.addEventListener('click', (e) => { if (e.isTrusted) onClick(); });
    return b;
  };

  if (cert) {
    column.append(
      el('h1', {}, 'Your connection is not private'),
      el('p', {}, `Attackers might be trying to steal your information from ${label} (for example, passwords, messages or credit cards).`),
      el('div', { class: 'code' }, cert.error.replace('net::', 'NET::')),
    );
    const details = el('div', { class: 'details', hidden: '' });
    details.append(el('p', {}, `This server could not prove that it is ${label}: ${certificateProblem(cert)} This may be caused by a misconfiguration or by an attacker intercepting your connection.`));
    const dl = details.appendChild(el('dl'));
    const row = (k: string, v: string) => { if (v) dl.append(el('dt', {}, k), el('dd', {}, v)); };
    row('Issued to', cert.subject);
    row('Issued by', cert.issuer);
    row('Valid', `${formatDate(cert.validStart)} – ${formatDate(cert.validExpiry)}`);
    row('Fingerprint', cert.fingerprint);
    if (cert.hsts === false) {
      const proceed = details.appendChild(el('button', { class: 'danger' }, `Proceed to ${label} (unsafe)`));
      proceed.addEventListener('click', (e) => { if (e.isTrusted) ipcRenderer.send('load-error:proceed'); });
    } else {
      // Chrome's words for a host under HSTS (or one whose check failed): no way past.
      details.append(el('p', {}, `You cannot visit ${label} right now because the website uses HSTS. Network errors and attacks are usually temporary, so this page will probably work later.`));
    }

    const toggle = button('Advanced', () => {
      details.hidden = !details.hidden;
      toggle.textContent = details.hidden ? 'Advanced' : 'Hide advanced';
    });
    const back = info.keys ? info.keys.back : `${KEY}[`;
    if (back) actions.appendChild(el('span', { class: 'keys' }, `${back} to go back`));
    column.append(actions, details);
    toggle.focus();
    return;
  }

  const copy = describe(info, label);
  column.append(el('h1', {}, copy.title), el('p', {}, copy.text));
  if (copy.hint) column.append(el('p', {}, copy.hint));
  column.append(el('div', { class: 'code' }, info.name));
  const reload = button('Reload', () => ipcRenderer.send('load-error:retry'), 'primary');
  const reloadKeys = info.keys ? info.keys.reload : `${KEY}R`;
  if (reloadKeys) actions.appendChild(el('span', { class: 'keys' }, reloadKeys));
  column.append(actions);
  reload.focus();
}
