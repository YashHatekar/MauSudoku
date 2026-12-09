import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { solveCount9x9 } from '../scripts/lib/solver9x9.mjs';
import { solveCount16x16 } from '../scripts/lib/solver16x16.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const SYMBOLS_9 = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const SYMBOLS_16 = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'A', 'B', 'C', 'D', 'E', 'F', 'G'];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function toSolString(sol) {
  if (typeof sol === 'string') return sol;
  if (Array.isArray(sol) || ArrayBuffer.isView(sol)) return Array.from(sol).join('');
  return String(sol ?? '');
}

function solveFromClues(clues, size) {
  if (size === 9) {
    const res = solveCount9x9(clues, 2);
    assert.equal(res.count, 1, 'Rendered 9x9 board must have a unique solution');
    return toSolString(res.solution);
  }
  const res = solveCount16x16(clues, 2, Infinity);
  assert.equal(res.aborted, false, '16x16 solve must not abort');
  assert.equal(res.count, 1, 'Rendered 16x16 board must have a unique solution');
  return toSolString(res.solution);
}

function startDualPathStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        res.end('Method Not Allowed');
        return;
      }

      let pathname = '/';
      try {
        pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }

      if (pathname === '/maus-sudoku') {
        res.writeHead(301, { Location: '/maus-sudoku/' });
        res.end();
        return;
      }

      if (pathname.startsWith('/maus-sudoku/')) {
        pathname = pathname.slice('/maus-sudoku'.length);
      }
      if (pathname === '/') pathname = '/index.html';

      const resolved = path.resolve(PUBLIC_DIR, '.' + pathname);
      if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      fs.stat(resolved, (err, stats) => {
        if (err || !stats.isFile()) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(resolved).pipe(res);
      });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function waitForDevToolsPort(userDataDir, timeoutMs = 10000) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const text = await fsp.readFile(portFile, 'utf8');
      const lines = text.trim().split(/\r?\n/);
      const port = Number(lines[0]);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // keep polling until Edge writes DevToolsActivePort
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for Edge DevToolsActivePort');
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.readyPromise = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', (err) => reject(err.error || new Error('CDP WebSocket error')), {
        once: true,
      });
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`${entry.method}: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result || {});
          }
        }
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const fn of handlers) fn(msg.params || {});
        }
      }
    });
  }

  async connect() {
    await this.readyPromise;
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Runtime exception: ${res.exceptionDetails.text || ''} ${
          res.exceptionDetails.exception?.description || ''
        }`
      );
    }
    return res.result ? res.result.value : undefined;
  }

  async clickBox(box, label) {
    assert.ok(box && box.w > 0 && box.h > 0, `Element not visible/clickable: ${label}`);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    });
  }

  async clickSelector(selector) {
    const box = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    await this.clickBox(box, selector);
  }

  async clickCell(idx) {
    const box = await this.evaluate(`(() => {
      const el = document.querySelectorAll('#board .cell')[${idx}];
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    await this.clickBox(box, `#board .cell[${idx}]`);
  }

  async clickPadSymbol(sym) {
    const box = await this.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('#numberPad button'));
      const el = btns.find((b) => (b.dataset.symbol || b.textContent.trim()) === ${JSON.stringify(sym)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    await this.clickBox(box, `#numberPad[${sym}]`);
  }

  async pressKey(key, code = null, keyCode = 0) {
    const isChar = key.length === 1;
    const resolvedCode =
      code ||
      (/^[1-9]$/.test(key)
        ? `Digit${key}`
        : /^[a-zA-Z]$/.test(key)
          ? `Key${key.toUpperCase()}`
          : key);
    const resolvedKeyCode = keyCode || (isChar ? key.toUpperCase().charCodeAt(0) : 0);

    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code: resolvedCode,
      windowsVirtualKeyCode: resolvedKeyCode,
      nativeVirtualKeyCode: resolvedKeyCode,
      text: isChar ? key : undefined,
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code: resolvedCode,
      windowsVirtualKeyCode: resolvedKeyCode,
      nativeVirtualKeyCode: resolvedKeyCode,
    });
  }

  async waitFor(expression, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await this.evaluate(expression);
      if (val) return val;
      await new Promise((r) => setTimeout(r, 35));
    }
    throw new Error(`Timed out waiting for condition: ${expression}`);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function launchEdgePage(initialUrl) {
  assert.equal(fs.existsSync(EDGE_PATH), true, `Microsoft Edge not found at ${EDGE_PATH}`);
  const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'maus-sudoku-edge-'));

  const proc = spawn(
    EDGE_PATH,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1280,800',
      initialUrl,
    ],
    { stdio: 'ignore' }
  );

  const closeAll = async () => {
    try {
      if (!proc.killed) {
        proc.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 300));
        if (!proc.killed) proc.kill('SIGKILL');
      }
    } catch {
      // ignore
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await fsp.rm(userDataDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  };

  try {
    const port = await waitForDevToolsPort(userDataDir);
    let pageTarget = null;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await listRes.json();
      pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (pageTarget) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(pageTarget, 'Failed to find Edge page CDP target');

    const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    return {
      cdp,
      cleanup: async () => {
        cdp.close();
        await closeAll();
      },
    };
  } catch (err) {
    await closeAll();
    throw err;
  }
}

function parseRgb(cssColor) {
  const m = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/i.exec(String(cssColor || ''));
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
}

async function readBoardChars(cdp) {
  return cdp.evaluate(`Array.from(document.querySelectorAll('#board .cell')).map((el) => el.textContent.trim() || '0')`);
}

async function assertResponsiveViewport(cdp, width, height, mobile, expectedSize) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
  });
  await new Promise((r) => setTimeout(r, 60));

  const layout = await cdp.evaluate(`(() => {
    const docEl = document.documentElement;
    const board = document.getElementById('board');
    const pad = document.getElementById('numberPad');
    const ver = document.getElementById('appVersion');
    const b9 = document.getElementById('bubble9');
    const b16 = document.getElementById('bubble16');
    const btnFontDec = document.getElementById('btnFontDecrease');
    const btnFontInc = document.getElementById('btnFontIncrease');
    const padBtns = Array.from(document.querySelectorAll('#numberPad button'));

    const br = board.getBoundingClientRect();
    const pr = pad.getBoundingClientRect();
    const vr = ver.getBoundingClientRect();
    const b9r = b9.getBoundingClientRect();
    const b16r = b16.getBoundingClientRect();
    const fdr = btnFontDec ? btnFontDec.getBoundingClientRect() : null;
    const fir = btnFontInc ? btnFontInc.getBoundingClientRect() : null;
    const fds = btnFontDec ? getComputedStyle(btnFontDec) : null;
    const fis = btnFontInc ? getComputedStyle(btnFontInc) : null;

    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: docEl.scrollWidth,
      cellCount: document.querySelectorAll('#board .cell').length,
      padCount: padBtns.length,
      boardRect: { left: br.left, right: br.right, top: br.top, bottom: br.bottom, w: br.width, h: br.height },
      padRect: { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom, w: pr.width, h: pr.height },
      verRect: { left: vr.left, right: vr.right, w: vr.width, h: vr.height },
      b9Rect: { left: b9r.left, right: b9r.right, w: b9r.width, h: b9r.height },
      b16Rect: { left: b16r.left, right: b16r.right, w: b16r.width, h: b16r.height },
      fontDec: btnFontDec
        ? {
            left: fdr.left,
            right: fdr.right,
            w: fdr.width,
            h: fdr.height,
            visible: fds.display !== 'none' && fds.visibility !== 'hidden',
          }
        : null,
      fontInc: btnFontInc
        ? {
            left: fir.left,
            right: fir.right,
            w: fir.width,
            h: fir.height,
            visible: fis.display !== 'none' && fis.visibility !== 'hidden',
          }
        : null,
      padMinDim: Math.min(...padBtns.map((b) => {
        const r = b.getBoundingClientRect();
        return Math.min(r.width, r.height);
      }))
    };
  })()`);

  assert.equal(layout.cellCount, expectedSize * expectedSize);
  assert.equal(layout.padCount, expectedSize);
  assert.ok(
    layout.scrollWidth <= layout.innerWidth,
    `${expectedSize}x${expectedSize} @ ${width}x${height} horizontal overflow: scrollWidth=${layout.scrollWidth} > innerWidth=${layout.innerWidth}`
  );
  assert.ok(layout.boardRect.left >= -1 && layout.boardRect.right <= layout.innerWidth + 1, 'Board clipped horizontally');
  assert.ok(layout.padRect.left >= -1 && layout.padRect.right <= layout.innerWidth + 1, 'Number pad clipped horizontally');
  assert.ok(layout.boardRect.w > 200 && layout.boardRect.h > 200, 'Board rendered too small');
  assert.ok(layout.padMinDim >= 18, `Number pad buttons too small (${layout.padMinDim}px)`);
  assert.ok(layout.verRect.w > 0 && layout.verRect.h > 0 && layout.verRect.right <= layout.innerWidth + 1);
  assert.ok(layout.b9Rect.w > 0 && layout.b16Rect.w > 0);
  assert.ok(layout.fontDec && layout.fontDec.visible, `#btnFontDecrease must be visible @ ${width}x${height}`);
  assert.ok(layout.fontInc && layout.fontInc.visible, `#btnFontIncrease must be visible @ ${width}x${height}`);
  assert.ok(
    layout.fontDec.w >= 18 &&
      layout.fontDec.h >= 18 &&
      layout.fontDec.left >= -1 &&
      layout.fontDec.right <= layout.innerWidth + 1,
    `#btnFontDecrease clipped or too small @ ${width}x${height}: ${JSON.stringify(layout.fontDec)}`
  );
  assert.ok(
    layout.fontInc.w >= 18 &&
      layout.fontInc.h >= 18 &&
      layout.fontInc.left >= -1 &&
      layout.fontInc.right <= layout.innerWidth + 1,
    `#btnFontIncrease clipped or too small @ ${width}x${height}: ${JSON.stringify(layout.fontInc)}`
  );
}

async function runFullE2ESuiteAtUrl(baseUrl, expectedSubpathPrefix, expectedVersion) {
  const { cdp, cleanup } = await launchEdgePage('about:blank');

  const httpErrors = [];
  const consoleErrors = [];
  const pageErrors = [];
  const externalRequests = [];
  const originPrefix = new URL(baseUrl).origin;

  cdp.on('Network.requestWillBeSent', (params) => {
    const url = params.request?.url || '';
    if (url.startsWith('data:') || url.startsWith('about:') || url.startsWith('blob:')) return;
    if (!url.startsWith(originPrefix)) {
      externalRequests.push(url);
    } else if (expectedSubpathPrefix) {
      const reqPath = new URL(url).pathname;
      if (!reqPath.startsWith(expectedSubpathPrefix) && reqPath !== '/favicon.ico') {
        httpErrors.push(`Subpath escape request: ${reqPath} (expected prefix ${expectedSubpathPrefix})`);
      }
    }
  });
  cdp.on('Network.responseReceived', (params) => {
    const status = params.response?.status;
    const url = params.response?.url || '';
    if (status >= 400 && !url.endsWith('/favicon.ico')) {
      httpErrors.push(`${status} ${url}`);
    }
  });
  cdp.on('Network.loadingFailed', (params) => {
    if (!params.canceled) {
      httpErrors.push(`FAILED ${params.type}: ${params.errorText}`);
    }
  });
  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      consoleErrors.push(text);
    }
  });
  cdp.on('Runtime.exceptionThrown', (params) => {
    const desc = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Uncaught error';
    pageErrors.push(desc);
  });

  try {
    // Instrument setInterval & requestAnimationFrame before navigation to verify battery-friendly idle behavior
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__idleAudit = { setIntervalCalls: 0, rafCalls: 0, mutations: 0 };
        const origSetInterval = window.setInterval.bind(window);
        const origRaf = window.requestAnimationFrame.bind(window);
        window.setInterval = function (...args) {
          window.__idleAudit.setIntervalCalls++;
          return origSetInterval(...args);
        };
        window.requestAnimationFrame = function (...args) {
          window.__idleAudit.rafCalls++;
          return origRaf(...args);
        };
      })();`,
    });

    await cdp.send('Page.navigate', { url: baseUrl });
    await cdp.waitFor('document.readyState === "complete" && document.querySelectorAll("#board .cell").length === 81');

    // Clear storage and reload to verify clean fresh-session boot
    await cdp.evaluate('localStorage.clear()');
    await cdp.send('Page.reload', { ignoreCache: true });
    await cdp.waitFor('document.readyState === "complete" && document.querySelectorAll("#board .cell").length === 81');

    // 1. Title, Version badge, Single-mode bubbles, Light-mode B&W styling, Ad-free & Disallowed Controls
    const uiInfo = await cdp.evaluate(`(() => {
      const title = document.title;
      const h1 = document.querySelector('h1')?.textContent?.trim() || '';
      const verEl = document.getElementById('appVersion');
      const verRect = verEl ? verEl.getBoundingClientRect() : null;
      const verStyle = verEl ? getComputedStyle(verEl) : null;
      const b9 = document.getElementById('bubble9');
      const b16 = document.getElementById('bubble16');
      const btnFontDec = document.getElementById('btnFontDecrease');
      const btnFontInc = document.getElementById('btnFontIncrease');
      const btnFontDecRect = btnFontDec ? btnFontDec.getBoundingClientRect() : null;
      const btnFontIncRect = btnFontInc ? btnFontInc.getBoundingClientRect() : null;
      const btnFontDecStyle = btnFontDec ? getComputedStyle(btnFontDec) : null;
      const btnFontIncStyle = btnFontInc ? getComputedStyle(btnFontInc) : null;
      const board = document.getElementById('board');
      const bodyStyle = getComputedStyle(document.body);
      const htmlStyle = getComputedStyle(document.documentElement);
      const boardStyle = getComputedStyle(board);
      const firstEmptyCell = Array.from(document.querySelectorAll('#board .cell')).find((c) => !c.textContent.trim());
      const firstGivenCell = Array.from(document.querySelectorAll('#board .cell')).find((c) => c.textContent.trim());

      const controls = Array.from(document.querySelectorAll('button, [role="button"], input, select, textarea, a'));
      const disallowedMatches = [];
      for (const el of controls) {
        const meta = [
          el.id || '',
          el.textContent || '',
          el.getAttribute('aria-label') || '',
          el.getAttribute('title') || '',
        ].join(' ');
        if (/\\b(hint|hints|pencil|notes?|memo|eras(e|er)|clear)\\b/i.test(meta)) {
          disallowedMatches.push(meta.trim());
        }
      }

      const adElements = document.querySelectorAll('iframe, ins.adsbygoogle, [id*="ad-"], [class*="ad-banner"]').length;

      return {
        title,
        h1,
        verText: verEl?.textContent?.trim() || '',
        verVisible: Boolean(verEl && verRect.width > 0 && verRect.height > 0 && verStyle.display !== 'none' && verStyle.visibility !== 'hidden'),
        b9Pressed: b9?.getAttribute('aria-pressed'),
        b16Pressed: b16?.getAttribute('aria-pressed'),
        b9Active: b9?.classList.contains('active'),
        b16Active: b16?.classList.contains('active'),
        fontDecLabel: btnFontDec?.textContent?.trim() || '',
        fontIncLabel: btnFontInc?.textContent?.trim() || '',
        fontDecVisible: Boolean(
          btnFontDec &&
            btnFontDecRect.width > 0 &&
            btnFontDecRect.height > 0 &&
            btnFontDecStyle.display !== 'none' &&
            btnFontDecStyle.visibility !== 'hidden'
        ),
        fontIncVisible: Boolean(
          btnFontInc &&
            btnFontIncRect.width > 0 &&
            btnFontIncRect.height > 0 &&
            btnFontIncStyle.display !== 'none' &&
            btnFontIncStyle.visibility !== 'hidden'
        ),
        fontDecDisabled: Boolean(btnFontDec?.disabled),
        fontIncDisabled: Boolean(btnFontInc?.disabled),
        padCount: document.querySelectorAll('#numberPad button').length,
        colorScheme: htmlStyle.colorScheme,
        bodyBg: bodyStyle.backgroundColor,
        bodyColor: bodyStyle.color,
        boardOverflow: boardStyle.overflow,
        emptyCellBg: firstEmptyCell ? getComputedStyle(firstEmptyCell).backgroundColor : null,
        givenColor: firstGivenCell ? getComputedStyle(firstGivenCell).color : null,
        givenFontWeight: firstGivenCell ? Number(getComputedStyle(firstGivenCell).fontWeight) : 0,
        pillBg: b9 ? getComputedStyle(b9).backgroundColor : null,
        timePillBg: document.getElementById('timePill') ? getComputedStyle(document.getElementById('timePill')).backgroundColor : null,
        disallowedMatches,
        adElements,
        difficultySelects: document.querySelectorAll('select, .diff-tab, [data-difficulty]').length,
      };
    })()`);

    assert.equal(uiInfo.title, "Mau's Sudoku");
    assert.match(uiInfo.h1, /Mau's Sudoku/);
    assert.equal(uiInfo.verVisible, true, '#appVersion must be visibly displayed');
    assert.equal(uiInfo.verText, expectedVersion, `#appVersion must match Git version ${expectedVersion}`);
    assert.equal(uiInfo.b9Pressed, 'true');
    assert.equal(uiInfo.b9Active, true);
    assert.equal(uiInfo.b16Pressed, 'false');
    assert.equal(uiInfo.b16Active, false);
    assert.equal(uiInfo.fontDecVisible, true, '#btnFontDecrease must be visibly rendered');
    assert.equal(uiInfo.fontIncVisible, true, '#btnFontIncrease must be visibly rendered');
    assert.equal(uiInfo.fontDecLabel, '-', '#btnFontDecrease must display "-"');
    assert.equal(uiInfo.fontIncLabel, '+', '#btnFontIncrease must display "+"');
    assert.equal(uiInfo.fontDecDisabled, false, '#btnFontDecrease must be enabled at default scale');
    assert.equal(uiInfo.fontIncDisabled, false, '#btnFontIncrease must be enabled at default scale');
    assert.equal(uiInfo.padCount, 9);
    assert.equal(uiInfo.difficultySelects, 0, 'Must be single mode with no difficulty selectors');
    assert.equal(uiInfo.adElements, 0, 'Must have zero ad elements');
    assert.deepEqual(uiInfo.disallowedMatches, [], `Disallowed hint/notes/eraser controls found: ${uiInfo.disallowedMatches.join(', ')}`);
    assert.notEqual(uiInfo.boardOverflow, 'hidden', '.board overflow must not clip floating cells');

    // Light-mode Canva pastel pink / berry / lime color check
    assert.match(uiInfo.colorScheme, /light/);
    const bodyBg = parseRgb(uiInfo.bodyBg);
    const bodyColor = parseRgb(uiInfo.bodyColor);
    const cellBg = parseRgb(uiInfo.emptyCellBg);
    const givenColor = parseRgb(uiInfo.givenColor);
    const pillBg = parseRgb(uiInfo.pillBg);
    const timePillBg = parseRgb(uiInfo.timePillBg);
    assert.deepEqual(bodyBg, { r: 255, g: 235, b: 243, a: 1 }, `Expected Canva #ffebf3 background, got ${uiInfo.bodyBg}`);
    assert.deepEqual(bodyColor, { r: 178, g: 88, b: 124, a: 1 }, `Expected Canva #b2587c ink, got ${uiInfo.bodyColor}`);
    assert.deepEqual(cellBg, { r: 255, g: 247, b: 251, a: 1 }, `Expected Canva #fff7fb cell surface, got ${uiInfo.emptyCellBg}`);
    assert.deepEqual(givenColor, { r: 178, g: 88, b: 124, a: 1 }, `Expected Canva #b2587c given ink, got ${uiInfo.givenColor}`);
    assert.deepEqual(pillBg, { r: 220, g: 255, b: 170, a: 1 }, `Expected Canva #dcffaa pill fill, got ${uiInfo.pillBg}`);
    assert.deepEqual(timePillBg, { r: 220, g: 255, b: 170, a: 1 }, `Expected Canva #dcffaa time pill fill, got ${uiInfo.timePillBg}`);

    // 2. Idle check: verify zero setInterval, zero rAF loops, zero DOM mutations while idle
    await cdp.evaluate(`(() => {
      window.__idleObserver = new MutationObserver((records) => {
        window.__idleAudit.mutations += records.length;
      });
      window.__idleObserver.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    })()`);
    await new Promise((r) => setTimeout(r, 1200));
    const idleAudit = await cdp.evaluate(`(() => {
      window.__idleObserver.disconnect();
      return window.__idleAudit;
    })()`);
    assert.equal(idleAudit.setIntervalCalls, 0, 'Zero setInterval polling allowed');
    assert.equal(idleAudit.rafCalls, 0, 'Zero continuous requestAnimationFrame loops allowed');
    assert.equal(idleAudit.mutations, 0, 'DOM must stay completely idle while waiting for user input');

    // 2b. R1 Font Controls (9x9): increase/decrease computed cell font size, min/max bounds, and localStorage persistence
    const getBoardNumberFontSize = async () =>
      cdp.evaluate(`(() => {
        const cell = Array.from(document.querySelectorAll('#board .cell')).find((c) => c.textContent.trim());
        return cell ? parseFloat(getComputedStyle(cell).fontSize) : 0;
      })()`);
    const getFontBtnState = async () =>
      cdp.evaluate(`(() => {
        const dec = document.getElementById('btnFontDecrease');
        const inc = document.getElementById('btnFontIncrease');
        return {
          decDisabled: Boolean(dec?.disabled),
          decAriaDisabled: dec?.getAttribute('aria-disabled'),
          incDisabled: Boolean(inc?.disabled),
          incAriaDisabled: inc?.getAttribute('aria-disabled'),
        };
      })()`);

    const baseFontSize9 = await getBoardNumberFontSize();
    assert.ok(baseFontSize9 > 0, 'Base 9x9 board number fontSize must be > 0');

    // Select a cell and ensure clicking + / - scales font size without clearing selection or starting clock
    await cdp.clickCell(0);
    await cdp.waitFor('document.querySelectorAll("#board .cell")[0].classList.contains("is-selected")');

    await cdp.clickSelector('#btnFontIncrease');
    const inc1FontSize9 = await getBoardNumberFontSize();
    assert.ok(inc1FontSize9 > baseFontSize9, `Clicking + must increase 9x9 fontSize (${inc1FontSize9} > ${baseFontSize9})`);

    const afterFontClickMeta = await cdp.evaluate(`({
      stillSelected: document.querySelectorAll('#board .cell')[0].classList.contains('is-selected'),
      timeText: document.getElementById('timePill')?.textContent?.trim() || '',
    })`);
    assert.equal(afterFontClickMeta.stillSelected, true, 'Font buttons must not clear selected cell');
    assert.equal(afterFontClickMeta.timeText, '00:00', 'Font buttons must not start the clock');

    await cdp.clickSelector('#btnFontDecrease');
    const dec1FontSize9 = await getBoardNumberFontSize();
    assert.ok(dec1FontSize9 < inc1FontSize9, `Clicking - must decrease 9x9 fontSize (${dec1FontSize9} < ${inc1FontSize9})`);
    assert.ok(
      Math.abs(dec1FontSize9 - baseFontSize9) < 0.1,
      `Clicking + then - must return 9x9 fontSize to default (${dec1FontSize9} vs ${baseFontSize9})`
    );

    // Min bound check
    let minState9 = await getFontBtnState();
    for (let i = 0; i < 20 && !minState9.decDisabled; i++) {
      await cdp.clickSelector('#btnFontDecrease');
      minState9 = await getFontBtnState();
    }
    assert.equal(minState9.decDisabled, true, '#btnFontDecrease must disable at min font scale');
    assert.equal(minState9.decAriaDisabled, 'true', '#btnFontDecrease must set aria-disabled="true" at min scale');
    assert.equal(minState9.incDisabled, false, '#btnFontIncrease must stay enabled at min font scale');
    const minFontSize9 = await getBoardNumberFontSize();
    assert.ok(minFontSize9 < baseFontSize9, `Min 9x9 fontSize (${minFontSize9}) must be smaller than default (${baseFontSize9})`);

    // Max bound check
    let maxState9 = await getFontBtnState();
    for (let i = 0; i < 25 && !maxState9.incDisabled; i++) {
      await cdp.clickSelector('#btnFontIncrease');
      maxState9 = await getFontBtnState();
    }
    assert.equal(maxState9.incDisabled, true, '#btnFontIncrease must disable at max font scale');
    assert.equal(maxState9.incAriaDisabled, 'true', '#btnFontIncrease must set aria-disabled="true" at max scale');
    assert.equal(maxState9.decDisabled, false, '#btnFontDecrease must stay enabled at max font scale');
    const maxFontSize9 = await getBoardNumberFontSize();
    assert.ok(maxFontSize9 > baseFontSize9, `Max 9x9 fontSize (${maxFontSize9}) must be larger than default (${baseFontSize9})`);

    // Step down twice from max so scale is non-default and both buttons enabled, then verify persistence across reload
    await cdp.clickSelector('#btnFontDecrease');
    await cdp.clickSelector('#btnFontDecrease');
    const persistedFontSize9 = await getBoardNumberFontSize();
    const persistedBtnState9 = await getFontBtnState();
    assert.equal(persistedBtnState9.decDisabled, false);
    assert.equal(persistedBtnState9.incDisabled, false);
    assert.ok(persistedFontSize9 > baseFontSize9 && persistedFontSize9 < maxFontSize9);

    await cdp.send('Page.reload', { ignoreCache: true });
    await cdp.waitFor('document.readyState === "complete" && document.querySelectorAll("#board .cell").length === 81');
    const reloadedFontSize9 = await getBoardNumberFontSize();
    assert.ok(
      Math.abs(reloadedFontSize9 - persistedFontSize9) < 0.1,
      `Chosen font size must persist across reload (${reloadedFontSize9} vs ${persistedFontSize9})`
    );

    // Clear storage and reload to verify clean default resets font scale
    await cdp.evaluate('localStorage.clear()');
    await cdp.send('Page.reload', { ignoreCache: true });
    await cdp.waitFor('document.readyState === "complete" && document.querySelectorAll("#board .cell").length === 81');
    const resetFontSize9 = await getBoardNumberFontSize();
    const resetBtnState9 = await getFontBtnState();
    assert.ok(
      Math.abs(resetFontSize9 - baseFontSize9) < 0.1,
      `localStorage.clear() must reset 9x9 fontSize to default (${resetFontSize9} vs ${baseFontSize9})`
    );
    assert.equal(resetBtnState9.decDisabled, false);
    assert.equal(resetBtnState9.incDisabled, false);

    // 3. Solve initial 9x9 puzzle via independent solver, place 1 valid digit, test Backspace/Delete cannot erase
    const initialChars9 = await readBoardChars(cdp);
    const initialClues9 = initialChars9.join('');
    const sol9 = solveFromClues(initialClues9, 9);
    const firstEmptyIdx = initialChars9.findIndex((ch) => ch === '0');
    assert.ok(firstEmptyIdx >= 0);
    const firstEmptySym = sol9[firstEmptyIdx];

    await cdp.clickCell(firstEmptyIdx);
    await cdp.pressKey(firstEmptySym);
    await cdp.waitFor(`document.querySelectorAll('#board .cell')[${firstEmptyIdx}].textContent.trim() === ${JSON.stringify(firstEmptySym)}`);

    // Progress persistence: reloading the page must restore the exact board & placed digit
    const boardBeforeReload = await readBoardChars(cdp);
    await cdp.send('Page.reload', { ignoreCache: true });
    await cdp.waitFor('document.readyState === "complete" && document.querySelectorAll("#board .cell").length === 81');
    const boardAfterReload = await readBoardChars(cdp);
    assert.deepEqual(boardAfterReload, boardBeforeReload, 'Reloading page must restore in-progress puzzle and placed digits');
    await cdp.clickCell(firstEmptyIdx);

    // Backspace & Delete must NOT erase the placed symbol (no eraser feature)
    await cdp.pressKey('Backspace', 'Backspace', 8);
    await cdp.pressKey('Delete', 'Delete', 46);
    await new Promise((r) => setTimeout(r, 50));
    const afterDeleteText = await cdp.evaluate(`document.querySelectorAll('#board .cell')[${firstEmptyIdx}].textContent.trim()`);
    assert.equal(afterDeleteText, firstEmptySym, 'Backspace/Delete must NOT erase cells');

    // 9x9 mode must ignore 'a'/'A' keys
    const secondEmptyIdx = initialChars9.findIndex((ch, idx) => ch === '0' && idx !== firstEmptyIdx);
    await cdp.clickCell(secondEmptyIdx);
    await cdp.pressKey('a');
    await cdp.pressKey('A');
    const afterAlpha9 = await cdp.evaluate(`document.querySelectorAll('#board .cell')[${secondEmptyIdx}].textContent.trim()`);
    assert.equal(afterAlpha9, '', '9x9 mode must ignore letters A-G');

    // 4. Selection Highlighting (box/row/col peers + #ffebf3 non-bold matching numbers) on 9x9
    const givenIdx9 = initialChars9.findIndex((ch) => ch !== '0');
    const givenSym9 = initialChars9[givenIdx9];
    await cdp.clickCell(givenIdx9);
    await cdp.waitFor(`document.querySelectorAll('#board .cell')[${givenIdx9}].classList.contains('is-selected')`);

    const selCheck9 = await cdp.evaluate(`(() => {
      const size = 9, boxSize = 3;
      const selIdx = ${givenIdx9};
      const sr = Math.floor(selIdx / size);
      const sc = selIdx % size;
      const sbr = Math.floor(sr / boxSize);
      const sbc = Math.floor(sc / boxSize);
      const targetSym = ${JSON.stringify(givenSym9)};
      const cells = Array.from(document.querySelectorAll('#board .cell'));

      let peerCount = 0;
      let matchingCount = 0;
      let nonMatchingFilledCount = 0;
      const wrongPeers = [];
      const missingPeers = [];
      const badPeerStyle = [];
      const badMatching = [];
      const wrongMatchingClass = [];
      const badNonMatchingColor = [];

      cells.forEach((el, idx) => {
        const r = Math.floor(idx / size);
        const c = idx % size;
        const isPeer = r === sr || c === sc || (Math.floor(r / boxSize) === sbr && Math.floor(c / boxSize) === sbc);
        const hasPeerClass = el.classList.contains('is-peer-highlighted') || el.classList.contains('is-selected');
        const st = getComputedStyle(el);

        const txt = el.textContent.trim();
        const fw = Number(st.fontWeight);
        const isMatch = txt === targetSym;

        if (isPeer && !hasPeerClass) missingPeers.push(idx);
        if (!isPeer && hasPeerClass) wrongPeers.push(idx);
        if (isPeer) {
          peerCount++;
          if (st.animationName !== 'none' || st.transform !== 'none' || st.backgroundColor !== 'rgb(255, 218, 233)') {
            badPeerStyle.push({
              idx,
              bg: st.backgroundColor,
              expectedBg: 'rgb(255, 218, 233)',
              transform: st.transform,
              animName: st.animationName,
            });
          }
        }

        if (isMatch) {
          matchingCount++;
          const expectedMatchBg = idx === selIdx ? 'rgb(255, 218, 233)' : 'rgb(255, 231, 241)';
          if (
            !el.classList.contains('is-matching-symbol') ||
            st.backgroundColor !== expectedMatchBg ||
            st.color !== 'rgb(178, 88, 124)' ||
            !(fw > 0 && fw < 700) ||
            st.webkitTextStrokeWidth !== '0px'
          ) {
            badMatching.push({
              idx,
              hasClass: el.classList.contains('is-matching-symbol'),
              bg: st.backgroundColor,
              expectedMatchBg,
              color: st.color,
              fw,
              strokeWidth: st.webkitTextStrokeWidth,
            });
          }
        } else {
          if (el.classList.contains('is-matching-symbol')) wrongMatchingClass.push(idx);
          if (txt) {
            nonMatchingFilledCount++;
            if (st.color !== 'rgb(178, 88, 124)') {
              badNonMatchingColor.push({ idx, color: st.color });
            }
          }
        }
      });

      return {
        peerCount,
        matchingCount,
        nonMatchingFilledCount,
        wrongPeers,
        missingPeers,
        badPeerStyle,
        badMatching,
        wrongMatchingClass,
        badNonMatchingColor,
      };
    })()`);

    assert.equal(selCheck9.peerCount, 21, '9x9 selection must highlight 21 cells (row+col+box)');
    assert.deepEqual(selCheck9.missingPeers, [], 'All cells in box, row, and col must be highlighted');
    assert.deepEqual(selCheck9.wrongPeers, [], 'Cells outside box, row, and col must NOT be highlighted');
    assert.deepEqual(selCheck9.badPeerStyle, [], 'Highlighted cells must use flat Canva #ffdae9 highlight with no floating animation');
    assert.ok(selCheck9.matchingCount >= 1);
    assert.ok(selCheck9.nonMatchingFilledCount >= 1);
    assert.deepEqual(
      selCheck9.badMatching,
      [],
      'Every other occurrence of selected number must have cell background rgb(255, 231, 241) (#ffe7f1), selected cell stays rgb(255, 218, 233) (#ffdae9), digit color unchanged rgb(178, 88, 124), non-bold weight (< 700), and 0px text-stroke'
    );
    assert.deepEqual(selCheck9.wrongMatchingClass, [], 'Non-matching cells must not be marked .is-matching-symbol');
    assert.deepEqual(selCheck9.badNonMatchingColor, [], 'Non-matching filled cells must retain rgb(178, 88, 124) digit color');

    // Empty cell selection on 9x9: box/row/col highlighted, NO .is-matching-symbol, NO rgb(255, 235, 243)
    const emptyIdxForHighlight9 = (await readBoardChars(cdp)).findIndex((ch) => ch === '0');
    assert.ok(emptyIdxForHighlight9 >= 0);
    await cdp.clickCell(emptyIdxForHighlight9);
    await cdp.waitFor(`document.querySelectorAll('#board .cell')[${emptyIdxForHighlight9}].classList.contains('is-selected')`);

    const emptySelCheck9 = await cdp.evaluate(`(() => {
      const size = 9, boxSize = 3;
      const selIdx = ${emptyIdxForHighlight9};
      const sr = Math.floor(selIdx / size);
      const sc = selIdx % size;
      const sbr = Math.floor(sr / boxSize);
      const sbc = Math.floor(sc / boxSize);
      const cells = Array.from(document.querySelectorAll('#board .cell'));

      let peerCount = 0;
      const wrongPeers = [];
      const missingPeers = [];
      const badPeerStyle = [];
      const unexpectedMatching = [];
      const unexpectedBgColorDigits = [];

      cells.forEach((el, idx) => {
        const r = Math.floor(idx / size);
        const c = idx % size;
        const isPeer = r === sr || c === sc || (Math.floor(r / boxSize) === sbr && Math.floor(c / boxSize) === sbc);
        const hasPeerClass = el.classList.contains('is-peer-highlighted') || el.classList.contains('is-selected');
        const st = getComputedStyle(el);

        if (isPeer && !hasPeerClass) missingPeers.push(idx);
        if (!isPeer && hasPeerClass) wrongPeers.push(idx);
        if (isPeer) {
          peerCount++;
          if (st.animationName !== 'none' || st.transform !== 'none' || st.backgroundColor !== 'rgb(255, 218, 233)') {
            badPeerStyle.push({ idx, bg: st.backgroundColor, transform: st.transform, animName: st.animationName });
          }
        }
        if (el.classList.contains('is-matching-symbol')) unexpectedMatching.push(idx);
        if (st.backgroundColor === 'rgb(255, 231, 241)') unexpectedBgColorDigits.push(idx);
      });

      return { peerCount, wrongPeers, missingPeers, badPeerStyle, unexpectedMatching, unexpectedBgColorDigits };
    })()`);

    assert.equal(emptySelCheck9.peerCount, 21, '9x9 empty cell selection must highlight 21 cells (row+col+box)');
    assert.deepEqual(emptySelCheck9.missingPeers, [], 'All box/row/col peers must be highlighted when empty cell selected');
    assert.deepEqual(emptySelCheck9.wrongPeers, [], 'Cells outside box/row/col must NOT be highlighted when empty cell selected');
    assert.deepEqual(emptySelCheck9.badPeerStyle, [], 'Empty cell selection peers must use flat rgb(255, 218, 233)');
    assert.deepEqual(emptySelCheck9.unexpectedMatching, [], 'Selecting empty cell must apply NO .is-matching-symbol');
    assert.deepEqual(emptySelCheck9.unexpectedBgColorDigits, [], 'Selecting empty cell must apply NO rgb(255, 235, 243) digit color');

    // 5. Exhaustion of a symbol in 9x9 #numberPad
    // Pick the symbol that currently has the fewest remaining empty cells on the board
    const currentChars9 = await readBoardChars(cdp);
    const remainingBySym = new Map();
    for (const sym of SYMBOLS_9) remainingBySym.set(sym, []);
    for (let i = 0; i < 81; i++) {
      if (currentChars9[i] === '0') {
        remainingBySym.get(sol9[i]).push(i);
      }
    }
    let exhaustSym9 = null;
    let exhaustIndices9 = null;
    for (const [sym, indices] of remainingBySym.entries()) {
      if (indices.length > 0 && (!exhaustIndices9 || indices.length < exhaustIndices9.length)) {
        exhaustSym9 = sym;
        exhaustIndices9 = indices;
      }
    }
    assert.ok(exhaustSym9 && exhaustIndices9.length > 0);

    for (const idx of exhaustIndices9) {
      await cdp.clickCell(idx);
      await cdp.clickPadSymbol(exhaustSym9);
      await cdp.waitFor(`document.querySelectorAll('#board .cell')[${idx}].textContent.trim() === ${JSON.stringify(exhaustSym9)}`);
    }

    await cdp.waitFor(`(() => {
      const sym = ${JSON.stringify(exhaustSym9)};
      const btn = Array.from(document.querySelectorAll('#numberPad button')).find((b) => (b.dataset.symbol || b.textContent.trim()) === sym);
      return Boolean(btn && btn.classList.contains('is-exhausted') && Number(getComputedStyle(btn).opacity) <= 0.5);
    })()`);

    const exhaustCheck9 = await cdp.evaluate(`(() => {
      const sym = ${JSON.stringify(exhaustSym9)};
      const btn = Array.from(document.querySelectorAll('#numberPad button')).find((b) => (b.dataset.symbol || b.textContent.trim()) === sym);
      const boardCount = Array.from(document.querySelectorAll('#board .cell')).filter((c) => c.textContent.trim() === sym).length;
      const st = getComputedStyle(btn);
      return {
        boardCount,
        hasExhaustedClass: btn.classList.contains('is-exhausted'),
        disabled: btn.disabled,
        ariaDisabled: btn.getAttribute('aria-disabled'),
        opacity: Number(st.opacity),
        cursor: st.cursor,
      };
    })()`);
    assert.equal(exhaustCheck9.boardCount, 9);
    assert.equal(exhaustCheck9.hasExhaustedClass, true);
    assert.equal(exhaustCheck9.disabled, true);
    assert.equal(exhaustCheck9.ariaDisabled, 'true');
    assert.ok(exhaustCheck9.opacity <= 0.5, `Exhausted pad button must be visually greyed out (opacity=${exhaustCheck9.opacity})`);
    assert.equal(exhaustCheck9.cursor, 'not-allowed');

    // Verify clicking or pressing exhausted symbol is blocked on another empty cell
    const afterExhaustChars = await readBoardChars(cdp);
    const openIdxForBlockTest = afterExhaustChars.findIndex((ch) => ch === '0');
    assert.ok(openIdxForBlockTest >= 0);
    await cdp.clickCell(openIdxForBlockTest);
    await cdp.evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll('#numberPad button')).find((b) => (b.dataset.symbol || b.textContent.trim()) === ${JSON.stringify(exhaustSym9)});
      btn.click();
    })()`);
    await cdp.pressKey(exhaustSym9);
    await new Promise((r) => setTimeout(r, 50));
    const blockedResult = await cdp.evaluate(`({
      cellText: document.querySelectorAll('#board .cell')[${openIdxForBlockTest}].textContent.trim(),
      gameOverHidden: document.getElementById('modalGameOver').classList.contains('hidden')
    })`);
    assert.equal(blockedResult.cellText, '', 'Exhausted symbol must not be placeable');
    assert.equal(blockedResult.gameOverHidden, true, 'Clicking exhausted symbol must be ignored, not trigger mistake');

    // 6. Bubble confirmation dialog: cancel preserves exact board state; confirm switches size
    await cdp.clickSelector('#bubble16');
    await cdp.waitFor('!document.getElementById("modalConfirmNew").classList.contains("hidden")');

    const modalConfirmText = await cdp.evaluate(`({
      msg: document.getElementById('modalConfirmNew').textContent,
      b9Active: document.getElementById('bubble9').classList.contains('active'),
      b16Active: document.getElementById('bubble16').classList.contains('active'),
    })`);
    assert.match(modalConfirmText.msg, /16x16/);
    assert.equal(modalConfirmText.b9Active, true, 'Bubble state must not change before confirming');
    assert.equal(modalConfirmText.b16Active, false);

    await cdp.clickSelector('#btnCancelNew');
    await cdp.waitFor('document.getElementById("modalConfirmNew").classList.contains("hidden")');

    const charsAfterCancel = await readBoardChars(cdp);
    assert.deepEqual(charsAfterCancel, afterExhaustChars, 'Canceling confirmation must preserve current board state');

    // Clicking same-size bubble (#bubble9) must ALSO ask for confirmation
    await cdp.clickSelector('#bubble9');
    await cdp.waitFor('!document.getElementById("modalConfirmNew").classList.contains("hidden")');
    await cdp.clickSelector('#btnCancelNew');
    await cdp.waitFor('document.getElementById("modalConfirmNew").classList.contains("hidden")');

    // Confirm switching to 16x16
    await cdp.clickSelector('#bubble16');
    await cdp.waitFor('!document.getElementById("modalConfirmNew").classList.contains("hidden")');
    await cdp.clickSelector('#btnConfirmNew');
    await cdp.waitFor('document.getElementById("modalConfirmNew").classList.contains("hidden") && document.querySelectorAll("#board .cell").length === 256');

    const state16 = await cdp.evaluate(`({
      b9Pressed: document.getElementById('bubble9').getAttribute('aria-pressed'),
      b16Pressed: document.getElementById('bubble16').getAttribute('aria-pressed'),
      padSymbols: Array.from(document.querySelectorAll('#numberPad button')).map((b) => b.dataset.symbol || b.textContent.trim()),
      topRowSymbols: Array.from(document.querySelectorAll('#numberPad .pad-row-numbers button')).map((b) => b.dataset.symbol),
      bottomRowSymbols: Array.from(document.querySelectorAll('#numberPad .pad-row-letters button')).map((b) => b.dataset.symbol),
    })`);
    assert.equal(state16.b9Pressed, 'false');
    assert.equal(state16.b16Pressed, 'true');
    assert.deepEqual(state16.padSymbols, SYMBOLS_16);
    assert.deepEqual(state16.topRowSymbols, ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    assert.deepEqual(state16.bottomRowSymbols, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);

    // 7. 16x16 Font Controls, Selection Highlighting (#ffebf3 non-bold matching symbols & empty cell), and Keyboard 'A'-'G' Entry
    const baseFontSize16 = await getBoardNumberFontSize();
    assert.ok(baseFontSize16 > 0, 'Base 16x16 board number fontSize must be > 0');
    await cdp.clickSelector('#btnFontIncrease');
    const incFontSize16 = await getBoardNumberFontSize();
    assert.ok(incFontSize16 > baseFontSize16, `Clicking + must increase 16x16 fontSize (${incFontSize16} > ${baseFontSize16})`);
    await cdp.clickSelector('#btnFontDecrease');
    const decFontSize16 = await getBoardNumberFontSize();
    assert.ok(decFontSize16 < incFontSize16, `Clicking - must decrease 16x16 fontSize (${decFontSize16} < ${incFontSize16})`);
    assert.ok(
      Math.abs(decFontSize16 - baseFontSize16) < 0.1,
      `Clicking + then - must return 16x16 fontSize to default (${decFontSize16} vs ${baseFontSize16})`
    );

    const chars16 = await readBoardChars(cdp);
    const sol16 = solveFromClues(chars16.join(''), 16);
    const numberedIdx16 = chars16.findIndex((ch) => /^[1-9]$/.test(ch));
    const givenIdx16 = numberedIdx16 >= 0 ? numberedIdx16 : chars16.findIndex((ch) => ch !== '0');
    const givenSym16 = chars16[givenIdx16];
    await cdp.clickCell(givenIdx16);
    await cdp.waitFor(`document.querySelectorAll('#board .cell')[${givenIdx16}].classList.contains('is-selected')`);

    const selCheck16 = await cdp.evaluate(`(() => {
      const size = 16, boxSize = 4;
      const selIdx = ${givenIdx16};
      const sr = Math.floor(selIdx / size);
      const sc = selIdx % size;
      const sbr = Math.floor(sr / boxSize);
      const sbc = Math.floor(sc / boxSize);
      const targetSym = ${JSON.stringify(givenSym16)};
      const cells = Array.from(document.querySelectorAll('#board .cell'));
      let peerCount = 0;
      let matchingCount = 0;
      let badPeer = false;
      let badMatching = false;
      let badNonMatching = false;
      cells.forEach((el, idx) => {
        const r = Math.floor(idx / size);
        const c = idx % size;
        const isPeer = r === sr || c === sc || (Math.floor(r / boxSize) === sbr && Math.floor(c / boxSize) === sbc);
        const hasPeer = el.classList.contains('is-peer-highlighted') || el.classList.contains('is-selected');
        const st = getComputedStyle(el);
        const txt = el.textContent.trim();
        const fw = Number(st.fontWeight);
        const isMatch = txt === targetSym;
        if (isPeer !== hasPeer) badPeer = true;
        if (isPeer) {
          peerCount++;
          if (st.animationName !== 'none' || st.transform !== 'none' || st.backgroundColor !== 'rgb(255, 218, 233)') badPeer = true;
        }
        if (isMatch) {
          matchingCount++;
          const expectedMatchBg = idx === selIdx ? 'rgb(255, 218, 233)' : 'rgb(255, 231, 241)';
          if (
            !el.classList.contains('is-matching-symbol') ||
            st.backgroundColor !== expectedMatchBg ||
            st.color !== 'rgb(178, 88, 124)' ||
            !(fw > 0 && fw < 700) ||
            st.webkitTextStrokeWidth !== '0px'
          ) {
            badMatching = true;
          }
        } else {
          if (el.classList.contains('is-matching-symbol')) badNonMatching = true;
          if (txt && st.color !== 'rgb(178, 88, 124)') badNonMatching = true;
        }
      });
      return { peerCount, matchingCount, badPeer, badMatching, badNonMatching };
    })()`);
    assert.equal(selCheck16.badPeer, false);
    assert.equal(selCheck16.badMatching, false, '16x16 matching cells must have .is-matching-symbol, rgb(255, 235, 243), fontWeight < 700, 0px stroke');
    assert.equal(selCheck16.badNonMatching, false, '16x16 non-matching filled cells must not have .is-matching-symbol and must retain rgb(178, 88, 124)');
    assert.equal(selCheck16.peerCount, 40, '16x16 selection must highlight 40 cells (row+col+box)');
    assert.ok(selCheck16.matchingCount >= 1);

    // Empty cell selection on 16x16: 40 peers highlighted, NO .is-matching-symbol, NO rgb(255, 235, 243)
    const emptyIdx16 = chars16.findIndex((ch) => ch === '0');
    assert.ok(emptyIdx16 >= 0);
    await cdp.clickCell(emptyIdx16);
    await cdp.waitFor(`document.querySelectorAll('#board .cell')[${emptyIdx16}].classList.contains('is-selected')`);

    const emptySelCheck16 = await cdp.evaluate(`(() => {
      const size = 16, boxSize = 4;
      const selIdx = ${emptyIdx16};
      const sr = Math.floor(selIdx / size);
      const sc = selIdx % size;
      const sbr = Math.floor(sr / boxSize);
      const sbc = Math.floor(sc / boxSize);
      const cells = Array.from(document.querySelectorAll('#board .cell'));
      let peerCount = 0;
      let badPeer = false;
      let hasMatching = false;
      let hasBgColorDigit = false;
      cells.forEach((el, idx) => {
        const r = Math.floor(idx / size);
        const c = idx % size;
        const isPeer = r === sr || c === sc || (Math.floor(r / boxSize) === sbr && Math.floor(c / boxSize) === sbc);
        const hasPeer = el.classList.contains('is-peer-highlighted') || el.classList.contains('is-selected');
        const st = getComputedStyle(el);
        if (isPeer !== hasPeer) badPeer = true;
        if (isPeer) {
          peerCount++;
          if (st.animationName !== 'none' || st.transform !== 'none' || st.backgroundColor !== 'rgb(255, 218, 233)') badPeer = true;
        }
        if (el.classList.contains('is-matching-symbol')) hasMatching = true;
        if (st.backgroundColor === 'rgb(255, 231, 241)') hasBgColorDigit = true;
      });
      return { peerCount, badPeer, hasMatching, hasBgColorDigit };
    })()`);
    assert.equal(emptySelCheck16.badPeer, false);
    assert.equal(emptySelCheck16.peerCount, 40, '16x16 empty cell selection must highlight 40 cells (row+col+box)');
    assert.equal(emptySelCheck16.hasMatching, false, '16x16 empty cell selection must apply NO .is-matching-symbol');
    assert.equal(emptySelCheck16.hasBgColorDigit, false, '16x16 empty cell selection must apply NO rgb(255, 235, 243) digit color');

    // Find an empty 16x16 cell whose solution is a letter A-G (if present) and place via lowercase keyboard key
    const letterEmptyIdx = chars16.findIndex((ch, idx) => ch === '0' && /^[A-G]$/.test(sol16[idx]));
    if (letterEmptyIdx >= 0) {
      const expectedLetter = sol16[letterEmptyIdx];
      await cdp.clickCell(letterEmptyIdx);
      await cdp.pressKey(expectedLetter.toLowerCase());
      await cdp.waitFor(`document.querySelectorAll('#board .cell')[${letterEmptyIdx}].textContent.trim() === ${JSON.stringify(expectedLetter)}`);
    }

    // 8. Responsive viewport check on 16x16 (Desktop & Mobile) and then 9x9
    await assertResponsiveViewport(cdp, 1280, 800, false, 16);
    await assertResponsiveViewport(cdp, 390, 844, true, 16);

    // Switch back to 9x9 and check responsive viewport too
    await cdp.clickSelector('#bubble9');
    await cdp.waitFor('!document.getElementById("modalConfirmNew").classList.contains("hidden")');
    await cdp.clickSelector('#btnConfirmNew');
    await cdp.waitFor('document.getElementById("modalConfirmNew").classList.contains("hidden") && document.querySelectorAll("#board .cell").length === 81');

    await assertResponsiveViewport(cdp, 390, 844, true, 9);
    await assertResponsiveViewport(cdp, 1280, 800, false, 9);
    await cdp.send('Emulation.clearDeviceMetricsOverride');

    // 9. First-Mistake Flow ("Womp Womp !!!" first -> restart-only prompt, board locked, restart loads fresh puzzle)
    const mistakeChars = await readBoardChars(cdp);
    const mistakeCluesBefore = mistakeChars.join('');
    const mistakeSol = solveFromClues(mistakeCluesBefore, 9);
    const emptyForMistake = mistakeChars.findIndex((ch) => ch === '0');
    assert.ok(emptyForMistake >= 0);
    const correctSym = mistakeSol[emptyForMistake];
    const wrongSym = SYMBOLS_9.find((s) => s !== correctSym);

    await cdp.clickCell(emptyForMistake);
    await cdp.clickPadSymbol(wrongSym);

    // Immediately verify Step 1: "Womp Womp !!!" visible, restart prompt wrap still hidden
    const step1 = await cdp.evaluate(`(() => {
      const modal = document.getElementById('modalGameOver');
      const womp = document.getElementById('wompMessage');
      const wrap = document.getElementById('restartPromptWrap');
      const wrapStyle = wrap ? getComputedStyle(wrap) : null;
      return {
        modalVisible: Boolean(modal && !modal.classList.contains('hidden') && getComputedStyle(modal).display !== 'none'),
        wompText: womp ? womp.textContent.trim() : '',
        wrapHidden: Boolean(wrap && (wrap.classList.contains('hidden') || wrapStyle.display === 'none')),
      };
    })()`);
    assert.equal(step1.modalVisible, true, '#modalGameOver must open immediately on mistake');
    assert.equal(step1.wompText, 'Womp Womp !!!', 'Must immediately display "Womp Womp !!!"');
    assert.equal(step1.wrapHidden, true, 'Restart prompt must stay hidden briefly after "Womp Womp !!!" appears');

    // Wait for Step 2: restart prompt reveals with only Restart choice
    await cdp.waitFor(`(() => {
      const wrap = document.getElementById('restartPromptWrap');
      return Boolean(wrap && !wrap.classList.contains('hidden') && getComputedStyle(wrap).display !== 'none');
    })()`, 3000);

    const step2 = await cdp.evaluate(`(() => {
      const modal = document.getElementById('modalGameOver');
      const btns = Array.from(modal.querySelectorAll('button'));
      return {
        btnIds: btns.map((b) => b.id),
        btnTexts: btns.map((b) => b.textContent.trim()),
        hasCloseAttr: modal.querySelectorAll('[data-close]').length,
      };
    })()`);
    assert.deepEqual(step2.btnIds, ['btnGameOverRestart'], '#modalGameOver must offer ONLY Restart (no cancel/close/continue)');
    assert.equal(step2.hasCloseAttr, 0);

    // Escape and backdrop click must be ignored
    await cdp.pressKey('Escape', 'Escape', 27);
    await cdp.clickBox({ x: 8, y: 8, w: 10, h: 10 }, 'backdrop');
    await new Promise((r) => setTimeout(r, 60));
    const stillOpen = await cdp.evaluate('!document.getElementById("modalGameOver").classList.contains("hidden")');
    assert.equal(stillOpen, true, 'Escape and backdrop click must not dismiss restart-only mistake modal');

    // Board must be locked against further input
    const anotherEmpty = mistakeChars.findIndex((ch, idx) => ch === '0' && idx !== emptyForMistake);
    if (anotherEmpty >= 0) {
      await cdp.pressKey(mistakeSol[anotherEmpty]);
      const lockedCell = await cdp.evaluate(`document.querySelectorAll('#board .cell')[${anotherEmpty}].textContent.trim()`);
      assert.equal(lockedCell, '', 'Board must remain locked after first mistake');
    }

    // Click Restart and verify fresh puzzle loads
    const boardBeforeRestart = (await readBoardChars(cdp)).join('');
    await cdp.clickSelector('#btnGameOverRestart');
    await cdp.waitFor(`document.getElementById("modalGameOver").classList.contains("hidden") && Array.from(document.querySelectorAll("#board .cell")).map((e) => e.textContent.trim() || "0").join("") !== ${JSON.stringify(boardBeforeRestart)}`);
    const afterRestartClues = (await readBoardChars(cdp)).join('');
    assert.equal(afterRestartClues.length, 81);
    assert.notEqual(afterRestartClues, mistakeCluesBefore, 'Restarting after mistake must draw a fresh puzzle');

    // 10. Puzzle variety across multiple restarts on 9x9
    const seen9 = new Set([initialClues9, mistakeCluesBefore, afterRestartClues]);
    let prevClues = afterRestartClues;
    for (let i = 0; i < 4; i++) {
      await cdp.clickSelector('#bubble9');
      await cdp.waitFor('!document.getElementById("modalConfirmNew").classList.contains("hidden")');
      await cdp.clickSelector('#btnConfirmNew');
      await cdp.waitFor(`document.getElementById("modalConfirmNew").classList.contains("hidden") && Array.from(document.querySelectorAll("#board .cell")).map((e) => e.textContent.trim() || "0").join("") !== ${JSON.stringify(prevClues)}`);
      const g = (await readBoardChars(cdp)).join('');
      seen9.add(g);
      prevClues = g;
    }
    assert.ok(seen9.size >= 4, `Expected varied 9x9 puzzles across restarts, got only ${seen9.size} distinct`);

    assert.deepEqual(externalRequests, [], `Zero external third-party requests allowed: ${externalRequests.join('; ')}`);
    assert.deepEqual(httpErrors, [], `HTTP/subpath errors at ${baseUrl}: ${httpErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `console.error at ${baseUrl}: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Uncaught pageerror at ${baseUrl}: ${pageErrors.join('; ')}`);
  } finally {
    await cleanup();
  }
}

test('Headless Microsoft Edge full E2E acceptance suite at root /', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const { server, port } = await startDualPathStaticServer();
  try {
    await runFullE2ESuiteAtUrl(`http://127.0.0.1:${port}/`, '/', `v${pkg.version}`);
  } finally {
    await new Promise((r) => server.close(() => r()));
  }
});

test('Headless Microsoft Edge full E2E acceptance suite under GitHub Pages subpath /maus-sudoku/', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const { server, port } = await startDualPathStaticServer();
  try {
    await runFullE2ESuiteAtUrl(`http://127.0.0.1:${port}/maus-sudoku/`, '/maus-sudoku/', `v${pkg.version}`);
  } finally {
    await new Promise((r) => server.close(() => r()));
  }
});
