import type { WebContents, AuthInfo, AuthenticationResponseDetails } from 'electron';

/**
 * HTTP authentication (Basic, Digest, NTLM…) asked by a tab's page. Without a 'login' handler
 * Electron cancels every request, and the page shows the server's 401 response.
 *
 * Requests wait here per tab; TabManager shows the first one of the active tab in the overlay's
 * sign-in prompt (UiMode 'auth', AuthPrompt.tsx) when nothing else is open there, and a tab in the
 * background asks once it is switched to, as in Chrome. Signing in answers every waiting request of
 * that tab for the same server and realm; leaving the prompt in any other way cancels all of the
 * tab's requests. Credentials are never stored here: Chromium's own auth cache keeps them for the
 * rest of the run.
 */

/** What the prompt shows. */
export interface AuthPromptInfo {
  /** The server's origin, or host:port of the proxy. */
  origin: string;
  /** The realm the server named (shown as the site's own words), may be empty. */
  realm: string;
  isProxy: boolean;
  /** Basic auth over plain http: the password goes unencrypted. */
  insecure: boolean;
  /** The credentials just tried were refused. */
  retry: boolean;
}

interface AuthRequest {
  info: AuthPromptInfo;
  /** Same server and realm: one answer serves them all. */
  key: string;
  callback: (username?: string, password?: string) => void;
}

const pending = new WeakMap<WebContents, AuthRequest[]>();

export function queueAuthRequest(
  wc: WebContents,
  details: AuthenticationResponseDetails,
  authInfo: AuthInfo,
  callback: (username?: string, password?: string) => void,
): void {
  let url: URL | undefined;
  try { url = new URL(details.url); } catch {}
  const origin = authInfo.isProxy ? `${authInfo.host}:${authInfo.port}` : url?.origin ?? `${authInfo.host}:${authInfo.port}`;
  const info: AuthPromptInfo = {
    origin,
    realm: authInfo.realm ?? '',
    isProxy: authInfo.isProxy,
    insecure: !authInfo.isProxy && authInfo.scheme.toLowerCase() === 'basic' && url?.protocol === 'http:',
    retry: !details.firstAuthAttempt,
  };
  const list = pending.get(wc) ?? [];
  list.push({ info, key: `${authInfo.isProxy}|${authInfo.scheme}|${authInfo.host}:${authInfo.port}|${authInfo.realm}`, callback });
  pending.set(wc, list);
}

/** The request the prompt should show for this tab, if any. */
export function nextAuthRequest(wc: WebContents): AuthPromptInfo | undefined {
  if (wc.isDestroyed()) return undefined;
  return pending.get(wc)?.[0]?.info;
}

/** Sign in: answers the first request and every other one for the same server and realm. */
export function answerAuth(wc: WebContents, username: string, password: string): void {
  const list = pending.get(wc);
  if (!list?.length) return;
  const key = list[0].key;
  const rest = list.filter((r) => r.key !== key);
  pending.set(wc, rest);
  for (const r of list) if (r.key === key) r.callback(username, password);
}

/** Cancel every request of the tab: its page gets the server's 401 response. */
export function cancelAuth(wc: WebContents): void {
  const list = pending.get(wc);
  pending.delete(wc);
  if (wc.isDestroyed()) return;
  for (const r of list ?? []) r.callback();
}
