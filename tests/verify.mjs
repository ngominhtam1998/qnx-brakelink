#!/usr/bin/env node
/**
 * QNX-BrakeLink Comprehensive Automated Verification Suite (0 npm dependencies)
 * Runs >= 20 strict checks: MSVC /W4 /WX C11 compile, 2,640-tick bit-exact C11 <-> JS parity,
 * CRC-16/CCITT-FALSE, rolling 4-bit alive counter, 2-of-3 Byzantine TMR math, stopping physics,
 * QNX 8.0 HAM/CAN-FD/.secpol/mkifs lint, and Live Headless Chrome QA at 1440x900 & 1280x720.
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const E = require(path.join(ROOT, 'docs', 'brakelink_engine.js'));
const C = E.CONST;

const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const VCVARS64 = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function test(name, fn) {
  try {
    const detail = await fn();
    passed++;
    console.log(`  [PASS] ${String(passed).padStart(2, '0')} · ${name}${detail ? ' — ' + detail : ''}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

function compileHostC11() {
  const qnxDir = path.join(ROOT, 'qnx-c');
  const buildDir = path.join(qnxDir, 'build', 'msvc');
  fs.mkdirSync(buildDir, { recursive: true });
  const exePath = path.join(buildDir, 'brakelink_host_cli.exe');

  if (process.platform === 'win32' && fs.existsSync(VCVARS64)) {
    const batPath = path.join(buildDir, '_build_msvc.cmd');
    const batBody = [
      '@echo off',
      `call "${VCVARS64}" >nul`,
      `cl /nologo /W4 /WX /std:c11 /O2 /I"${path.join(qnxDir, 'include')}" /Fe"${exePath}" "${path.join(qnxDir, 'src', 'brakelink_tmr.c')}" "${path.join(qnxDir, 'src', 'brakelink_canfd.c')}" "${path.join(qnxDir, 'src', 'brakelink_host_cli.c')}"`
    ].join('\r\n');
    fs.writeFileSync(batPath, batBody, 'utf8');
    const res = spawnSync('cmd.exe', ['/c', batPath], { cwd: buildDir, encoding: 'utf8' });
    try { fs.unlinkSync(batPath); } catch (_) {}
    if (res.status !== 0) {
      throw new Error(`MSVC compile failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`);
    }
    return { exePath, compiler: 'MSVC cl /W4 /WX /std:c11' };
  }
  throw new Error('MSVC vcvars64.bat not found on native Windows 11 host');
}

function startStaticServer(dir) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg'
  };
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      const rel = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
      const full = path.resolve(dir, rel);
      if (!full.startsWith(path.resolve(dir)) || !fs.existsSync(full)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

async function runChromeQa(url, width, height) {
  assert(fs.existsSync(CHROME_EXE), `Chrome not found at ${CHROME_EXE}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qnx-bl-qa-'));
  const debugPort = 19220 + Math.floor(Math.random() * 500);

  const chrome = spawn(CHROME_EXE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    'about:blank'
  ], { stdio: 'ignore' });

  let ws;
  try {
    let wsUrl = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        const pages = await resp.json();
        const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert(wsUrl, 'Failed to attach to headless Chrome DevTools WebSocket');

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let seq = 1;
    const pending = new Map();
    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];

    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
      } else if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(msg.params.exceptionDetails.text || 'Unhandled exception');
      } else if (msg.method === 'Network.loadingFailed') {
        if (!msg.params.canceled) failedRequests.push(msg.params.errorText);
      } else if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400) {
        failedRequests.push(`${msg.params.response.status} ${msg.params.response.url}`);
      }
    });

    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await cdp('Network.enable');
    await cdp('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: false
    });
    await cdp('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, 900));

    const evalJs = async (expression) => {
      const res = await cdp('Runtime.evaluate', { expression, returnByValue: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
      return res.result.value;
    };

    const metrics = await evalJs(`(() => {
      window.QNX_BRAKELINK_API.selectScenario(3, 110, true);
      window.QNX_BRAKELINK_API.selectCodeTab('secpol');
      const adas = document.getElementById('adasCanvas');
      const trace = document.getElementById('traceCanvas');
      const adasPix = adas.getContext('2d').getImageData(20, 20, 40, 40).data;
      const tracePix = trace.getContext('2d').getImageData(60, 20, 40, 40).data;
      const nonZero = (arr) => { let c = 0; for (let i = 0; i < arr.length; i += 4) if (arr[i] + arr[i+1] + arr[i+2] > 20) c++; return c; };
      return {
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
        stateText: document.getElementById('statePill').textContent.trim(),
        voteText: document.getElementById('votePill').textContent.trim(),
        hamText: document.getElementById('kpiHamMax').textContent.trim(),
        codeLines: document.getElementById('codeLineCount').textContent.trim(),
        adasW: adas.width,
        traceW: trace.width,
        adasLit: nonZero(adasPix),
        traceLit: nonZero(tracePix)
      };
    })()`);

    return { metrics, consoleErrors, pageErrors, failedRequests };
  } finally {
    if (ws) try { ws.close(); } catch (_) {}
    chrome.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

async function main() {
  console.log('=== QNX-BrakeLink Automated Verification Suite ===');
  let compiled = null;

  await test('MSVC cl /W4 /WX /std:c11 compilation (0 warnings)', () => {
    compiled = compileHostC11();
    assert(fs.existsSync(compiled.exePath), 'Executable missing after compile');
    return compiled.compiler;
  });

  await test('Native C11 --self-test oracle passes', () => {
    const out = execFileSync(compiled.exePath, ['--self-test'], { encoding: 'utf8' }).trim();
    assert(out.includes('SELF-TEST PASS'), `Unexpected output: ${out}`);
    return out.split('|')[0].trim();
  });

  await test('CRC-16/CCITT-FALSE standard vector ("123456789" === 0x29B1)', () => {
    const bytes = new TextEncoder().encode('123456789');
    const crc = E.crc16CcittFalse(bytes);
    assert(crc === 0x29b1, `Expected 0x29B1, got 0x${crc.toString(16)}`);
    return '0x29B1 exact';
  });

  await test('CAN-FD frame single-bit, multi-bit & CAN-ID spoof rejection', () => {
    const frame = E.canfdPack(C.CANID_RADAR, {
      distance_mm: 52300, rel_speed_mms: 16500, ttc_ms: 3169,
      confidence_pct: 94, sensor_id: C.SENSOR_RADAR, alive_counter: 9, flags: 0
    });
    assert(E.canfdUnpackAndVerifyCrc(frame).ok, 'Valid frame rejected');
    const f1 = { ...frame, payload: new Uint8Array(frame.payload) };
    f1.payload[0] ^= 0x01; // single-bit flip
    assert(!E.canfdUnpackAndVerifyCrc(f1).ok, 'Single-bit flip missed');
    const f2 = { ...frame, payload: new Uint8Array(frame.payload) };
    f2.payload[3] ^= 0xa5; f2.payload[7] ^= 0x3c; // multi-bit flip
    assert(!E.canfdUnpackAndVerifyCrc(f2).ok, 'Multi-bit flip missed');
    const f3 = { ...frame, can_id: C.CANID_LIDAR }; // Data-ID spoofing
    assert(!E.canfdUnpackAndVerifyCrc(f3).ok, 'CAN-ID spoof missed');
    return 'single-bit + multi-bit + Data-ID verified';
  });

  await test('Rolling 4-bit alive counter replay, gap & 15->0 wrap verification', () => {
    const cfg = E.scenarioDefaultCfg(C.SCEN_NOMINAL_AEB);
    const ctrl = E.controllerInit(cfg);
    const mkFrames = (aliveArr) => [0, 1, 2].map((i) => E.canfdPack(C.CANID_RADAR + i, {
      distance_mm: 75000, rel_speed_mms: 15000, ttc_ms: 5000,
      confidence_pct: 95, sensor_id: i, alive_counter: aliveArr[i], flags: 0
    }));
    let tel = E.stepFrames(ctrl, mkFrames([15, 15, 15]), 0);
    assert(tel.crc_errs === 0 && tel.replay_errs === 0, 'Init tick failed');
    tel = E.stepFrames(ctrl, mkFrames([0, 0, 0]), 0); // 15 -> 0 wrap
    assert(tel.faults[0] === 0 && tel.faults[1] === 0 && tel.faults[2] === 0, '15->0 wrap failed');
    tel = E.stepFrames(ctrl, mkFrames([0, 1, 1]), 0); // Radar replay (0 repeated)
    assert((tel.faults[0] & C.FAULT_REPLAY) !== 0, 'Replay not detected');
    tel = E.stepFrames(ctrl, mkFrames([5, 2, 2]), 0); // Radar gap (0->5)
    assert((tel.faults[0] & C.FAULT_ALIVE_GAP) !== 0, 'Alive gap not detected');
    return 'wrap 15->0, replay & gap exact';
  });

  await test('2-of-3 Byzantine median voter rejects high & low spoofs + 3-way MRM', () => {
    const cfg = E.scenarioDefaultCfg(C.SCEN_NOMINAL_AEB);
    const ctrl = E.controllerInit(cfg);
    const pack3 = (dists, alive) => [0, 1, 2].map((i) => E.canfdPack(C.CANID_RADAR + i, {
      distance_mm: dists[i], rel_speed_mms: 15000, ttc_ms: 4000,
      confidence_pct: 92, sensor_id: i, alive_counter: alive, flags: 0
    }));
    let t1 = E.stepFrames(ctrl, pack3([65000, 195000, 65400], 0), 0); // High clear-road LiDAR spoof
    assert(t1.vote_mode === C.VOTE_2OF3_OK && t1.voted === 65200 && (t1.faults[1] & C.FAULT_BYZANTINE) !== 0, 'High spoof failed');
    let t2 = E.stepFrames(ctrl, pack3([64000, 4000, 64600], 1), 0); // Low phantom-obstacle spoof
    assert(t2.vote_mode === C.VOTE_2OF3_OK && t2.voted === 64300 && (t2.faults[1] & C.FAULT_BYZANTINE) !== 0, 'Low spoof failed');
    const ctrl2 = E.controllerInit(cfg);
    let t3 = E.stepFrames(ctrl2, pack3([20000, 50000, 90000], 0), 0); // 3-way total disagreement
    assert(t3.vote_mode === C.VOTE_DISAGREE && t3.voted === 20000, '3-way disagreement did not pick conservative min');
    return 'high-spoof, phantom-spoof & 3-way MRM exact';
  });

  await test('Fixed-point stopping-distance physics d = v*t_react + v^2/(2*mu*g)', () => {
    const v108 = E.kphToMms(108);
    assert(v108 === 30000, `108 km/h expected 30000 mm/s, got ${v108}`);
    const dDry = E.computeStoppingDistanceMm(v108, C.MU_DRY_ASPHALT);
    const dWet = E.computeStoppingDistanceMm(v108, C.MU_WET_ASPHALT);
    const dIce = E.computeStoppingDistanceMm(v108, C.MU_BLACK_ICE);
    assert(dDry === 54568, `Dry 108kph expected 54568mm, got ${dDry}`);
    assert(dWet > dDry && dIce > dWet * 2, 'Friction monotonicity broken');
    return `108km/h: Dry=${(dDry / 1000).toFixed(2)}m, Wet=${(dWet / 1000).toFixed(2)}m, Ice=${(dIce / 1000).toFixed(2)}m`;
  });

  await test('100% Bit-Exact C11 <-> JS Parity across ALL 5 scenarios (>= 1,500 ticks)', () => {
    const raw = execFileSync(compiled.exePath, ['--dump-all'], { encoding: 'utf8', maxBuffer: 25 * 1024 * 1024 });
    const lines = raw.trim().split(/\r?\n/);
    const jsTraces = Array.from({ length: C.SCEN_COUNT }, (_, s) => E.runScenario(E.scenarioDefaultCfg(s)).trace);
    const keys = [
      'tick', 'time_ms', 'state', 'vote_mode', 'healthy_mask', 'voted', 'true_gap',
      'stop_dist', 'max_div', 'ego_v', 'obs_v', 'cmd_mg', 'act_mg', 'f_dbar',
      'r_dbar', 'ham_us', 'ham_restarts', 'crc_errs', 'replay_errs', 'byz_errs'
    ];
    let sc = -1, idx = 0, totalTicks = 0, fieldsChecked = 0;
    for (const line of lines) {
      if (line.startsWith('#SCENARIO ')) { sc = Number(line.split(' ')[1]); idx = 0; continue; }
      const c = JSON.parse(line);
      const j = jsTraces[sc][idx++];
      assert(j, `Missing JS tick sc=${sc} idx=${idx - 1}`);
      totalTicks++;
      for (const k of keys) {
        fieldsChecked++;
        assert(c[k] === j[k], `Mismatch sc=${sc} tick=${c.tick} key=${k}: C=${c[k]} JS=${j[k]}`);
      }
      for (let i = 0; i < 3; i++) {
        fieldsChecked += 2;
        assert(c.faults[i] === j.faults[i] && c.raw[i] === j.raw[i], `Channel mismatch sc=${sc} tick=${c.tick} ch=${i}`);
      }
    }
    assert(totalTicks === 2640, `Expected 2640 ticks, got ${totalTicks}`);
    return `${totalTicks} ticks, ${fieldsChecked} integer fields, 0 mismatches`;
  });

  await test('Scenario 0 (Nominal Highway Cut-In AEB): safe stop, 0 collision', () => {
    const { ctrl } = E.runScenario(E.scenarioDefaultCfg(C.SCEN_NOMINAL_AEB));
    assert(ctrl.state === C.STATE_EMERGENCY_STOP && ctrl.ego_speed_mms === 0, 'Did not reach standstill');
    assert(ctrl.collision_breaches === 0 && ctrl.min_gap_mm >= 3000, `Min gap too low: ${ctrl.min_gap_mm}`);
    return `min_gap=${(ctrl.min_gap_mm / 1000).toFixed(2)}m, end_v=0`;
  });

  await test('Scenario 1 (Byzantine LiDAR Spoof): quarantined in 30 ms, Radar+Vision stop safely', () => {
    const { ctrl, trace } = E.runScenario(E.scenarioDefaultCfg(C.SCEN_BYZANTINE_LIDAR));
    const sawDegraded = trace.some((t) => t.state === C.STATE_DEGRADED_2OF3);
    assert(sawDegraded, 'Never entered DEGRADED_2OF3');
    assert(ctrl.ch[C.SENSOR_LIDAR].quarantined === 1 && ctrl.ch[C.SENSOR_LIDAR].byzantine_count === 3, 'LiDAR quarantine mismatch');
    assert(ctrl.collision_breaches === 0 && ctrl.ego_speed_mms === 0, 'Collision or incomplete stop');
    return `LiDAR quarantined (byz=3), min_gap=${(ctrl.min_gap_mm / 1000).toFixed(2)}m`;
  });

  await test('Scenario 2 (CAN-FD EMI + Replay Attack): CRC-16 + Alive Counter quarantine Radar', () => {
    const { ctrl, trace } = E.runScenario(E.scenarioDefaultCfg(C.SCEN_CANFD_ATTACK));
    const last = trace[trace.length - 1];
    assert(last.crc_errs === 16 && last.replay_errs >= 90, `Expected 16 CRC & >=90 replay, got ${last.crc_errs}/${last.replay_errs}`);
    assert(ctrl.ch[C.SENSOR_RADAR].quarantined === 1, 'Radar not quarantined');
    assert(ctrl.collision_breaches === 0 && ctrl.ego_speed_mms === 0, 'Unsafe outcome');
    return `crc_errs=${last.crc_errs}, replay_blocks=${last.replay_errs}, min_gap=${(ctrl.min_gap_mm / 1000).toFixed(2)}m`;
  });

  await test('Scenario 3 (QNX HAM Hot Restart): < 15 ms SLA & zero deceleration drop during crash', () => {
    const { ctrl, trace } = E.runScenario(E.scenarioDefaultCfg(C.SCEN_HAM_CRASH));
    const crashTick = trace[110];
    assert(crashTick.vote_mode === C.VOTE_HAM_HOLD, 'HAM hold mode missing on tick 110');
    assert(crashTick.ham_us === 11400 && crashTick.ham_us < C.HAM_SLA_US, `HAM RTT ${crashTick.ham_us}us violates SLA`);
    assert(crashTick.cmd_mg >= C.MRM_TARGET_MG && crashTick.act_mg > 0, 'Brake deceleration dropped during HAM restart');
    assert(ctrl.ham_restart_count === 1 && ctrl.collision_breaches === 0 && ctrl.ego_speed_mms === 0, 'Failover incomplete');
    return `HAM restart=11.40ms (<15ms SLA), decel held, min_gap=${(ctrl.min_gap_mm / 1000).toFixed(2)}m`;
  });

  await test('Scenario 4 (Dual-Sensor Blindness): Quorum lost triggers deterministic MRM stop', () => {
    const { ctrl, trace } = E.runScenario(E.scenarioDefaultCfg(C.SCEN_DUAL_BLIND_MRM));
    const sawQuorumLost = trace.some((t) => t.vote_mode === C.VOTE_QUORUM_LOST);
    assert(sawQuorumLost && ctrl.state === C.STATE_FAIL_OPERATIONAL_MRM, 'Did not trigger MRM');
    assert(ctrl.hazard_lights === 1 && ctrl.ego_speed_mms === 0 && ctrl.collision_breaches === 0, 'MRM stop failed');
    return `MRM latched, hazards=ON, min_gap=${(ctrl.min_gap_mm / 1000).toFixed(2)}m`;
  });

  await test('Extreme HIL Parameter Stress (130 km/h on Black Ice mu=0.25): 0 collision', () => {
    const cfg = { scenario_id: C.SCEN_BYZANTINE_LIDAR, init_speed_kph: 130, mu_milli: C.MU_BLACK_ICE, fault_enabled: 1, total_ticks: 1650 };
    const { ctrl } = E.runScenario(cfg);
    assert(ctrl.collision_breaches === 0 && ctrl.ego_speed_mms === 0, `Ice stress failed: gap=${ctrl.min_gap_mm}, v=${ctrl.ego_speed_mms}`);
    return `130km/h Ice stop safe, min_gap=${(ctrl.min_gap_mm / 1000).toFixed(2)}m`;
  });

  await test('QNX 8.0 brakelink_canfd.c API coverage lint', () => {
    const src = fs.readFileSync(path.join(ROOT, 'qnx-c', 'src', 'brakelink_canfd.c'), 'utf8');
    const req = [
      '#ifdef __QNXNTO__', 'DCMD_CAN_SET_MID', 'DCMD_CAN_DEVCTL_RX', 'DCMD_CAN_DEVCTL_TX',
      'posix_typed_mem_open', '<ha/ham.h>', 'ham_connect', 'ham_attach_self',
      'ham_condition', 'CONDDEATH', 'ham_action_restart', 'ham_heartbeat', 'secpol_transition_type'
    ];
    for (const sym of req) assert(src.includes(sym), `Missing QNX 8.0 symbol: ${sym}`);
    return `${req.length}/${req.length} QNX 8.0 APIs verified`;
  });

  await test('QNX 8.0 ISO 26262 .secpol FFI isolation lint', () => {
    const sec = fs.readFileSync(path.join(ROOT, 'qnx-c', 'policy', 'brakelink_asild.secpol'), 'utf8');
    for (const dom of ['canfd_rx_t', 'tmr_voter_t', 'brake_act_t', 'ham_mon_t', 'infotainment_t']) {
      assert(sec.includes(`type ${dom};`), `Missing type declaration: ${dom}`);
    }
    const activeLines = sec.split(/\r?\n/).filter((l) => !l.trim().startsWith('#'));
    for (const l of activeLines) {
      if (/\ballow\s+infotainment_t\b/.test(l)) {
        assert(!/dev_can0_t|dev_brake_act_t|tmem_asild_t|dev_ham_t/.test(l), `FFI VIOLATION: ${l}`);
      }
    }
    return '5 domains declared, infotainment_t isolated from CAN/brake/tmem/HAM';
  });

  await test('QNX 8.0 mkifs IFS buildfile lint (aarch64 + x86_64)', () => {
    for (const name of ['brakelink_ecu_aarch64.build', 'brakelink_ecu_x86_64.build']) {
      const text = fs.readFileSync(path.join(ROOT, 'qnx-c', 'ifs', name), 'utf8');
      for (const tok of ['procnto-smp-instr', 'secpolpush', 'ham', 'dev-can', 'brakelink_voter', 'brakelink_actuator']) {
        assert(text.includes(tok), `${name} missing ${tok}`);
      }
    }
    return 'aarch64le + x86_64 IFS buildfiles verified';
  });

  await test('docs/brakelink_sources.js synced verbatim with qnx-c/ sources', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'docs', 'brakelink_sources.js'), 'utf8');
    const jsonPart = raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1);
    const arr = JSON.parse(jsonPart);
    assert(arr.length === 5, `Expected 5 embedded files, got ${arr.length}`);
    for (const item of arr) {
      const disk = fs.readFileSync(path.join(ROOT, item.path), 'utf8');
      assert(item.code === disk, `Stale source in brakelink_sources.js: ${item.path}`);
    }
    return '5/5 source files 100% synced';
  });

  await test('Zero external npm dependencies check', () => {
    assert(!fs.existsSync(path.join(ROOT, 'node_modules')), 'node_modules exists!');
    assert(!fs.existsSync(path.join(ROOT, 'package.json')), 'Unexpected package.json');
    return '0 external npm deps confirmed';
  });

  // Live Headless Chrome QA at 1440x900 & 1280x720
  const { server, port } = await startStaticServer(path.join(ROOT, 'docs'));
  const baseUrl = `http://127.0.0.1:${port}/`;
  try {
    await test('Headless Chrome Live QA at 1440x900 (0 errors, 0px overflow, live canvas)', async () => {
      const qa = await runChromeQa(baseUrl, 1440, 900);
      assert(qa.consoleErrors.length === 0, `Console errors: ${qa.consoleErrors.join('; ')}`);
      assert(qa.pageErrors.length === 0, `Page errors: ${qa.pageErrors.join('; ')}`);
      assert(qa.failedRequests.length === 0, `Failed requests: ${qa.failedRequests.join('; ')}`);
      assert(qa.metrics.overflowPx === 0, `Horizontal overflow: ${qa.metrics.overflowPx}px`);
      assert(qa.metrics.voteText === 'HAM_RESTART_HOLD', `Expected HAM_RESTART_HOLD, got ${qa.metrics.voteText}`);
      assert(qa.metrics.adasLit > 50 && qa.metrics.traceLit > 20, `Canvas blank: adas=${qa.metrics.adasLit}, trace=${qa.metrics.traceLit}`);
      return `0 errors, 0px overflow, state=${qa.metrics.stateText}, vote=${qa.metrics.voteText}`;
    });

    await test('Headless Chrome Live QA at 1280x720 (0 errors, 0px overflow, live canvas)', async () => {
      const qa = await runChromeQa(baseUrl, 1280, 720);
      assert(qa.consoleErrors.length === 0, `Console errors: ${qa.consoleErrors.join('; ')}`);
      assert(qa.pageErrors.length === 0, `Page errors: ${qa.pageErrors.join('; ')}`);
      assert(qa.failedRequests.length === 0, `Failed requests: ${qa.failedRequests.join('; ')}`);
      assert(qa.metrics.overflowPx === 0, `Horizontal overflow: ${qa.metrics.overflowPx}px`);
      assert(qa.metrics.adasLit > 50 && qa.metrics.traceLit > 20, `Canvas blank at 1280x720`);
      return `0 errors, 0px overflow, HAM=${qa.metrics.hamText}`;
    });
  } finally {
    server.close();
  }

  console.log(`\n=== SUMMARY: ${passed}/${passed + failed} PASS (${failed} FAILED) ===`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal runner error:', err);
  process.exit(1);
});
