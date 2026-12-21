// Loaded with `electron -r` before the app's main (tests/e2e/lib/app.ts), unless SYGN_E2E_FOCUS=1.
// On macOS a test instance must never become the active app: activating it (BrowserWindow.show,
// .focus, and WebContents.focus, which focuses its window) takes the keyboard from the user and
// switches to the Space its window is on. With this activation policy macOS ignores every such
// request, and the instance has no Dock icon. What follows for the tests:
// - no window is ever focused: a test that needs one to read as focused fakes it (app.fakeFocus);
// - windows are on no screen (isVisible() is false), yet pages draw, and take keys and clicks
//   (a click soon after a load can be lost: app.click sends it again);
// - pages take no wheel or pinch: those tests are skipped (needsScreen in app.ts).
const { app } = require('electron');

if (process.platform === 'darwin') {
  app.setActivationPolicy('prohibited');
  // Electron may set its own while launching.
  app.once('will-finish-launching', () => app.setActivationPolicy('prohibited'));
  app.once('ready', () => app.setActivationPolicy('prohibited'));
}
