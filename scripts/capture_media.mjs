#!/usr/bin/env node
/**
 * QNX-BrakeLink Live Screenshot Capture (0 npm deps, Headless Chrome CDP 1280x720)
 * Captures 5 crisp 1280x720 cockpit screenshots into media/.
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const MEDIA_DIR = path.join(ROOT, 'media');
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

fs.mkdirSync(MEDIA_DIR, { recursive: true });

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
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qnx-bl-shots-'));
  const debugPort = 19400 + Math.floor(Math.random() * 400);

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
    if (!wsUrl) throw new Error('Chrome CDP WebSocket unavailable');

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
    await cdp('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 720, deviceScaleFactor: 1, mobile: false
    });
    await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 900));

    const shots = [
      { file: 'shot_01_nominal_aeb.png',     scen: 0, tick: 155, scrollY: 0,   tab: 'canfd' },
      { file: 'shot_02_byzantine_lidar.png', scen: 1, tick: 135, scrollY: 0,   tab: 'tmr' },
      { file: 'shot_03_canfd_replay.png',    scen: 2, tick: 118, scrollY: 0,   tab: 'tmr' },
      { file: 'shot_04_ham_failover.png',    scen: 3, tick: 110, scrollY: 0,   tab: 'canfd' },
      { file: 'shot_05_dual_mrm_code.png',   scen: 4, tick: 145, scrollY: 430, tab: 'canfd', scrollToBottom: true }
    ];

    for (const s of shots) {
      await cdp('Runtime.evaluate', {
        expression: `(() => {
          window.QNX_BRAKELINK_API.selectScenario(${s.scen}, ${s.tick}, true);
          window.QNX_BRAKELINK_API.selectCodeTab('${s.tab}');
          if (${Boolean(s.scrollToBottom)}) {
            const el = document.getElementById('codeInspectorSection');
            window.scrollTo(0, Math.max(0, el.offsetTop - 252));
            const pre = document.getElementById('codeDisplay');
            if (pre) pre.scrollTop = 1445;
          } else {
            window.scrollTo(0, ${s.scrollY});
          }
        })()`
      });
      await new Promise((r) => setTimeout(r, 250));
      const res = await cdp('Page.captureScreenshot', { format: 'png' });
      const outPath = path.join(MEDIA_DIR, s.file);
      fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'));
      console.log(`Captured ${s.file} (1280x720)`);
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
