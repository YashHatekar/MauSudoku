import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

test('package.json, public/version.js, Git tag, and scripts/sync-version.mjs --check are synchronized', () => {
  const pkgPath = path.join(ROOT, 'package.json');
  assert.equal(fs.existsSync(pkgPath), true, 'package.json must exist');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'package.json version must be semver');
  const expectedTag = `v${pkg.version}`;

  const syncScript = path.join(ROOT, 'scripts', 'sync-version.mjs');
  assert.equal(fs.existsSync(syncScript), true, 'scripts/sync-version.mjs must exist');
  execFileSync(process.execPath, [syncScript, '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });

  const versionJsPath = path.join(ROOT, 'public', 'version.js');
  assert.equal(fs.existsSync(versionJsPath), true, 'public/version.js must exist');
  const versionJsCode = fs.readFileSync(versionJsPath, 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(versionJsCode, sandbox);
  assert.equal(
    sandbox.window.MAUS_SUDOKU_VERSION,
    expectedTag,
    `public/version.js must set window.MAUS_SUDOKU_VERSION = '${expectedTag}'`
  );

  assert.equal(fs.existsSync(path.join(ROOT, '.git')), true, '.git repository must be initialized');
  const tagList = execFileSync('git', ['tag', '-l', expectedTag], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  assert.equal(tagList, expectedTag, `Git tag ${expectedTag} must exist`);

  const latestTag = execFileSync('git', ['describe', '--tags', '--abbrev=0'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  assert.equal(latestTag, expectedTag, `git describe --tags --abbrev=0 must equal ${expectedTag}`);
});

test('Static Git hosting files and relative asset references are configured cleanly', () => {
  const indexPath = path.join(ROOT, 'public', 'index.html');
  assert.equal(fs.existsSync(indexPath), true, 'public/index.html must exist');
  const indexHtml = fs.readFileSync(indexPath, 'utf8');

  assert.match(indexHtml, /id=["']appVersion["']/, 'public/index.html must include #appVersion element');
  assert.match(indexHtml, /version\.js/, 'public/index.html must load version.js');
  assert.equal(
    /\b(?:src|href)\s*=\s*["']\/(?!\/)/.test(indexHtml),
    false,
    'public/index.html must use relative asset paths (never root-absolute /...) for GitHub Pages compatibility'
  );

  assert.equal(fs.existsSync(path.join(ROOT, 'public', '.nojekyll')), true, 'public/.nojekyll must exist');
  const pagesYml = path.join(ROOT, '.github', 'workflows', 'pages.yml');
  assert.equal(fs.existsSync(pagesYml), true, '.github/workflows/pages.yml must exist');
  const workflowText = fs.readFileSync(pagesYml, 'utf8');
  assert.match(workflowText, /pages:\s*write/);
  assert.match(workflowText, /path:\s*['"]?public['"]?/);
});
