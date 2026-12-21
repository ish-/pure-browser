/**
 * `npm start [-- <options>]`: runs the app built in dist/, as dist/Sygn.app on macOS and as
 * `electron .` elsewhere. The options go to the app (`--user-data-dir=<dir>`).
 *
 * Why a bundle: `electron .` runs inside node_modules/electron/dist/Electron.app. Its Info.plist
 * claims no URL scheme, and its bundle id, com.github.Electron, is that of every unpackaged
 * Electron app on the machine, so macOS neither hands it links nor makes it the default browser
 * (docs/architecture/default-browser.md). Sygn.app is that bundle cloned (APFS clones take no
 * space) with an Info.plist of its own, and Contents/Resources/app a link back to this folder:
 * Electron runs the app it finds there, the code in dist/, as `electron .` does.
 *
 * Opened by macOS (a link while Sygn is not running, Finder, the Dock), Sygn.app gets
 * NODE_ENV=production from LSEnvironment, so the overlay loads dist/renderer rather than the dev
 * server. Started from here it gets this shell's environment, as `electron .` did.
 *
 * The bundle is made again when Electron's version or LAYOUT changes; delete dist/Sygn.app to
 * make it again by hand.
 */
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
/** The Electron executable; downloaded first if it is missing (Electron 42+ fetches it on first use). */
const electron: string = require('electron');

/** Bump when what makeBundle writes changes, so that bundles made before are made again. */
const LAYOUT = 1;
const BUNDLE = path.join(repo, 'dist', 'Sygn.app');
const BUNDLE_ID = 'app.sygn.dev';
const STAMP = path.join(BUNDLE, 'Contents', 'sygn-bundle.json');

function plist(file: string, ...args: string[]) {
  execFileSync('/usr/bin/plutil', [...args, file]);
}

/** resources/icon.png as an .icns, the bundle's icon in Finder and System Settings. */
function makeIcon(resources: string): boolean {
  const iconset = fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-icon-')) + '/Sygn.iconset';
  try {
    fs.mkdirSync(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const px = String(size * scale);
        const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
        execFileSync('/usr/bin/sips', ['-z', px, px, path.join(repo, 'resources', 'icon.png'), '--out', path.join(iconset, name)], { stdio: 'ignore' });
      }
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(resources, 'Sygn.icns')]);
    return true;
  } catch (err) {
    console.warn(`[start] Sygn.app keeps Electron's icon: ${(err as Error).message}`);
    return false;
  } finally {
    fs.rmSync(path.dirname(iconset), { recursive: true, force: true });
  }
}

function makeBundle(electronApp: string, stamp: string) {
  console.log(`[start] Making ${path.relative(repo, BUNDLE)} from Electron ${JSON.parse(stamp).electron}`);
  fs.rmSync(BUNDLE, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(BUNDLE), { recursive: true });
  try {
    execFileSync('/bin/cp', ['-cR', electronApp, BUNDLE], { stdio: 'ignore' }); // APFS clones
  } catch {
    fs.rmSync(BUNDLE, { recursive: true, force: true });
    execFileSync('/bin/cp', ['-R', electronApp, BUNDLE]);
  }

  const contents = path.join(BUNDLE, 'Contents');
  const info = path.join(contents, 'Info.plist');
  plist(info, '-replace', 'CFBundleIdentifier', '-string', BUNDLE_ID);
  plist(info, '-replace', 'CFBundleName', '-string', 'Sygn');
  plist(info, '-replace', 'CFBundleDisplayName', '-string', 'Sygn');
  plist(info, '-replace', 'LSApplicationCategoryType', '-string', 'public.app-category.productivity');
  // What makes it a browser to macOS: the web's schemes, and HTML files for Open With.
  plist(info, '-replace', 'CFBundleURLTypes', '-json', JSON.stringify([
    { CFBundleURLName: 'Web site URL', CFBundleURLSchemes: ['http', 'https'] },
  ]));
  plist(info, '-replace', 'CFBundleDocumentTypes', '-json', JSON.stringify([
    { CFBundleTypeName: 'HTML document', CFBundleTypeRole: 'Viewer', LSItemContentTypes: ['public.html', 'public.xhtml'] },
  ]));
  // Electron's own LSEnvironment (MallocNanoZone) stays.
  plist(info, '-replace', 'LSEnvironment.NODE_ENV', '-string', 'production');

  const resources = path.join(contents, 'Resources');
  if (makeIcon(resources)) plist(info, '-replace', 'CFBundleIconFile', '-string', 'Sygn.icns');
  // Resources → Contents → Sygn.app → dist → this folder, so that moving the folder keeps it working.
  fs.symlinkSync('../../../..', path.join(resources, 'app'));

  fs.writeFileSync(STAMP, stamp);
  // Known to Launch Services before its first run: listed in System Settings → Default web browser.
  try {
    execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', BUNDLE]);
  } catch (err) {
    console.warn(`[start] Launch Services will learn of Sygn.app when it first runs: ${(err as Error).message}`);
  }
}

/** The executable to run: Sygn.app's, made first if missing or out of date. */
function macExecutable(): string {
  const electronApp = path.resolve(electron, '../../..');
  const stamp = JSON.stringify({ electron: require('electron/package.json').version, layout: LAYOUT });
  let current: string | undefined;
  try {
    current = fs.readFileSync(STAMP, 'utf8');
  } catch {}
  if (current !== stamp) makeBundle(electronApp, stamp);
  return path.join(BUNDLE, 'Contents', 'MacOS', path.basename(electron));
}

const args = process.argv.slice(2);
const child = process.platform === 'darwin'
  ? spawn(macExecutable(), args, { stdio: 'inherit' })
  : spawn(electron, ['.', ...args], { cwd: repo, stdio: 'inherit', windowsHide: false });

// As electron's own cli.js: the app quits on these, and this script ends with it.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGUSR2'] as const) {
  process.on(signal, () => {
    if (child.exitCode === null) child.kill(signal);
  });
}
child.on('close', (code, signal) => {
  if (code === null) {
    console.error(`[start] The app exited with ${signal}`);
    process.exit(1);
  }
  process.exit(code);
});
