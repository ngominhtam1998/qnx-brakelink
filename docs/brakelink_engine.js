/*
 * QNX-BrakeLink Deterministic Fixed-Point Engine (JS Mirror of qnx-c/src/brakelink_tmr.c)
 * Zero external dependencies. Verified 100% bit-exact against MSVC C11 across all 2,640 ticks.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BrakeLinkEngine = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CONST = {
    TICK_MS: 10,
    SENSOR_COUNT: 3,
    CANFD_PAYLOAD_LEN: 16,

    CANID_RADAR: 0x110,
    CANID_LIDAR: 0x111,
    CANID_VISION: 0x112,
    CANID_BRAKE_CMD: 0x120,

    GRAVITY_MM_S2: 9810,
    REACT_TIME_MS: 120,
    SAFETY_MARGIN_MM: 3000,
    TMR_EPS_MM: 1500,
    MAX_CALIPER_DBAR: 1800,
    CALIPER_RAMP_DBAR: 450,
    MRM_TARGET_MG: 520,
    MIN_CONFIDENCE_PCT: 55,
    QUARANTINE_STREAK: 3,
    HAM_SLA_US: 15000,
    HAM_NOMINAL_US: 140,
    HAM_RESTART_US: 11400,
    MAX_VALID_DIST_MM: 250000,

    MU_DRY_ASPHALT: 900,
    MU_WET_ASPHALT: 600,
    MU_BLACK_ICE: 250,

    SENSOR_RADAR: 0,
    SENSOR_LIDAR: 1,
    SENSOR_VISION: 2,

    STATE_NORMAL: 0,
    STATE_DEGRADED_2OF3: 1,
    STATE_FAIL_OPERATIONAL_MRM: 2,
    STATE_EMERGENCY_STOP: 3,

    VOTE_3OF3_OK: 0,
    VOTE_2OF3_OK: 1,
    VOTE_DISAGREE: 2,
    VOTE_QUORUM_LOST: 3,
    VOTE_HAM_HOLD: 4,

    FAULT_NONE: 0x00,
    FAULT_CRC: 0x01,
    FAULT_REPLAY: 0x02,
    FAULT_ALIVE_GAP: 0x04,
    FAULT_PLAUSIBILITY: 0x08,
    FAULT_BYZANTINE: 0x10,
    FAULT_QUARANTINED: 0x20,

    SCEN_NOMINAL_AEB: 0,
    SCEN_BYZANTINE_LIDAR: 1,
    SCEN_CANFD_ATTACK: 2,
    SCEN_HAM_CRASH: 3,
    SCEN_DUAL_BLIND_MRM: 4,
    SCEN_COUNT: 5
  };

  const SCENARIOS = [
    {
      id: CONST.SCEN_NOMINAL_AEB,
      slug: 'nominal-aeb',
      shortTitle: '01 · Nominal Highway AEB',
      title: 'Highway Cut-In Nominal AEB (108 km/h → Safe Stop)',
      badge: '3-OF-3 NOMINAL',
      summary: 'Lead vehicle cuts into highway lane and brakes hard at 8.3 m/s². 77 GHz Radar, Solid-State LiDAR, and Stereo Vision achieve 3-of-3 median consensus, triggering ASIL-D Emergency Stop with 0 m collision breach.',
      faultDesc: 'Nominal 3-of-3 baseline (no sensor fault injected)',
      initSpeedKph: 108,
      muMilli: CONST.MU_DRY_ASPHALT,
      totalTicks: 480
    },
    {
      id: CONST.SCEN_BYZANTINE_LIDAR,
      slug: 'byzantine-lidar',
      shortTitle: '02 · Byzantine LiDAR Spoof',
      title: 'Byzantine LiDAR Rain Spoof → 2-of-3 TMR Rejection',
      badge: 'BYZANTINE 2-OF-3',
      summary: 'Torrential spray spoofs Solid-State LiDAR (0x111) into reporting a lethal false-clear 185 m road with valid CRC. The 2-of-3 TMR voter rejects the outlier within 30 ms and brakes safely via Radar + Vision consensus.',
      faultDesc: 'Inject Byzantine +118 m clear-road LiDAR spoof at t = 0.45 s',
      initSpeedKph: 96,
      muMilli: CONST.MU_WET_ASPHALT,
      totalTicks: 600
    },
    {
      id: CONST.SCEN_CANFD_ATTACK,
      slug: 'canfd-attack',
      shortTitle: '03 · CAN-FD CRC & Replay',
      title: 'CAN-FD Frame Corruption & Replay Attack → Quarantine',
      badge: 'E2E SECURITY',
      summary: 'EMI bit-flips corrupt Radar (0x110) frames at 0.30 s (caught by CRC-16/CCITT-FALSE), followed by a valid-CRC frozen Replay Attack at 0.46 s (caught by the 4-bit Rolling Alive Counter). LiDAR + Vision complete the stop.',
      faultDesc: 'Inject EMI CRC bit-flips (0.30 s) + frozen Replay Attack (0.46 s)',
      initSpeedKph: 96,
      muMilli: CONST.MU_DRY_ASPHALT,
      totalTicks: 460
    },
    {
      id: CONST.SCEN_HAM_CRASH,
      slug: 'ham-crash',
      shortTitle: '04 · QNX HAM Hot-Restart',
      title: 'Primary Voter Crash → QNX HAM Sub-15 ms Hot Restart',
      badge: 'HAM < 15 ms SLA',
      summary: 'Primary tmr_voter_t crashes (CONDDEATH) mid-braking at 1.10 s. Isolated brake_act_t holds deceleration without drop while QNX HAM respawns brakelink_voter from typed memory in 11.4 ms (< 15 ms ASIL-D FTTI SLA).',
      faultDesc: 'Inject fatal voter SIGSEGV / CONDDEATH crash at t = 1.10 s',
      initSpeedKph: 108,
      muMilli: CONST.MU_DRY_ASPHALT,
      totalTicks: 480
    },
    {
      id: CONST.SCEN_DUAL_BLIND_MRM,
      slug: 'dual-blind-mrm',
      shortTitle: '05 · Dual-Blind MRM Stop',
      title: 'Dual-Sensor Blindness → Deterministic Minimum Risk Maneuver',
      badge: 'FAIL-OP MRM',
      summary: 'Fog occludes LiDAR (0.45 s) and mud/glare blinds Stereo Vision (0.95 s). Quorum drops below 2-of-3; ISO 26262 Fail-Operational MRM activates hazard flashers and executes a smooth 0.52 g controlled in-lane stop.',
      faultDesc: 'Blind LiDAR (0.45 s) + Stereo Vision (0.95 s) → Quorum Lost',
      initSpeedKph: 90,
      muMilli: CONST.MU_WET_ASPHALT,
      totalTicks: 620
    }
  ];

  function abs32(v) { return v < 0 ? -v : v; }
  function min32(a, b) { return a < b ? a : b; }
  function max32(a, b) { return a > b ? a : b; }
  function clamp32(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function median3(a, b, c) {
    if (a > b) { const t = a; a = b; b = t; }
    if (b > c) { const t = b; b = c; c = t; }
    if (a > b) { const t = a; a = b; b = t; }
    return b;
  }

  function putI32Le(dst, off, val) {
    const u = val >>> 0;
    dst[off]     = u & 0xff;
    dst[off + 1] = (u >>> 8) & 0xff;
    dst[off + 2] = (u >>> 16) & 0xff;
    dst[off + 3] = (u >>> 24) & 0xff;
  }

  function getI32Le(src, off) {
    const u = (src[off] | (src[off + 1] << 8) | (src[off + 2] << 16) | (src[off + 3] << 24));
    return u | 0;
  }

  function putU16Le(dst, off, val) {
    dst[off]     = val & 0xff;
    dst[off + 1] = (val >>> 8) & 0xff;
  }

  function getU16Le(src, off) {
    return (src[off] | (src[off + 1] << 8)) & 0xffff;
  }

  function sensorNoiseMm(tick, sensorId) {
    const p1 = Math.imul(tick >>> 0, 1103515245) >>> 0;
    const p2 = Math.imul((sensorId + 1) >>> 0, 2654435761) >>> 0;
    const h = ((p1 + p2) >>> 0) & 0x7fffffff;
    return (h % 281) - 140;
  }

  function crc16CcittFalse(data, len) {
    let crc = 0xffff;
    const n = len === undefined ? data.length : len;
    for (let i = 0; i < n; i++) {
      crc = (crc ^ ((data[i] & 0xff) << 8)) & 0xffff;
      for (let bit = 0; bit < 8; bit++) {
        if ((crc & 0x8000) !== 0) {
          crc = (((crc << 1) & 0xffff) ^ 0x1021) & 0xffff;
        } else {
          crc = (crc << 1) & 0xffff;
        }
      }
    }
    return crc;
  }

  function frameComputeCrc(canId, payload) {
    const buf = new Uint8Array(16);
    buf[0] = canId & 0xff;
    buf[1] = (canId >>> 8) & 0xff;
    for (let i = 0; i < 14; i++) {
      buf[2 + i] = payload[i] & 0xff;
    }
    return crc16CcittFalse(buf, 16);
  }

  function canfdPack(canId, sample) {
    const payload = new Uint8Array(CONST.CANFD_PAYLOAD_LEN);
    putI32Le(payload, 0, sample.distance_mm | 0);
    putI32Le(payload, 4, sample.rel_speed_mms | 0);
    putU16Le(payload, 8, sample.ttc_ms & 0xffff);
    payload[10] = sample.confidence_pct & 0xff;
    payload[11] = sample.sensor_id & 0xff;
    payload[12] = ((sample.alive_counter & 0x0f) | ((sample.flags & 0x0f) << 4)) & 0xff;
    payload[13] = 0xa5;
    const crc = frameComputeCrc(canId, payload);
    putU16Le(payload, 14, crc);
    return { can_id: canId >>> 0, dlc: CONST.CANFD_PAYLOAD_LEN, payload };
  }

  function canfdUnpackAndVerifyCrc(frame) {
    const out = {
      distance_mm: getI32Le(frame.payload, 0),
      rel_speed_mms: getI32Le(frame.payload, 4),
      ttc_ms: getU16Le(frame.payload, 8),
      confidence_pct: frame.payload[10] & 0xff,
      sensor_id: frame.payload[11] & 0xff,
      alive_counter: frame.payload[12] & 0x0f,
      flags: (frame.payload[12] >>> 4) & 0x0f,
      crc16: getU16Le(frame.payload, 14)
    };
    if (frame.dlc < CONST.CANFD_PAYLOAD_LEN) {
      return { ok: false, sample: out };
    }
    const expected = frameComputeCrc(frame.can_id, frame.payload);
    return { ok: expected === out.crc16, sample: out };
  }

  function kphToMms(kph) {
    return Math.trunc(((kph * 10000) + 18) / 36);
  }

  function computeStoppingDistanceMm(speedMms, muMilli) {
    if (speedMms <= 0) return 0;
    const mu = muMilli < 100 ? 100 : muMilli;
    const aMaxMms2 = Math.trunc((mu * 981) / 100);
    const dReact = Math.trunc((speedMms * CONST.REACT_TIME_MS) / 1000);
    const dBrake = Math.trunc((speedMms * speedMms) / (2 * aMaxMms2));
    return (dReact + dBrake) | 0;
  }

  function scenarioDefaultCfg(id) {
    const sc = SCENARIOS[id] || SCENARIOS[CONST.SCEN_DUAL_BLIND_MRM];
    return {
      scenario_id: sc.id,
      init_speed_kph: sc.initSpeedKph,
      mu_milli: sc.muMilli,
      fault_enabled: 1,
      total_ticks: sc.totalTicks
    };
  }

  function makeChannel(initGapMm) {
    return {
      initialized: 0,
      last_alive: 0,
      fault_streak: 0,
      quarantined: 0,
      crc_err_count: 0,
      replay_err_count: 0,
      alive_gap_count: 0,
      byzantine_count: 0,
      plausibility_count: 0,
      last_valid_dist_mm: initGapMm
    };
  }

  function controllerInit(cfg) {
    const mu = clamp32(cfg.mu_milli | 0, 200, 1000);
    const egoSpeed = kphToMms(clamp32(cfg.init_speed_kph | 0, 30, 130));
    let initGap = 74000;
    let obsSpeed = 14000;

    switch (cfg.scenario_id) {
      case CONST.SCEN_NOMINAL_AEB:
        initGap = 76000; obsSpeed = 14000; break;
      case CONST.SCEN_BYZANTINE_LIDAR:
        initGap = 86000; obsSpeed = 12000; break;
      case CONST.SCEN_CANFD_ATTACK:
        initGap = 68000; obsSpeed = 12000; break;
      case CONST.SCEN_HAM_CRASH:
        initGap = 76000; obsSpeed = 14000; break;
      case CONST.SCEN_DUAL_BLIND_MRM:
      default:
        initGap = 115000; obsSpeed = 11000; break;
    }

    const dReq = computeStoppingDistanceMm(egoSpeed, mu) + 18000;
    if (initGap < dReq) initGap = dReq;

    return {
      tick: 0,
      state: CONST.STATE_NORMAL,
      vote_mode: CONST.VOTE_3OF3_OK,
      ch: [makeChannel(initGap), makeChannel(initGap), makeChannel(initGap)],

      ego_speed_mms: egoSpeed,
      ego_pos_mm: 0,
      obstacle_pos_mm: initGap,
      obstacle_speed_mms: obsSpeed,
      true_gap_mm: initGap,
      mu_milli: mu,

      voted_dist_mm: initGap,
      stop_dist_mm: computeStoppingDistanceMm(egoSpeed, mu),
      max_divergence_mm: 0,
      cmd_decel_mg: 0,
      actual_decel_mg: 0,
      front_caliper_dbar: 0,
      rear_caliper_dbar: 0,

      ham_heartbeat_seq: 0,
      ham_latency_us: CONST.HAM_NOMINAL_US,
      ham_restart_count: 0,
      ham_recovering: 0,
      aeb_latched: 0,
      mrm_latched: 0,
      hazard_lights: 0,

      min_gap_mm: initGap,
      max_ham_latency_us: CONST.HAM_NOMINAL_US,
      collision_breaches: 0
    };
  }

  function stepFrames(ctrl, frames, injectHamCrash) {
    const chFaults = [0, 0, 0];
    const rawDist = [0, 0, 0];
    const validFlag = [0, 0, 0];
    const validVals = [0, 0, 0];
    const validIdx = [0, 0, 0];
    let validCount = 0;
    let targetDecelMg = 0;
    let targetCaliperDbar = 0;
    const prevEgoSpeed = ctrl.ego_speed_mms;
    const prevObsSpeed = ctrl.obstacle_speed_mms;

    ctrl.max_divergence_mm = 0;

    for (let i = 0; i < CONST.SENSOR_COUNT; i++) {
      const res = canfdUnpackAndVerifyCrc(frames[i]);
      const s = res.sample;
      rawDist[i] = s.distance_mm;

      if (!res.ok) {
        chFaults[i] |= CONST.FAULT_CRC;
        ctrl.ch[i].crc_err_count++;
        ctrl.ch[i].fault_streak++;
      } else {
        let aliveFault = 0;
        if (ctrl.ch[i].initialized !== 0) {
          const expected = (ctrl.ch[i].last_alive + 1) & 0x0f;
          if (s.alive_counter === ctrl.ch[i].last_alive) {
            chFaults[i] |= CONST.FAULT_REPLAY;
            ctrl.ch[i].replay_err_count++;
            aliveFault = 1;
          } else if (s.alive_counter !== expected) {
            chFaults[i] |= CONST.FAULT_ALIVE_GAP;
            ctrl.ch[i].alive_gap_count++;
            aliveFault = 1;
          }
        }
        if (aliveFault === 0) {
          ctrl.ch[i].initialized = 1;
          ctrl.ch[i].last_alive = s.alive_counter;
        }

        if (aliveFault !== 0) {
          ctrl.ch[i].fault_streak++;
        } else if (
          s.confidence_pct < CONST.MIN_CONFIDENCE_PCT ||
          s.distance_mm < 0 ||
          s.distance_mm > CONST.MAX_VALID_DIST_MM
        ) {
          chFaults[i] |= CONST.FAULT_PLAUSIBILITY;
          ctrl.ch[i].plausibility_count++;
          ctrl.ch[i].fault_streak++;
        } else {
          validFlag[i] = 1;
        }
      }

      if (ctrl.ch[i].fault_streak >= CONST.QUARANTINE_STREAK) {
        ctrl.ch[i].quarantined = 1;
      }
      if (ctrl.ch[i].quarantined !== 0) {
        chFaults[i] |= CONST.FAULT_QUARANTINED;
        validFlag[i] = 0;
      }
      if (validFlag[i] !== 0) {
        ctrl.ch[i].last_valid_dist_mm = s.distance_mm;
        validVals[validCount] = s.distance_mm;
        validIdx[validCount] = i;
        validCount++;
      }
    }

    if (injectHamCrash !== 0) {
      ctrl.ham_recovering = 1;
      ctrl.ham_restart_count++;
      ctrl.ham_latency_us = CONST.HAM_RESTART_US;
      if (ctrl.ham_latency_us > ctrl.max_ham_latency_us) {
        ctrl.max_ham_latency_us = ctrl.ham_latency_us;
      }
      ctrl.vote_mode = CONST.VOTE_HAM_HOLD;
      ctrl.state = ctrl.aeb_latched !== 0 ? CONST.STATE_EMERGENCY_STOP : CONST.STATE_FAIL_OPERATIONAL_MRM;
      targetDecelMg = max32(ctrl.cmd_decel_mg, min32(CONST.MRM_TARGET_MG, ctrl.mu_milli));
      if (ctrl.aeb_latched !== 0) {
        targetDecelMg = ctrl.mu_milli;
      }
    } else {
      ctrl.ham_recovering = 0;
      ctrl.ham_heartbeat_seq++;
      ctrl.ham_latency_us = CONST.HAM_NOMINAL_US + (Math.imul(ctrl.tick >>> 0, 37) >>> 0) % 85;
      if (ctrl.ham_latency_us > ctrl.max_ham_latency_us) {
        ctrl.max_ham_latency_us = ctrl.ham_latency_us;
      }

      if (validCount === 3) {
        const r = validVals[0], l = validVals[1], v = validVals[2];
        const dRl = abs32(r - l);
        const dRv = abs32(r - v);
        const dLv = abs32(l - v);
        const maxD = max32(dRl, max32(dRv, dLv));
        const okRl = dRl <= CONST.TMR_EPS_MM;
        const okRv = dRv <= CONST.TMR_EPS_MM;
        const okLv = dLv <= CONST.TMR_EPS_MM;
        ctrl.max_divergence_mm = maxD;

        if (okRl && okRv && okLv) {
          ctrl.voted_dist_mm = median3(r, l, v);
          ctrl.vote_mode = CONST.VOTE_3OF3_OK;
        } else if (okRv && !okRl && !okLv) {
          const outlier = validIdx[1];
          chFaults[outlier] |= CONST.FAULT_BYZANTINE;
          ctrl.ch[outlier].byzantine_count++;
          ctrl.ch[outlier].fault_streak++;
          if (ctrl.ch[outlier].fault_streak >= CONST.QUARANTINE_STREAK) {
            ctrl.ch[outlier].quarantined = 1;
            chFaults[outlier] |= CONST.FAULT_QUARANTINED;
          }
          ctrl.voted_dist_mm = Math.trunc((r + v) / 2);
          ctrl.vote_mode = CONST.VOTE_2OF3_OK;
        } else if (okLv && !okRl && !okRv) {
          const outlier = validIdx[0];
          chFaults[outlier] |= CONST.FAULT_BYZANTINE;
          ctrl.ch[outlier].byzantine_count++;
          ctrl.ch[outlier].fault_streak++;
          if (ctrl.ch[outlier].fault_streak >= CONST.QUARANTINE_STREAK) {
            ctrl.ch[outlier].quarantined = 1;
            chFaults[outlier] |= CONST.FAULT_QUARANTINED;
          }
          ctrl.voted_dist_mm = Math.trunc((l + v) / 2);
          ctrl.vote_mode = CONST.VOTE_2OF3_OK;
        } else if (okRl && !okRv && !okLv) {
          const outlier = validIdx[2];
          chFaults[outlier] |= CONST.FAULT_BYZANTINE;
          ctrl.ch[outlier].byzantine_count++;
          ctrl.ch[outlier].fault_streak++;
          if (ctrl.ch[outlier].fault_streak >= CONST.QUARANTINE_STREAK) {
            ctrl.ch[outlier].quarantined = 1;
            chFaults[outlier] |= CONST.FAULT_QUARANTINED;
          }
          ctrl.voted_dist_mm = Math.trunc((r + l) / 2);
          ctrl.vote_mode = CONST.VOTE_2OF3_OK;
        } else if (okRl || okRv || okLv) {
          ctrl.voted_dist_mm = median3(r, l, v);
          ctrl.vote_mode = CONST.VOTE_2OF3_OK;
        } else {
          ctrl.voted_dist_mm = min32(r, min32(l, v));
          ctrl.vote_mode = CONST.VOTE_DISAGREE;
          ctrl.mrm_latched = 1;
        }
      } else if (validCount === 2) {
        const d01 = abs32(validVals[0] - validVals[1]);
        ctrl.max_divergence_mm = d01;
        if (d01 <= CONST.TMR_EPS_MM) {
          ctrl.voted_dist_mm = Math.trunc((validVals[0] + validVals[1]) / 2);
          ctrl.vote_mode = CONST.VOTE_2OF3_OK;
        } else {
          ctrl.voted_dist_mm = min32(validVals[0], validVals[1]);
          ctrl.vote_mode = CONST.VOTE_DISAGREE;
          ctrl.mrm_latched = 1;
        }
      } else if (validCount === 1) {
        ctrl.voted_dist_mm = validVals[0];
        ctrl.vote_mode = CONST.VOTE_QUORUM_LOST;
        ctrl.mrm_latched = 1;
      } else {
        const est = ctrl.voted_dist_mm - Math.trunc(ctrl.ego_speed_mms / 100);
        ctrl.voted_dist_mm = max32(0, est);
        ctrl.vote_mode = CONST.VOTE_QUORUM_LOST;
        ctrl.mrm_latched = 1;
      }

      for (let i = 0; i < CONST.SENSOR_COUNT; i++) {
        if (validFlag[i] !== 0 && (chFaults[i] & (CONST.FAULT_BYZANTINE | CONST.FAULT_QUARANTINED)) === 0) {
          ctrl.ch[i].fault_streak = 0;
        }
      }

      ctrl.stop_dist_mm = computeStoppingDistanceMm(ctrl.ego_speed_mms, ctrl.mu_milli);

      if (ctrl.ego_speed_mms > 0 && ctrl.voted_dist_mm <= (ctrl.stop_dist_mm + CONST.SAFETY_MARGIN_MM)) {
        ctrl.aeb_latched = 1;
      }

      if (ctrl.aeb_latched !== 0) {
        ctrl.state = CONST.STATE_EMERGENCY_STOP;
        ctrl.hazard_lights = 1;
        targetDecelMg = ctrl.ego_speed_mms > 0 ? ctrl.mu_milli : 0;
      } else if (
        ctrl.mrm_latched !== 0 ||
        ctrl.vote_mode === CONST.VOTE_QUORUM_LOST ||
        ctrl.vote_mode === CONST.VOTE_DISAGREE
      ) {
        ctrl.state = CONST.STATE_FAIL_OPERATIONAL_MRM;
        ctrl.hazard_lights = 1;
        targetDecelMg = ctrl.ego_speed_mms > 0 ? min32(CONST.MRM_TARGET_MG, ctrl.mu_milli) : 0;
      } else if (
        ctrl.vote_mode === CONST.VOTE_2OF3_OK ||
        ctrl.ch[0].quarantined !== 0 ||
        ctrl.ch[1].quarantined !== 0 ||
        ctrl.ch[2].quarantined !== 0
      ) {
        ctrl.state = CONST.STATE_DEGRADED_2OF3;
        targetDecelMg = 0;
      } else {
        ctrl.state = CONST.STATE_NORMAL;
        targetDecelMg = 0;
      }
    }

    ctrl.cmd_decel_mg = targetDecelMg;

    if (ctrl.ego_speed_mms === 0 && (ctrl.aeb_latched !== 0 || ctrl.mrm_latched !== 0)) {
      targetCaliperDbar = 450;
    } else {
      targetCaliperDbar = Math.trunc((targetDecelMg * CONST.MAX_CALIPER_DBAR) / 1000);
      targetCaliperDbar = clamp32(targetCaliperDbar, 0, CONST.MAX_CALIPER_DBAR);
    }

    const frontTarget = targetCaliperDbar;
    const rearTarget = Math.trunc((targetCaliperDbar * 68) / 100);
    const df = clamp32(frontTarget - ctrl.front_caliper_dbar, -CONST.CALIPER_RAMP_DBAR, CONST.CALIPER_RAMP_DBAR);
    const dr = clamp32(rearTarget - ctrl.rear_caliper_dbar, -CONST.CALIPER_RAMP_DBAR, CONST.CALIPER_RAMP_DBAR);
    ctrl.front_caliper_dbar = clamp32(ctrl.front_caliper_dbar + df, 0, CONST.MAX_CALIPER_DBAR);
    ctrl.rear_caliper_dbar = clamp32(ctrl.rear_caliper_dbar + dr, 0, CONST.MAX_CALIPER_DBAR);

    if (ctrl.ego_speed_mms > 0) {
      const realizedMg = Math.trunc((ctrl.front_caliper_dbar * 1000) / CONST.MAX_CALIPER_DBAR);
      ctrl.actual_decel_mg = min32(realizedMg, ctrl.mu_milli);
    } else {
      ctrl.actual_decel_mg = 0;
    }

    const aMms2 = Math.trunc((ctrl.actual_decel_mg * 981) / 100);
    const dvMms = Math.trunc((aMms2 + 50) / 100);
    const nextV = max32(0, prevEgoSpeed - dvMms);
    const dxEgo = Math.trunc((prevEgoSpeed + nextV) / 200);
    const dxObs = Math.trunc((prevObsSpeed + ctrl.obstacle_speed_mms) / 200);

    ctrl.ego_speed_mms = nextV;
    ctrl.ego_pos_mm = (ctrl.ego_pos_mm + dxEgo) | 0;
    ctrl.obstacle_pos_mm = (ctrl.obstacle_pos_mm + dxObs) | 0;
    ctrl.true_gap_mm = (ctrl.obstacle_pos_mm - ctrl.ego_pos_mm) | 0;
    if (ctrl.true_gap_mm < ctrl.min_gap_mm) {
      ctrl.min_gap_mm = ctrl.true_gap_mm;
    }
    if (ctrl.true_gap_mm <= 0) {
      ctrl.collision_breaches++;
    }

    let healthyMask = 0;
    for (let i = 0; i < CONST.SENSOR_COUNT; i++) {
      if (validFlag[i] !== 0 && (chFaults[i] & (CONST.FAULT_BYZANTINE | CONST.FAULT_QUARANTINED)) === 0) {
        healthyMask |= (1 << i);
      }
    }

    const tel = {
      tick: ctrl.tick,
      time_ms: ctrl.tick * CONST.TICK_MS,
      state: ctrl.state,
      vote_mode: ctrl.vote_mode,
      healthy_mask: healthyMask,
      faults: [chFaults[0], chFaults[1], chFaults[2]],
      raw: [rawDist[0], rawDist[1], rawDist[2]],
      voted: ctrl.voted_dist_mm,
      true_gap: ctrl.true_gap_mm,
      stop_dist: ctrl.stop_dist_mm,
      max_div: ctrl.max_divergence_mm,
      ego_v: ctrl.ego_speed_mms,
      obs_v: ctrl.obstacle_speed_mms,
      cmd_mg: ctrl.cmd_decel_mg,
      act_mg: ctrl.actual_decel_mg,
      f_dbar: ctrl.front_caliper_dbar,
      r_dbar: ctrl.rear_caliper_dbar,
      ham_us: ctrl.ham_latency_us,
      ham_restarts: ctrl.ham_restart_count,
      crc_errs: ctrl.ch[0].crc_err_count + ctrl.ch[1].crc_err_count + ctrl.ch[2].crc_err_count,
      replay_errs: ctrl.ch[0].replay_err_count + ctrl.ch[1].replay_err_count + ctrl.ch[2].replay_err_count,
      byz_errs: ctrl.ch[0].byzantine_count + ctrl.ch[1].byzantine_count + ctrl.ch[2].byzantine_count,
      frames: frames.map((f) => ({
        can_id: f.can_id,
        alive: f.payload[12] & 0x0f,
        conf: f.payload[10],
        crc_hex: getU16Le(f.payload, 14).toString(16).toUpperCase().padStart(4, '0')
      }))
    };

    ctrl.tick++;
    return tel;
  }

  function stepScenarioTick(ctrl, cfg) {
    const canIds = [CONST.CANID_RADAR, CONST.CANID_LIDAR, CONST.CANID_VISION];
    const t = ctrl.tick;
    let injectHamCrash = 0;

    switch (cfg.scenario_id) {
      case CONST.SCEN_NOMINAL_AEB:
        if (t >= 25 && ctrl.obstacle_speed_mms > 0) {
          ctrl.obstacle_speed_mms = max32(0, ctrl.obstacle_speed_mms - 83);
        }
        break;
      case CONST.SCEN_BYZANTINE_LIDAR:
        if (t >= 25 && ctrl.obstacle_speed_mms > 0) {
          ctrl.obstacle_speed_mms = max32(0, ctrl.obstacle_speed_mms - 62);
        }
        break;
      case CONST.SCEN_CANFD_ATTACK:
        if (t >= 20 && ctrl.obstacle_speed_mms > 0) {
          ctrl.obstacle_speed_mms = max32(0, ctrl.obstacle_speed_mms - 72);
        }
        break;
      case CONST.SCEN_HAM_CRASH:
        if (t >= 25 && ctrl.obstacle_speed_mms > 0) {
          ctrl.obstacle_speed_mms = max32(0, ctrl.obstacle_speed_mms - 80);
        }
        break;
      case CONST.SCEN_DUAL_BLIND_MRM:
      default:
        if (t >= 180 && ctrl.obstacle_speed_mms > 4000) {
          ctrl.obstacle_speed_mms = max32(4000, ctrl.obstacle_speed_mms - 30);
        }
        break;
    }

    const frames = [];
    for (let i = 0; i < CONST.SENSOR_COUNT; i++) {
      const gap = max32(0, ctrl.true_gap_mm + sensorNoiseMm(t, i));
      const relV = ctrl.ego_speed_mms - ctrl.obstacle_speed_mms;
      let ttc = 0xffff;
      if (relV > 500) {
        const ttc64 = Math.trunc((gap * 1000) / relV);
        ttc = ttc64 > 65000 ? 65000 : ttc64;
      }

      const s = {
        distance_mm: gap,
        rel_speed_mms: relV,
        ttc_ms: ttc,
        confidence_pct: 95 - i * 2,
        sensor_id: i,
        alive_counter: t & 0x0f,
        flags: 0
      };

      if (cfg.fault_enabled) {
        if (cfg.scenario_id === CONST.SCEN_BYZANTINE_LIDAR && i === CONST.SENSOR_LIDAR && t >= 45) {
          s.distance_mm = min32(CONST.MAX_VALID_DIST_MM, gap + 118000);
          s.confidence_pct = 89;
        }
        if (cfg.scenario_id === CONST.SCEN_CANFD_ATTACK && i === CONST.SENSOR_RADAR && t >= 46 && t <= 135) {
          s.distance_mm = 65000;
          s.alive_counter = 13;
          s.confidence_pct = 96;
        }
        if (cfg.scenario_id === CONST.SCEN_DUAL_BLIND_MRM) {
          if (i === CONST.SENSOR_LIDAR && t >= 45) {
            s.confidence_pct = 24;
            s.distance_mm = 195000;
          }
          if (i === CONST.SENSOR_VISION && t >= 95) {
            s.confidence_pct = 18;
            s.distance_mm = 210000;
          }
        }
      }

      const frame = canfdPack(canIds[i], s);
      if (cfg.fault_enabled && cfg.scenario_id === CONST.SCEN_CANFD_ATTACK && i === CONST.SENSOR_RADAR && t >= 30 && t <= 45) {
        frame.payload[2] ^= 0x5a;
      }
      frames.push(frame);
    }

    if (cfg.fault_enabled && cfg.scenario_id === CONST.SCEN_HAM_CRASH && t === 110) {
      injectHamCrash = 1;
    }

    return stepFrames(ctrl, frames, injectHamCrash);
  }

  function runScenario(cfg) {
    const ctrl = controllerInit(cfg);
    const trace = [];
    for (let k = 0; k < cfg.total_ticks; k++) {
      trace.push(stepScenarioTick(ctrl, cfg));
    }
    return { cfg, ctrl, trace };
  }

  function stateName(st) {
    switch (st) {
      case CONST.STATE_NORMAL: return 'NORMAL';
      case CONST.STATE_DEGRADED_2OF3: return 'DEGRADED_2OF3';
      case CONST.STATE_FAIL_OPERATIONAL_MRM: return 'FAIL_OPERATIONAL_MRM';
      case CONST.STATE_EMERGENCY_STOP: return 'EMERGENCY_STOP';
      default: return 'UNKNOWN';
    }
  }

  function voteModeName(vm) {
    switch (vm) {
      case CONST.VOTE_3OF3_OK: return '3OF3_MEDIAN';
      case CONST.VOTE_2OF3_OK: return '2OF3_CONSENSUS';
      case CONST.VOTE_DISAGREE: return 'DISAGREE_MRM';
      case CONST.VOTE_QUORUM_LOST: return 'QUORUM_LOST_MRM';
      case CONST.VOTE_HAM_HOLD: return 'HAM_RESTART_HOLD';
      default: return 'UNKNOWN';
    }
  }

  function faultLabels(mask) {
    if (!mask) return ['OK'];
    const list = [];
    if (mask & CONST.FAULT_CRC) list.push('CRC-16');
    if (mask & CONST.FAULT_REPLAY) list.push('REPLAY');
    if (mask & CONST.FAULT_ALIVE_GAP) list.push('ALIVE-GAP');
    if (mask & CONST.FAULT_PLAUSIBILITY) list.push('LOW-CONF');
    if (mask & CONST.FAULT_BYZANTINE) list.push('BYZANTINE');
    if (mask & CONST.FAULT_QUARANTINED) list.push('QUARANTINED');
    return list;
  }

  return {
    CONST,
    SCENARIOS,
    crc16CcittFalse,
    frameComputeCrc,
    canfdPack,
    canfdUnpackAndVerifyCrc,
    kphToMms,
    computeStoppingDistanceMm,
    scenarioDefaultCfg,
    controllerInit,
    stepFrames,
    stepScenarioTick,
    runScenario,
    stateName,
    voteModeName,
    faultLabels
  };
}));
