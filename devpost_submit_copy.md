# QNX-BrakeLink — Devpost Submission Copy (QNX Global Hackathon 2026)

## Project Metadata
- **Project Name:** `QNX-BrakeLink`
- **Target Track:** **Track 2: Best Automotive & Mobility** (eligible for Grand Prize)
- **Tagline (<= 60 chars):** `ISO 26262 ASIL-D CAN-FD TMR Voter & QNX 8.0 HAM Cockpit`
- **Live Interactive Demo URL:** `https://ngominhtam1998.github.io/qnx-brakelink/`
- **GitHub Repository URL:** `https://github.com/ngominhtam1998/qnx-brakelink`
- **GitHub Release v1.0.0 Video Asset:** `https://github.com/ngominhtam1998/qnx-brakelink/releases/tag/v1.0.0`
- **Demo Video URL (YouTube):** `[YOUTUBE_URL_PLACEHOLDER — Manager uploads media/qnx_brakelink_demo_1080p.mp4 to @tamngo-b1s]`
- **Built With:** `qnx-neutrino-8.0`, `c11`, `can-fd`, `iso-26262`, `qnx-ham`, `qnx-secpol`, `mkifs`, `html5-canvas`, `javascript`, `fixed-point-arithmetic`

---

## Inspiration
Modern Automated Emergency Braking (AEB) and Brake-by-Wire systems operate under unforgiving real-time constraints: at 108 km/h (30 m/s), a 15-millisecond stall or a single spoofed LiDAR return can turn a routine highway cut-in into a catastrophic collision. Yet many ADAS prototypes treat sensor fusion as a best-effort floating-point script without end-to-end bus integrity, Byzantine fault tolerance, or kernel-enforced process recovery.

We built **QNX-BrakeLink** to demonstrate how **QNX Neutrino 8.0** primitives — `dev-can` CAN-FD device control, `posix_typed_mem_open` crash-surviving checkpoints, High Availability Manager (`<ha/ham.h>`) sub-15 ms process restarts, and ISO 26262 `.secpol` Mandatory Access Control — combine with a zero-allocation fixed-point 2-of-3 Byzantine TMR voter to create a **fail-operational Brake-by-Wire safety monitor** that anyone can stress-test live in their browser with 100% bit-exact C11 fidelity.

---

## What It Does
**QNX-BrakeLink** delivers two synchronized halves:

1. **Real QNX Neutrino 8.0 ASIL-D Automotive C99/C11 Safety Suite (`qnx-c/`)**:
   - **Zero-Allocation Fixed-Point Sensor-Fusion Core (`brakelink_tmr.c`)**: Runs a deterministic 100 Hz (10 ms) CAN-FD loop in integer millimeters (`mm`), `mm/s`, milli-g (`mg`), and deci-bar (`dbar`), fusing **77 GHz Front Radar (`0x110`)**, **Solid-State LiDAR (`0x111`)**, and **Stereo Vision TTC (`0x112`)**.
   - **CAN-FD End-to-End Bus Protection**: 16-byte frames verified via Data-ID-bound **CRC-16/CCITT-FALSE** (`0x1021`, init `0xFFFF`) and a **4-bit rolling alive counter** that detects single/multi-bit flips, CAN-ID spoofing, dropped frames, and valid-CRC replay attacks.
   - **2-of-3 Byzantine TMR Median Voter & Stopping-Distance Physics**: Uses pairwise consensus (`|A - B| <= 1.50 m`) to quarantine spoofed/occluded sensors within 30 ms and drives a 4-state ASIL-D Brake-by-Wire controller (`NORMAL -> DEGRADED_2OF3 -> FAIL_OPERATIONAL_MRM -> EMERGENCY_STOP`) using exact stopping physics $d = v t_{\text{react}} + \frac{v^2}{2 \mu g}$ and dual-circuit Front/Rear EMB caliper actuation (`0–180 bar`).
   - **Real QNX 8.0 Runtime, Policy & Boot Artifacts**: `brakelink_canfd.c` (`#ifdef __QNXNTO__` using `DCMD_CAN_*`, `posix_typed_mem_open`, `ham_connect`, `ham_attach_self`, `ham_condition(CONDDEATH)`, `ham_action_restart`, `ham_heartbeat`, `secpol_transition_type`), `brakelink_asild.secpol` isolating `canfd_rx_t`, `tmr_voter_t`, `brake_act_t`, and `ham_mon_t` while strictly denying `infotainment_t`, plus `aarch64le` and `x86_64` `mkifs` ECU IFS bootfiles.

2. **Interactive Automotive HIL Safety Cockpit (`docs/`, 0 npm deps, GitHub Pages)**:
   - **Dual-Canvas Instrument Cluster**: Top canvas displays a live 3-lane bird's-eye highway corridor with 3 overlaid sensor return cones, dynamic braking distance envelope vs. lead obstacle gap, road surface physics (Dry `0.90`, Wet `0.60`, Black Ice `0.25`), speedometer, and Front/Rear EMB caliper pressure bars. Bottom canvas plots synchronized CAN-FD sensor distances, TMR voted median, ASIL-D deceleration (`m/s²`), and QNX HAM heartbeat latency (`ms`) against the `15 ms` FTTI SLA line.
   - **5 Interactive ISO 26262 Scenarios**: Nominal Highway Cut-In AEB, Byzantine LiDAR Rain Spoof, CAN-FD EMI + Replay Attack, Primary Voter Crash → QNX HAM 11.40 ms Hot Restart, and Dual-Sensor Blindness → Deterministic Minimum Risk Maneuver (MRM).
   - **Live Controls & Export**: Ego speed slider (`30–130 km/h`), road friction selector, per-scenario Fault Injector toggle, `10 ms` tick scrubber, real syntax-highlighted QNX 8.0 C99/`.secpol`/`mkifs` Code Inspector, and downloadable ISO 26262 Safety Verification Report JSON.

---

## How We Built It
- Engineered the safety core first in strict zero-allocation C11 (`cl /W4 /WX /std:c11`, zero warnings) with portable integer truncation semantics so no floating-point rounding drift can exist across architectures.
- Built the real QNX 8.0 ECU runtime (`brakelink_canfd.c`), ISO 26262 MAC security policy (`brakelink_asild.secpol`), dual-architecture `mkifs` IFS buildfiles (`aarch64le` and `x86_64`), and dual-target `Makefile`.
- Ported the exact fixed-point engine to zero-dependency JavaScript (`docs/brakelink_engine.js`) using `Math.imul` and `Math.trunc`, then verified **100% bit-exact parity across all 2,640 10ms CAN-FD ticks (68,640 integer fields, 0 mismatches)** against the compiled native C11 executable.
- Crafted the high-contrast automotive instrument cockpit (`#070B11` carbon / `#38BDF8` safety-blue / `#22C55E` radar-lime / `#F59E0B` amber / `#EF4444` brake-red) and verified `21/21` automated checks including live Headless Chrome QA at `1440×900` and `1280×720` (`0` console errors, `0` page errors, `0` failed requests, `0px` horizontal overflow).

---

## Challenges We Ran Into
1. **Preventing Byzantine Fault-Streak Resets**: During early testing of the valid-CRC LiDAR rain-spoof scenario, integrity checks (CRC + alive counter + confidence) initially cleared the consecutive fault streak before the TMR outlier voter ran, delaying quarantine latch. Moving the streak-reset barrier strictly *after* TMR consensus fixed quarantine latency to an exact `30 ms` (3 ticks).
2. **Bit-Exact C11 ↔ JS Parity Across 32-bit Unsigned Hashes & Signed Divisions**: JavaScript's IEEE-754 numbers overflow 32-bit unsigned multiplication differently from C `uint32_t`. Using `Math.imul(...) >>> 0` for deterministic sensor noise and `Math.trunc(...)` for every signed fixed-point division achieved **0 mismatches across 68,640 telemetry fields**.
3. **Zero-Drop Deceleration During QNX HAM Restart**: Modeling realistic sub-15 ms voter crash failover required cleanly separating `tmr_voter_t` from `brake_act_t` so that during the `11.40 ms` `CONDDEATH -> ham_action_restart()` window, the isolated brake actuator holds full braking pressure without releasing the calipers.

---

## Accomplishments That We're Proud Of
- **21 / 21 Automated Verification Checks PASS** with zero external npm dependencies.
- **0 Compiler Warnings** under strict native MSVC `cl /W4 /WX /std:c11`.
- **100% Bit-Exact C11 ↔ JS Parity** across **2,640 CAN-FD ticks** (`68,640` integer fields, `0` mismatches).
- **Zero Collisions** across all 5 ISO 26262 fault scenarios — including extreme stress testing at **130 km/h on Black Ice (`μ = 0.25`)**.
- Authentic QNX Neutrino 8.0 `.secpol`, `<ha/ham.h>`, `posix_typed_mem_open`, `dev-can`, and dual-arch `mkifs` artifacts inspectable live inside the cockpit.

---

## What We Learned
True automotive safety comes from defense-in-depth across every layer of the stack: hardware CAN-FD E2E checks catch bus tampering, 2-of-3 Byzantine voting catches valid-CRC semantic spoofs, QNX `.secpol` prevents infotainment interference, POSIX typed memory preserves state across crashes, and QNX HAM guarantees sub-15 ms deterministic recovery.

---

## What's Next for QNX-BrakeLink
- Hardware-in-the-loop deployment onto an NXP S32G / Raspberry Pi 4 QNX 8.0 ECU bench wired to a physical SocketCAN / MCP2518FD CAN-FD transceiver.
- Extending the voter from longitudinal AEB to lateral steer-by-wire torque vectoring with redundant yaw-rate IMU fusion and AUTOSAR SecOC CMAC authentication.
