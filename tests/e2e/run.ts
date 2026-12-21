/**
 * `npm run test:e2e [-- <filter>…] [-- node --test options]`
 *
 * Builds the three targets into a temp folder (never the shared dist/, which running instances
 * load on their next start), makes it an app folder (package.json, links to node_modules,
 * resources and bin), and runs tests/e2e/**\/*.test.ts with `node --test`, each file in a
 * process of its own with an app instance of its own.
 *
 * - Filters keep the test files whose path contains one of them: `npm run test:e2e -- tabs`.
 * - Options starting with `--` go to `node --test` (`--test-name-pattern=…`, `--test-concurrency=1`).
 * - SYGN_E2E_APP=<dir> skips the build and tests that folder; SYGN_E2E_KEEP=1 keeps the build
 *   and the profiles; SYGN_E2E_VERBOSE=1 prints the apps' output; SYGN_E2E_ONSCREEN=1 leaves the
 *   windows on screen (they are moved off its left edge otherwise).
 * - On macOS an instance never becomes the active app (lib/background.cjs): the user keeps the
 *   keyboard and their Space, and tests that need a window on screen (`needsScreen` in
 *   lib/app.ts) are skipped. SYGN_E2E_FOCUS=1 runs instances as ordinary apps, those tests too.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');

const args = process.argv.slice(2);
const filters = args.filter((a) => !a.startsWith('-'));
const testOptions = args.filter((a) => a.startsWith('-'));

function findTests(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'lib' ? [] : findTests(p);
    return e.name.endsWith('.test.ts') ? [p] : [];
  });
}

const tests = findTests(here)
  .filter((f) => !filters.length || filters.some((s) => path.relative(here, f).includes(s)))
  .sort();
if (!tests.length) {
  console.error(`No test files match ${filters.join(', ')}`);
  process.exit(1);
}

function build(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sygn-e2e-app-'));
  const started = Date.now();
  for (const target of ['main', 'preload', 'renderer']) {
    const r = spawnSync('npx', ['vite', 'build', '-c', `vite.${target}.config.ts`, '--outDir', path.join(dir, 'dist', target), '--emptyOutDir', '--logLevel', 'error'], { cwd: repo, stdio: 'inherit' });
    if (r.status !== 0) {
      console.error(`Building ${target} failed`);
      process.exit(1);
    }
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: pkg.name, productName: pkg.productName, version: pkg.version, main: 'dist/main/sygn.js',
  }));
  for (const link of ['node_modules', 'resources', 'bin']) fs.symlinkSync(path.join(repo, link), path.join(dir, link));
  console.log(`Built the app into ${dir} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return dir;
}

const given = process.env.SYGN_E2E_APP;
const app = given || build();
const keep = !!given || !!process.env.SYGN_E2E_KEEP;

// Each file starts an Electron instance; more than a few at once starve each other.
const concurrency = testOptions.some((o) => o.startsWith('--test-concurrency')) ? [] : ['--test-concurrency=3'];
const r = spawnSync(process.execPath, ['--test', ...concurrency, ...testOptions, ...tests], {
  stdio: 'inherit',
  env: { ...process.env, SYGN_E2E_APP: app },
});
if (!keep) fs.rmSync(app, { recursive: true, force: true });
process.exit(r.status ?? 1);
