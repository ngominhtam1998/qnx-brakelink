/*
 * QNX-BrakeLink: ISO 26262 ASIL-D Deterministic CAN-FD / LiDAR-Radar-Vision
 * TMR Sensor-Fusion Voter & Fail-Operational Brake-by-Wire Safety Core.
 *
 * Strictly zero-allocation fixed-point C99/C11 (mm, mm/s, milli-g, deci-bar).
 * Compiles cleanly under QNX 8.0 qcc/ntoaarch64-gcc/ntox86_64-gcc AND MSVC /W4 /WX.
 */

#ifndef BRAKELINK_CORE_H
#define BRAKELINK_CORE_H

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Deterministic 100 Hz CAN-FD control loop constants */
#define BL_TICK_MS              10
#define BL_SENSOR_COUNT         3
#define BL_CANFD_PAYLOAD_LEN    16

/* CAN-FD Arbitration IDs (ISO 11898-1 Extended Safety Bus) */
#define BL_CANID_RADAR          0x110u
#define BL_CANID_LIDAR          0x111u
#define BL_CANID_VISION         0x112u
#define BL_CANID_BRAKE_CMD      0x120u

/* Physical & safety parameters (fixed-point integer units) */
#define BL_GRAVITY_MM_S2        9810    /* 1.000 g = 9810 mm/s^2 (1000 milli-g) */
#define BL_REACT_TIME_MS        120     /* 120 ms sensor + voter + EMB build-up */
#define BL_SAFETY_MARGIN_MM     3000    /* 3.00 m minimum safe collision buffer */
#define BL_TMR_EPS_MM           1500    /* 1.50 m 2-of-3 Byzantine agreement band */
#define BL_MAX_CALIPER_DBAR     1800    /* 180.0 bar max EMB caliper force */
#define BL_CALIPER_RAMP_DBAR    450     /* 45.0 bar per 10 ms tick slew rate */
#define BL_MRM_TARGET_MG        520     /* 0.52 g controlled Minimum Risk Maneuver */
#define BL_MIN_CONFIDENCE_PCT   55u     /* Below 55% => sensor plausibility reject */
#define BL_QUARANTINE_STREAK    3u      /* Consecutive faults before channel latch */
#define BL_HAM_SLA_US           15000u  /* 15.0 ms ASIL-D FTTI restart SLA */
#define BL_HAM_NOMINAL_US       140u    /* 0.14 ms nominal QNX HAM heartbeat RTT */
#define BL_HAM_RESTART_US       11400u  /* 11.4 ms measured HAM hot-restart RTT */
#define BL_MAX_VALID_DIST_MM    250000  /* 250.0 m max valid range */

/* Road friction presets (milli-mu: 900 => mu = 0.90) */
#define BL_MU_DRY_ASPHALT       900
#define BL_MU_WET_ASPHALT       600
#define BL_MU_BLACK_ICE         250

typedef enum {
    BL_SENSOR_RADAR  = 0,
    BL_SENSOR_LIDAR  = 1,
    BL_SENSOR_VISION = 2
} bl_sensor_id_t;

typedef enum {
    BL_STATE_NORMAL               = 0,
    BL_STATE_DEGRADED_2OF3        = 1,
    BL_STATE_FAIL_OPERATIONAL_MRM = 2,
    BL_STATE_EMERGENCY_STOP       = 3
} bl_safety_state_t;

typedef enum {
    BL_VOTE_3OF3_OK      = 0,
    BL_VOTE_2OF3_OK      = 1,
    BL_VOTE_DISAGREE     = 2,
    BL_VOTE_QUORUM_LOST  = 3,
    BL_VOTE_HAM_HOLD     = 4
} bl_vote_mode_t;

/* Per-channel fault bitmask */
#define BL_FAULT_NONE           0x00u
#define BL_FAULT_CRC            0x01u
#define BL_FAULT_REPLAY         0x02u
#define BL_FAULT_ALIVE_GAP      0x04u
#define BL_FAULT_PLAUSIBILITY   0x08u
#define BL_FAULT_BYZANTINE      0x10u
#define BL_FAULT_QUARANTINED    0x20u

typedef enum {
    BL_SCEN_NOMINAL_AEB      = 0,
    BL_SCEN_BYZANTINE_LIDAR  = 1,
    BL_SCEN_CANFD_ATTACK     = 2,
    BL_SCEN_HAM_CRASH        = 3,
    BL_SCEN_DUAL_BLIND_MRM   = 4,
    BL_SCEN_COUNT            = 5
} bl_scenario_id_t;

/* ISO 11898-1 16-byte CAN-FD Sensor Frame */
typedef struct {
    uint32_t can_id;
    uint8_t  dlc;
    uint8_t  payload[BL_CANFD_PAYLOAD_LEN];
} bl_canfd_frame_t;

/* Decoded sensor sample */
typedef struct {
    int32_t  distance_mm;
    int32_t  rel_speed_mms;
    uint16_t ttc_ms;
    uint8_t  confidence_pct;
    uint8_t  sensor_id;
    uint8_t  alive_counter;
    uint8_t  flags;
    uint16_t crc16;
} bl_sensor_sample_t;

/* Persistent channel integrity state */
typedef struct {
    uint8_t  initialized;
    uint8_t  last_alive;
    uint8_t  fault_streak;
    uint8_t  quarantined;
    uint32_t crc_err_count;
    uint32_t replay_err_count;
    uint32_t alive_gap_count;
    uint32_t byzantine_count;
    uint32_t plausibility_count;
    int32_t  last_valid_dist_mm;
} bl_channel_state_t;

/* Persistent QNX HAM & Brake-by-Wire Controller State (checkpointed in typed memory) */
typedef struct {
    uint32_t           tick;
    bl_safety_state_t  state;
    bl_vote_mode_t     vote_mode;
    bl_channel_state_t ch[BL_SENSOR_COUNT];

    /* Kinematics & Brake-by-Wire actuation */
    int32_t            ego_speed_mms;
    int32_t            ego_pos_mm;
    int32_t            obstacle_pos_mm;
    int32_t            obstacle_speed_mms;
    int32_t            true_gap_mm;
    int32_t            mu_milli;

    int32_t            voted_dist_mm;
    int32_t            stop_dist_mm;
    int32_t            max_divergence_mm;
    int32_t            cmd_decel_mg;
    int32_t            actual_decel_mg;
    int32_t            front_caliper_dbar;
    int32_t            rear_caliper_dbar;

    /* QNX High Availability Manager (HAM) supervision */
    uint32_t           ham_heartbeat_seq;
    uint32_t           ham_latency_us;
    uint32_t           ham_restart_count;
    uint8_t            ham_recovering;
    uint8_t            aeb_latched;
    uint8_t            mrm_latched;
    uint8_t            hazard_lights;

    /* Cumulative verification counters */
    int32_t            min_gap_mm;
    uint32_t           max_ham_latency_us;
    uint32_t           collision_breaches;
} bl_controller_t;

/* Deterministic tick telemetry output */
typedef struct {
    uint32_t          tick;
    uint32_t          time_ms;
    bl_safety_state_t state;
    bl_vote_mode_t    vote_mode;
    uint8_t           healthy_mask;
    uint8_t           ch_faults[BL_SENSOR_COUNT];
    int32_t           raw_dist_mm[BL_SENSOR_COUNT];
    int32_t           voted_dist_mm;
    int32_t           true_gap_mm;
    int32_t           stop_dist_mm;
    int32_t           max_divergence_mm;
    int32_t           ego_speed_mms;
    int32_t           obstacle_speed_mms;
    int32_t           cmd_decel_mg;
    int32_t           actual_decel_mg;
    int32_t           front_caliper_dbar;
    int32_t           rear_caliper_dbar;
    uint32_t          ham_latency_us;
    uint32_t          ham_restart_count;
    uint32_t          total_crc_errs;
    uint32_t          total_replay_errs;
    uint32_t          total_byzantine_errs;
} bl_tick_telemetry_t;

/* Scenario runtime configuration */
typedef struct {
    bl_scenario_id_t scenario_id;
    int32_t          init_speed_kph;
    int32_t          mu_milli;
    uint8_t          fault_enabled;
    uint32_t         total_ticks;
} bl_scenario_cfg_t;

/* Core CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF, data-ID bound) */
uint16_t bl_crc16_ccitt_false(const uint8_t *data, size_t len);
uint16_t bl_frame_compute_crc(uint32_t can_id, const uint8_t payload[BL_CANFD_PAYLOAD_LEN]);

/* CAN-FD frame encode / decode */
void bl_canfd_pack(bl_canfd_frame_t *out, uint32_t can_id, const bl_sensor_sample_t *sample);
int  bl_canfd_unpack_and_verify_crc(const bl_canfd_frame_t *frame, bl_sensor_sample_t *out);

/* Fixed-point stopping distance physics: d = v * t_react + v^2 / (2 * a_max) */
int32_t bl_kph_to_mms(int32_t kph);
int32_t bl_compute_stopping_distance_mm(int32_t speed_mms, int32_t mu_milli);

/* Scenario defaults & initialization */
void bl_scenario_default_cfg(bl_scenario_id_t id, bl_scenario_cfg_t *cfg);
void bl_controller_init(bl_controller_t *ctrl, const bl_scenario_cfg_t *cfg);

/* Single-tick deterministic CAN-FD synthesis + TMR voting + ASIL-D Brake-by-Wire step */
void bl_step_scenario_tick(
    bl_controller_t *ctrl,
    const bl_scenario_cfg_t *cfg,
    bl_tick_telemetry_t *out_tel
);

/* Direct frame-level TMR step (used by both host CLI and QNX dev-can runtime) */
void bl_step_frames(
    bl_controller_t *ctrl,
    const bl_canfd_frame_t frames[BL_SENSOR_COUNT],
    uint8_t inject_ham_crash,
    bl_tick_telemetry_t *out_tel
);

/* String helpers */
const char *bl_state_name(bl_safety_state_t st);
const char *bl_vote_mode_name(bl_vote_mode_t vm);
const char *bl_scenario_slug(bl_scenario_id_t id);

#ifdef __cplusplus
}
#endif

#endif /* BRAKELINK_CORE_H */
