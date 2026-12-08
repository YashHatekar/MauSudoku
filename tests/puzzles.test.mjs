import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

import { solveCount9x9, solveBasicsOnly9x9, grade9x9 } from '../scripts/lib/solver9x9.mjs';
import { solveCount16x16, solveNakedSinglesOnly16x16 } from '../scripts/lib/solver16x16.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MANIFEST_PATH = path.join(PUBLIC_DIR, 'data', 'manifest.json');

const SYMBOLS_9 = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const SYMBOLS_16 = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'A', 'B', 'C', 'D', 'E', 'F', 'G'];

function toSolString(sol) {
  if (typeof sol === 'string') return sol;
  if (Array.isArray(sol) || ArrayBuffer.isView(sol)) return Array.from(sol).join('');
  return String(sol ?? '');
}

function validateSolvedGrid(s, size, boxSize, validSet) {
  if (typeof s !== 'string' || s.length !== size * size) {
    return `Invalid solution length: expected ${size * size}, got ${s?.length}`;
  }
  for (let i = 0; i < s.length; i++) {
    if (!validSet.has(s[i])) {
      return `Invalid symbol '${s[i]}' at index ${i}`;
    }
  }
  for (let r = 0; r < size; r++) {
    const seen = new Set();
    for (let c = 0; c < size; c++) seen.add(s[r * size + c]);
    if (seen.size !== size) return `Row ${r} has duplicate symbols`;
  }
  for (let c = 0; c < size; c++) {
    const seen = new Set();
    for (let r = 0; r < size; r++) seen.add(s[r * size + c]);
    if (seen.size !== size) return `Col ${c} has duplicate symbols`;
  }
  for (let br = 0; br < size; br += boxSize) {
    for (let bc = 0; bc < size; bc += boxSize) {
      const seen = new Set();
      for (let dr = 0; dr < boxSize; dr++) {
        for (let dc = 0; dc < boxSize; dc++) {
          seen.add(s[(br + dr) * size + (bc + dc)]);
        }
      }
      if (seen.size !== size) return `Box (${br},${bc}) has duplicate symbols`;
    }
  }
  return null;
}

function verifyPuzzleEntry(entry, size) {
  const boxSize = size === 9 ? 3 : 4;
  const symbols = size === 9 ? SYMBOLS_9 : SYMBOLS_16;
  const validSet = new Set(symbols);
  const expectedLen = size * size;

  if (!entry || typeof entry !== 'object') {
    return 'Puzzle entry is not an object';
  }
  const { id, g, s } = entry;
  if (typeof id !== 'string' || id.length === 0) {
    return 'Missing or invalid puzzle id';
  }
  if (typeof g !== 'string' || g.length !== expectedLen) {
    return `${id}: clue string g length expected ${expectedLen}, got ${g?.length}`;
  }
  const solErr = validateSolvedGrid(s, size, boxSize, validSet);
  if (solErr) return `${id}: ${solErr}`;

  let givens = 0;
  for (let i = 0; i < expectedLen; i++) {
    const ch = g[i];
    if (ch === '0') continue;
    if (!validSet.has(ch)) return `${id}: invalid clue char '${ch}' at ${i}`;
    if (ch !== s[i]) return `${id}: clue '${ch}' at ${i} disagrees with solution '${s[i]}'`;
    givens++;
  }

  if (size === 9) {
    const solved = solveCount9x9(g, 2);
    if (solved.count !== 1) {
      return `${id}: expected unique 9x9 solution (count=1), got ${solved.count}`;
    }
    if (toSolString(solved.solution) !== s) {
      return `${id}: solveCount9x9 solution does not match stored s`;
    }
    const basics = solveBasicsOnly9x9(g);
    if (basics.solved !== false) {
      return `${id}: 9x9 puzzle solved by basics-only (not Extreme)`;
    }
    const graded = grade9x9(g);
    if (graded.tier1Solved !== false || graded.tier12Solved !== false) {
      return `${id}: 9x9 puzzle solved at Tier 1+2 (tier1Solved=${graded.tier1Solved}, tier12Solved=${graded.tier12Solved})`;
    }
  } else {
    if (givens < 96 || givens > 136) {
      return `${id}: 16x16 given count ${givens} outside [96, 136]`;
    }
    const solved = solveCount16x16(g, 2, Infinity);
    if (solved.aborted) {
      return `${id}: solveCount16x16 aborted unexpectedly`;
    }
    if (solved.count !== 1) {
      return `${id}: expected unique 16x16 solution (count=1), got ${solved.count}`;
    }
    if (toSolString(solved.solution) !== s) {
      return `${id}: solveCount16x16 solution does not match stored s`;
    }
    const nakedOnly = solveNakedSinglesOnly16x16(g);
    if (nakedOnly.solved !== false) {
      return `${id}: 16x16 puzzle solved by naked singles alone`;
    }
  }

  return null;
}

if (!isMainThread) {
  const { publicDir, tasks } = workerData;
  const ids = [];
  const clues = [];
  const errors = [];
  let count9 = 0;
  let count16 = 0;

  for (const task of tasks) {
    const filePath = path.join(publicDir, task.chunkPath);
    const items = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    for (const entry of items) {
      const err = verifyPuzzleEntry(entry, task.size);
      if (err) {
        errors.push(err);
        if (errors.length >= 20) break;
      }
      ids.push(entry.id);
      clues.push(entry.g);
      if (task.size === 9) count9++;
      else count16++;
    }
    if (errors.length >= 20) break;
  }

  parentPort.postMessage({ count9, count16, ids, clues, errors });
} else {
  test('Manifest & chunk structure match 10,000 puzzle specification (7,000 9x9 + 3,000 16x16)', () => {
    assert.equal(fs.existsSync(MANIFEST_PATH), true, 'public/data/manifest.json must exist');
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

    assert.equal(manifest.total, 10000);
    assert.ok(manifest.sizes && manifest.sizes['9'] && manifest.sizes['16'], 'manifest must define sizes 9 and 16');

    const s9 = manifest.sizes['9'];
    assert.equal(s9.size, 9);
    assert.equal(s9.boxSize, 3);
    assert.deepEqual(s9.symbols, SYMBOLS_9);
    assert.equal(s9.count, 7000);
    assert.ok(Array.isArray(s9.chunks) && s9.chunks.length > 0);

    const s16 = manifest.sizes['16'];
    assert.equal(s16.size, 16);
    assert.equal(s16.boxSize, 4);
    assert.deepEqual(s16.symbols, SYMBOLS_16);
    assert.equal(s16.count, 3000);
    assert.ok(Array.isArray(s16.chunks) && s16.chunks.length > 0);

    let total9 = 0;
    for (const rel of s9.chunks) {
      const full = path.join(PUBLIC_DIR, rel);
      assert.equal(fs.existsSync(full), true, `Missing chunk file: ${rel}`);
      const arr = JSON.parse(fs.readFileSync(full, 'utf8'));
      assert.ok(Array.isArray(arr) && arr.length > 0, `Empty or invalid chunk: ${rel}`);
      total9 += arr.length;
    }
    assert.equal(total9, 7000);

    let total16 = 0;
    for (const rel of s16.chunks) {
      const full = path.join(PUBLIC_DIR, rel);
      assert.equal(fs.existsSync(full), true, `Missing chunk file: ${rel}`);
      const arr = JSON.parse(fs.readFileSync(full, 'utf8'));
      assert.ok(Array.isArray(arr) && arr.length > 0, `Empty or invalid chunk: ${rel}`);
      total16 += arr.length;
    }
    assert.equal(total16, 3000);
    assert.equal(total9 + total16, 10000);
  });

  test('All 10,000 puzzles are unique, non-duplicate, single-solution, and satisfy 9x9 Extreme / 16x16 rules', async () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    const allTasks = [
      ...manifest.sizes['9'].chunks.map((chunkPath) => ({ size: 9, chunkPath })),
      ...manifest.sizes['16'].chunks.map((chunkPath) => ({ size: 16, chunkPath })),
    ];

    // Quick direct sanity check on first chunk puzzle of each size
    const first9 = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, manifest.sizes['9'].chunks[0]), 'utf8'))[0];
    assert.equal(verifyPuzzleEntry(first9, 9), null);
    const first16 = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, manifest.sizes['16'].chunks[0]), 'utf8'))[0];
    assert.equal(verifyPuzzleEntry(first16, 16), null);

    const numWorkers = Math.min(allTasks.length, Math.max(1, os.cpus().length - 1));
    const buckets = Array.from({ length: numWorkers }, () => []);
    allTasks.forEach((task, idx) => buckets[idx % numWorkers].push(task));

    const results = await Promise.all(
      buckets.map(
        (tasks) =>
          new Promise((resolve, reject) => {
            const worker = new Worker(__filename, {
              workerData: { publicDir: PUBLIC_DIR, tasks },
            });
            worker.on('message', resolve);
            worker.on('error', reject);
            worker.on('exit', (code) => {
              if (code !== 0) reject(new Error(`Puzzle verification worker exited with code ${code}`));
            });
          })
      )
    );

    const allErrors = [];
    const seenClues = new Set();
    const seenIds = new Set();
    let verified9 = 0;
    let verified16 = 0;

    for (const res of results) {
      allErrors.push(...res.errors);
      verified9 += res.count9;
      verified16 += res.count16;
      for (const g of res.clues) {
        assert.equal(seenClues.has(g), false, 'Duplicate clue string g detected across puzzle bank');
        seenClues.add(g);
      }
      for (const id of res.ids) {
        assert.equal(seenIds.has(id), false, `Duplicate puzzle id detected: ${id}`);
        seenIds.add(id);
      }
    }

    assert.deepEqual(allErrors, [], `Puzzle verification failures:\n${allErrors.join('\n')}`);
    assert.equal(verified9, 7000);
    assert.equal(verified16, 3000);
    assert.equal(seenClues.size, 10000);
    assert.equal(seenIds.size, 10000);
  });
}
