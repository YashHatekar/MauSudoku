// 16-bit bitmask exact uniqueness + constraint-propagation solver for 16x16 Sudoku.

export const SYMBOLS_16X16 = [
  '1', '2', '3', '4', '5', '6', '7', '8',
  '9', 'A', 'B', 'C', 'D', 'E', 'F', 'G',
];
const ALL_16 = 0xffff;

const ROW_OF = new Uint8Array(256);
const COL_OF = new Uint8Array(256);
const BOX_OF = new Uint8Array(256);
const ROWS = Array.from({ length: 16 }, () => new Uint16Array(16));
const COLS = Array.from({ length: 16 }, () => new Uint16Array(16));
const BOXES = Array.from({ length: 16 }, () => new Uint16Array(16));
const UNITS = [];
const UNIT_TYPE = new Uint8Array(48); // 0=row, 1=col, 2=box
const UNIT_INDEX = new Uint8Array(48);
const PEERS = Array.from({ length: 256 }, () => new Uint16Array(39));

const POPCOUNT16 = new Uint8Array(65536);
const BIT_TO_DIGIT16 = new Uint8Array(65536);

for (let m = 1; m < 65536; m++) {
  POPCOUNT16[m] = POPCOUNT16[m >> 1] + (m & 1);
}
for (let d = 0; d < 16; d++) {
  BIT_TO_DIGIT16[1 << d] = d + 1;
}

for (let i = 0; i < 256; i++) {
  const r = i >> 4;
  const c = i & 15;
  const b = ((r >> 2) << 2) | (c >> 2);
  ROW_OF[i] = r;
  COL_OF[i] = c;
  BOX_OF[i] = b;
  ROWS[r][c] = i;
  COLS[c][r] = i;
  const boxPos = ((r & 3) << 2) | (c & 3);
  BOXES[b][boxPos] = i;
}

for (let r = 0; r < 16; r++) {
  UNIT_TYPE[UNITS.length] = 0;
  UNIT_INDEX[UNITS.length] = r;
  UNITS.push(ROWS[r]);
}
for (let c = 0; c < 16; c++) {
  UNIT_TYPE[UNITS.length] = 1;
  UNIT_INDEX[UNITS.length] = c;
  UNITS.push(COLS[c]);
}
for (let b = 0; b < 16; b++) {
  UNIT_TYPE[UNITS.length] = 2;
  UNIT_INDEX[UNITS.length] = b;
  UNITS.push(BOXES[b]);
}

for (let i = 0; i < 256; i++) {
  const r = ROW_OF[i];
  const c = COL_OF[i];
  const b = BOX_OF[i];
  let k = 0;
  for (let j = 0; j < 256; j++) {
    if (j !== i && (ROW_OF[j] === r || COL_OF[j] === c || BOX_OF[j] === b)) {
      PEERS[i][k++] = j;
    }
  }
}

export function charToVal16x16(chCode) {
  if (chCode === 48 || chCode === 46) return 0; // '0' or '.'
  if (chCode >= 49 && chCode <= 57) return chCode - 48; // '1'..'9' -> 1..9
  if (chCode >= 65 && chCode <= 71) return chCode - 55; // 'A'..'G' -> 10..16
  if (chCode >= 97 && chCode <= 103) return chCode - 87; // 'a'..'g' -> 10..16
  return -1;
}

function parseClues16x16(clues) {
  if (typeof clues === 'string') {
    if (clues.length !== 256) return null;
    const arr = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      const v = charToVal16x16(clues.charCodeAt(i));
      if (v < 0) return null;
      arr[i] = v;
    }
    return arr;
  }
  if (clues && clues.length === 256) {
    const arr = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      const v = clues[i] | 0;
      if (v < 0 || v > 16) return null;
      arr[i] = v;
    }
    return arr;
  }
  return null;
}

export function gridToString16x16(grid) {
  let out = '';
  for (let i = 0; i < 256; i++) {
    const v = grid[i];
    out += v === 0 ? '0' : SYMBOLS_16X16[v - 1];
  }
  return out;
}

function initState16x16(clues) {
  const parsed = parseClues16x16(clues);
  if (!parsed) return null;

  const grid = new Uint8Array(parsed);
  const cands = new Uint16Array(256);
  const rowPlaced = new Uint16Array(16);
  const colPlaced = new Uint16Array(16);
  const boxPlaced = new Uint16Array(16);
  let remainingEmpty = 0;

  for (let i = 0; i < 256; i++) {
    const v = grid[i];
    if (v === 0) {
      remainingEmpty++;
    } else {
      const bit = 1 << (v - 1);
      const r = ROW_OF[i];
      const c = COL_OF[i];
      const b = BOX_OF[i];
      if ((rowPlaced[r] & bit) || (colPlaced[c] & bit) || (boxPlaced[b] & bit)) {
        return null;
      }
      rowPlaced[r] |= bit;
      colPlaced[c] |= bit;
      boxPlaced[b] |= bit;
    }
  }

  for (let i = 0; i < 256; i++) {
    if (grid[i] === 0) {
      const avail = ALL_16 & ~(rowPlaced[ROW_OF[i]] | colPlaced[COL_OF[i]] | boxPlaced[BOX_OF[i]]);
      if (avail === 0) return null;
      cands[i] = avail;
    }
  }

  return { grid, cands, rowPlaced, colPlaced, boxPlaced, remainingEmpty };
}

function assignCell16(state, cell, digit) {
  const cur = state.grid[cell];
  if (cur !== 0) {
    return cur === digit;
  }
  const bit = 1 << (digit - 1);
  if ((state.cands[cell] & bit) === 0) {
    return false;
  }

  state.grid[cell] = digit;
  state.cands[cell] = 0;
  state.rowPlaced[ROW_OF[cell]] |= bit;
  state.colPlaced[COL_OF[cell]] |= bit;
  state.boxPlaced[BOX_OF[cell]] |= bit;
  state.remainingEmpty--;

  const peers = PEERS[cell];
  for (let p = 0; p < 39; p++) {
    const peer = peers[p];
    if (state.grid[peer] === 0) {
      const m = state.cands[peer];
      if ((m & bit) !== 0) {
        const nm = m & ~bit;
        if (nm === 0) return false;
        state.cands[peer] = nm;
      }
    }
  }
  return true;
}

function runSingles16(state, includeHidden) {
  let filled = 0;
  let progress = true;
  while (progress && state.remainingEmpty > 0) {
    progress = false;

    // Naked Singles
    for (let i = 0; i < 256; i++) {
      if (state.grid[i] === 0) {
        const m = state.cands[i];
        if (m === 0) return { filled, contradiction: true };
        if (POPCOUNT16[m] === 1) {
          if (!assignCell16(state, i, BIT_TO_DIGIT16[m])) {
            return { filled, contradiction: true };
          }
          filled++;
          progress = true;
        }
      }
    }

    if (!includeHidden || state.remainingEmpty === 0) continue;

    // Hidden Singles across all 48 units + missing-candidate contradiction check
    for (let u = 0; u < 48; u++) {
      const unit = UNITS[u];
      const ut = UNIT_TYPE[u];
      const ui = UNIT_INDEX[u];
      const placed = ut === 0
        ? state.rowPlaced[ui]
        : ut === 1
          ? state.colPlaced[ui]
          : state.boxPlaced[ui];

      let once = 0;
      let twice = 0;
      for (let k = 0; k < 16; k++) {
        const cell = unit[k];
        if (state.grid[cell] === 0) {
          const m = state.cands[cell];
          twice |= once & m;
          once |= m;
        }
      }

      if (((placed | once) & ALL_16) !== ALL_16) {
        return { filled, contradiction: true };
      }

      let singles = once & ~twice & ~placed;
      if (singles !== 0) {
        for (let k = 0; k < 16; k++) {
          const cell = unit[k];
          if (state.grid[cell] === 0) {
            const hit = state.cands[cell] & singles;
            if (hit !== 0) {
              if ((hit & (hit - 1)) !== 0) {
                return { filled, contradiction: true };
              }
              if (!assignCell16(state, cell, BIT_TO_DIGIT16[hit])) {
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

function applyLockedCandidates16(state) {
  let eliminated = false;

  // Pointing: box -> row / col
  for (let b = 0; b < 16; b++) {
    const r0 = (b >> 2) << 2;
    const c0 = (b & 3) << 2;
    const box = BOXES[b];

    let r0m = 0, r1m = 0, r2m = 0, r3m = 0;
    let c0m = 0, c1m = 0, c2m = 0, c3m = 0;

    for (let k = 0; k < 16; k++) {
      const cell = box[k];
      if (state.grid[cell] === 0) {
        const m = state.cands[cell];
        const lr = k >> 2;
        const lc = k & 3;
        if (lr === 0) r0m |= m;
        else if (lr === 1) r1m |= m;
        else if (lr === 2) r2m |= m;
        else r3m |= m;

        if (lc === 0) c0m |= m;
        else if (lc === 1) c1m |= m;
        else if (lc === 2) c2m |= m;
        else c3m |= m;
      }
    }

    const onlyR0 = r0m & ~(r1m | r2m | r3m);
    const onlyR1 = r1m & ~(r0m | r2m | r3m);
    const onlyR2 = r2m & ~(r0m | r1m | r3m);
    const onlyR3 = r3m & ~(r0m | r1m | r2m);
    const onlyR = [onlyR0, onlyR1, onlyR2, onlyR3];

    for (let lr = 0; lr < 4; lr++) {
      const mask = onlyR[lr];
      if (mask !== 0) {
        const row = ROWS[r0 + lr];
        for (let c = 0; c < 16; c++) {
          if (c < c0 || c >= c0 + 4) {
            const cell = row[c];
            if (state.grid[cell] === 0) {
              const m = state.cands[cell];
              if ((m & mask) !== 0) {
                const nm = m & ~mask;
                if (nm === 0) return { eliminated: true, contradiction: true };
                state.cands[cell] = nm;
                eliminated = true;
              }
            }
          }
        }
      }
    }

    const onlyC0 = c0m & ~(c1m | c2m | c3m);
    const onlyC1 = c1m & ~(c0m | c2m | c3m);
    const onlyC2 = c2m & ~(c0m | c1m | c3m);
    const onlyC3 = c3m & ~(c0m | c1m | c2m);
    const onlyC = [onlyC0, onlyC1, onlyC2, onlyC3];

    for (let lc = 0; lc < 4; lc++) {
      const mask = onlyC[lc];
      if (mask !== 0) {
        const col = COLS[c0 + lc];
        for (let r = 0; r < 16; r++) {
          if (r < r0 || r >= r0 + 4) {
            const cell = col[r];
            if (state.grid[cell] === 0) {
              const m = state.cands[cell];
              if ((m & mask) !== 0) {
                const nm = m & ~mask;
                if (nm === 0) return { eliminated: true, contradiction: true };
                state.cands[cell] = nm;
                eliminated = true;
              }
            }
          }
        }
      }
    }
  }

  // Box-Line Claiming: row -> box
  for (let r = 0; r < 16; r++) {
    const row = ROWS[r];
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let c = 0; c < 16; c++) {
      const cell = row[c];
      if (state.grid[cell] === 0) {
        const m = state.cands[cell];
        const seg = c >> 2;
        if (seg === 0) s0 |= m;
        else if (seg === 1) s1 |= m;
        else if (seg === 2) s2 |= m;
        else s3 |= m;
      }
    }
    const onlyS = [
      s0 & ~(s1 | s2 | s3),
      s1 & ~(s0 | s2 | s3),
      s2 & ~(s0 | s1 | s3),
      s3 & ~(s0 | s1 | s2),
    ];
    const br = (r >> 2) << 2;
    for (let seg = 0; seg < 4; seg++) {
      const mask = onlyS[seg];
      if (mask !== 0) {
        const box = BOXES[br | seg];
        for (let k = 0; k < 16; k++) {
          const cell = box[k];
          if (ROW_OF[cell] !== r && state.grid[cell] === 0) {
            const m = state.cands[cell];
            if ((m & mask) !== 0) {
              const nm = m & ~mask;
              if (nm === 0) return { eliminated: true, contradiction: true };
              state.cands[cell] = nm;
              eliminated = true;
            }
          }
        }
      }
    }
  }

  // Box-Line Claiming: col -> box
  for (let c = 0; c < 16; c++) {
    const col = COLS[c];
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let r = 0; r < 16; r++) {
      const cell = col[r];
      if (state.grid[cell] === 0) {
        const m = state.cands[cell];
        const seg = r >> 2;
        if (seg === 0) s0 |= m;
        else if (seg === 1) s1 |= m;
        else if (seg === 2) s2 |= m;
        else s3 |= m;
      }
    }
    const onlyS = [
      s0 & ~(s1 | s2 | s3),
      s1 & ~(s0 | s2 | s3),
      s2 & ~(s0 | s1 | s3),
      s3 & ~(s0 | s1 | s2),
    ];
    const bc = c >> 2;
    for (let seg = 0; seg < 4; seg++) {
      const mask = onlyS[seg];
      if (mask !== 0) {
        const box = BOXES[(seg << 2) | bc];
        for (let k = 0; k < 16; k++) {
          const cell = box[k];
          if (COL_OF[cell] !== c && state.grid[cell] === 0) {
            const m = state.cands[cell];
            if ((m & mask) !== 0) {
              const nm = m & ~mask;
              if (nm === 0) return { eliminated: true, contradiction: true };
              state.cands[cell] = nm;
              eliminated = true;
            }
          }
        }
      }
    }
  }

  return { eliminated, contradiction: false };
}

function propagateFull16(state) {
  while (state.remainingEmpty > 0) {
    const s = runSingles16(state, true);
    if (s.contradiction) return false;
    if (state.remainingEmpty === 0) return true;

    const lc = applyLockedCandidates16(state);
    if (lc.contradiction) return false;
    if (!lc.eliminated) break;
  }
  return true;
}

/**
 * 16-bit bitmask exact uniqueness solver combining Naked Singles, Hidden Singles,
 * and Locked Candidates propagation with MRV branching.
 *
 * When `maxNodes` is finite (during digging only), returns `{ count, solution, aborted: true }`
 * if search nodes exceed `maxNodes`.
 * Use `maxNodes = Infinity` for exact unbounded verification.
 */
export function solveCount16x16(clues, limit = 2, maxNodes = Infinity) {
  const root = initState16x16(clues);
  if (!root) {
    return { count: 0, solution: null, aborted: false };
  }

  let count = 0;
  let solution = null;
  let nodes = 0;
  let aborted = false;

  function search(state) {
    if (count >= limit || aborted) return;

    nodes++;
    if (nodes > maxNodes) {
      aborted = true;
      return;
    }

    if (!propagateFull16(state)) return;

    if (state.remainingEmpty === 0) {
      count++;
      if (solution === null) {
        solution = gridToString16x16(state.grid);
      }
      return;
    }

    // MRV cell selection
    let bestCell = -1;
    let bestMask = 0;
    let bestPop = 17;
    for (let i = 0; i < 256; i++) {
      if (state.grid[i] === 0) {
        const m = state.cands[i];
        const pop = POPCOUNT16[m];
        if (pop === 0) return;
        if (pop < bestPop) {
          bestPop = pop;
          bestCell = i;
          bestMask = m;
          if (pop === 2) break; // 1 would have been propagated already
        }
      }
    }

    let mask = bestMask;
    while (mask !== 0) {
      const bit = mask & -mask;
      mask ^= bit;
      const d = BIT_TO_DIGIT16[bit];

      const nextState = {
        grid: new Uint8Array(state.grid),
        cands: new Uint16Array(state.cands),
        rowPlaced: new Uint16Array(state.rowPlaced),
        colPlaced: new Uint16Array(state.colPlaced),
        boxPlaced: new Uint16Array(state.boxPlaced),
        remainingEmpty: state.remainingEmpty,
      };

      if (assignCell16(nextState, bestCell, d)) {
        search(nextState);
        if (count >= limit || aborted) return;
      }
    }
  }

  search(root);
  return { count, solution, aborted };
}

/**
 * Runs Naked Singles + Hidden Singles to fixed point on 16x16 clues.
 */
export function solveBasicsOnly16x16(clues) {
  const state = initState16x16(clues);
  if (!state) {
    return { solved: false, filledCount: 0, remainingEmpty: 256 };
  }
  const { filled, contradiction } = runSingles16(state, true);
  return {
    solved: !contradiction && state.remainingEmpty === 0,
    filledCount: filled,
    remainingEmpty: state.remainingEmpty,
  };
}

/**
 * Runs Naked Singles ONLY to fixed point on 16x16 clues.
 */
export function solveNakedSinglesOnly16x16(clues) {
  const state = initState16x16(clues);
  if (!state) {
    return { solved: false, remainingEmpty: 256 };
  }
  const { contradiction } = runSingles16(state, false);
  return {
    solved: !contradiction && state.remainingEmpty === 0,
    remainingEmpty: state.remainingEmpty,
  };
}
