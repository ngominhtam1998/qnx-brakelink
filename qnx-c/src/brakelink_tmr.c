/*
 * QNX-BrakeLink Core Implementation (Zero-Allocation Fixed-Point C99/C11)
 *
 * Implements:
 *  - CRC-16/CCITT-FALSE (0x1021, init 0xFFFF) with CAN-ID data-ID binding
 *  - ISO 11898-1 16-byte CAN-FD frame packing/unpacking
 *  - 4-bit rolling alive-counter replay & drop detection
 *  - 2-of-3 Byzantine median-select TMR sensor-fusion voter
 *  - Exact fixed-point stopping-distance physics: d = v*t_react + v^2/(2*a)
 *  - ISO 26262 ASIL-D Brake-by-Wire state machine + HAM failover hold
 *  - 5 deterministic automotive fault scenarios (bit-exact with JS cockpit)
 */

#include "brakelink_core.h"
#include <string.h>

static int32_t bl_abs32(int32_t v) {
    return (v < 0) ? -v : v;
}

static int32_t bl_min32(int32_t a, int32_t b) {
    return (a < b) ? a : b;
}

static int32_t bl_max32(int32_t a, int32_t b) {
    return (a > b) ? a : b;
}

static int32_t bl_clamp32(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static int32_t bl_median3(int32_t a, int32_t b, int32_t c) {
    if (a > b) { int32_t t = a; a = b; b = t; }
    if (b > c) { int32_t t = b; b = c; c = t; }
    if (a > b) { int32_t t = a; a = b; b = t; }
    return b;
}

static void bl_put_i32_le(uint8_t *dst, int32_t val) {
    uint32_t u = (uint32_t)val;
    dst[0] = (uint8_t)(u & 0xFFu);
    dst[1] = (uint8_t)((u >> 8) & 0xFFu);
    dst[2] = (uint8_t)((u >> 16) & 0xFFu);
    dst[3] = (uint8_t)((u >> 24) & 0xFFu);
}

static int32_t bl_get_i32_le(const uint8_t *src) {
    uint32_t u = ((uint32_t)src[0])
               | ((uint32_t)src[1] << 8)
               | ((uint32_t)src[2] << 16)
               | ((uint32_t)src[3] << 24);
    return (int32_t)u;
}

static void bl_put_u16_le(uint8_t *dst, uint16_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
}

static uint16_t bl_get_u16_le(const uint8_t *src) {
    return (uint16_t)(((uint16_t)src[0]) | ((uint16_t)src[1] << 8));
}

/* Deterministic zero-jitter sensor noise in mm (strictly integer, identical in C and JS) */
static int32_t bl_sensor_noise_mm(uint32_t tick, uint32_t sensor_id) {
    uint32_t h = (tick * 1103515245u + (sensor_id + 1u) * 2654435761u) & 0x7FFFFFFFu;
    int32_t mag = (int32_t)(h % 281u) - 140; /* [-140, +140] mm = +/- 0.14 m */
    return mag;
}

uint16_t bl_crc16_ccitt_false(const uint8_t *data, size_t len) {
    uint16_t crc = 0xFFFFu;
    size_t i;
    int bit;
    for (i = 0; i < len; ++i) {
        crc ^= (uint16_t)((uint16_t)data[i] << 8);
        for (bit = 0; bit < 8; ++bit) {
            if ((crc & 0x8000u) != 0u) {
                crc = (uint16_t)((crc << 1) ^ 0x1021u);
            } else {
                crc = (uint16_t)(crc << 1);
            }
        }
    }
    return crc;
}

uint16_t bl_frame_compute_crc(uint32_t can_id, const uint8_t payload[BL_CANFD_PAYLOAD_LEN]) {
    uint8_t buf[16];
    /* AUTOSAR E2E-style Data-ID binding: prepend CAN-ID low/high bytes before payload[0..13] */
    buf[0] = (uint8_t)(can_id & 0xFFu);
    buf[1] = (uint8_t)((can_id >> 8) & 0xFFu);
    memcpy(&buf[2], payload, 14);
    return bl_crc16_ccitt_false(buf, 16);
}

void bl_canfd_pack(bl_canfd_frame_t *out, uint32_t can_id, const bl_sensor_sample_t *sample) {
    uint16_t crc;
    memset(out, 0, sizeof(*out));
    out->can_id = can_id;
    out->dlc = BL_CANFD_PAYLOAD_LEN;
    bl_put_i32_le(&out->payload[0], sample->distance_mm);
    bl_put_i32_le(&out->payload[4], sample->rel_speed_mms);
    bl_put_u16_le(&out->payload[8], sample->ttc_ms);
    out->payload[10] = sample->confidence_pct;
    out->payload[11] = sample->sensor_id;
    out->payload[12] = (uint8_t)((sample->alive_counter & 0x0Fu) | ((sample->flags & 0x0Fu) << 4));
    out->payload[13] = 0xA5u; /* Frame epoch sentinel */
    crc = bl_frame_compute_crc(can_id, out->payload);
    bl_put_u16_le(&out->payload[14], crc);
}

int bl_canfd_unpack_and_verify_crc(const bl_canfd_frame_t *frame, bl_sensor_sample_t *out) {
    uint16_t expected_crc;
    uint16_t wire_crc;
    if (frame->dlc < BL_CANFD_PAYLOAD_LEN) {
        return 0;
    }
    expected_crc = bl_frame_compute_crc(frame->can_id, frame->payload);
    wire_crc = bl_get_u16_le(&frame->payload[14]);
    out->distance_mm    = bl_get_i32_le(&frame->payload[0]);
    out->rel_speed_mms  = bl_get_i32_le(&frame->payload[4]);
    out->ttc_ms         = bl_get_u16_le(&frame->payload[8]);
    out->confidence_pct = frame->payload[10];
    out->sensor_id      = frame->payload[11];
    out->alive_counter  = (uint8_t)(frame->payload[12] & 0x0Fu);
    out->flags          = (uint8_t)((frame->payload[12] >> 4) & 0x0Fu);
    out->crc16          = wire_crc;
    return (expected_crc == wire_crc) ? 1 : 0;
}

int32_t bl_kph_to_mms(int32_t kph) {
    /* Exact integer conversion: kph * 10000 / 36 (108 km/h -> 30000 mm/s) */
    int64_t num = (int64_t)kph * 10000;
    return (int32_t)((num + 18) / 36);
}

int32_t bl_compute_stopping_distance_mm(int32_t speed_mms, int32_t mu_milli) {
    int64_t v;
    int64_t a_max_mms2;
    int64_t d_react;
    int64_t d_brake;
    if (speed_mms <= 0) {
        return 0;
    }
    if (mu_milli < 100) {
        mu_milli = 100;
    }
    v = (int64_t)speed_mms;
    a_max_mms2 = ((int64_t)mu_milli * 981) / 100; /* e.g., 900 * 981 / 100 = 8829 mm/s^2 */
    d_react = (v * (int64_t)BL_REACT_TIME_MS) / 1000;
    d_brake = (v * v) / (2 * a_max_mms2);
    return (int32_t)(d_react + d_brake);
}

void bl_scenario_default_cfg(bl_scenario_id_t id, bl_scenario_cfg_t *cfg) {
    memset(cfg, 0, sizeof(*cfg));
    cfg->scenario_id   = id;
    cfg->fault_enabled = 1u;
    switch (id) {
        case BL_SCEN_NOMINAL_AEB:
            cfg->init_speed_kph = 108;
            cfg->mu_milli       = BL_MU_DRY_ASPHALT;
            cfg->total_ticks    = 480u;
            break;
        case BL_SCEN_BYZANTINE_LIDAR:
            cfg->init_speed_kph = 96;
            cfg->mu_milli       = BL_MU_WET_ASPHALT;
            cfg->total_ticks    = 600u;
            break;
        case BL_SCEN_CANFD_ATTACK:
            cfg->init_speed_kph = 96;
            cfg->mu_milli       = BL_MU_DRY_ASPHALT;
            cfg->total_ticks    = 460u;
            break;
        case BL_SCEN_HAM_CRASH:
            cfg->init_speed_kph = 108;
            cfg->mu_milli       = BL_MU_DRY_ASPHALT;
            cfg->total_ticks    = 480u;
            break;
        case BL_SCEN_DUAL_BLIND_MRM:
        default:
            cfg->scenario_id    = BL_SCEN_DUAL_BLIND_MRM;
            cfg->init_speed_kph = 90;
            cfg->mu_milli       = BL_MU_WET_ASPHALT;
            cfg->total_ticks    = 620u;
            break;
    }
}

void bl_controller_init(bl_controller_t *ctrl, const bl_scenario_cfg_t *cfg) {
    int32_t init_gap_mm = 74000;
    int32_t obs_speed_mms = 14000;
    int i;

    memset(ctrl, 0, sizeof(*ctrl));
    ctrl->state          = BL_STATE_NORMAL;
    ctrl->vote_mode      = BL_VOTE_3OF3_OK;
    ctrl->mu_milli       = bl_clamp32(cfg->mu_milli, 200, 1000);
    ctrl->ego_speed_mms  = bl_kph_to_mms(bl_clamp32(cfg->init_speed_kph, 30, 130));
    ctrl->ego_pos_mm     = 0;

    switch (cfg->scenario_id) {
        case BL_SCEN_NOMINAL_AEB:
            init_gap_mm   = 76000;
            obs_speed_mms = 14000;
            break;
        case BL_SCEN_BYZANTINE_LIDAR:
            init_gap_mm   = 86000;
            obs_speed_mms = 12000;
            break;
        case BL_SCEN_CANFD_ATTACK:
            init_gap_mm   = 68000;
            obs_speed_mms = 12000;
            break;
        case BL_SCEN_HAM_CRASH:
            init_gap_mm   = 76000;
            obs_speed_mms = 14000;
            break;
        case BL_SCEN_DUAL_BLIND_MRM:
        default:
            init_gap_mm   = 115000;
            obs_speed_mms = 11000;
            break;
    }

    /* Scale initial gap gracefully if user drags Speed Slider higher or picks Black Ice */
    {
        int32_t d_req = bl_compute_stopping_distance_mm(ctrl->ego_speed_mms, ctrl->mu_milli) + 18000;
        if (init_gap_mm < d_req) {
            init_gap_mm = d_req;
        }
    }

    ctrl->obstacle_pos_mm    = init_gap_mm;
    ctrl->obstacle_speed_mms = obs_speed_mms;
    ctrl->true_gap_mm        = init_gap_mm;
    ctrl->voted_dist_mm      = init_gap_mm;
    ctrl->stop_dist_mm       = bl_compute_stopping_distance_mm(ctrl->ego_speed_mms, ctrl->mu_milli);
    ctrl->min_gap_mm         = init_gap_mm;
    ctrl->ham_latency_us     = BL_HAM_NOMINAL_US;
    ctrl->max_ham_latency_us = BL_HAM_NOMINAL_US;

    for (i = 0; i < BL_SENSOR_COUNT; ++i) {
        ctrl->ch[i].last_valid_dist_mm = init_gap_mm;
    }
}

void bl_step_frames(
    bl_controller_t *ctrl,
    const bl_canfd_frame_t frames[BL_SENSOR_COUNT],
    uint8_t inject_ham_crash,
    bl_tick_telemetry_t *out_tel
) {
    uint8_t ch_faults[BL_SENSOR_COUNT] = { 0u, 0u, 0u };
    int32_t raw_dist[BL_SENSOR_COUNT]  = { 0, 0, 0 };
    uint8_t valid_flag[BL_SENSOR_COUNT] = { 0u, 0u, 0u };
    int32_t valid_vals[BL_SENSOR_COUNT] = { 0, 0, 0 };
    int     valid_idx[BL_SENSOR_COUNT]  = { 0, 0, 0 };
    int     valid_count = 0;
    int     i;
    int32_t target_decel_mg = 0;
    int32_t target_caliper_dbar = 0;
    int32_t prev_ego_speed = ctrl->ego_speed_mms;
    int32_t prev_obs_speed = ctrl->obstacle_speed_mms;

    ctrl->max_divergence_mm = 0;

    /* 1. Decode CAN-FD frames, check CRC-16, rolling 4-bit alive counter, plausibility */
    for (i = 0; i < BL_SENSOR_COUNT; ++i) {
        bl_sensor_sample_t s;
        int crc_ok = bl_canfd_unpack_and_verify_crc(&frames[i], &s);
        raw_dist[i] = s.distance_mm;

        if (!crc_ok) {
            ch_faults[i] |= BL_FAULT_CRC;
            ctrl->ch[i].crc_err_count++;
            ctrl->ch[i].fault_streak++;
        } else {
            uint8_t alive_fault = 0u;
            if (ctrl->ch[i].initialized != 0u) {
                uint8_t expected = (uint8_t)((ctrl->ch[i].last_alive + 1u) & 0x0Fu);
                if (s.alive_counter == ctrl->ch[i].last_alive) {
                    ch_faults[i] |= BL_FAULT_REPLAY;
                    ctrl->ch[i].replay_err_count++;
                    alive_fault = 1u;
                } else if (s.alive_counter != expected) {
                    ch_faults[i] |= BL_FAULT_ALIVE_GAP;
                    ctrl->ch[i].alive_gap_count++;
                    alive_fault = 1u;
                }
            }
            if (alive_fault == 0u) {
                ctrl->ch[i].initialized = 1u;
                ctrl->ch[i].last_alive = s.alive_counter;
            }

            if (alive_fault != 0u) {
                ctrl->ch[i].fault_streak++;
            } else if (s.confidence_pct < BL_MIN_CONFIDENCE_PCT ||
                       s.distance_mm < 0 ||
                       s.distance_mm > BL_MAX_VALID_DIST_MM) {
                ch_faults[i] |= BL_FAULT_PLAUSIBILITY;
                ctrl->ch[i].plausibility_count++;
                ctrl->ch[i].fault_streak++;
            } else {
                valid_flag[i] = 1u;
            }
        }

        if (ctrl->ch[i].fault_streak >= BL_QUARANTINE_STREAK) {
            ctrl->ch[i].quarantined = 1u;
        }
        if (ctrl->ch[i].quarantined != 0u) {
            ch_faults[i] |= BL_FAULT_QUARANTINED;
            valid_flag[i] = 0u;
        }
        if (valid_flag[i] != 0u) {
            ctrl->ch[i].last_valid_dist_mm = s.distance_mm;
            valid_vals[valid_count] = s.distance_mm;
            valid_idx[valid_count]  = i;
            valid_count++;
        }
    }

    /* 2. QNX High Availability Manager (HAM) Heartbeat / Crash Recovery Window */
    if (inject_ham_crash != 0u) {
        /* Primary voter crashed: QNX HAM detects CONDDEATH & executes ham_action_restart() in 11.4 ms */
        ctrl->ham_recovering = 1u;
        ctrl->ham_restart_count++;
        ctrl->ham_latency_us = BL_HAM_RESTART_US;
        if (ctrl->ham_latency_us > ctrl->max_ham_latency_us) {
            ctrl->max_ham_latency_us = ctrl->ham_latency_us;
        }
        ctrl->vote_mode = BL_VOTE_HAM_HOLD;
        /* Isolated brake_act_t partition holds safe deceleration during 11.4 ms restart */
        ctrl->state = (ctrl->aeb_latched != 0u) ? BL_STATE_EMERGENCY_STOP : BL_STATE_FAIL_OPERATIONAL_MRM;
        target_decel_mg = bl_max32(ctrl->cmd_decel_mg, bl_min32(BL_MRM_TARGET_MG, ctrl->mu_milli));
        if (ctrl->aeb_latched != 0u) {
            target_decel_mg = ctrl->mu_milli;
        }
    } else {
        /* Normal QNX HAM heartbeat */
        ctrl->ham_recovering = 0u;
        ctrl->ham_heartbeat_seq++;
        ctrl->ham_latency_us = BL_HAM_NOMINAL_US + (uint32_t)((ctrl->tick * 37u) % 85u);
        if (ctrl->ham_latency_us > ctrl->max_ham_latency_us) {
            ctrl->max_ham_latency_us = ctrl->ham_latency_us;
        }

        /* 3. Triple Modular Redundancy (TMR) 2-of-3 Byzantine Median Voter */
        if (valid_count == 3) {
            int32_t r = valid_vals[0];
            int32_t l = valid_vals[1];
            int32_t v = valid_vals[2];
            int32_t d_rl = bl_abs32(r - l);
            int32_t d_rv = bl_abs32(r - v);
            int32_t d_lv = bl_abs32(l - v);
            int32_t max_d = bl_max32(d_rl, bl_max32(d_rv, d_lv));
            int ok_rl = (d_rl <= BL_TMR_EPS_MM);
            int ok_rv = (d_rv <= BL_TMR_EPS_MM);
            int ok_lv = (d_lv <= BL_TMR_EPS_MM);
            ctrl->max_divergence_mm = max_d;

            if (ok_rl && ok_rv && ok_lv) {
                ctrl->voted_dist_mm = bl_median3(r, l, v);
                ctrl->vote_mode     = BL_VOTE_3OF3_OK;
            } else if (ok_rv && !ok_rl && !ok_lv) {
                /* LiDAR is Byzantine outlier */
                int outlier = valid_idx[1];
                ch_faults[outlier] |= BL_FAULT_BYZANTINE;
                ctrl->ch[outlier].byzantine_count++;
                ctrl->ch[outlier].fault_streak++;
                if (ctrl->ch[outlier].fault_streak >= BL_QUARANTINE_STREAK) {
                    ctrl->ch[outlier].quarantined = 1u;
                    ch_faults[outlier] |= BL_FAULT_QUARANTINED;
                }
                ctrl->voted_dist_mm = (r + v) / 2;
                ctrl->vote_mode     = BL_VOTE_2OF3_OK;
            } else if (ok_lv && !ok_rl && !ok_rv) {
                /* Radar is Byzantine outlier */
                int outlier = valid_idx[0];
                ch_faults[outlier] |= BL_FAULT_BYZANTINE;
                ctrl->ch[outlier].byzantine_count++;
                ctrl->ch[outlier].fault_streak++;
                if (ctrl->ch[outlier].fault_streak >= BL_QUARANTINE_STREAK) {
                    ctrl->ch[outlier].quarantined = 1u;
                    ch_faults[outlier] |= BL_FAULT_QUARANTINED;
                }
                ctrl->voted_dist_mm = (l + v) / 2;
                ctrl->vote_mode     = BL_VOTE_2OF3_OK;
            } else if (ok_rl && !ok_rv && !ok_lv) {
                /* Vision is Byzantine outlier */
                int outlier = valid_idx[2];
                ch_faults[outlier] |= BL_FAULT_BYZANTINE;
                ctrl->ch[outlier].byzantine_count++;
                ctrl->ch[outlier].fault_streak++;
                if (ctrl->ch[outlier].fault_streak >= BL_QUARANTINE_STREAK) {
                    ctrl->ch[outlier].quarantined = 1u;
                    ch_faults[outlier] |= BL_FAULT_QUARANTINED;
                }
                ctrl->voted_dist_mm = (r + l) / 2;
                ctrl->vote_mode     = BL_VOTE_2OF3_OK;
            } else if (ok_rl || ok_rv || ok_lv) {
                /* Two overlapping pairs (edge case near eps): median-select safely */
                ctrl->voted_dist_mm = bl_median3(r, l, v);
                ctrl->vote_mode     = BL_VOTE_2OF3_OK;
            } else {
                /* All 3 disagree pairwise > eps -> conservative min + MRM */
                ctrl->voted_dist_mm = bl_min32(r, bl_min32(l, v));
                ctrl->vote_mode     = BL_VOTE_DISAGREE;
                ctrl->mrm_latched   = 1u;
            }
        } else if (valid_count == 2) {
            int32_t d01 = bl_abs32(valid_vals[0] - valid_vals[1]);
            ctrl->max_divergence_mm = d01;
            if (d01 <= BL_TMR_EPS_MM) {
                ctrl->voted_dist_mm = (valid_vals[0] + valid_vals[1]) / 2;
                ctrl->vote_mode     = BL_VOTE_2OF3_OK;
            } else {
                ctrl->voted_dist_mm = bl_min32(valid_vals[0], valid_vals[1]);
                ctrl->vote_mode     = BL_VOTE_DISAGREE;
                ctrl->mrm_latched   = 1u;
            }
        } else if (valid_count == 1) {
            /* Dual-sensor blindness -> Quorum Lost -> Mandatory Fail-Operational MRM */
            ctrl->voted_dist_mm = valid_vals[0];
            ctrl->vote_mode     = BL_VOTE_QUORUM_LOST;
            ctrl->mrm_latched   = 1u;
        } else {
            /* Zero valid frames -> Dead-reckon last bound + Mandatory MRM */
            int32_t est = ctrl->voted_dist_mm - (ctrl->ego_speed_mms / 100);
            ctrl->voted_dist_mm = bl_max32(0, est);
            ctrl->vote_mode     = BL_VOTE_QUORUM_LOST;
            ctrl->mrm_latched   = 1u;
        }

        /* Reset consecutive fault streak ONLY for channels that passed integrity + TMR consensus */
        for (i = 0; i < BL_SENSOR_COUNT; ++i) {
            if (valid_flag[i] != 0u && (ch_faults[i] & (BL_FAULT_BYZANTINE | BL_FAULT_QUARANTINED)) == 0u) {
                ctrl->ch[i].fault_streak = 0u;
            }
        }

        /* 4. Exact Fixed-Point Stopping Distance & ASIL-D Brake-by-Wire State Machine */
        ctrl->stop_dist_mm = bl_compute_stopping_distance_mm(ctrl->ego_speed_mms, ctrl->mu_milli);

        if (ctrl->ego_speed_mms > 0 &&
            ctrl->voted_dist_mm <= (ctrl->stop_dist_mm + BL_SAFETY_MARGIN_MM)) {
            ctrl->aeb_latched = 1u;
        }

        if (ctrl->aeb_latched != 0u) {
            ctrl->state = BL_STATE_EMERGENCY_STOP;
            ctrl->hazard_lights = 1u;
            target_decel_mg = (ctrl->ego_speed_mms > 0) ? ctrl->mu_milli : 0;
        } else if (ctrl->mrm_latched != 0u ||
                   ctrl->vote_mode == BL_VOTE_QUORUM_LOST ||
                   ctrl->vote_mode == BL_VOTE_DISAGREE) {
            ctrl->state = BL_STATE_FAIL_OPERATIONAL_MRM;
            ctrl->hazard_lights = 1u;
            target_decel_mg = (ctrl->ego_speed_mms > 0) ? bl_min32(BL_MRM_TARGET_MG, ctrl->mu_milli) : 0;
        } else if (ctrl->vote_mode == BL_VOTE_2OF3_OK ||
                   ctrl->ch[0].quarantined != 0u ||
                   ctrl->ch[1].quarantined != 0u ||
                   ctrl->ch[2].quarantined != 0u) {
            ctrl->state = BL_STATE_DEGRADED_2OF3;
            target_decel_mg = 0;
        } else {
            ctrl->state = BL_STATE_NORMAL;
            target_decel_mg = 0;
        }
    }

    /* 5. Electro-Mechanical Brake (EMB) Caliper Actuation Slew-Rate & Longitudinal Physics */
    ctrl->cmd_decel_mg = target_decel_mg;

    if (ctrl->ego_speed_mms == 0 && (ctrl->aeb_latched != 0u || ctrl->mrm_latched != 0u)) {
        /* Standstill Park-Hold brake pressure (45.0 bar hold) */
        target_caliper_dbar = 450;
    } else {
        target_caliper_dbar = (int32_t)(((int64_t)target_decel_mg * BL_MAX_CALIPER_DBAR) / 1000);
        target_caliper_dbar = bl_clamp32(target_caliper_dbar, 0, BL_MAX_CALIPER_DBAR);
    }

    /* Front/Rear dual-circuit split (65% front / 35% rear bias, scaled to caliper bar) */
    {
        int32_t front_target = target_caliper_dbar;
        int32_t rear_target  = (target_caliper_dbar * 68) / 100;
        int32_t df = bl_clamp32(front_target - ctrl->front_caliper_dbar, -BL_CALIPER_RAMP_DBAR, BL_CALIPER_RAMP_DBAR);
        int32_t dr = bl_clamp32(rear_target - ctrl->rear_caliper_dbar, -BL_CALIPER_RAMP_DBAR, BL_CALIPER_RAMP_DBAR);
        ctrl->front_caliper_dbar = bl_clamp32(ctrl->front_caliper_dbar + df, 0, BL_MAX_CALIPER_DBAR);
        ctrl->rear_caliper_dbar  = bl_clamp32(ctrl->rear_caliper_dbar + dr, 0, BL_MAX_CALIPER_DBAR);
    }

    /* Actual realized deceleration derived from caliper pressure (0.01 s slew build-up) */
    if (ctrl->ego_speed_mms > 0) {
        int32_t realized_mg = (int32_t)(((int64_t)ctrl->front_caliper_dbar * 1000) / BL_MAX_CALIPER_DBAR);
        ctrl->actual_decel_mg = bl_min32(realized_mg, ctrl->mu_milli);
    } else {
        ctrl->actual_decel_mg = 0;
    }

    /* Integrate ego kinematics over 10 ms tick (fixed-point trapezoidal) */
    {
        int32_t a_mms2 = (int32_t)(((int64_t)ctrl->actual_decel_mg * 981) / 100);
        int32_t dv_mms = (a_mms2 + 50) / 100;
        int32_t next_v = bl_max32(0, prev_ego_speed - dv_mms);
        int32_t dx_ego = (prev_ego_speed + next_v) / 200;
        int32_t dx_obs = (prev_obs_speed + ctrl->obstacle_speed_mms) / 200;

        ctrl->ego_speed_mms = next_v;
        ctrl->ego_pos_mm += dx_ego;
        ctrl->obstacle_pos_mm += dx_obs;
        ctrl->true_gap_mm = ctrl->obstacle_pos_mm - ctrl->ego_pos_mm;
        if (ctrl->true_gap_mm < ctrl->min_gap_mm) {
            ctrl->min_gap_mm = ctrl->true_gap_mm;
        }
        if (ctrl->true_gap_mm <= 0) {
            ctrl->collision_breaches++;
        }
    }

    /* 6. Emit Tick Telemetry */
    if (out_tel != NULL) {
        uint8_t healthy_mask = 0u;
        for (i = 0; i < BL_SENSOR_COUNT; ++i) {
            if (valid_flag[i] != 0u && (ch_faults[i] & (BL_FAULT_BYZANTINE | BL_FAULT_QUARANTINED)) == 0u) {
                healthy_mask |= (uint8_t)(1u << i);
            }
            out_tel->ch_faults[i]   = ch_faults[i];
            out_tel->raw_dist_mm[i] = raw_dist[i];
        }
        out_tel->tick                 = ctrl->tick;
        out_tel->time_ms              = ctrl->tick * (uint32_t)BL_TICK_MS;
        out_tel->state                = ctrl->state;
        out_tel->vote_mode            = ctrl->vote_mode;
        out_tel->healthy_mask         = healthy_mask;
        out_tel->voted_dist_mm        = ctrl->voted_dist_mm;
        out_tel->true_gap_mm          = ctrl->true_gap_mm;
        out_tel->stop_dist_mm         = ctrl->stop_dist_mm;
        out_tel->max_divergence_mm    = ctrl->max_divergence_mm;
        out_tel->ego_speed_mms        = ctrl->ego_speed_mms;
        out_tel->obstacle_speed_mms   = ctrl->obstacle_speed_mms;
        out_tel->cmd_decel_mg         = ctrl->cmd_decel_mg;
        out_tel->actual_decel_mg      = ctrl->actual_decel_mg;
        out_tel->front_caliper_dbar   = ctrl->front_caliper_dbar;
        out_tel->rear_caliper_dbar    = ctrl->rear_caliper_dbar;
        out_tel->ham_latency_us       = ctrl->ham_latency_us;
        out_tel->ham_restart_count    = ctrl->ham_restart_count;
        out_tel->total_crc_errs       = ctrl->ch[0].crc_err_count + ctrl->ch[1].crc_err_count + ctrl->ch[2].crc_err_count;
        out_tel->total_replay_errs    = ctrl->ch[0].replay_err_count + ctrl->ch[1].replay_err_count + ctrl->ch[2].replay_err_count;
        out_tel->total_byzantine_errs = ctrl->ch[0].byzantine_count + ctrl->ch[1].byzantine_count + ctrl->ch[2].byzantine_count;
    }

    ctrl->tick++;
}

void bl_step_scenario_tick(
    bl_controller_t *ctrl,
    const bl_scenario_cfg_t *cfg,
    bl_tick_telemetry_t *out_tel
) {
    static const uint32_t can_ids[BL_SENSOR_COUNT] = {
        BL_CANID_RADAR, BL_CANID_LIDAR, BL_CANID_VISION
    };
    bl_canfd_frame_t frames[BL_SENSOR_COUNT];
    uint8_t inject_ham_crash = 0u;
    uint32_t t = ctrl->tick;
    int i;

    /* Update deterministic lead-obstacle trajectory before sampling sensors */
    switch (cfg->scenario_id) {
        case BL_SCEN_NOMINAL_AEB:
            if (t >= 25u && ctrl->obstacle_speed_mms > 0) {
                ctrl->obstacle_speed_mms = bl_max32(0, ctrl->obstacle_speed_mms - 83); /* 8.3 m/s^2 hard cut-in brake */
            }
            break;
        case BL_SCEN_BYZANTINE_LIDAR:
            if (t >= 25u && ctrl->obstacle_speed_mms > 0) {
                ctrl->obstacle_speed_mms = bl_max32(0, ctrl->obstacle_speed_mms - 62);
            }
            break;
        case BL_SCEN_CANFD_ATTACK:
            if (t >= 20u && ctrl->obstacle_speed_mms > 0) {
                ctrl->obstacle_speed_mms = bl_max32(0, ctrl->obstacle_speed_mms - 72);
            }
            break;
        case BL_SCEN_HAM_CRASH:
            if (t >= 25u && ctrl->obstacle_speed_mms > 0) {
                ctrl->obstacle_speed_mms = bl_max32(0, ctrl->obstacle_speed_mms - 80);
            }
            break;
        case BL_SCEN_DUAL_BLIND_MRM:
        default:
            /* Lead car cruises slowly ahead while sensors blind */
            if (t >= 180u && ctrl->obstacle_speed_mms > 4000) {
                ctrl->obstacle_speed_mms = bl_max32(4000, ctrl->obstacle_speed_mms - 30);
            }
            break;
    }

    /* Synthesize 3 ISO 11898-1 CAN-FD frames with authentic fault injection */
    for (i = 0; i < BL_SENSOR_COUNT; ++i) {
        bl_sensor_sample_t s;
        int32_t gap = bl_max32(0, ctrl->true_gap_mm + bl_sensor_noise_mm(t, (uint32_t)i));
        int32_t rel_v = ctrl->ego_speed_mms - ctrl->obstacle_speed_mms;
        uint16_t ttc = 0xFFFFu;
        if (rel_v > 500) {
            int64_t ttc64 = ((int64_t)gap * 1000) / (int64_t)rel_v;
            ttc = (ttc64 > 65000) ? 65000u : (uint16_t)ttc64;
        }

        memset(&s, 0, sizeof(s));
        s.distance_mm    = gap;
        s.rel_speed_mms  = rel_v;
        s.ttc_ms         = ttc;
        s.confidence_pct = (uint8_t)(95u - (uint8_t)(i * 2u));
        s.sensor_id      = (uint8_t)i;
        s.alive_counter  = (uint8_t)(t & 0x0Fu);
        s.flags          = 0u;

        if (cfg->fault_enabled != 0u) {
            /* Scenario 1: Byzantine LiDAR Spoof / Rain Occlusion (false clear-road 185m+) */
            if (cfg->scenario_id == BL_SCEN_BYZANTINE_LIDAR && i == BL_SENSOR_LIDAR && t >= 45u) {
                s.distance_mm = bl_min32(BL_MAX_VALID_DIST_MM, gap + 118000);
                s.confidence_pct = 89u; /* Valid CRC & high fake confidence: only TMR catches it! */
            }
            /* Scenario 2: CAN-FD Replay Attack on Radar after EMI burst (replays last valid alive=13 from t=29) */
            if (cfg->scenario_id == BL_SCEN_CANFD_ATTACK && i == BL_SENSOR_RADAR && t >= 46u && t <= 135u) {
                s.distance_mm    = 65000;
                s.alive_counter  = 13u; /* Frozen duplicate of t=29 alive counter (29 & 0x0F == 13) */
                s.confidence_pct = 96u;
            }
            /* Scenario 4: Dual-Sensor Blindness (LiDAR fog at t=45, Vision glare at t=95) */
            if (cfg->scenario_id == BL_SCEN_DUAL_BLIND_MRM) {
                if (i == BL_SENSOR_LIDAR && t >= 45u) {
                    s.confidence_pct = 24u;
                    s.distance_mm = 195000;
                }
                if (i == BL_SENSOR_VISION && t >= 95u) {
                    s.confidence_pct = 18u;
                    s.distance_mm = 210000;
                }
            }
        }

        bl_canfd_pack(&frames[i], can_ids[i], &s);

        /* Scenario 2: EMI bit-flip corruption on Radar CAN-FD payload after CRC pack (t=30..45) */
        if (cfg->fault_enabled != 0u &&
            cfg->scenario_id == BL_SCEN_CANFD_ATTACK &&
            i == BL_SENSOR_RADAR &&
            t >= 30u && t <= 45u) {
            frames[i].payload[2] ^= 0x5Au; /* Corrupt payload bits => CRC-16 detects immediately */
        }
    }

    /* Scenario 3: Primary Voter Fatal Crash -> QNX HAM Sub-15 ms Hot Restart */
    if (cfg->fault_enabled != 0u && cfg->scenario_id == BL_SCEN_HAM_CRASH && t == 110u) {
        inject_ham_crash = 1u;
    }

    bl_step_frames(ctrl, frames, inject_ham_crash, out_tel);
}

const char *bl_state_name(bl_safety_state_t st) {
    switch (st) {
        case BL_STATE_NORMAL:               return "NORMAL";
        case BL_STATE_DEGRADED_2OF3:        return "DEGRADED_2OF3";
        case BL_STATE_FAIL_OPERATIONAL_MRM: return "FAIL_OPERATIONAL_MRM";
        case BL_STATE_EMERGENCY_STOP:       return "EMERGENCY_STOP";
        default:                            return "UNKNOWN";
    }
}

const char *bl_vote_mode_name(bl_vote_mode_t vm) {
    switch (vm) {
        case BL_VOTE_3OF3_OK:     return "3OF3_MEDIAN";
        case BL_VOTE_2OF3_OK:     return "2OF3_CONSENSUS";
        case BL_VOTE_DISAGREE:    return "DISAGREE_MRM";
        case BL_VOTE_QUORUM_LOST: return "QUORUM_LOST_MRM";
        case BL_VOTE_HAM_HOLD:    return "HAM_RESTART_HOLD";
        default:                  return "UNKNOWN";
    }
}

const char *bl_scenario_slug(bl_scenario_id_t id) {
    switch (id) {
        case BL_SCEN_NOMINAL_AEB:     return "nominal-aeb";
        case BL_SCEN_BYZANTINE_LIDAR: return "byzantine-lidar";
        case BL_SCEN_CANFD_ATTACK:    return "canfd-attack";
        case BL_SCEN_HAM_CRASH:       return "ham-crash";
        case BL_SCEN_DUAL_BLIND_MRM:  return "dual-blind-mrm";
        default:                      return "unknown";
    }
}
