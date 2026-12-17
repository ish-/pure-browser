import { app } from 'electron';

/**
 * Send the user agent Chrome itself sends. Electron's default adds `<app name>/<version>` and
 * `Electron/<version>`, and sites take that for an unsupported browser: open.spotify.com serves
 * its "Open App" page, whose tracks only try to open the desktop app, instead of the web player.
 * Chrome reports its version as `<major>.0.0.0` (User-Agent Reduction), so we do too.
 *
 * Call before the first webContents exists: the fallback is read by every session that has no
 * user agent of its own, which is all of ours. Client hints (`Sec-CH-UA`,
 * `navigator.userAgentData`) are Chromium's and never named Electron.
 */
export function useChromeUserAgent(): void {
  app.userAgentFallback = app.userAgentFallback
    .replace(/(\(KHTML, like Gecko\)) .*?(Chrome\/)/, '$1 $2')
    .replace(/ Electron\/\S+/, '')
    .replace(/Chrome\/(\d+)[\d.]*/, 'Chrome/$1.0.0.0');
}
