(function () {
  'use strict';

  const RECENT_STORAGE_PREFIX = 'maus_sudoku_recent_v1_';
  const SAVED_STATE_KEY = 'maus_sudoku_saved_state_v1';
  const FONT_SCALE_STORAGE_KEY = 'maus_sudoku_font_scale_v1';
  const FONT_SCALE_DEFAULT = 1;
  const FONT_SCALE_MIN = 0.7;
  const FONT_SCALE_MAX = 1.5;
  const FONT_SCALE_STEP = 0.1;
  const MAX_RECENT_IDS = 500;
  const GAMEOVER_PROMPT_DELAY_MS = 550;

  const FALLBACK_SYMBOLS = {
    9: ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
    16: ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'A', 'B', 'C', 'D', 'E', 'F', 'G'],
  };

  // DOM Elements
  const appVersionEl = document.getElementById('appVersion');
  const timePillEl = document.getElementById('timePill');
  const btnFontDecreaseEl = document.getElementById('btnFontDecrease');
  const btnFontIncreaseEl = document.getElementById('btnFontIncrease');
  const bubble9El = document.getElementById('bubble9');
  const bubble16El = document.getElementById('bubble16');
  const boardStatusEl = document.getElementById('boardStatus');
  const boardEl = document.getElementById('board');
  const numberPadEl = document.getElementById('numberPad');

  const modalConfirmNewEl = document.getElementById('modalConfirmNew');
  const confirmNewMessageEl = document.getElementById('confirmNewMessage');
  const btnConfirmNewEl = document.getElementById('btnConfirmNew');
  const btnCancelNewEl = document.getElementById('btnCancelNew');

  const modalGameOverEl = document.getElementById('modalGameOver');
  const wompMessageEl = document.getElementById('wompMessage');
  const restartPromptWrapEl = document.getElementById('restartPromptWrap');
  const btnGameOverRestartEl = document.getElementById('btnGameOverRestart');

  const modalWinEl = document.getElementById('modalWin');
  const btnWinNewEl = document.getElementById('btnWinNew');

  // State
  let manifestData = null;
  const chunkCache = new Map();
  const memoryRecentBySize = new Map();

  let currentSize = 9;
  let pendingSize = null;
  let currentPuzzle = null; // { id, g, s }
  let board = []; // 2D array of chars ('0' or symbol)
  let givenMask = []; // 2D array of booleans
  let selectedCell = null; // { r, c } | null
  let selectedSymbol = null; // string | null
  let mistakeCell = null; // { r, c, sym } | null
  let isGameOver = false;
  let isCompleted = false;
  let gameOverTimer = null;
  let loadRequestSeq = 0;
  let elapsedSeconds = 0;
  let clockStarted = false;
  let clockTimeout = null;
  let fontScale = FONT_SCALE_DEFAULT;

  // Set visible version from version.js
  if (appVersionEl) {
    appVersionEl.textContent = window.MAUS_SUDOKU_VERSION || 'v1.3.2';
  }

  function normalizeFontScale(rawVal) {
    const num = Number(rawVal);
    if (!Number.isFinite(num)) return FONT_SCALE_DEFAULT;
    const rounded = Math.round(num * 10) / 10;
    return Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, rounded));
  }

  function loadFontScale() {
    try {
      const raw = window.localStorage.getItem(FONT_SCALE_STORAGE_KEY);
      if (raw === null) return FONT_SCALE_DEFAULT;
      return normalizeFontScale(raw);
    } catch (_) {
      return FONT_SCALE_DEFAULT;
    }
  }

  function saveFontScale(scale) {
    try {
      window.localStorage.setItem(FONT_SCALE_STORAGE_KEY, String(scale));
    } catch (_) {
      // Ignore storage quota / private-mode errors
    }
  }

  function applyFontScale(nextScale) {
    fontScale = normalizeFontScale(nextScale);
    if (boardEl) {
      boardEl.style.setProperty('--cell-font-scale', String(fontScale));
    }
    if (btnFontDecreaseEl) {
      const atMin = fontScale <= FONT_SCALE_MIN;
      btnFontDecreaseEl.disabled = atMin;
      btnFontDecreaseEl.setAttribute('aria-disabled', atMin ? 'true' : 'false');
    }
    if (btnFontIncreaseEl) {
      const atMax = fontScale >= FONT_SCALE_MAX;
      btnFontIncreaseEl.disabled = atMax;
      btnFontIncreaseEl.setAttribute('aria-disabled', atMax ? 'true' : 'false');
    }
  }

  function stepFontScale(delta) {
    const next = normalizeFontScale(fontScale + delta);
    if (next === fontScale) return;
    applyFontScale(next);
    saveFontScale(fontScale);
  }

  function formatElapsed(totalSeconds) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function renderClock() {
    if (timePillEl) {
      timePillEl.textContent = formatElapsed(elapsedSeconds);
    }
  }

  function stopClock() {
    if (clockTimeout !== null) {
      clearTimeout(clockTimeout);
      clockTimeout = null;
    }
  }

  function scheduleClockTick() {
    stopClock();
    if (!clockStarted || isGameOver || isCompleted || document.hidden) return;
    clockTimeout = setTimeout(() => {
      clockTimeout = null;
      if (!clockStarted || isGameOver || isCompleted || document.hidden) return;
      elapsedSeconds += 1;
      renderClock();
      scheduleClockTick();
    }, 1000);
  }

  function startClockIfNeeded() {
    if (clockStarted || isGameOver || isCompleted) return;
    clockStarted = true;
    scheduleClockTick();
  }

  function resetClock() {
    stopClock();
    clockStarted = false;
    elapsedSeconds = 0;
    renderClock();
  }

  function getSizeConfig(size) {
    const key = String(size);
    if (manifestData && manifestData.sizes && manifestData.sizes[key]) {
      return manifestData.sizes[key];
    }
    return {
      size,
      boxSize: size === 16 ? 4 : 3,
      symbols: FALLBACK_SYMBOLS[size] || FALLBACK_SYMBOLS[9],
      chunks: [],
    };
  }

  function setStatus(text, isError) {
    if (!boardStatusEl) return;
    boardStatusEl.textContent = text || '';
    boardStatusEl.classList.toggle('is-error', Boolean(isError));
  }

  function clearGameOverTimer() {
    if (gameOverTimer !== null) {
      clearTimeout(gameOverTimer);
      gameOverTimer = null;
    }
  }

  // Safe recent-ID tracking with localStorage + in-memory fallback
  function getRecentIds(size) {
    const memSet = memoryRecentBySize.get(size) || new Set();
    try {
      const raw = window.localStorage.getItem(RECENT_STORAGE_PREFIX + size);
      if (!raw) return Array.from(memSet);
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const merged = new Set(memSet);
        for (const item of parsed) {
          if (typeof item === 'string') merged.add(item);
        }
        return Array.from(merged);
      }
    } catch (_) {
      // Restricted/private storage fallback
    }
    return Array.from(memSet);
  }

  function recordRecentId(size, id) {
    if (!id) return;
    let memList = Array.from(memoryRecentBySize.get(size) || []);
    memList = memList.filter((item) => item !== id);
    memList.push(id);
    if (memList.length > MAX_RECENT_IDS) {
      memList = memList.slice(memList.length - MAX_RECENT_IDS);
    }
    memoryRecentBySize.set(size, new Set(memList));

    try {
      window.localStorage.setItem(RECENT_STORAGE_PREFIX + size, JSON.stringify(memList));
    } catch (_) {
      // Ignore storage quota / security errors
    }
  }

  function clearRecentIds(size) {
    memoryRecentBySize.set(size, new Set());
    try {
      window.localStorage.removeItem(RECENT_STORAGE_PREFIX + size);
    } catch (_) {
      // Ignore
    }
  }

  function serializeBoard() {
    let out = '';
    for (let r = 0; r < currentSize; r++) {
      for (let c = 0; c < currentSize; c++) {
        out += board[r][c] || '0';
      }
    }
    return out;
  }

  function saveGameState() {
    if (!currentPuzzle || isGameOver || isCompleted) return;
    try {
      const payload = {
        size: currentSize,
        puzzle: {
          id: currentPuzzle.id,
          g: currentPuzzle.g,
          s: currentPuzzle.s,
        },
        board: serializeBoard(),
        elapsedSeconds,
      };
      window.localStorage.setItem(SAVED_STATE_KEY, JSON.stringify(payload));
    } catch (_) {
      // Ignore storage quota / private-mode errors
    }
  }

  function clearSavedGameState() {
    try {
      window.localStorage.removeItem(SAVED_STATE_KEY);
    } catch (_) {
      // Ignore
    }
  }

  function loadSavedGameState() {
    try {
      const raw = window.localStorage.getItem(SAVED_STATE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || (parsed.size !== 9 && parsed.size !== 16)) return null;
      const expectedLen = parsed.size * parsed.size;
      if (
        !parsed.puzzle ||
        typeof parsed.puzzle.g !== 'string' ||
        typeof parsed.puzzle.s !== 'string' ||
        parsed.puzzle.g.length !== expectedLen ||
        parsed.puzzle.s.length !== expectedLen ||
        typeof parsed.board !== 'string' ||
        parsed.board.length !== expectedLen
      ) {
        return null;
      }
      const savedElapsed = Number.isFinite(parsed.elapsedSeconds) && parsed.elapsedSeconds >= 0
        ? Math.floor(parsed.elapsedSeconds)
        : 0;
      return {
        size: parsed.size,
        puzzle: parsed.puzzle,
        boardStr: parsed.board,
        elapsedSeconds: savedElapsed,
      };
    } catch (_) {
      return null;
    }
  }

  function toRelativeDataUrl(path) {
    const clean = String(path || '').replace(/^\.?\//, '');
    return './' + clean;
  }

  async function ensureManifest() {
    if (manifestData) return manifestData;
    const res = await fetch('./data/manifest.json');
    if (!res.ok) {
      throw new Error(`Failed to load manifest.json (${res.status})`);
    }
    manifestData = await res.json();
    return manifestData;
  }

  async function fetchChunk(chunkPath) {
    const url = toRelativeDataUrl(chunkPath);
    if (chunkCache.has(url)) {
      return chunkCache.get(url);
    }
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to load ${url} (${res.status})`);
    }
    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error(`Invalid puzzle chunk ${url}`);
    }
    chunkCache.set(url, data);
    return data;
  }

  function pickRandomPuzzleFromChunk(chunk, recentSet, excludeId) {
    const candidates = [];
    for (let i = 0; i < chunk.length; i++) {
      const p = chunk[i];
      if (!recentSet.has(p.id) && p.id !== excludeId) {
        candidates.push(p);
      }
    }
    if (candidates.length > 0) {
      return candidates[Math.floor(Math.random() * candidates.length)];
    }
    const nonSame = excludeId ? chunk.filter((p) => p.id !== excludeId) : chunk;
    const pool = nonSame.length > 0 ? nonSame : chunk;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  async function drawRandomPuzzle(size) {
    const manifest = await ensureManifest();
    const cfg = manifest.sizes && manifest.sizes[String(size)];
    if (!cfg || !Array.isArray(cfg.chunks) || cfg.chunks.length === 0) {
      throw new Error(`No puzzle chunks configured for size ${size}`);
    }

    const recentIds = getRecentIds(size);
    const recentSet = new Set(recentIds);
    const prevId = currentPuzzle ? currentPuzzle.id : null;

    // Randomize both chunk index and puzzle index inside that chunk
    const chunkIndices = cfg.chunks.map((_, idx) => idx);
    for (let i = chunkIndices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = chunkIndices[i];
      chunkIndices[i] = chunkIndices[j];
      chunkIndices[j] = tmp;
    }

    const primaryChunkIdx = chunkIndices[0];
    const primaryChunk = await fetchChunk(cfg.chunks[primaryChunkIdx]);
    let chosen = null;

    // Check if primary chunk has non-recent candidates
    const primaryFresh = primaryChunk.filter((p) => !recentSet.has(p.id) && p.id !== prevId);
    if (primaryFresh.length > 0) {
      chosen = primaryFresh[Math.floor(Math.random() * primaryFresh.length)];
    } else {
      // Try other randomized chunks if primary chunk happens to be exhausted in recent history
      for (let k = 1; k < chunkIndices.length; k++) {
        const chunk = await fetchChunk(cfg.chunks[chunkIndices[k]]);
        const fresh = chunk.filter((p) => !recentSet.has(p.id) && p.id !== prevId);
        if (fresh.length > 0) {
          chosen = fresh[Math.floor(Math.random() * fresh.length)];
          break;
        }
      }
      if (!chosen) {
        clearRecentIds(size);
        chosen = pickRandomPuzzleFromChunk(primaryChunk, new Set(), prevId);
      }
    }

    recordRecentId(size, chosen.id);
    return chosen;
  }

  function updateSizeBubblesUI(activeSize) {
    const isNine = activeSize === 9;
    bubble9El.classList.toggle('active', isNine);
    bubble9El.setAttribute('aria-pressed', isNine ? 'true' : 'false');
    bubble16El.classList.toggle('active', !isNine);
    bubble16El.setAttribute('aria-pressed', !isNine ? 'true' : 'false');
  }

  function initPuzzleState(size, puzzle, restoredBoardStr, restoredElapsed) {
    clearGameOverTimer();
    resetClock();
    closeAllModals();

    currentSize = size;
    currentPuzzle = puzzle;
    selectedCell = null;
    selectedSymbol = null;
    mistakeCell = null;
    isGameOver = false;
    isCompleted = false;

    if (typeof restoredElapsed === 'number' && restoredElapsed > 0) {
      elapsedSeconds = restoredElapsed;
      renderClock();
    }

    board = [];
    givenMask = [];
    for (let r = 0; r < size; r++) {
      const row = [];
      const maskRow = [];
      for (let c = 0; c < size; c++) {
        const idx = r * size + c;
        const givenCh = puzzle.g[idx] || '0';
        const cellCh = restoredBoardStr ? (restoredBoardStr[idx] || givenCh) : givenCh;
        row.push(cellCh);
        maskRow.push(givenCh !== '0');
      }
      board.push(row);
      givenMask.push(maskRow);
    }

    updateSizeBubblesUI(size);
    buildBoardDOM();
    buildNumberPadDOM();
    renderAll();
    setStatus('', false);
    saveGameState();
  }

  async function startNewPuzzle(size) {
    const seq = ++loadRequestSeq;
    setStatus(`Loading ${size}x${size} puzzle...`, false);
    try {
      const puzzle = await drawRandomPuzzle(size);
      if (seq !== loadRequestSeq) return;
      initPuzzleState(size, puzzle);
    } catch (err) {
      if (seq !== loadRequestSeq) return;
      setStatus(`Unable to load ${size}x${size} puzzle. Please try again.`, true);
      if (typeof console !== 'undefined' && console.error) {
        console.error(err);
      }
    }
  }

  function buildBoardDOM() {
    const size = currentSize;
    const boxSize = getSizeConfig(size).boxSize;
    boardEl.dataset.size = String(size);
    boardEl.style.gridTemplateColumns = `repeat(${size}, minmax(0, 1fr))`;
    boardEl.style.gridTemplateRows = `repeat(${size}, minmax(0, 1fr))`;
    boardEl.innerHTML = '';

    const frag = document.createDocumentFragment();
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'cell';
        cell.dataset.r = String(r);
        cell.dataset.c = String(c);
        cell.setAttribute('role', 'gridcell');

        if (c === size - 1) {
          cell.classList.add('last-col');
        } else if ((c + 1) % boxSize === 0) {
          cell.classList.add('box-right');
        }

        if (r === size - 1) {
          cell.classList.add('last-row');
        } else if ((r + 1) % boxSize === 0) {
          cell.classList.add('box-bottom');
        }

        frag.appendChild(cell);
      }
    }
    boardEl.appendChild(frag);
  }

  function createPadButton(sym) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pad-btn';
    btn.dataset.symbol = sym;
    btn.textContent = sym;
    btn.setAttribute('aria-label', `Symbol ${sym}`);
    return btn;
  }

  function buildNumberPadDOM() {
    const cfg = getSizeConfig(currentSize);
    const symbols = cfg.symbols;
    numberPadEl.dataset.size = String(currentSize);
    numberPadEl.innerHTML = '';

    const frag = document.createDocumentFragment();
    if (currentSize === 16) {
      const numbersRow = document.createElement('div');
      numbersRow.className = 'pad-row pad-row-numbers';
      const lettersRow = document.createElement('div');
      lettersRow.className = 'pad-row pad-row-letters';

      for (let i = 0; i < symbols.length; i++) {
        const sym = symbols[i];
        const btn = createPadButton(sym);
        if (/^[0-9]$/.test(sym)) {
          numbersRow.appendChild(btn);
        } else {
          lettersRow.appendChild(btn);
        }
      }
      frag.appendChild(numbersRow);
      frag.appendChild(lettersRow);
    } else {
      for (let i = 0; i < symbols.length; i++) {
        frag.appendChild(createPadButton(symbols[i]));
      }
    }
    numberPadEl.appendChild(frag);
  }

  function computeSymbolCounts() {
    const counts = Object.create(null);
    const symbols = getSizeConfig(currentSize).symbols;
    for (let i = 0; i < symbols.length; i++) {
      counts[symbols[i]] = 0;
    }
    for (let r = 0; r < currentSize; r++) {
      for (let c = 0; c < currentSize; c++) {
        const v = board[r][c];
        if (v !== '0') {
          counts[v] = (counts[v] || 0) + 1;
        }
      }
    }
    return counts;
  }

  function isSymbolExhausted(sym, counts) {
    if (!sym) return false;
    return (counts[sym] || 0) >= currentSize;
  }

  function renderAll() {
    if (!currentPuzzle) return;
    const size = currentSize;
    const boxSize = getSizeConfig(size).boxSize;
    const counts = computeSymbolCounts();

    const selR = selectedCell ? selectedCell.r : -1;
    const selC = selectedCell ? selectedCell.c : -1;
    const selBoxR = selR >= 0 ? Math.floor(selR / boxSize) : -1;
    const selBoxC = selC >= 0 ? Math.floor(selC / boxSize) : -1;

    const cells = boardEl.children;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const r = Number(cell.dataset.r);
      const c = Number(cell.dataset.c);
      const val = board[r][c];
      const isGiven = givenMask[r][c];
      const isMistake = Boolean(mistakeCell && mistakeCell.r === r && mistakeCell.c === c);

      const displayChar = isMistake ? mistakeCell.sym : val === '0' ? '' : val;
      if (cell.textContent !== displayChar) {
        cell.textContent = displayChar;
      }

      const isSelected = selR === r && selC === c;
      const isPeer =
        selR >= 0 &&
        (r === selR ||
          c === selC ||
          (Math.floor(r / boxSize) === selBoxR && Math.floor(c / boxSize) === selBoxC));

      const isMatch = Boolean(selectedSymbol && val !== '0' && val === selectedSymbol);

      cell.classList.toggle('is-given', isGiven);
      cell.classList.toggle('is-user-filled', !isGiven && val !== '0');
      cell.classList.toggle('is-empty', val === '0' && !isMistake);
      cell.classList.toggle('is-selected', isSelected);
      cell.classList.toggle('is-peer-highlighted', isPeer);
      cell.classList.toggle('is-matching-symbol', isMatch);
      cell.classList.toggle('is-mistake', isMistake);

      cell.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      cell.setAttribute(
        'aria-label',
        `Row ${r + 1} Column ${c + 1}${displayChar ? `, ${displayChar}` : ', empty'}`
      );
    }

    const padButtons = numberPadEl.querySelectorAll('.pad-btn');
    for (let i = 0; i < padButtons.length; i++) {
      const btn = padButtons[i];
      const sym = btn.dataset.symbol;
      const exhausted = isSymbolExhausted(sym, counts);
      const active = Boolean(selectedSymbol === sym && !exhausted);

      btn.disabled = exhausted || isGameOver || isCompleted;
      btn.setAttribute('aria-disabled', exhausted ? 'true' : 'false');
      btn.classList.toggle('is-exhausted', exhausted);
      btn.classList.toggle('is-active', active);
    }
  }

  function handleCellSelect(r, c) {
    if (!currentPuzzle || isGameOver || isCompleted) return;
    startClockIfNeeded();
    selectedCell = { r, c };
    const val = board[r][c];
    selectedSymbol = val !== '0' ? val : null;
    renderAll();
  }

  function triggerGameOver(r, c, wrongSym) {
    stopClock();
    isGameOver = true;
    clearSavedGameState();
    mistakeCell = { r, c, sym: wrongSym };
    selectedCell = { r, c };
    selectedSymbol = null;
    renderAll();

    // Step 1 (immediate, 0 ms): show "Womp Womp !!!" with restart prompt hidden
    clearGameOverTimer();
    wompMessageEl.textContent = 'Womp Womp !!!';
    restartPromptWrapEl.classList.add('hidden');
    modalGameOverEl.classList.remove('hidden');

    // Step 2 (single one-shot 550ms setTimeout): reveal restart-only prompt
    gameOverTimer = setTimeout(() => {
      gameOverTimer = null;
      restartPromptWrapEl.classList.remove('hidden');
      btnGameOverRestartEl.focus();
    }, GAMEOVER_PROMPT_DELAY_MS);
  }

  function checkVictory() {
    for (let r = 0; r < currentSize; r++) {
      for (let c = 0; c < currentSize; c++) {
        if (board[r][c] === '0') return false;
      }
    }
    return true;
  }

  function handleSymbolInput(rawSym) {
    if (!currentPuzzle || isGameOver || isCompleted) return;
    const sym = String(rawSym).toUpperCase();
    const validSymbols = getSizeConfig(currentSize).symbols;
    if (!validSymbols.includes(sym)) return;

    const counts = computeSymbolCounts();
    if (isSymbolExhausted(sym, counts)) {
      return;
    }

    if (selectedCell && board[selectedCell.r][selectedCell.c] === '0') {
      const { r, c } = selectedCell;
      const expected = currentPuzzle.s[r * currentSize + c];

      if (sym !== expected) {
        triggerGameOver(r, c, sym);
        return;
      }

      board[r][c] = sym;
      selectedSymbol = sym;
      renderAll();

      if (checkVictory()) {
        stopClock();
        isCompleted = true;
        clearSavedGameState();
        renderAll();
        openModal(modalWinEl);
        btnWinNewEl.focus();
      } else {
        saveGameState();
      }
      return;
    }

    // No cell selected, or selected cell is already filled -> highlight matching symbol
    selectedCell = null;
    selectedSymbol = sym;
    renderAll();
  }

  // Modal helpers
  function isAnyModalOpen() {
    return (
      !modalConfirmNewEl.classList.contains('hidden') ||
      !modalGameOverEl.classList.contains('hidden') ||
      !modalWinEl.classList.contains('hidden')
    );
  }

  function openModal(modalEl) {
    modalEl.classList.remove('hidden');
  }

  function closeModal(modalEl) {
    modalEl.classList.add('hidden');
  }

  function closeAllModals() {
    closeModal(modalConfirmNewEl);
    closeModal(modalGameOverEl);
    closeModal(modalWinEl);
  }

  function requestNewSizeConfirmation(targetSize) {
    pendingSize = targetSize;
    confirmNewMessageEl.textContent = `Are you sure you want to start a new ${targetSize}x${targetSize} doku?`;
    openModal(modalConfirmNewEl);
    btnConfirmNewEl.focus();
  }

  // Event Listeners
  if (btnFontDecreaseEl) {
    btnFontDecreaseEl.addEventListener('click', () => {
      stepFontScale(-FONT_SCALE_STEP);
    });
  }

  if (btnFontIncreaseEl) {
    btnFontIncreaseEl.addEventListener('click', () => {
      stepFontScale(FONT_SCALE_STEP);
    });
  }

  bubble9El.addEventListener('click', () => {
    requestNewSizeConfirmation(9);
  });

  bubble16El.addEventListener('click', () => {
    requestNewSizeConfirmation(16);
  });

  btnConfirmNewEl.addEventListener('click', () => {
    const targetSize = pendingSize || currentSize;
    pendingSize = null;
    closeModal(modalConfirmNewEl);
    updateSizeBubblesUI(targetSize);
    startNewPuzzle(targetSize);
  });

  btnCancelNewEl.addEventListener('click', () => {
    pendingSize = null;
    closeModal(modalConfirmNewEl);
  });

  modalConfirmNewEl.addEventListener('click', (ev) => {
    if (ev.target === modalConfirmNewEl) {
      pendingSize = null;
      closeModal(modalConfirmNewEl);
    }
  });

  btnGameOverRestartEl.addEventListener('click', () => {
    clearGameOverTimer();
    closeModal(modalGameOverEl);
    startNewPuzzle(currentSize);
  });

  btnWinNewEl.addEventListener('click', () => {
    closeModal(modalWinEl);
    startNewPuzzle(currentSize);
  });

  boardEl.addEventListener('click', (ev) => {
    const cell = ev.target.closest('.cell');
    if (!cell || !boardEl.contains(cell)) return;
    const r = Number(cell.dataset.r);
    const c = Number(cell.dataset.c);
    if (Number.isInteger(r) && Number.isInteger(c)) {
      handleCellSelect(r, c);
    }
  });

  numberPadEl.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.pad-btn');
    if (!btn || !numberPadEl.contains(btn) || btn.disabled) return;
    handleSymbolInput(btn.dataset.symbol);
  });

  document.addEventListener('keydown', (ev) => {
    // Confirm modal Escape handling
    if (!modalConfirmNewEl.classList.contains('hidden')) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        pendingSize = null;
        closeModal(modalConfirmNewEl);
      }
      return;
    }

    // Game-over modal intentionally blocks Escape & board input
    if (!modalGameOverEl.classList.contains('hidden')) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
      }
      return;
    }

    if (!modalWinEl.classList.contains('hidden')) {
      return;
    }

    if (isGameOver || isCompleted || isAnyModalOpen()) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

    const key = ev.key;
    // Ignore Backspace / Delete explicitly (no eraser behavior)
    if (key === 'Backspace' || key === 'Delete') {
      return;
    }

    if (/^[1-9]$/.test(key)) {
      ev.preventDefault();
      handleSymbolInput(key);
      return;
    }

    if (/^[a-gA-G]$/.test(key)) {
      if (currentSize === 16) {
        ev.preventDefault();
        handleSymbolInput(key.toUpperCase());
      }
      return;
    }

    // Optional arrow navigation across cells
    if (selectedCell && (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight')) {
      ev.preventDefault();
      let { r, c } = selectedCell;
      if (key === 'ArrowUp') r = (r - 1 + currentSize) % currentSize;
      else if (key === 'ArrowDown') r = (r + 1) % currentSize;
      else if (key === 'ArrowLeft') c = (c - 1 + currentSize) % currentSize;
      else if (key === 'ArrowRight') c = (c + 1) % currentSize;
      handleCellSelect(r, c);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopClock();
      saveGameState();
    } else if (clockStarted && !isGameOver && !isCompleted) {
      scheduleClockTick();
    }
  });

  window.addEventListener('pagehide', () => {
    saveGameState();
  });

  // Boot: apply persisted font scale and restore in-progress puzzle if saved
  applyFontScale(loadFontScale());
  const savedState = loadSavedGameState();
  if (savedState) {
    initPuzzleState(savedState.size, savedState.puzzle, savedState.boardStr, savedState.elapsedSeconds);
  } else {
    startNewPuzzle(9);
  }
})();
