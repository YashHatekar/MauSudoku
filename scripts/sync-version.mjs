#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PKG_PATH = path.join(ROOT_DIR, 'package.json');
const VERSION_JS_PATH = path.join(ROOT_DIR, 'public', 'version.js');

const args = new Set(process.argv.slice(2));
const modeWrite = args.has('--write');

const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
if (!pkg.version || typeof pkg.version !== 'string') {
  console.error('Error: package.json missing valid "version" field.');
  process.exit(1);
}

const expectedTag = `v${pkg.version.trim()}`;
const expectedContent = `window.MAUS_SUDOKU_VERSION = '${expectedTag}';\n`;

if (modeWrite) {
  fs.mkdirSync(path.dirname(VERSION_JS_PATH), { recursive: true });
  fs.writeFileSync(VERSION_JS_PATH, expectedContent, 'utf8');
  console.log(`Wrote ${path.relative(ROOT_DIR, VERSION_JS_PATH)} with version ${expectedTag}`);
  process.exit(0);
}

// --check mode (default)
if (!fs.existsSync(VERSION_JS_PATH)) {
  console.error(`Error: ${VERSION_JS_PATH} does not exist. Run with --write first.`);
  process.exit(1);
}

const versionJsText = fs.readFileSync(VERSION_JS_PATH, 'utf8');
const match = versionJsText.match(/window\.MAUS_SUDOKU_VERSION\s*=\s*['"]([^'"]+)['"]/);
if (!match) {
  console.error(`Error: Could not parse window.MAUS_SUDOKU_VERSION from ${VERSION_JS_PATH}`);
  process.exit(1);
}
const fileVersion = match[1];
if (fileVersion !== expectedTag) {
  console.error(`Error: public/version.js has "${fileVersion}", expected "${expectedTag}" (from package.json).`);
  process.exit(1);
}

function runGit(gitArgs) {
  return execFileSync('git', gitArgs, { cwd: ROOT_DIR, encoding: 'utf8' }).trim();
}

let tagListOutput = '';
try {
  tagListOutput = runGit(['tag', '-l', expectedTag]);
} catch (err) {
  console.error(`Error running git tag -l: ${err.message}`);
  process.exit(1);
}

if (tagListOutput !== expectedTag) {
  console.error(`Error: Git tag "${expectedTag}" not found (git tag -l returned "${tagListOutput}").`);
  process.exit(1);
}

let describedTag = '';
try {
  describedTag = runGit(['describe', '--tags', '--abbrev=0']);
} catch (err) {
  console.error(`Error running git describe --tags --abbrev=0: ${err.message}`);
  process.exit(1);
}

if (describedTag !== expectedTag) {
  console.error(`Error: Latest reachable Git tag is "${describedTag}", expected "${expectedTag}".`);
  process.exit(1);
}

console.log(`Version sync OK: package.json=${pkg.version}, public/version.js=${fileVersion}, git tag=${describedTag}`);
