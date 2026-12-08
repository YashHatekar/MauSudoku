#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { solveCount9x9, solveBasicsOnly9x9, grade9x9 } from './lib/solver9x9.mjs';
import { solveCount16x16, solveNakedSinglesOnly16x16 } from './lib/solver16x16.mjs';

function isValid9x9Solution(s) {
  if (typeof s !== 'string' || s.length !== 81) return false;
  const row = new Uint16Array(9);
  const col = new Uint16Array(9);
  const box = new Uint16Array(9);
  for (let i = 0; i < 81; i++) {
    const ch = s.charCodeAt(i);
    if (ch < 49 || ch > 57) return false;
    const bit = 1 << (ch - 49);
    const r = (i / 9) | 0;
    const c = i % 9;
    const b = ((r / 3) | 0) * 3 + ((c / 3) | 0);
    if ((row[r] & bit) || (col[c] & bit) || (box[b] & bit)) return false;
    row[r] |= bit;
    col[c] |= bit;
    box[b] |= bit;
  }
  return true;
}

function isValid16x16Solution(s) {
  if (typeof s !== 'string' || s.length !== 256) return false;
  const row = new Uint16Array(16);
  const col = new Uint16Array(16);
  const box = new Uint16Array(16);
  for (let i = 0; i < 256; i++) {
    const ch = s.charCodeAt(i);
    let d = -1;
    if (ch >= 49 && ch <= 57) d = ch - 49;
    else if (ch >= 65 && ch <= 71) d = ch - 56; // 'A' (65) -> 9
    else return false;
    const bit = 1 << d;
    const r = i >> 4;
    const c = i & 15;
    const b = ((r >> 2) << 2) | (c >> 2);
    if ((row[r] & bit) || (col[c] & bit) || (box[b] & bit)) return false;
    row[r] |= bit;
    col[c] |= bit;
    box[b] |= bit;
  }
  return true;
}

function verify9x9Item(item) {
  if (!item || typeof item.id !== 'string' || typeof item.g !== 'string' || typeof item.s !== 'string') {
    return `Invalid item schema: ${JSON.stringify(item)}`;
  }
  if (item.g.length !== 81 || item.s.length !== 81) {
    return `${item.id}: invalid length g=${item.g.length}, s=${item.s.length}`;
  }
  for (let i = 0; i < 81; i++) {
    const gc = item.g[i];
    if (gc !== '0' && gc !== item.s[i]) {
      return `${item.id}: clue mismatch at ${i} (g=${gc}, s=${item.s[i]})`;
    }
  }
  if (!isValid9x9Solution(item.s)) {
    return `${item.id}: invalid 9x9 solution grid`;
  }
  const solved = solveCount9x9(item.g, 2);
  if (solved.count !== 1 || solved.solution !== item.s) {
    return `${item.id}: uniqueness failed (count=${solved.count})`;
  }
  const basics = solveBasicsOnly9x9(item.g);
  if (basics.solved) {
    return `${item.id}: solved by basic singles alone`;
  }
  const graded = grade9x9(item.g);
  if (graded.tier1Solved || graded.tier12Solved) {
    return `${item.id}: solved by Tier 1/2 logic (not Extreme)`;
  }
  return null;
}

function verify16x16Item(item) {
  if (!item || typeof item.id !== 'string' || typeof item.g !== 'string' || typeof item.s !== 'string') {
    return `Invalid item schema: ${JSON.stringify(item)}`;
  }
  if (item.g.length !== 256 || item.s.length !== 256) {
    return `${item.id}: invalid length g=${item.g.length}, s=${item.s.length}`;
  }
  let givens = 0;
  for (let i = 0; i < 256; i++) {
    const gc = item.g[i];
    if (gc !== '0') {
      givens++;
      if (gc !== item.s[i]) {
        return `${item.id}: clue mismatch at ${i} (g=${gc}, s=${item.s[i]})`;
      }
    }
  }
  if (givens < 96 || givens > 136) {
    return `${item.id}: givens=${givens} out of range [96, 136]`;
  }
  if (!isValid16x16Solution(item.s)) {
    return `${item.id}: invalid 16x16 solution grid`;
  }
  // Exact unbounded uniqueness proof (maxNodes = Infinity)
  const solved = solveCount16x16(item.g, 2, Infinity);
  if (solved.aborted || solved.count !== 1 || solved.solution !== item.s) {
    return `${item.id}: unbounded uniqueness failed (count=${solved.count}, aborted=${solved.aborted})`;
  }
  const naked = solveNakedSinglesOnly16x16(item.g);
  if (naked.solved) {
    return `${item.id}: solved by Naked Singles alone`;
  }
  return null;
}

if (!isMainThread) {
  const { size, items } = workerData;
  const errors = [];
  for (let i = 0; i < items.length; i++) {
    const err = size === 9 ? verify9x9Item(items[i]) : verify16x16Item(items[i]);
    if (err) {
      errors.push(err);
      if (errors.length >= 10) break;
    }
  }
  parentPort.postMessage({ count: items.length, errors });
} else {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const ROOT_DIR = path.resolve(__dirname, '..');
  const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
  const MANIFEST_PATH = path.join(PUBLIC_DIR, 'data', 'manifest.json');

  function verifyPool(size, items, workerCount) {
    return new Promise((resolve, reject) => {
      if (items.length === 0) return resolve([]);
      const perWorker = Math.ceil(items.length / workerCount);
      let active = 0;
      const allErrors = [];

      for (let i = 0; i < items.length; i += perWorker) {
        const slice = items.slice(i, i + perWorker);
        active++;
        const w = new Worker(new URL(import.meta.url), {
          workerData: { size, items: slice },
        });
        w.on('message', (msg) => {
          if (msg.errors && msg.errors.length > 0) {
            allErrors.push(...msg.errors);
          }
        });
        w.on('error', reject);
        w.on('exit', (code) => {
          active--;
          if (code !== 0) {
            reject(new Error(`Verify worker exited with code ${code}`));
            return;
          }
          if (active === 0) resolve(allErrors);
        });
      }
    });
  }

  async function main() {
    const startMs = Date.now();
    if (!fs.existsSync(MANIFEST_PATH)) {
      throw new Error(`Missing manifest: ${MANIFEST_PATH}`);
    }
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    if (manifest.total !== 10000) {
      throw new Error(`Expected manifest.total === 10000, got ${manifest.total}`);
    }

    const loadSizeItems = (sizeKey) => {
      const cfg = manifest.sizes?.[sizeKey];
      if (!cfg || !Array.isArray(cfg.chunks)) {
        throw new Error(`Invalid manifest entry for size ${sizeKey}`);
      }
      const items = [];
      const seenClues = new Set();
      const seenIds = new Set();
      for (const relChunk of cfg.chunks) {
        const fullPath = path.join(PUBLIC_DIR, relChunk);
        const arr = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        for (const item of arr) {
          if (seenIds.has(item.id)) {
            throw new Error(`Duplicate id detected in size ${sizeKey}: ${item.id}`);
          }
          if (seenClues.has(item.g)) {
            throw new Error(`Duplicate clue string detected in size ${sizeKey}: ${item.id}`);
          }
          seenIds.add(item.id);
          seenClues.add(item.g);
          items.push(item);
        }
      }
      if (items.length !== cfg.count) {
        throw new Error(`Count mismatch for size ${sizeKey}: manifest=${cfg.count}, actual=${items.length}`);
      }
      return items;
    };

    const items9 = loadSizeItems('9');
    const items16 = loadSizeItems('16');
    if (items9.length !== 7000 || items16.length !== 3000) {
      throw new Error(`Expected 7000 9x9 + 3000 16x16 puzzles, got ${items9.length} + ${items16.length}`);
    }

    const workerCount = Math.max(1, os.cpus().length - 1);
    const [err9, err16] = await Promise.all([
      verifyPool(9, items9, workerCount),
      verifyPool(16, items16, workerCount),
    ]);

    const errors = [...err9, ...err16];
    if (errors.length > 0) {
      console.error('Verification failures:', errors.slice(0, 20));
      process.exit(1);
    }

    const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(2);
    console.log(`Verified 10,000 unique puzzles (7,000 9x9 Extreme + 3,000 16x16) with 0 errors in ${elapsedSec}s.`);
  }

  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
