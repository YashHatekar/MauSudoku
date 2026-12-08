#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createRng, generateExtreme9x9, generatePuzzle16x16 } from './lib/generator.mjs';
import { SYMBOLS_9X9 } from './lib/solver9x9.mjs';
import { SYMBOLS_16X16 } from './lib/solver16x16.mjs';

const TARGET_9X9 = 7000;
const CHUNK_SIZE_9X9 = 1000;
const TARGET_16X16 = 3000;
const CHUNK_SIZE_16X16 = 500;

if (!isMainThread) {
  const { size, count, seed } = workerData;
  const rng = createRng(seed);
  const localSeen = new Set();
  const puzzles = [];

  while (puzzles.length < count) {
    const p = size === 9 ? generateExtreme9x9(rng) : generatePuzzle16x16(rng);
    if (!localSeen.has(p.g)) {
      localSeen.add(p.g);
      puzzles.push(p);
      if (puzzles.length % 100 === 0 || puzzles.length === count) {
        parentPort.postMessage({ type: 'progress', size, generated: puzzles.length, target: count });
      }
    }
  }

  parentPort.postMessage({ type: 'done', size, puzzles });
} else {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const ROOT_DIR = path.resolve(__dirname, '..');
  const DATA_DIR = path.join(ROOT_DIR, 'public', 'data');
  const DIR_9X9 = path.join(DATA_DIR, '9x9');
  const DIR_16X16 = path.join(DATA_DIR, '16x16');

  const workerCount = Math.max(1, os.cpus().length - 1);
  const baseSeed = 20261208;

  function runPool(size, totalTarget) {
    return new Promise((resolve, reject) => {
      const seen = new Set();
      const collected = [];
      let nextWorkerSeed = baseSeed + size * 100000;

      const perWorker = Math.ceil(totalTarget / workerCount);
      let active = 0;
      let launched = 0;

      const progressMap = new Map();

      function launchWorker(targetCount) {
        const id = launched++;
        const seed = nextWorkerSeed++;
        active++;
        const w = new Worker(new URL(import.meta.url), {
          workerData: { size, count: targetCount, seed },
        });
        progressMap.set(id, 0);

        w.on('message', (msg) => {
          if (msg.type === 'progress') {
            progressMap.set(id, msg.generated);
          } else if (msg.type === 'done') {
            for (const p of msg.puzzles) {
              if (!seen.has(p.g) && collected.length < totalTarget) {
                seen.add(p.g);
                collected.push(p);
              }
            }
          }
        });

        w.on('error', reject);
        w.on('exit', (code) => {
          active--;
          if (code !== 0) {
            reject(new Error(`Worker exited with code ${code}`));
            return;
          }
          if (active === 0) {
            if (collected.length < totalTarget) {
              // Top up any duplicates dropped across workers
              const remaining = totalTarget - collected.length;
              console.log(`[${size}x${size}] Topping up ${remaining} puzzles after cross-worker dedup...`);
              launchWorker(remaining);
            } else {
              resolve(collected);
            }
          }
        });
      }

      let remainingToAssign = totalTarget;
      for (let i = 0; i < workerCount && remainingToAssign > 0; i++) {
        const batch = Math.min(perWorker, remainingToAssign);
        remainingToAssign -= batch;
        launchWorker(batch);
      }
    });
  }

  async function main() {
    const startMs = Date.now();
    console.log(`Generating ${TARGET_9X9} (9x9 Extreme) + ${TARGET_16X16} (16x16) puzzles using ${workerCount} workers...`);

    const t9Start = Date.now();
    const puzzles9 = await runPool(9, TARGET_9X9);
    const t9Sec = ((Date.now() - t9Start) / 1000).toFixed(2);
    console.log(`Generated ${puzzles9.length} unique 9x9 Extreme puzzles in ${t9Sec}s.`);

    const t16Start = Date.now();
    const puzzles16 = await runPool(16, TARGET_16X16);
    const t16Sec = ((Date.now() - t16Start) / 1000).toFixed(2);
    console.log(`Generated ${puzzles16.length} unique 16x16 puzzles in ${t16Sec}s.`);

    if (puzzles9.length !== TARGET_9X9 || puzzles16.length !== TARGET_16X16) {
      throw new Error(`Unexpected puzzle counts: 9x9=${puzzles9.length}, 16x16=${puzzles16.length}`);
    }

    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    fs.mkdirSync(DIR_9X9, { recursive: true });
    fs.mkdirSync(DIR_16X16, { recursive: true });

    const chunks9 = [];
    for (let i = 0; i < puzzles9.length; i += CHUNK_SIZE_9X9) {
      const chunkIdx = i / CHUNK_SIZE_9X9;
      const slice = puzzles9.slice(i, i + CHUNK_SIZE_9X9).map((p, idx) => ({
        id: `9-${String(i + idx).padStart(4, '0')}`,
        g: p.g,
        s: p.s,
      }));
      const relPath = `data/9x9/chunk-${chunkIdx}.json`;
      fs.writeFileSync(path.join(ROOT_DIR, 'public', relPath), JSON.stringify(slice));
      chunks9.push(relPath);
    }

    const chunks16 = [];
    for (let i = 0; i < puzzles16.length; i += CHUNK_SIZE_16X16) {
      const chunkIdx = i / CHUNK_SIZE_16X16;
      const slice = puzzles16.slice(i, i + CHUNK_SIZE_16X16).map((p, idx) => ({
        id: `16-${String(i + idx).padStart(4, '0')}`,
        g: p.g,
        s: p.s,
      }));
      const relPath = `data/16x16/chunk-${chunkIdx}.json`;
      fs.writeFileSync(path.join(ROOT_DIR, 'public', relPath), JSON.stringify(slice));
      chunks16.push(relPath);
    }

    const manifest = {
      version: 1,
      total: puzzles9.length + puzzles16.length,
      sizes: {
        '9': {
          size: 9,
          boxSize: 3,
          symbols: SYMBOLS_9X9,
          count: puzzles9.length,
          chunkSize: CHUNK_SIZE_9X9,
          chunks: chunks9,
        },
        '16': {
          size: 16,
          boxSize: 4,
          symbols: SYMBOLS_16X16,
          count: puzzles16.length,
          chunkSize: CHUNK_SIZE_16X16,
          chunks: chunks16,
        },
      },
    };

    fs.writeFileSync(path.join(DATA_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

    const totalSec = ((Date.now() - startMs) / 1000).toFixed(2);
    console.log(`Wrote 10,000 puzzles (${chunks9.length} 9x9 chunks, ${chunks16.length} 16x16 chunks) + manifest.json in ${totalSec}s.`);
  }

  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
