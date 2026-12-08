import { solveCount9x9, solveBasicsOnly9x9, grade9x9 } from './solver9x9.mjs';
import {
  solveCount16x16,
  solveNakedSinglesOnly16x16,
  gridToString16x16,
} from './solver16x16.mjs';

export function createRng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return function rng() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

const ALL_9 = 0x1ff;
const ROW_OF_9 = new Uint8Array(81);
const COL_OF_9 = new Uint8Array(81);
const BOX_OF_9 = new Uint8Array(81);
const POP9 = new Uint8Array(512);
for (let m = 1; m < 512; m++) POP9[m] = POP9[m >> 1] + (m & 1);
for (let i = 0; i < 81; i++) {
  const r = (i / 9) | 0;
  const c = i % 9;
  ROW_OF_9[i] = r;
  COL_OF_9[i] = c;
  BOX_OF_9[i] = ((r / 3) | 0) * 3 + ((c / 3) | 0);
}

/**
 * Generates a random valid solved 9x9 grid using randomized MRV backtracking.
 */
export function generateSolvedGrid9x9(rng) {
  const grid = new Uint8Array(81);
  const rowMask = new Uint16Array(9);
  const colMask = new Uint16Array(9);
  const boxMask = new Uint16Array(9);
  const empties = new Uint8Array(81);
  for (let i = 0; i < 81; i++) empties[i] = i;

  const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9];

  function dfs(depth) {
    if (depth === 81) return true;

    let bestIdx = -1;
    let bestMask = 0;
    let bestPop = 10;

    for (let i = depth; i < 81; i++) {
      const cell = empties[i];
      const avail = ALL_9 & ~(rowMask[ROW_OF_9[cell]] | colMask[COL_OF_9[cell]] | boxMask[BOX_OF_9[cell]]);
      const pop = POP9[avail];
      if (pop === 0) return false;
      if (pop < bestPop) {
        bestPop = pop;
        bestIdx = i;
        bestMask = avail;
        if (pop === 1) break;
      }
    }

    const cell = empties[bestIdx];
    empties[bestIdx] = empties[depth];
    empties[depth] = cell;

    const r = ROW_OF_9[cell];
    const c = COL_OF_9[cell];
    const b = BOX_OF_9[cell];

    shuffleInPlace(digits, rng);
    for (let k = 0; k < 9; k++) {
      const d = digits[k];
      const bit = 1 << (d - 1);
      if ((bestMask & bit) === 0) continue;

      grid[cell] = d;
      rowMask[r] |= bit;
      colMask[c] |= bit;
      boxMask[b] |= bit;

      if (dfs(depth + 1)) return true;

      rowMask[r] ^= bit;
      colMask[c] ^= bit;
      boxMask[b] ^= bit;
      grid[cell] = 0;
    }

    empties[depth] = empties[bestIdx];
    empties[bestIdx] = cell;
    return false;
  }

  dfs(0);
  return grid;
}

function grid9ToString(grid) {
  let out = '';
  for (let i = 0; i < 81; i++) {
    out += String.fromCharCode(48 + grid[i]);
  }
  return out;
}

/**
 * Generates a single unique, Extreme-difficulty 9x9 puzzle:
 * - solveCount9x9(g, 2).count === 1
 * - solveBasicsOnly9x9(g).solved === false
 * - grade9x9(g).tier12Solved === false
 */
export function generateExtreme9x9(rng) {
  const order = new Uint8Array(81);
  for (let i = 0; i < 81; i++) order[i] = i;

  while (true) {
    const solved = generateSolvedGrid9x9(rng);
    const solutionStr = grid9ToString(solved);

    for (let attempt = 0; attempt < 4; attempt++) {
      const clues = new Uint8Array(solved);
      shuffleInPlace(order, rng);

      for (let k = 0; k < 81; k++) {
        const idx = order[k];
        const saved = clues[idx];
        clues[idx] = 0;
        if (solveCount9x9(clues, 2).count !== 1) {
          clues[idx] = saved;
        }
      }

      const clueStr = grid9ToString(clues);
      const basics = solveBasicsOnly9x9(clueStr);
      if (basics.solved) continue;

      const graded = grade9x9(clueStr);
      if (!graded.tier1Solved && !graded.tier12Solved) {
        return { g: clueStr, s: solutionStr };
      }
    }
  }
}

/**
 * Generates a random valid solved 16x16 grid via canonical shifted 4x4 Latin pattern
 * plus full valid Sudoku permutations (band/stack/row/col/symbol/transpose).
 */
export function generateSolvedGrid16x16(rng) {
  const base = new Uint8Array(256);
  for (let r = 0; r < 16; r++) {
    for (let c = 0; c < 16; c++) {
      base[r * 16 + c] = (((r & 3) * 4 + (r >> 2) + c) & 15) + 1;
    }
  }

  const bandOrder = shuffleInPlace([0, 1, 2, 3], rng);
  const stackOrder = shuffleInPlace([0, 1, 2, 3], rng);

  const rowMap = new Uint8Array(16);
  for (let b = 0; b < 4; b++) {
    const inner = shuffleInPlace([0, 1, 2, 3], rng);
    for (let i = 0; i < 4; i++) {
      rowMap[b * 4 + i] = bandOrder[b] * 4 + inner[i];
    }
  }

  const colMap = new Uint8Array(16);
  for (let s = 0; s < 4; s++) {
    const inner = shuffleInPlace([0, 1, 2, 3], rng);
    for (let i = 0; i < 4; i++) {
      colMap[s * 4 + i] = stackOrder[s] * 4 + inner[i];
    }
  }

  const symPool = shuffleInPlace([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], rng);
  const symMap = new Uint8Array(17);
  for (let v = 1; v <= 16; v++) symMap[v] = symPool[v - 1];

  const transpose = rng() < 0.5;
  const grid = new Uint8Array(256);
  for (let r = 0; r < 16; r++) {
    for (let c = 0; c < 16; c++) {
      const sr = rowMap[r];
      const sc = colMap[c];
      const val = symMap[base[sr * 16 + sc]];
      if (transpose) {
        grid[c * 16 + r] = val;
      } else {
        grid[r * 16 + c] = val;
      }
    }
  }
  return grid;
}

/**
 * Generates a single unique 16x16 puzzle with 96..136 givens
 * that is NOT solvable by Naked Singles alone and has unbounded unique solution.
 */
export function generatePuzzle16x16(rng) {
  const order = new Uint16Array(256);
  for (let i = 0; i < 256; i++) order[i] = i;

  while (true) {
    const solved = generateSolvedGrid16x16(rng);
    const solutionStr = gridToString16x16(solved);

    for (let attempt = 0; attempt < 2; attempt++) {
      const clues = new Uint8Array(solved);
      shuffleInPlace(order, rng);

      let givens = 256;
      const targetGivens = 104 + ((rng() * 25) | 0); // 104..128

      for (let k = 0; k < 256; k++) {
        if (givens <= targetGivens && !solveNakedSinglesOnly16x16(clues).solved) {
          break;
        }
        if (givens <= 96) break;

        const idx = order[k];
        const saved = clues[idx];
        clues[idx] = 0;

        // Bounded check during digging only to skip search blowups
        const res = solveCount16x16(clues, 2, 4000);
        if (!res.aborted && res.count === 1) {
          givens--;
        } else {
          clues[idx] = saved;
        }
      }

      if (givens < 96 || givens > 136) continue;
      if (solveNakedSinglesOnly16x16(clues).solved) continue;

      const clueStr = gridToString16x16(clues);
      const exact = solveCount16x16(clueStr, 2, Infinity);
      if (!exact.aborted && exact.count === 1 && exact.solution === solutionStr) {
        return { g: clueStr, s: solutionStr };
      }
    }
  }
}
