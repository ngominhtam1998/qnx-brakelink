#!/usr/bin/env node
/**
 * Captures native 1920x1080 (1280x720 @ 1.5x HiDPI) progressive live cockpit keyframes
 * into tmp_vid/shots/ for smooth multi-beat animated demo video rendering.
 * Cleaned up immediately after final MP4 verification!
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const OUT_DIR = path.join(ROOT, 'tmp_vid', 'shots');
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

fs.mkdirSync(OUT_DIR, { recursive: true });

function startServer(dir) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.svg': 'image/svg+xml'
  };
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const clean = (req.url || '/').split('?')[0];
      const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
      const full = path.resolve(dir, rel);
      if (!full.startsWith(path.resolve(dir)) || !fs.existsSync(full)) {
        res.writeHead(404); res.end('404'); return;
      }
      res.writeHead(200, { 'Content-Type': mime[path.extname(full)] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function main() {
  const { server, port } = await startServer(DOCS_DIR);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qnx-bl-vid-'));
  const debugPort = 19550 + Math.floor(Math.random() * 300);

  const chrome = spawn(CHROME_EXE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,720',
    'about:blank'
  ], { stdio: 'ignore' });

  let ws;
  try {
    let wsUrl = null;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        const pages = await r.json();
        const p = pages.find((x) => x.type === 'page' && x.webSocketDebuggerUrl);
        if (p) { wsUrl = p.webSocketDebuggerUrl; break; }
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!wsUrl) throw new Error('Chrome CDP unavailable');

    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    let seq = 1;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message));
        else resolve(m.result);
      }
    });
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

    await cdp('Page.enable');
    await cdp('Runtime.enable');
    // Native 1920x1080 HiDPI capture (1280x720 CSS viewport * 1.5 DPR = exact 1920x1080!)
    await cdp('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false
    });
    await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 900));

    const frames = [
      // Scenario 0: Nominal Highway AEB progression
      { name: 's0_a.png', scen: 0, tick: 45,  tab: 'canfd', scrollCode: false },
      { name: 's0_b.png', scen: 0, tick: 155, tab: 'canfd', scrollCode: false },
      { name: 's0_c.png', scen: 0, tick: 360, tab: 'canfd', scrollCode: false },
      // Scenario 1: Byzantine LiDAR Rain Spoof progression
      { name: 's1_a.png', scen: 1, tick: 52,  tab: 'tmr',   scrollCode: false },
      { name: 's1_b.png', scen: 1, tick: 145, tab: 'tmr',   scrollCode: false },
      { name: 's1_c.png', scen: 1, tick: 460, tab: 'tmr',   scrollCode: false },
      // Scenario 2: CAN-FD CRC-16 + Replay Attack progression
      { name: 's2_a.png', scen: 2, tick: 38,  tab: 'tmr',   scrollCode: false },
      { name: 's2_b.png', scen: 2, tick: 118, tab: 'tmr',   scrollCode: false },
      { name: 's2_c.png', scen: 2, tick: 320, tab: 'tmr',   scrollCode: false },
      // Scenario 3: QNX HAM Hot Restart progression
      { name: 's3_a.png', scen: 3, tick: 105, tab: 'canfd', scrollCode: false },
      { name: 's3_b.png', scen: 3, tick: 110, tab: 'canfd', scrollCode: false },
      { name: 's3_c.png', scen: 3, tick: 340, tab: 'canfd', scrollCode: false },
      // Scenario 4: Dual-Blind MRM + QNX 8.0 Code & .secpol Inspector
      { name: 's4_a.png', scen: 4, tick: 145, tab: 'canfd', scrollCode: false },
      { name: 's4_b.png', scen: 4, tick: 145, tab: 'canfd', scrollCode: true, codeTop: 1445 },
      { name: 's4_c.png', scen: 4, tick: 145, tab: 'secpol', scrollCode: true, codeTop: 0 }
    ];

    for (const f of frames) {
      await cdp('Runtime.evaluate', {
        expression: `(() => {
          window.QNX_BRAKELINK_API.selectScenario(${f.scen}, ${f.tick}, true);
          window.QNX_BRAKELINK_API.selectCodeTab('${f.tab}');
          if (${Boolean(f.scrollCode)}) {
            const el = document.getElementById('codeInspectorSection');
            window.scrollTo(0, Math.max(0, el.offsetTop - 252));
            const pre = document.getElementById('codeDisplay');
            if (pre) pre.scrollTop = ${f.codeTop || 0};
          } else {
            window.scrollTo(0, 0);
          }
        })()`
      });
      await new Promise((r) => setTimeout(r, 200));
      const res = await cdp('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT_DIR, f.name), Buffer.from(res.data, 'base64'));
      console.log(`Captured 1920x1080 HiDPI keyframe: ${f.name}`);
    }
  } finally {
    if (ws) try { ws.close(); } catch (_) {}
    chrome.kill('SIGTERM');
    server.close();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
