# Mau's Sudoku

A lightweight, ad-free, black-and-white browser-based Sudoku web app built as static web files for direct Git / GitHub Pages hosting.

## Features

- **Single Mode (`9x9` & `16x16`):**
  - Switch between **`9x9`** (Extreme logic) and **`16x16`** (`1–9`, `A–G`) via the header size bubbles.
  - Clicking either `9x9` or `16x16` always asks for confirmation before starting a new puzzle, preserving your current board if canceled.
- **10,000 Unique, Single-Solution Puzzles:**
  - **7,000 `9x9` Extreme puzzles** (proven unsolvable by basic single-candidate or intermediate Tier 1+2 logic alone, each with exactly 1 solution).
  - **3,000 `16x16` puzzles** (proven single-solution across `4x4` boxes using symbols `1–9` and `A–G`).
  - Stored as compact static JSON chunks under `public/data/` so the browser loads only `manifest.json` + one chunk at a time.
- **Focused, Crisp Gameplay:**
  - Light-mode, ad-free, black-and-white grid.
  - Selecting a cell highlights its entire box, row, and column and highlights every matching symbol on the board in `#ffebf3`; use the header `-` / `+` controls to adjust board font size.
  - Exhausted symbols (all 9 or 16 placed) are greyed out and locked from further selection.
  - **No hints, no pencil/notes, no eraser.**
  - Entering a first mistake immediately locks the board and displays **`"Womp Womp !!!"`** followed by a restart-only prompt.
- **Battery-Friendly Static Runtime:**
  - Zero external scripts, fonts, trackers, or runtime dependencies.
  - Zero polling loops, zero `setInterval`, zero `requestAnimationFrame` loops.

## Local Development & Verification

```powershell
# Start local static server on http://localhost:3000
npm start

# Regenerate all 10,000 puzzles
npm run generate

# Verify uniqueness, non-duplication, and 9x9 Extreme / 16x16 difficulty across all 10,000 puzzles
npm run verify:puzzles

# Verify package.json, Git tag, and public/version.js match
npm run sync:version

# Run full automated test suite (puzzles + version sync + headless Edge E2E)
npm test
```

## Versioning & Static Hosting

- Releases are tracked via annotated Git tags (`v1.0.0`) matching `package.json` and `public/version.js`, displayed in the app header.
- All frontend asset and data fetches use relative paths (`./styles.css`, `./version.js`, `./app.js`, `./data/manifest.json`), supporting both root `/` and GitHub Pages subpath hosting (`/<repo>/`) via `.github/workflows/pages.yml`.
