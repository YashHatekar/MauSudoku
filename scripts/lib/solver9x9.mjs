// Bitmask exact uniqueness solver & tiered human-logic grader for 9x9 Sudoku.

export const SYMBOLS_9X9 = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const ALL_9 = 0x1ff;

const ROW_OF = new Uint8Array(81);
const COL_OF = new Uint8Array(81);
const BOX_OF = new Uint8Array(81);
const ROWS = Array.from({ length: 9 }, () => new Uint8Array(9));
const COLS = Array.from({ length: 9 }, () => new Uint8Array(9));
const BOXES = Array.from({ length: 9 }, () => new Uint8Array(9));
const UNITS = [];
const PEERS = Array.from({ length: 81 }, () => new Uint8Array(20));

const POPCOUNT = new Uint8Array(512);
const BIT_TO_DIGIT = new Uint8Array(512);

for (let m = 1; m < 512; m++) {
  POPCOUNT[m] = POPCOUNT[m >> 1] + (m & 1);
  if ((m & (m - 1)) === 0) {
    BIT_TO_DIGIT[m] = Math.clz32(m) ^ 31; // wait: let's compute exact 1..9 below
  }
}
for (let d = 0; d < 9; d++) {
  BIT_TO_DIGIT[1 << d] = d + 1;
}

for (let i = 0; i < 81; i++) {
  const r = (i / 9) | 0;
  const c = i % 9;
  const b = ((r / 3) | 0) * 3 + ((c / 3) | 0);
  ROW_OF[i] = r;
  COL_OF[i] = c;
  BOX_OF[i] = b;
  ROWS[r][c] = i;
  COLS[c][r] = i;
  const boxPos = (r % 3) * 3 + (c % 3);
  BOXES[b][boxPos] = i;
}
for (let r = 0; r < 9; r++) UNITS.push(ROWS[r]);
for (let c = 0; c < 9; c++) UNITS.push(COLS[c]);
for (let b = 0; b < 9; b++) UNITS.push(BOXES[b]);

for (let i = 0; i < 81; i++) {
  const r = ROW_OF[i];
  const c = COL_OF[i];
  const b = BOX_OF[i];
  let k = 0;
  for (let j = 0; j < 81; j++) {
    if (j !== i && (ROW_OF[j] === r || COL_OF[j] === c || BOX_OF[j] === b)) {
      PEERS[i][k++] = j;
    }
  }
}

function parseClues9x9(clues) {
  if (typeof clues === 'string') {
    if (clues.length !== 81) return null;
    const arr = new Uint8Array(81);
    for (let i = 0; i < 81; i++) {
      const ch = clues.charCodeAt(i);
      if (ch === 48 || ch === 46) {
        arr[i] = 0;
      } else if (ch >= 49 && ch <= 57) {
        arr[i] = ch - 48;
      } else {
        return null;
      }
    }
    return arr;
  }
  if (clues && clues.length === 81) {
    const arr = new Uint8Array(81);
    for (let i = 0; i < 81; i++) {
      const v = clues[i] | 0;
      if (v < 0 || v > 9) return null;
      arr[i] = v;
    }
    return arr;
  }
  return null;
}

function gridToString9x9(grid) {
  let out = '';
  for (let i = 0; i < 81; i++) {
    out += String.fromCharCode(48 + grid[i]);
  }
  return out;
}

/**
 * Exact 9x9 MRV bitmask backtracking solver.
 * Stops as soon as `count >= limit`.
 */
export function solveCount9x9(clues, limit = 2) {
  const parsed = parseClues9x9(clues);
  if (!parsed) return { count: 0, solution: null };

  const grid = new Uint8Array(parsed);
  const rowMask = new Uint16Array(9);
  const colMask = new Uint16Array(9);
  const boxMask = new Uint16Array(9);
  const empties = new Uint8Array(81);
  let numEmpties = 0;

  for (let i = 0; i < 81; i++) {
    const v = grid[i];
    if (v === 0) {
      empties[numEmpties++] = i;
    } else {
      const bit = 1 << (v - 1);
      const r = ROW_OF[i];
      const c = COL_OF[i];
      const b = BOX_OF[i];
      if ((rowMask[r] & bit) || (colMask[c] & bit) || (boxMask[b] & bit)) {
        return { count: 0, solution: null };
      }
      rowMask[r] |= bit;
      colMask[c] |= bit;
      boxMask[b] |= bit;
    }
  }

  let count = 0;
  let solution = null;

  function dfs(depth) {
    if (depth === numEmpties) {
      count++;
      if (solution === null) {
        solution = gridToString9x9(grid);
      }
      return;
    }

    let bestIdx = -1;
    let bestMask = 0;
    let bestPop = 10;

    for (let i = depth; i < numEmpties; i++) {
      const cell = empties[i];
      const avail = ALL_9 & ~(rowMask[ROW_OF[cell]] | colMask[COL_OF[cell]] | boxMask[BOX_OF[cell]]);
      const pop = POPCOUNT[avail];
      if (pop === 0) return; // dead end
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

    const r = ROW_OF[cell];
    const c = COL_OF[cell];
    const b = BOX_OF[cell];

    let mask = bestMask;
    while (mask !== 0) {
      const bit = mask & -mask;
      mask ^= bit;
      const d = BIT_TO_DIGIT[bit];

      grid[cell] = d;
      rowMask[r] |= bit;
      colMask[c] |= bit;
      boxMask[b] |= bit;

      dfs(depth + 1);

      rowMask[r] ^= bit;
      colMask[c] ^= bit;
      boxMask[b] ^= bit;
      grid[cell] = 0;

      if (count >= limit) break;
    }

    empties[depth] = empties[bestIdx];
    empties[bestIdx] = cell;
  }

  dfs(0);
  return { count, solution };
}

function initLogicState9x9(clues) {
  const parsed = parseClues9x9(clues);
  if (!parsed) return null;

  const grid = new Uint8Array(parsed);
  const rowMask = new Uint16Array(9);
  const colMask = new Uint16Array(9);
  const boxMask = new Uint16Array(9);
  let remainingEmpty = 0;

  for (let i = 0; i < 81; i++) {
    const v = grid[i];
    if (v === 0) {
      remainingEmpty++;
    } else {
      const bit = 1 << (v - 1);
      const r = ROW_OF[i];
      const c = COL_OF[i];
      const b = BOX_OF[i];
      if ((rowMask[r] & bit) || (colMask[c] & bit) || (boxMask[b] & bit)) {
        return null;
      }
      rowMask[r] |= bit;
      colMask[c] |= bit;
      boxMask[b] |= bit;
    }
  }

  const cands = new Uint16Array(81);
  for (let i = 0; i < 81; i++) {
    if (grid[i] === 0) {
      cands[i] = ALL_9 & ~(rowMask[ROW_OF[i]] | colMask[COL_OF[i]] | boxMask[BOX_OF[i]]);
    }
  }

  return { grid, cands, rowMask, colMask, boxMask, remainingEmpty };
}

function assignLogic9x9(state, cell, digit) {
  const bit = 1 << (digit - 1);
  if (state.grid[cell] !== 0) {
    return state.grid[cell] === digit;
  }
  if ((state.cands[cell] & bit) === 0) {
    return false;
  }
  state.grid[cell] = digit;
  state.cands[cell] = 0;
  state.rowMask[ROW_OF[cell]] |= bit;
  state.colMask[COL_OF[cell]] |= bit;
  state.boxMask[BOX_OF[cell]] |= bit;
  state.remainingEmpty--;

  const peers = PEERS[cell];
  for (let p = 0; p < 20; p++) {
    const peer = peers[p];
    if (state.grid[peer] === 0) {
      state.cands[peer] &= ~bit;
    }
  }
  return true;
}

function runTier1Singles9x9(state) {
  let filled = 0;
  let progress = true;
  while (progress && state.remainingEmpty > 0) {
    progress = false;

    // Naked Singles
    for (let i = 0; i < 81; i++) {
      if (state.grid[i] === 0) {
        const m = state.cands[i];
        if (m === 0) return { filled, contradiction: true };
        if (POPCOUNT[m] === 1) {
          if (!assignLogic9x9(state, i, BIT_TO_DIGIT[m])) {
            return { filled, contradiction: true };
          }
          filled++;
          progress = true;
        }
      }
    }

    // Hidden Singles
    for (let u = 0; u < 27; u++) {
      const unit = UNITS[u];
      let once = 0;
      let twice = 0;
      for (let k = 0; k < 9; k++) {
        const cell = unit[k];
        if (state.grid[cell] === 0) {
          const m = state.cands[cell];
          twice |= once & m;
          once |= m;
        }
      }
      let singles = once & ~twice;
      if (singles !== 0) {
        for (let k = 0; k < 9; k++) {
          const cell = unit[k];
          if (state.grid[cell] === 0) {
            const hit = state.cands[cell] & singles;
            if (hit !== 0) {
              if ((hit & (hit - 1)) !== 0) {
                return { filled, contradiction: true };
              }
              if (!assignLogic9x9(state, cell, BIT_TO_DIGIT[hit])) {
                return { filled, contradiction: true };
              }
              singles &= ~hit;
              filled++;
              progress = true;
            }
          }
        }
      }
    }
  }
  return { filled, contradiction: false };
}

/**
 * Applies ONLY Naked Singles + Hidden Singles iteratively to fixed point.
 */
export function solveBasicsOnly9x9(clues) {
  const state = initLogicState9x9(clues);
  if (!state) {
    return { solved: false, filledCount: 0, remainingEmpty: 81 };
  }
  const { filled, contradiction } = runTier1Singles9x9(state);
  return {
    solved: !contradiction && state.remainingEmpty === 0,
    filledCount: filled,
    remainingEmpty: state.remainingEmpty,
  };
}

function applyLockedCandidates9x9(state) {
  let eliminated = false;

  // Pointing (box -> row / col)
  for (let b = 0; b < 9; b++) {
    const r0 = ((b / 3) | 0) * 3;
    const c0 = (b % 3) * 3;
    const box = BOXES[b];

    let rHas0 = 0, rHas1 = 0, rHas2 = 0;
    let cHas0 = 0, cHas1 = 0, cHas2 = 0;

    for (let k = 0; k < 9; k++) {
      const cell = box[k];
      if (state.grid[cell] === 0) {
        const m = state.cands[cell];
        const lr = (k / 3) | 0;
        const lc = k % 3;
        if (lr === 0) rHas0 |= m;
        else if (lr === 1) rHas1 |= m;
        else rHas2 |= m;

        if (lc === 0) cHas0 |= m;
        else if (lc === 1) cHas1 |= m;
        else cHas2 |= m;
      }
    }

    const onlyR = [
      rHas0 & ~(rHas1 | rHas2),
      rHas1 & ~(rHas0 | rHas2),
      rHas2 & ~(rHas0 | rHas1),
    ];
    for (let lr = 0; lr < 3; lr++) {
      const mask = onlyR[lr];
      if (mask !== 0) {
        const row = ROWS[r0 + lr];
        for (let c = 0; c < 9; c++) {
          if (c < c0 || c >= c0 + 3) {
            const cell = row[c];
            if (state.grid[cell] === 0 && (state.cands[cell] & mask) !== 0) {
              state.cands[cell] &= ~mask;
              eliminated = true;
            }
          }
        }
      }
    }

    const onlyC = [
      cHas0 & ~(cHas1 | cHas2),
      cHas1 & ~(cHas0 | cHas2),
      cHas2 & ~(cHas0 | cHas1),
    ];
    for (let lc = 0; lc < 3; lc++) {
      const mask = onlyC[lc];
      if (mask !== 0) {
        const col = COLS[c0 + lc];
        for (let r = 0; r < 9; r++) {
          if (r < r0 || r >= r0 + 3) {
            const cell = col[r];
            if (state.grid[cell] === 0 && (state.cands[cell] & mask) !== 0) {
              state.cands[cell] &= ~mask;
              eliminated = true;
            }
          }
        }
      }
    }
  }

  // Box-Line Claiming (row / col -> box)
  for (let r = 0; r < 9; r++) {
    const row = ROWS[r];
    let s0 = 0, s1 = 0, s2 = 0;
    for (let c = 0; c < 9; c++) {
      const cell = row[c];
      if (state.grid[cell] === 0) {
        const m = state.cands[cell];
        if (c < 3) s0 |= m;
        else if (c < 6) s1 |= m;
        else s2 |= m;
      }
    }
    const onlySeg = [
      s0 & ~(s1 | s2),
      s1 & ~(s0 | s2),
      s2 & ~(s0 | s1),
    ];
    const br = (r / 3) | 0;
    for (let seg = 0; seg < 3; seg++) {
      const mask = onlySeg[seg];
      if (mask !== 0) {
        const box = BOXES[br * 3 + seg];
        for (let k = 0; k < 9; k++) {
          const cell = box[k];
          if (ROW_OF[cell] !== r && state.grid[cell] === 0 && (state.cands[cell] & mask) !== 0) {
            state.cands[cell] &= ~mask;
            eliminated = true;
          }
        }
      }
    }
  }

  for (let c = 0; c < 9; c++) {
    const col = COLS[c];
    let s0 = 0, s1 = 0, s2 = 0;
    for (let r = 0; r < 9; r++) {
      const cell = col[r];
      if (state.grid[cell] === 0) {
        const m = state.cands[cell];
        if (r < 3) s0 |= m;
        else if (r < 6) s1 |= m;
        else s2 |= m;
      }
    }
    const onlySeg = [
      s0 & ~(s1 | s2),
      s1 & ~(s0 | s2),
      s2 & ~(s0 | s1),
    ];
    const bc = (c / 3) | 0;
    for (let seg = 0; seg < 3; seg++) {
      const mask = onlySeg[seg];
      if (mask !== 0) {
        const box = BOXES[seg * 3 + bc];
        for (let k = 0; k < 9; k++) {
          const cell = box[k];
          if (COL_OF[cell] !== c && state.grid[cell] === 0 && (state.cands[cell] & mask) !== 0) {
            state.cands[cell] &= ~mask;
            eliminated = true;
          }
        }
      }
    }
  }

  return eliminated;
}

function applyNakedSubsets9x9(state) {
  let eliminated = false;
  const emptyCells = new Uint8Array(9);

  for (let u = 0; u < 27; u++) {
    const unit = UNITS[u];
    let len = 0;
    for (let k = 0; k < 9; k++) {
      const cell = unit[k];
      if (state.grid[cell] === 0) {
        emptyCells[len++] = cell;
      }
    }
    if (len <= 2) continue;

    // Naked Pairs
    for (let i = 0; i < len; i++) {
      const ci = emptyCells[i];
      const mi = state.cands[ci];
      if (POPCOUNT[mi] !== 2) continue;
      for (let j = i + 1; j < len; j++) {
        const cj = emptyCells[j];
        if (state.cands[cj] === mi) {
          for (let p = 0; p < len; p++) {
            if (p !== i && p !== j) {
              const cp = emptyCells[p];
              if ((state.cands[cp] & mi) !== 0) {
                state.cands[cp] &= ~mi;
                eliminated = true;
              }
            }
          }
        }
      }
    }

    // Naked Triples
    if (len <= 3) continue;
    for (let i = 0; i < len; i++) {
      const ci = emptyCells[i];
      const mi = state.cands[ci];
      const pi = POPCOUNT[mi];
      if (pi < 2 || pi > 3) continue;
      for (let j = i + 1; j < len; j++) {
        const cj = emptyCells[j];
        const mj = state.cands[cj];
        const pj = POPCOUNT[mj];
        if (pj < 2 || pj > 3) continue;
        const uij = mi | mj;
        if (POPCOUNT[uij] > 3) continue;
        for (let k = j + 1; k < len; k++) {
          const ck = emptyCells[k];
          const mk = state.cands[ck];
          const pk = POPCOUNT[mk];
          if (pk < 2 || pk > 3) continue;
          const union = uij | mk;
          if (POPCOUNT[union] === 3) {
            for (let p = 0; p < len; p++) {
              if (p !== i && p !== j && p !== k) {
                const cp = emptyCells[p];
                if ((state.cands[cp] & union) !== 0) {
                  state.cands[cp] &= ~union;
                  eliminated = true;
                }
              }
            }
          }
        }
      }
    }
  }

  return eliminated;
}

function applyHiddenSubsets9x9(state) {
  let eliminated = false;
  const posMask = new Uint16Array(9);

  for (let u = 0; u < 27; u++) {
    const unit = UNITS[u];
    posMask.fill(0);
    let emptyCount = 0;

    for (let k = 0; k < 9; k++) {
      const cell = unit[k];
      if (state.grid[cell] === 0) {
        emptyCount++;
        let m = state.cands[cell];
        const posBit = 1 << k;
        while (m !== 0) {
          const b = m & -m;
          m ^= b;
          posMask[BIT_TO_DIGIT[b] - 1] |= posBit;
        }
      }
    }
    if (emptyCount <= 2) continue;

    // Hidden Pairs
    for (let d1 = 0; d1 < 9; d1++) {
      const p1 = posMask[d1];
      if (POPCOUNT[p1] !== 2) continue;
      for (let d2 = d1 + 1; d2 < 9; d2++) {
        if (posMask[d2] === p1) {
          const keep = (1 << d1) | (1 << d2);
          let bits = p1;
          while (bits !== 0) {
            const pb = bits & -bits;
            bits ^= pb;
            const pos = BIT_TO_DIGIT[pb] - 1;
            const cell = unit[pos];
            if ((state.cands[cell] & ~keep) !== 0) {
              state.cands[cell] &= keep;
              eliminated = true;
            }
          }
        }
      }
    }

    // Hidden Triples
    if (emptyCount <= 3) continue;
    for (let d1 = 0; d1 < 9; d1++) {
      const p1 = posMask[d1];
      const c1 = POPCOUNT[p1];
      if (c1 < 2 || c1 > 3) continue;
      for (let d2 = d1 + 1; d2 < 9; d2++) {
        const p2 = posMask[d2];
        const c2 = POPCOUNT[p2];
        if (c2 < 2 || c2 > 3) continue;
        const u12 = p1 | p2;
        if (POPCOUNT[u12] > 3) continue;
        for (let d3 = d2 + 1; d3 < 9; d3++) {
          const p3 = posMask[d3];
          const c3 = POPCOUNT[p3];
          if (c3 < 2 || c3 > 3) continue;
          const union = u12 | p3;
          if (POPCOUNT[union] === 3) {
            const keep = (1 << d1) | (1 << d2) | (1 << d3);
            let bits = union;
            while (bits !== 0) {
              const pb = bits & -bits;
              bits ^= pb;
              const pos = BIT_TO_DIGIT[pb] - 1;
              const cell = unit[pos];
              if ((state.cands[cell] & ~keep) !== 0) {
                state.cands[cell] &= keep;
                eliminated = true;
              }
            }
          }
        }
      }
    }
  }

  return eliminated;
}

/**
 * Tiered deterministic human-logic grader:
 * - Tier 1: Naked Singles + Hidden Singles
 * - Tier 2: Locked Candidates (Pointing + Box-Line Claiming), Naked Pairs/Triples, Hidden Pairs/Triples
 */
export function grade9x9(clues) {
  const state = initLogicState9x9(clues);
  if (!state) {
    return {
      tier1Solved: false,
      tier12Solved: false,
      remainingAfterTier1: 81,
      remainingAfterTier12: 81,
    };
  }

  const t1 = runTier1Singles9x9(state);
  const remainingAfterTier1 = state.remainingEmpty;
  const tier1Solved = !t1.contradiction && remainingAfterTier1 === 0;
  if (tier1Solved || t1.contradiction) {
    return {
      tier1Solved,
      tier12Solved: tier1Solved,
      remainingAfterTier1,
      remainingAfterTier12: remainingAfterTier1,
    };
  }

  let progress = true;
  while (progress && state.remainingEmpty > 0) {
    progress = false;
    if (applyLockedCandidates9x9(state)) progress = true;
    if (applyNakedSubsets9x9(state)) progress = true;
    if (applyHiddenSubsets9x9(state)) progress = true;

    if (progress) {
      const res = runTier1Singles9x9(state);
      if (res.contradiction) {
        return {
          tier1Solved: false,
          tier12Solved: false,
          remainingAfterTier1,
          remainingAfterTier12: state.remainingEmpty,
        };
      }
    }
  }

  const remainingAfterTier12 = state.remainingEmpty;
  return {
    tier1Solved: false,
    tier12Solved: remainingAfterTier12 === 0,
    remainingAfterTier1,
    remainingAfterTier12,
  };
}
