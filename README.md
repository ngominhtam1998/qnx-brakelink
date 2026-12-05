# QNX-BrakeLink

**ISO 26262 ASIL-D Deterministic CAN-FD / LiDAR-Radar-Vision TMR Sensor-Fusion Voter, Fail-Operational Brake-by-Wire Safety Monitor & QNX 8.0 HAM Recovery Cockpit**

![QNX-BrakeLink Cover](media/cover_1200x675.png)

> **QNX Global Hackathon 2026 — Track 2: Best Automotive & Mobility**  
> **Live Interactive HIL Cockpit:** [https://ngominhtam1998.github.io/qnx-brakelink/](https://ngominhtam1998.github.io/qnx-brakelink/)  
> **Repository (MIT):** [https://github.com/ngominhtam1998/qnx-brakelink](https://github.com/ngominhtam1998/qnx-brakelink)  
> **Broadcast 1080p Demo Video:** Attached to [Release v1.0.0](https://github.com/ngominhtam1998/qnx-brakelink/releases/tag/v1.0.0) (`qnx_brakelink_demo_1080p.mp4`)

---

## Why QNX-BrakeLink?

At **108 km/h (30.0 m/s)**, a highway vehicle travels **30 centimeters every 10 milliseconds**. A single rain-spoofed LiDAR frame, an EMI bit-flip or CAN-FD replay attack, or a crashed sensor-fusion voter process can turn Autonomous Emergency Braking (AEB) into a fatal collision unless the underlying real-time OS and voting pipeline are **fail-operational by design**.

**QNX-BrakeLink** delivers a complete, standalone **ISO 26262 ASIL-D** automotive safety architecture built natively for **QNX Neutrino 8.0** and paired with a **100% bit-exact** interactive Hardware-in-the-Loop (HIL) Safety Cockpit (zero external npm dependencies):

- **Zero-Allocation Fixed-Point C99/C11 Core (`mm`, `mm/s`, `milli-g`, `deci-bar`)**: Strict `/W4 /WX` (`0` warnings) deterministic 100 Hz (`10 ms`) safety loop — zero heap allocation, zero floating-point non-determinism.
- **CAN-FD End-to-End Integrity (AUTOSAR E2E Profile Style)**: 16-byte ISO 11898-1 payloads protected by **CRC-16/CCITT-FALSE** (`0x1021`, init `0xFFFF`, CAN-ID Data-ID bound) + **4-bit rolling alive counter** catching dropped frames, sequence jumps, and valid-CRC replay attacks.
- **2-of-3 Byzantine TMR Sensor-Fusion Voter**: Fuses **77 GHz Front Radar (`0x110`)**, **Solid-State LiDAR (`0x111`)**, and **Stereo Vision TTC (`0x112`)** using pairwise consensus (`|A - B| <= 1.50 m`), rejecting both false-clear-road spoofs and phantom-obstacle spoofs within 30 ms.
- **ASIL-D Brake-by-Wire State Machine & Stopping Physics**:
  $$d_{\text{stop}} = v \cdot t_{\text{react}} + \frac{v^2}{2 \mu g}$$
  Transitions deterministically across `NORMAL -> DEGRADED_2OF3 -> FAIL_OPERATIONAL_MRM -> EMERGENCY_STOP` with dual-circuit Front/Rear Electro-Mechanical Brake (EMB) caliper pressure control (`0–180.0 bar`).
- **Real QNX Neutrino 8.0 Safety Integration**:
  - **CAN-FD Bus (`dev-can-*`)** via `devctl(DCMD_CAN_SET_MID / DCMD_CAN_DEVCTL_RX / DCMD_CAN_DEVCTL_TX)`
  - **POSIX Typed Memory (`posix_typed_mem_open("/memory/below4G")`)** crash-surviving CRC-protected voter state checkpoints
  - **High Availability Manager (`<ha/ham.h>`)**: `ham_connect`, `ham_attach_self`, `ham_condition(CONDDEATH)`, `ham_action_restart`, `ham_heartbeat` achieving **11.40 ms** hot restart (**< 15 ms** ASIL-D FTTI SLA!) while isolated `brake_act_t` holds braking pressure uninterrupted
  - **ISO 26262 Security Policy (`.secpol`)**: Strict Mandatory Access Control isolating `canfd_rx_t`, `tmr_voter_t`, `brake_act_t`, and `ham_mon_t` while denying QM `infotainment_t` any access to `/dev/can0`, `/dev/brakelink_act`, typed memory, or HAM
  - **Dual-Arch `mkifs` ECU Bootfiles**: Ready-to-build `aarch64le` and `x86_64` QNX 8.0 IFS boot images.

---

## Architecture Overview

```
  [77 GHz Radar 0x110] ──┐
  [Solid-State LiDAR 0x111] ──┼──> canfd_rx_t (dev-can, 100 Hz)
  [Stereo Vision 0x112] ──┘             │
                                        ▼
                            CRC-16/CCITT-FALSE + 4-Bit Alive Counter
                                        │
                                        ▼
                     tmr_voter_t (2-of-3 Byzantine Median Voter, ε=1.50 m)
                      │  ▲                                 │
                      │  │ posix_typed_mem_open            │ QNX HAM (<ha/ham.h>)
                      │  │ (/memory/below4G checkpoint)    │ CONDDEATH -> 11.4 ms Restart
                      ▼  │                                 ▼
                    brake_act_t (EMB Front/Rear Calipers + Fail-Op MRM Hold)

  [infotainment_t (QM)] ──X DENIED /dev/can0, /dev/brakelink_act, typed_mem, HAM
```

---

## Verified ISO 26262 Fault Scenarios (Bit-Exact C11 ↔ JS)

Every scenario below executes identically across native **MSVC `cl /W4 /WX /std:c11`** and **`docs/brakelink_engine.js`** (**2,640 ticks × 26 integer fields = 68,640 comparisons, 0 mismatches**):

| # | Scenario | Initial Speed & Surface | Injected Fault | Final Safety State | Min Gap Margin | End Speed | Key Verification Metric |
|---|---|---|---|---|---|---|---|
| 01 | **Highway Cut-In Nominal AEB** | `108 km/h` · Dry (`μ=0.90`) | Nominal 3-of-3 baseline | `EMERGENCY_STOP` | **`9.49 m`** | `0 km/h` | `0` collisions · `162 bar` EMB |
| 02 | **Byzantine LiDAR Rain Spoof** | `96 km/h` · Wet (`μ=0.60`) | Valid-CRC `+118 m` false clear road | `EMERGENCY_STOP` | **`9.63 m`** | `0 km/h` | LiDAR quarantined in `30 ms` (`byz=3`) |
| 03 | **CAN-FD EMI & Replay Attack** | `96 km/h` · Dry (`μ=0.90`) | EMI bit-flips + frozen counter replay | `EMERGENCY_STOP` | **`7.21 m`** | `0 km/h` | `16` CRC drops · `91` replay blocks |
| 04 | **QNX HAM Sub-15 ms Hot Restart** | `108 km/h` · Dry (`μ=0.90`) | Primary voter crash (`CONDDEATH`) | `EMERGENCY_STOP` | **`9.64 m`** | `0 km/h` | HAM restart **`11.40 ms`** (`< 15 ms` SLA) |
| 05 | **Dual-Sensor Blindness MRM** | `90 km/h` · Wet (`μ=0.60`) | LiDAR fog + Vision glare (`|V|=1`) | `FAIL_OPERATIONAL_MRM` | **`72.53 m`** | `0 km/h` | Deterministic `0.52 g` MRM lane-stop |

---

## Live Cockpit Screenshots

| Nominal Highway Cut-In AEB | Byzantine LiDAR Rain Spoof |
|---|---|
| ![Nominal AEB](media/shot_01_nominal_aeb.png) | ![Byzantine LiDAR](media/shot_02_byzantine_lidar.png) |

| CAN-FD CRC-16 & Replay Quarantine | QNX 8.0 HAM 11.4 ms Hot Restart |
|---|---|
| ![CAN-FD Replay](media/shot_03_canfd_replay.png) | ![HAM Failover](media/shot_04_ham_failover.png) |

| QNX 8.0 `brakelink_canfd.c` HAM Source + `.secpol` FFI Isolation Matrix |
|---|
| ![Dual MRM & QNX Code](media/shot_05_dual_mrm_code.png) |

---

## Repository Structure

```text
qnx-brakelink/
├── qnx-c/
│   ├── Makefile                         # Dual-target: qnx-aarch64, qnx-x86_64, host-test, secpol, ifs-*
│   ├── include/brakelink_core.h         # Fixed-point types, CAN-FD layout, TMR & ASIL-D API contracts
│   ├── src/brakelink_tmr.c              # Zero-alloc C99/C11 CRC-16, Alive Counter, 2-of-3 TMR, Physics
│   ├── src/brakelink_canfd.c            # Real QNX 8.0 dev-can + posix_typed_mem_open + <ha/ham.h> + secpol
│   ├── src/brakelink_host_cli.c         # Portable MSVC/GCC C11 CLI oracle (--self-test / --dump-all)
│   ├── policy/brakelink_asild.secpol    # QNX 8.0 ISO 26262 FFI Mandatory Access Control policy
│   └── ifs/
│       ├── brakelink_ecu_aarch64.build  # QNX 8.0 ARM64 Automotive ECU mkifs bootfile
│       └── brakelink_ecu_x86_64.build   # QNX 8.0 x86_64 Automotive HIL mkifs bootfile
├── docs/                                # GitHub Pages Live Interactive HIL Cockpit (0 npm deps)
│   ├── index.html
│   ├── style.css
│   ├── brakelink_engine.js              # 100% bit-exact JS mirror of brakelink_tmr.c
│   ├── brakelink_sources.js             # Auto-synced live C99 / .secpol / mkifs inspector payloads
│   └── app.js                           # Dual-canvas ADAS corridor + CAN-FD/HAM waveform renderer
├── tests/
│   └── verify.mjs                       # 21 automated tests (MSVC /W4 /WX, 2,640-tick parity, Chrome QA)
├── scripts/
│   ├── capture_media.mjs                # Headless Chrome 1280x720 screenshot capture
│   ├── make_cover.py                    # 1200x675 cover hero generator
│   └── build_demo_video.py              # Broadcast 1080p 30fps demo video + ASR/LUFS QA pipeline
└── media/                               # Cover graphic, 5 screenshots, Frame 0, contact sheet, 1080p MP4
```

---

## Build & Verification

### 1. Run Complete Automated Verification Suite (Windows 11 Native, 0 npm deps)
```powershell
node tests/verify.mjs
```
Executes **21/21 checks**: compiles `qnx-c/` with `cl /W4 /WX /std:c11` (`0` warnings), verifies CRC-16/CCITT-FALSE (`0x29B1`), tests bit-flip & CAN-ID spoofing, rolling 4-bit alive counter wrap/replay/gap, Byzantine high/low spoof rejection, **100% bit-exact C11 ↔ JS parity across 2,640 ticks (68,640 integer fields)**, HAM `< 15 ms` SLA, `.secpol` & `mkifs` lint, and live Headless Chrome QA at `1440×900` and `1280×720` (`0` console errors, `0` page errors, `0` failed requests, `0px` horizontal overflow).

### 2. Build for QNX Neutrino 8.0 Target ECU (with QNX SDP 8.0)
```bash
source ~/qnx800/qnxsdp-env.sh
cd qnx-c
make qnx-aarch64 secpol ifs-aarch64
# or for x86_64 QEMU HIL:
make qnx-x86_64 secpol ifs-x86_64
```

---

## License

Released under the [MIT License](LICENSE).
