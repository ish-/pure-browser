/**
 * Rules of CLAUDE.md that break silently, checked in the source: what no other test would see
 * until a user does.
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ts: typeof import('typescript') = createRequire(import.meta.url)('typescript');
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file: string) => fs.readFileSync(path.join(REPO, file), 'utf8');
const parse = (file: string) => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);

function filesUnder(dir: string): string[] {
  return fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(rel) : /\.tsx?$/.test(e.name) ? [rel] : [];
  });
}

/** Property → initializer source of the object literal `const <name> = {…}` in `file`. */
function objectLiteral(file: string, name: string): Map<string, string> {
  let found: Map<string, string> | undefined;
  const visit = (node: import('typescript').Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === name && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
      found = new Map();
      for (const p of node.initializer.properties) {
        if (ts.isPropertyAssignment(p)) found.set(p.name.getText().replace(/^['"]|['"]$/g, ''), p.initializer.getText().replace(/"/g, "'"));
        else found.set(p.getText(), p.getText());
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  assert.ok(found, `${name} in ${file}`);
  return found;
}

/** The name of the function `node` is in, if any. */
function enclosingFunction(node: import('typescript').Node): string | undefined {
  for (let n: import('typescript').Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) return n.name.text;
  }
  return undefined;
}

describe('settings defaults', () => {
  // Main's settings that the Settings page does not show: each is here on purpose.
  const MAIN_ONLY = new Set([
    'showWindowControls', // the title bar last chosen with ⌘⇧D, for a new window (title-bar.md)
    'closeWindowWithLastTab', // read by TabManager.closeTab; no control anywhere
  ]);

  test('DEFAULT_SETTINGS of main.ts and of the Settings page agree (change both)', () => {
    const main = objectLiteral('src/main/main.ts', 'DEFAULT_SETTINGS');
    const page = objectLiteral('src/renderer/components/Settings/Settings.tsx', 'DEFAULT_SETTINGS');
    for (const [key, value] of page) {
      assert.ok(main.has(key), `the Settings page has a default for ${key}, main.ts none`);
      assert.equal(value, main.get(key), `${key}: main.ts ${main.get(key)}, the Settings page ${value}`);
    }
    for (const key of main.keys()) {
      assert.ok(page.has(key) || MAIN_ONLY.has(key), `${key} has a default in main.ts only: add it to the Settings page or to MAIN_ONLY here`);
    }
  });
});

describe('files in userData', () => {
  test('JSON is written with writeFileAtomic, never writeFileSync (persistence.md)', () => {
    const offenders = filesUnder('src/main')
      .filter((f) => f !== path.join('src/main', 'writeFileAtomic.ts'))
      .flatMap((f) => read(f).split('\n').map((line, i) => ({ f, i, line })))
      .filter(({ line }) => /\bwriteFileSync\s*\(/.test(line) && !line.trim().startsWith('//') && !line.trim().startsWith('*'))
      .map(({ f, i }) => `${f}:${i + 1}`);
    assert.deepEqual(offenders, []);
  });
});

describe('webRequest', () => {
  test('listeners are set only in syncWebRequestHandlers, each removed when its setting is off (EXTENSIONS.md)', () => {
    // Any listener on the default session turns off chrome.webRequest and declarativeNetRequest
    // for every extension: none may be on by default.
    const calls: string[] = [];
    for (const file of filesUnder('src/main')) {
      const visit = (node: import('typescript').Node) => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^on[A-Z]/.test(node.expression.name.text)) {
          const target = node.expression.expression.getText();
          if (/webRequest$/.test(target)) {
            const where = `${file}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
            const fn = enclosingFunction(node);
            const handler = node.arguments[node.arguments.length - 1];
            const conditional = handler && ts.isConditionalExpression(handler) && handler.whenFalse.getText() === 'null';
            calls.push(`${where} ${node.expression.name.text} in ${fn ?? 'top level'}${conditional ? '' : ' (always on)'}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(parse(file));
    }
    assert.ok(calls.length > 0, 'found the listeners');
    for (const call of calls) assert.match(call, / in syncWebRequestHandlers$/, call);
  });
});
