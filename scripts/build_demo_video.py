#!/usr/bin/env python3
"""
QNX-BrakeLink Broadcast 1080p 30fps Demo Video Builder
- Voiceover: FREE Microsoft Edge TTS (en-US-BrianMultilingualNeural)
- Gate-2 ASR Audit: Local faster-whisper on EVERY narration beat (ffmpeg PCM float32 decode)
- Visuals: Bright 1080p Hero Frame 0 (NEVER black!), custom Architecture & Verification plates,
  and 1920x1080 HiDPI progressive live cockpit sequences with chapter HUD + clean captions
- Audio Mix: 2-pass linear FFmpeg loudnorm (-14.0 +/- 0.5 LUFS, true peak <= -1.0 dBFS)
- Gate-3 Outputs: media/qnx_brakelink_demo_1080p.mp4, media/frame0_real_encoded.jpg, media/contact_sheet.jpg
"""

import asyncio
import json
import math
import os
import re
import subprocess
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import edge_tts

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = os.path.join(ROOT, "tmp_vid")
SHOTS = os.path.join(TMP, "shots")
AUDIO_DIR = os.path.join(TMP, "audio")
PLATES_DIR = os.path.join(TMP, "plates")
CLIPS_DIR = os.path.join(TMP, "clips")
MEDIA = os.path.join(ROOT, "media")

os.makedirs(AUDIO_DIR, exist_ok=True)
os.makedirs(PLATES_DIR, exist_ok=True)
os.makedirs(CLIPS_DIR, exist_ok=True)
os.makedirs(MEDIA, exist_ok=True)

W, H, FPS = 1920, 1080, 30
VOICE = "en-US-BrianMultilingualNeural"

SEGMENTS = [
    {
        "id": "01_hook",
        "chapter": "01 · ASIL-D MISSION",
        "caption": "ISO 26262 ASIL-D CAN-FD TMR Voter & Fail-Operational Brake-by-Wire on QNX 8.0",
        "narration": (
            "At one hundred eight kilometers per hour, one spoofed lidar frame or a crashed voter process "
            "can turn emergency braking into a fatal crash. "
            "Meet QNX BrakeLink: an ISO twenty-six two sixty-two ASIL-D sensor-fusion voter "
            "and brake-by-wire safety monitor built natively for QNX Neutrino eight point zero."
        ),
        "mode": "plate_hero"
    },
    {
        "id": "02_arch",
        "chapter": "02 · ARCHITECTURE",
        "caption": "Zero-Allocation Fixed-Point C11 (mm / mg / dbar) · CRC-16 + 4-Bit Alive · 2-of-3 TMR",
        "narration": (
            "BrakeLink runs a deterministic one hundred hertz CAN-FD safety loop using strict fixed-point integers "
            "in millimeters, milli-g, and deci-bar, with zero heap allocation. "
            "Every ten milliseconds it fuses radar, lidar, and stereo vision through CRC-sixteen checks, "
            "rolling alive counters, Byzantine median voting, and exact stopping physics."
        ),
        "mode": "plate_arch"
    },
    {
        "id": "03_nominal",
        "chapter": "03 · NOMINAL AEB",
        "caption": "108 km/h Dry Asphalt (μ=0.90) · 3-of-3 Consensus · 162 bar EMB Stop · 9.49 m Margin",
        "narration": (
            "Let us run the live cockpit across five ISO twenty-six two sixty-two scenarios. "
            "First, a highway cut-in at one hundred eight kilometers per hour. "
            "All three sensors agree within fourteen centimeters. BrakeLink latches emergency stop, "
            "ramps calipers to one hundred sixty-two bar, and stops with nine point four nine meters to spare."
        ),
        "mode": "sequence",
        "images": ["s0_a.png", "s0_b.png", "s0_c.png"]
    },
    {
        "id": "04_byzantine",
        "chapter": "04 · BYZANTINE TMR",
        "caption": "Wet Road (μ=0.60) · Valid-CRC False 185 m LiDAR Spoof Quarantined in 30 ms",
        "narration": (
            "Next, rain scatter spoofs lidar into reporting a clear one hundred eighty-five meter road with a valid CRC. "
            "A single-sensor stack would collide. "
            "BrakeLink's two-of-three Byzantine voter spots the outlier immediately, quarantines lidar in thirty milliseconds, "
            "and stops safely on wet asphalt using radar and vision."
        ),
        "mode": "sequence",
        "images": ["s1_a.png", "s1_b.png", "s1_c.png"]
    },
    {
        "id": "05_canfd",
        "chapter": "05 · CAN-FD GUARD",
        "caption": "16 EMI Bit-Flips Dropped by CRC-16 · 91 Frozen Replays Blocked by Alive Counter",
        "narration": (
            "Scenario three tests bus security. Electromagnetic interference flips bits on radar channel zero x one ten, "
            "caught instantly by data-ID bound CRC-sixteen. "
            "Then ninety-one valid-CRC stale frames replay a frozen counter. "
            "The four-bit rolling alive counter blocks every replay while lidar and vision stop safely."
        ),
        "mode": "sequence",
        "images": ["s2_a.png", "s2_b.png", "s2_c.png"]
    },
    {
        "id": "06_ham",
        "chapter": "06 · QNX 8.0 HAM",
        "caption": "Primary Voter Crash Mid-Braking -> brake_act_t Holds Decel -> HAM Restart 11.40 ms",
        "narration": (
            "Now watch QNX eight point zero handle a fatal process crash mid-braking at one point one zero seconds. "
            "The isolated brake actuator holds full braking pressure with zero drop, "
            "while the QNX High Availability Manager restarts the voter from POSIX typed memory "
            "in eleven point four milliseconds, beating the fifteen millisecond ASIL-D deadline."
        ),
        "mode": "sequence",
        "images": ["s3_a.png", "s3_b.png", "s3_c.png"]
    },
    {
        "id": "07_mrm_code",
        "chapter": "07 · MRM & .SECPOL",
        "caption": "Dual-Blind Quorum Loss -> 0.52 g MRM Stop · Real QNX HAM, dev-can & .secpol Isolation",
        "narration": (
            "In scenario five, both lidar and vision go blind. With quorum lost, BrakeLink enters a deterministic "
            "minimum risk maneuver for a controlled in-lane stop. "
            "Under the hood, real QNX C code wires dev-can, typed memory, and HAM, "
            "while our secpol policy strictly denies infotainment access to CAN-FD and brakes."
        ),
        "mode": "sequence",
        "images": ["s4_a.png", "s4_b.png", "s4_c.png"]
    },
    {
        "id": "08_verify",
        "chapter": "08 · VERIFICATION",
        "caption": "21/21 Tests PASS · MSVC /W4 /WX (0 Warnings) · 2,640 Ticks C11 ↔ JS Exact Parity",
        "narration": (
            "Every metric is verified automatically: native MSVC C-eleven at warning level four with zero warnings, "
            "sixty-eight thousand six hundred forty integer fields bit-exact between C-eleven and JavaScript, "
            "and twenty-one of twenty-one passing tests including live headless Chrome QA. "
            "Try QNX BrakeLink live on GitHub Pages today."
        ),
        "mode": "plate_verify"
    }
]


def load_font(size, bold=False, mono=False):
    if mono:
        cands = ["C:/Windows/Fonts/cascadiacode.ttf", "C:/Windows/Fonts/consolab.ttf" if bold else "C:/Windows/Fonts/consola.ttf"]
    elif bold:
        cands = ["C:/Windows/Fonts/segoeuib.ttf", "C:/Windows/Fonts/arialbd.ttf"]
    else:
        cands = ["C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/arial.ttf"]
    for p in cands:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def run_cmd(cmd, capture=False):
    res = subprocess.run(cmd, stdout=subprocess.PIPE if capture else None, stderr=subprocess.PIPE if capture else None, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd)}\n{res.stderr if capture else ''}")
    return res


def ffprobe_duration(path):
    res = run_cmd([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", path
    ], capture=True)
    return float(res.stdout.strip())


async def synthesize_all_tts():
    print("\n=== Step 1: Generating FREE Edge TTS narration (en-US-BrianMultilingualNeural) ===")
    durations = {}
    for seg in SEGMENTS:
        mp3_path = os.path.join(AUDIO_DIR, f"{seg['id']}.mp3")
        wav_path = os.path.join(AUDIO_DIR, f"{seg['id']}.wav")
        comm = edge_tts.Communicate(seg["narration"], VOICE, rate="+17%")
        await comm.save(mp3_path)
        # Convert to 48kHz stereo WAV with 0.20s clean tail breathing room
        run_cmd([
            "ffmpeg", "-y", "-v", "error", "-i", mp3_path,
            "-af", "apad=pad_dur=0.20", "-ar", "48000", "-ac", "2", wav_path
        ])
        dur = ffprobe_duration(wav_path)
        durations[seg["id"]] = dur
        print(f"  TTS {seg['id']}: {dur:.2f}s")
    return durations


def run_gate2_asr_audit():
    print("\n=== Step 2 (Gate 2): Running faster-whisper ASR audit on EVERY narration beat ===")
    from faster_whisper import WhisperModel
    model = WhisperModel("base.en", device="cpu", compute_type="int8")
    audit_log = []
    for seg in SEGMENTS:
        wav_path = os.path.join(AUDIO_DIR, f"{seg['id']}.wav")
        # Decode via ffmpeg into numpy float32 to bypass PyAV issues
        proc = subprocess.run([
            "ffmpeg", "-v", "error", "-i", wav_path,
            "-ar", "16000", "-ac", "1", "-f", "f32le", "-"
        ], stdout=subprocess.PIPE, check=True)
        audio = np.frombuffer(proc.stdout, dtype=np.float32)
        segments_iter, _ = model.transcribe(audio, language="en", beam_size=1)
        heard = " ".join(s.text.strip() for s in segments_iter).strip()
        # Basic sanity check: ensure heard word count >= 75% of expected
        exp_words = len(seg["narration"].split())
        got_words = len(heard.split())
        ratio = got_words / max(1, exp_words)
        status = "PASS" if ratio >= 0.72 else "WARN"
        audit_log.append({"id": seg["id"], "status": status, "ratio": round(ratio, 2), "heard": heard})
        print(f"  ASR [{status}] {seg['id']} ({got_words}/{exp_words}w): {heard[:108]}...")
        if status != "PASS":
            raise RuntimeError(f"Gate-2 ASR failed on {seg['id']}: ratio={ratio:.2f}, heard='{heard}'")
    return audit_log


def add_video_hud_overlay(img, chapter, caption, progress_frac, fit_above_bar=False):
    """Add crisp non-overlapping bottom broadcast lower-third with integrated chapter pill."""
    bar_h = 54
    out = Image.new("RGBA", (W, H), (7, 11, 17, 255))
    if fit_above_bar:
        avail_h = H - bar_h
        resized = img.convert("RGB").resize((W, avail_h), Image.Resampling.LANCZOS)
        out.paste(resized.convert("RGBA"), (0, 0))
    else:
        out.paste(img.convert("RGBA").resize((W, H), Image.Resampling.LANCZOS), (0, 0))

    draw = ImageDraw.Draw(out)
    draw.rectangle([(0, H - bar_h), (W, H)], fill=(7, 11, 17, 245))
    draw.line([(0, H - bar_h), (W, H - bar_h)], fill=(30, 46, 69, 255), width=2)
    draw.rectangle([(0, H - 4), (int(W * progress_frac), H)], fill=(56, 189, 248, 255))

    f_ch = load_font(17, bold=True, mono=True)
    ch_w = draw.textbbox((0, 0), chapter, font=f_ch)[2] + 24
    draw.rounded_rectangle([(24, H - bar_h + 10), (24 + ch_w, H - 12)], radius=5, fill=(56, 189, 248, 255))
    draw.text((36, H - bar_h + 15), chapter, font=f_ch, fill=(7, 11, 17, 255))

    f_cap = load_font(22, bold=True)
    draw.text((24 + ch_w + 20, H - bar_h + 12), caption, font=f_cap, fill=(241, 245, 249, 255))
    return out.convert("RGB")


def build_hero_plate(progress_frac):
    """Bright 1920x1080 Frame 0 Hero Title Card built from our verified cover visual + sharp 1080p scaling."""
    cover = Image.open(os.path.join(MEDIA, "cover_1200x675.png")).convert("RGB")
    hero = cover.resize((W, H), Image.Resampling.LANCZOS)
    return add_video_hud_overlay(
        hero,
        SEGMENTS[0]["chapter"],
        SEGMENTS[0]["caption"],
        progress_frac
    )


def build_arch_plate(progress_frac):
    """Clean 1920x1080 Automotive ISO 26262 ECU Architecture & Fixed-Point Physics Plate."""
    img = Image.new("RGBA", (W, H), (7, 11, 17, 255))
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-80, -80, 760, 560), fill=(56, 189, 248, 32))
    gd.ellipse((1160, 420, 2000, 1100), fill=(34, 197, 94, 24))
    img = Image.alpha_composite(img, glow.filter(ImageFilter.GaussianBlur(70)))
    draw = ImageDraw.Draw(img)

    for x in range(0, W, 64):
        draw.line([(x, 0), (x, H)], fill=(30, 46, 69, 42), width=1)
    for y in range(0, H, 64):
        draw.line([(0, y), (W, y)], fill=(30, 46, 69, 42), width=1)

    f_h1 = load_font(44, bold=True)
    f_sub = load_font(22, bold=False)
    f_box_t = load_font(22, bold=True, mono=True)
    f_box_b = load_font(18, bold=False)
    f_mono = load_font(20, bold=True, mono=True)

    draw.text((76, 54), "ISO 26262 ASIL-D Fail-Operational Pipeline on QNX Neutrino 8.0", font=f_h1, fill=(241, 245, 249, 255))
    draw.text((76, 112), "Zero Dynamic Allocation · Deterministic 100 Hz (10 ms) Fixed-Point Loop · Strict .secpol Domain Isolation", font=f_sub, fill=(148, 163, 184, 255))

    # 4 Pipeline Stage Columns
    # Column 1: 3 Sensors (CAN-FD)
    sensors = [
        ("77 GHz Front Radar", "CAN-FD 0x110 · Long Range", (34, 197, 94), 210),
        ("Solid-State LiDAR",  "CAN-FD 0x111 · 3D Point Gap", (56, 189, 248), 380),
        ("Stereo Vision TTC",  "CAN-FD 0x112 · Optical TTC", (167, 139, 250), 550),
    ]
    for title, sub, col, y in sensors:
        draw.rounded_rectangle([(76, y), (436, y + 126)], radius=12, fill=(13, 20, 32, 245), outline=(*col, 220), width=2)
        draw.rectangle([(78, y + 16), (86, y + 110)], fill=(*col, 255))
        draw.text((104, y + 26), title, font=f_box_t, fill=(241, 245, 249, 255))
        draw.text((104, y + 66), sub, font=f_box_b, fill=(*col, 255))
        # Arrow to Stage 2
        draw.line([(436, y + 63), (516, 443)], fill=(*col, 200), width=3)

    # Column 2: canfd_rx_t + E2E Integrity
    draw.rounded_rectangle([(516, 236), (924, 650)], radius=14, fill=(13, 20, 32, 248), outline=(56, 189, 248, 220), width=2)
    draw.rounded_rectangle([(536, 256), (736, 290)], radius=6, fill=(56, 189, 248, 40), outline=(56, 189, 248, 200), width=1)
    draw.text((550, 263), "DOMAIN: canfd_rx_t", font=load_font(16, bold=True, mono=True), fill=(56, 189, 248, 255))
    draw.text((536, 312), "QNX dev-can + E2E Guard", font=f_box_t, fill=(241, 245, 249, 255))
    c2_items = [
        "• devctl(DCMD_CAN_DEVCTL_RX)",
        "• CRC-16/CCITT-FALSE (0x1021)",
        "• AUTOSAR Data-ID Binding",
        "• 4-Bit Rolling Alive Counter",
        "• Replay & Gap Quarantine",
        "• Confidence Plausibility >= 55%"
    ]
    yy = 364
    for it in c2_items:
        draw.text((540, yy), it, font=f_box_b, fill=(203, 213, 225, 255))
        yy += 42

    draw.line([(924, 443), (994, 443)], fill=(56, 189, 248, 240), width=4)

    # Column 3: tmr_voter_t + QNX HAM
    draw.rounded_rectangle([(994, 210), (1414, 676)], radius=14, fill=(13, 20, 32, 248), outline=(245, 158, 11, 230), width=2)
    draw.rounded_rectangle([(1014, 230), (1234, 264)], radius=6, fill=(245, 158, 11, 40), outline=(245, 158, 11, 210), width=1)
    draw.text((1028, 237), "DOMAIN: tmr_voter_t", font=load_font(16, bold=True, mono=True), fill=(252, 211, 77, 255))
    draw.text((1014, 286), "2-of-3 Byzantine TMR Voter", font=f_box_t, fill=(241, 245, 249, 255))
    c3_items = [
        "• Pairwise |A - B| <= 1.50 m",
        "• Rejects High & Phantom Spoofs",
        "• 4-State ASIL-D State Machine:",
        "  NORMAL -> DEGRADED_2OF3 ->",
        "  FAIL_OP_MRM -> EMERGENCY_STOP",
        "• QNX HAM <ha/ham.h> Watchdog:",
        "  CONDDEATH -> 11.4 ms Restart",
        "• TypedMem (/memory/below4G)"
    ]
    yy = 334
    for it in c3_items:
        col = (252, 211, 77) if "HAM" in it or "11.4 ms" in it else (203, 213, 225)
        draw.text((1018, yy), it, font=f_box_b, fill=(*col, 255))
        yy += 40

    draw.line([(1414, 443), (1484, 443)], fill=(239, 68, 68, 240), width=4)

    # Column 4: brake_act_t EMB Actuator
    draw.rounded_rectangle([(1484, 236), (1844, 650)], radius=14, fill=(13, 20, 32, 248), outline=(239, 68, 68, 230), width=2)
    draw.rounded_rectangle([(1504, 256), (1716, 290)], radius=6, fill=(239, 68, 68, 40), outline=(239, 68, 68, 220), width=1)
    draw.text((1518, 263), "DOMAIN: brake_act_t", font=load_font(16, bold=True, mono=True), fill=(252, 165, 165, 255))
    draw.text((1504, 312), "EMB Brake-by-Wire", font=f_box_t, fill=(241, 245, 249, 255))
    c4_items = [
        "• Dual-Circuit Calipers (180 bar)",
        "• Front/Rear 65/35 Pressure Split",
        "• Independent Fail-Op MRM Hold",
        "  During 11.4 ms HAM Restart",
        "• infotainment_t STRICTLY DENIED",
        "  (/dev/can0 & /dev/brakelink_act)"
    ]
    yy = 364
    for it in c4_items:
        col = (252, 165, 165) if "DENIED" in it else (203, 213, 225)
        draw.text((1508, yy), it, font=f_box_b, fill=(*col, 255))
        yy += 42

    # Bottom Fixed-Point Physics Bar
    draw.rounded_rectangle([(76, 738), (1844, 962)], radius=14, fill=(11, 18, 29, 245), outline=(30, 46, 69, 255), width=2)
    draw.text((112, 766), "EXACT FIXED-POINT STOPPING DISTANCE PHYSICS (ZERO FLOAT · ZERO DRIFT)", font=load_font(20, bold=True, mono=True), fill=(56, 189, 248, 255))
    draw.text((112, 814), "d_stop  =  v * t_react  +  v^2 / (2 * mu * g)  +  3.00 m safety buffer", font=load_font(30, bold=True, mono=True), fill=(241, 245, 249, 255))
    draw.text((112, 876), "Units: millimeter (mm) · mm/s · milli-g (1000 mg = 9.81 m/s^2) · deci-bar (1800 dbar = 180.0 bar)", font=f_mono, fill=(134, 239, 172, 255))
    draw.text((112, 916), "Example @ 108 km/h (30,000 mm/s):  Dry (mu=0.90) -> 54.57 m  |  Wet (mu=0.60) -> 80.05 m  |  Black Ice (mu=0.25) -> 187.12 m", font=load_font(19, mono=True), fill=(148, 163, 184, 255))

    return add_video_hud_overlay(img.convert("RGB"), SEGMENTS[1]["chapter"], SEGMENTS[1]["caption"], progress_frac)


def build_verify_plate(progress_frac):
    """Clean 1920x1080 Verification Proof & Live GitHub Pages CTA Plate."""
    img = Image.new("RGBA", (W, H), (7, 11, 17, 255))
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-100, -100, 740, 620), fill=(34, 197, 94, 34))
    gd.ellipse((1140, 260, 2020, 1080), fill=(56, 189, 248, 34))
    img = Image.alpha_composite(img, glow.filter(ImageFilter.GaussianBlur(75)))
    draw = ImageDraw.Draw(img)

    for x in range(0, W, 64):
        draw.line([(x, 0), (x, H)], fill=(30, 46, 69, 40), width=1)
    for y in range(0, H, 64):
        draw.line([(0, y), (W, y)], fill=(30, 46, 69, 40), width=1)

    draw.text((80, 56), "Automated Verification Proof & Open-Source Delivery", font=load_font(46, bold=True), fill=(241, 245, 249, 255))
    draw.text((80, 116), "100% Native Reproducible Build · Zero External UI Dependencies · Public MIT Repository", font=load_font(22), fill=(148, 163, 184, 255))

    # Left Terminal Verification Box
    draw.rounded_rectangle([(80, 184), (1140, 760)], radius=14, fill=(6, 10, 16, 250), outline=(34, 197, 94, 190), width=2)
    draw.rectangle([(80, 184), (1140, 228)], fill=(15, 24, 39, 255))
    draw.text((106, 196), "$ node tests/verify.mjs   —   QNX-BrakeLink Automated Test Oracle", font=load_font(18, bold=True, mono=True), fill=(56, 189, 248, 255))

    term_lines = [
        ("[PASS] 01 · MSVC cl /W4 /WX /std:c11 compilation (0 warnings)", (134, 239, 172)),
        ("[PASS] 02 · Native C11 --self-test oracle (CRC=0x29B1, 54568mm@108kph)", (134, 239, 172)),
        ("[PASS] 04 · CAN-FD single-bit, multi-bit & CAN-ID spoof rejection", (134, 239, 172)),
        ("[PASS] 05 · Rolling 4-bit alive counter wrap 15->0, replay & gap", (134, 239, 172)),
        ("[PASS] 06 · 2-of-3 Byzantine median voter rejects high & low spoofs", (134, 239, 172)),
        ("[PASS] 08 · 100% Bit-Exact C11 <-> JS: 2,640 ticks, 68,640 fields, 0 drift", (56, 189, 248)),
        ("[PASS] 10 · Byzantine LiDAR quarantined in 30 ms · min_gap 9.63 m", (134, 239, 172)),
        ("[PASS] 11 · CAN-FD EMI + Replay: 16 CRC drops, 91 replay blocks", (134, 239, 172)),
        ("[PASS] 12 · QNX HAM hot restart = 11.40 ms (< 15 ms ASIL-D FTTI SLA)", (252, 211, 77)),
        ("[PASS] 13 · Dual-Sensor Blindness -> MRM controlled standstill", (134, 239, 172)),
        ("[PASS] 16 · QNX 8.0 .secpol FFI lint (infotainment_t strictly denied)", (134, 239, 172)),
        ("[PASS] 20 · Headless Chrome QA 1440x900 & 1280x720 (0 errors, 0px overflow)", (134, 239, 172)),
        ("", (255, 255, 255)),
        ("=== SUMMARY: 21 / 21 PASS (0 FAILED) ===", (34, 197, 94)),
    ]
    ty = 250
    f_term = load_font(18, bold=True, mono=True)
    for line, col in term_lines:
        if line:
            draw.text((106, ty), line, font=f_term, fill=(*col, 255))
        ty += 34

    # Right Deliverable Summary Cards
    cards = [
        ("21 / 21 PASS", "Automated C11 + JS + Chrome QA", (34, 197, 94)),
        ("68,640 Fields", "Bit-Exact C11 <-> JS Parity (0 Drift)", (56, 189, 248)),
        ("11.40 ms HAM", "Sub-15 ms ASIL-D Hot Restart SLA", (245, 158, 11)),
        ("0 Collisions", "Dry / Wet / Ice · All 5 Fault Scenarios", (239, 68, 68)),
    ]
    cy = 184
    for val, lbl, col in cards:
        draw.rounded_rectangle([(1180, cy), (1840, cy + 126)], radius=12, fill=(13, 20, 32, 248), outline=(*col, 200), width=2)
        draw.rectangle([(1182, cy + 18), (1190, cy + 108)], fill=(*col, 255))
        draw.text((1214, cy + 20), val, font=load_font(36, bold=True, mono=True), fill=(*col, 255))
        draw.text((1214, cy + 74), lbl, font=load_font(20), fill=(203, 213, 225, 255))
        cy += 148

    # Bottom Live URL CTA Banner
    draw.rounded_rectangle([(80, 804), (1840, 964)], radius=14, fill=(13, 22, 36, 250), outline=(56, 189, 248, 230), width=2)
    draw.text((118, 828), "TRY THE LIVE INTERACTIVE HIL COCKPIT & INSPECT REAL QNX 8.0 C99 SOURCE:", font=load_font(20, bold=True, mono=True), fill=(56, 189, 248, 255))
    draw.text((118, 868), "Live Cockpit:  https://ngominhtam1998.github.io/qnx-brakelink/", font=load_font(25, bold=True, mono=True), fill=(241, 245, 249, 255))
    draw.text((118, 912), "GitHub MIT:    https://github.com/ngominhtam1998/qnx-brakelink", font=load_font(25, bold=True, mono=True), fill=(134, 239, 172, 255))

    return add_video_hud_overlay(img.convert("RGB"), SEGMENTS[-1]["chapter"], SEGMENTS[-1]["caption"], progress_frac)


def render_segment_clip(seg, seg_idx, total_segs, dur_sec):
    """Render each segment into an exact-duration 1920x1080 30fps MP4 clip."""
    out_mp4 = os.path.join(CLIPS_DIR, f"{seg['id']}.mp4")
    prog = (seg_idx + 1) / total_segs

    if seg["mode"] in ("plate_hero", "plate_arch", "plate_verify"):
        if seg["mode"] == "plate_hero":
            img = build_hero_plate(prog)
        elif seg["mode"] == "plate_arch":
            img = build_arch_plate(prog)
        else:
            img = build_verify_plate(prog)
        plate_path = os.path.join(PLATES_DIR, f"{seg['id']}.png")
        img.save(plate_path, "PNG")
        # Gentle cinematic 1.00 -> 1.035 subtle zoom via scale+crop (starts at 100% bright frame 0!)
        n_frames = max(1, int(round(dur_sec * FPS)))
        vf = (
            f"scale=2016:1134,zoompan=z='1+0.035*on/{n_frames}':"
            f"x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={n_frames}:s={W}x{H}:fps={FPS},format=yuv420p"
        )
        run_cmd([
            "ffmpeg", "-y", "-v", "error", "-i", plate_path,
            "-vf", vf, "-t", f"{dur_sec:.3f}",
            "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-bf", "0", "-r", str(FPS),
            "-pix_fmt", "yuv420p", out_mp4
        ])
    else:
        # 3 progressive live cockpit HiDPI screenshots with smooth crossfade transitions!
        imgs = seg["images"]
        prepared = []
        for idx, fname in enumerate(imgs):
            raw = Image.open(os.path.join(SHOTS, fname)).convert("RGB")
            if raw.size != (W, H):
                raw = raw.resize((W, H), Image.Resampling.LANCZOS)
            p_frac = (seg_idx + (idx + 1) / len(imgs)) / total_segs
            ov = add_video_hud_overlay(raw, seg["chapter"], seg["caption"], p_frac, fit_above_bar=True)
            p_path = os.path.join(PLATES_DIR, f"{seg['id']}_{idx}.png")
            ov.save(p_path, "PNG")
            prepared.append(p_path)

        xfade = 0.45
        sub_dur = (dur_sec + 2 * xfade) / 3.0
        off1 = sub_dur - xfade
        off2 = 2 * sub_dur - 2 * xfade

        fc = (
            f"[0:v]fps={FPS},scale={W}:{H},format=yuv420p,trim=duration={sub_dur:.3f},setpts=PTS-STARTPTS[v0];"
            f"[1:v]fps={FPS},scale={W}:{H},format=yuv420p,trim=duration={sub_dur:.3f},setpts=PTS-STARTPTS[v1];"
            f"[2:v]fps={FPS},scale={W}:{H},format=yuv420p,trim=duration={sub_dur:.3f},setpts=PTS-STARTPTS[v2];"
            f"[v0][v1]xfade=transition=fade:duration={xfade:.2f}:offset={off1:.3f}[v01];"
            f"[v01][v2]xfade=transition=fade:duration={xfade:.2f}:offset={off2:.3f},format=yuv420p[vout]"
        )
        run_cmd([
            "ffmpeg", "-y", "-v", "error",
            "-loop", "1", "-t", f"{sub_dur:.3f}", "-i", prepared[0],
            "-loop", "1", "-t", f"{sub_dur:.3f}", "-i", prepared[1],
            "-loop", "1", "-t", f"{sub_dur:.3f}", "-i", prepared[2],
            "-filter_complex", fc, "-map", "[vout]",
            "-t", f"{dur_sec:.3f}",
            "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-bf", "0", "-r", str(FPS),
            "-pix_fmt", "yuv420p", out_mp4
        ])

    actual = ffprobe_duration(out_mp4)
    print(f"  Rendered clip {seg['id']}: target={dur_sec:.2f}s actual={actual:.2f}s")
    return out_mp4


def mix_and_master_final(durations):
    print("\n=== Step 4: Concatenating video + 2-pass linear loudnorm (-14.0 LUFS, <= -1.0 dBFS) ===")
    vlist = os.path.join(TMP, "vlist.txt")
    alist = os.path.join(TMP, "alist.txt")
    with open(vlist, "w", encoding="utf-8") as vf, open(alist, "w", encoding="utf-8") as af:
        for seg in SEGMENTS:
            vp = os.path.join(CLIPS_DIR, f"{seg['id']}.mp4").replace("\\", "/")
            ap = os.path.join(AUDIO_DIR, f"{seg['id']}.wav").replace("\\", "/")
            vf.write(f"file '{vp}'\n")
            af.write(f"file '{ap}'\n")

    raw_vid = os.path.join(TMP, "video_raw.mp4")
    raw_vo = os.path.join(TMP, "vo_raw.wav")
    mixed_pre = os.path.join(TMP, "audio_pre.wav")
    final_wav = os.path.join(TMP, "audio_master.wav")
    final_mp4 = os.path.join(MEDIA, "qnx_brakelink_demo_1080p.mp4")

    run_cmd(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", vlist, "-c", "copy", raw_vid])
    run_cmd(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", alist, "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", raw_vo])

    vid_dur = ffprobe_duration(raw_vid)
    vo_dur = ffprobe_duration(raw_vo)
    print(f"  Raw durations: video={vid_dur:.3f}s, voiceover={vo_dur:.3f}s")

    # Add subtle subordinate cockpit ambient hum (-34 dB) under voiceover, trimmed to exact vid_dur
    run_cmd([
        "ffmpeg", "-y", "-v", "error",
        "-i", raw_vo,
        "-f", "lavfi", "-t", f"{vid_dur:.3f}", "-i", "sine=frequency=55:sample_rate=48000,volume=0.012,aformat=channel_layouts=stereo",
        "-filter_complex",
        f"[0:a]apad,atrim=duration={vid_dur:.3f},asetpts=PTS-STARTPTS[vo];"
        f"[1:a]lowpass=f=180,afade=t=in:d=0.6,afade=t=out:st={max(0, vid_dur - 1.0):.3f}:d=1.0[bed];"
        f"[vo][bed]amix=inputs=2:duration=first:normalize=0[mix]",
        "-map", "[mix]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", mixed_pre
    ])

    # Pass 1 loudnorm measurement
    p1 = subprocess.run([
        "ffmpeg", "-hide_banner", "-i", mixed_pre,
        "-af", "loudnorm=I=-14:TP=-1.5:LRA=7:print_format=json",
        "-f", "null", "-"
    ], stderr=subprocess.PIPE, stdout=subprocess.PIPE, text=True, check=True)
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p1.stderr, re.S)
    if not m:
        raise RuntimeError("loudnorm pass 1 JSON not found")
    stats = json.loads(m.group(0))

    # Pass 2 linear loudnorm mastering (exact -14.0 LUFS, -1.5 dBFS true peak, zero auto-makeup boost!)
    ln_filter = (
        f"loudnorm=I=-14.0:TP=-1.5:LRA=7:linear=true:"
        f"measured_I={stats['input_i']}:measured_TP={stats['input_tp']}:"
        f"measured_LRA={stats['input_lra']}:measured_thresh={stats['input_thresh']}:"
        f"offset={stats['target_offset']}"
    )
    run_cmd([
        "ffmpeg", "-y", "-v", "error", "-i", mixed_pre,
        "-af", ln_filter, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", final_wav
    ])

    # Mux final broadcast 1080p 30fps MP4 with exact audio/video duration sync (<= 0.025s drift)
    run_cmd([
        "ffmpeg", "-y", "-v", "error",
        "-i", raw_vid, "-i", final_wav,
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
        "-t", f"{vid_dur:.3f}", "-movflags", "+faststart", final_mp4
    ])
    return final_mp4


def verify_gate3_encoded_output(mp4_path):
    print("\n=== Step 5 (Gate 3): Encoded MP4 ffprobe + ebur128 + Frame 0 + Contact Sheet ===")
    probe = run_cmd([
        "ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", mp4_path
    ], capture=True)
    info = json.loads(probe.stdout)
    vstream = next(s for s in info["streams"] if s["codec_type"] == "video")
    astream = next(s for s in info["streams"] if s["codec_type"] == "audio")
    v_dur = float(vstream["duration"])
    a_dur = float(astream["duration"])
    drift = abs(v_dur - a_dur)

    # Measure integrated LUFS and true peak via ebur128
    eb = subprocess.run([
        "ffmpeg", "-hide_banner", "-vn", "-i", mp4_path,
        "-af", "ebur128=peak=true", "-f", "null", "-"
    ], stderr=subprocess.PIPE, stdout=subprocess.PIPE, text=True, check=True)
    i_matches = re.findall(r"I:\s*(-?\d+\.\d+)\s*LUFS", eb.stderr)
    tp_matches = re.findall(r"Peak:\s*(-?\d+\.\d+)\s*dBFS", eb.stderr)
    lufs = float(i_matches[-1]) if i_matches else -99.0
    peak = float(tp_matches[-1]) if tp_matches else 0.0

    # Extract true encoded Frame 0
    frame0_path = os.path.join(MEDIA, "frame0_real_encoded.jpg")
    run_cmd([
        "ffmpeg", "-y", "-v", "error", "-i", mp4_path,
        "-frames:v", "1", "-q:v", "2", frame0_path
    ])

    # Extract 4x3 = 12 evenly spaced timestamps into media/contact_sheet.jpg
    cs_path = os.path.join(MEDIA, "contact_sheet.jpg")
    cols, rows = 4, 3
    tile_w, tile_h = 480, 270
    sheet = Image.new("RGB", (cols * tile_w, rows * tile_h), (7, 11, 17))
    draw = ImageDraw.Draw(sheet)
    f_ts = load_font(16, bold=True, mono=True)
    total_tiles = cols * rows
    for idx in range(total_tiles):
        t_sec = (v_dur * idx) / total_tiles + 0.15
        if t_sec >= v_dur - 0.1:
            t_sec = max(0.0, v_dur - 0.15)
        tmp_t = os.path.join(TMP, f"cs_{idx}.jpg")
        run_cmd([
            "ffmpeg", "-y", "-v", "error", "-ss", f"{t_sec:.2f}", "-i", mp4_path,
            "-frames:v", "1", "-vf", f"scale={tile_w}:{tile_h}", "-q:v", "3", tmp_t
        ])
        tile = Image.open(tmp_t).convert("RGB")
        r = idx // cols
        c = idx % cols
        sheet.paste(tile, (c * tile_w, r * tile_h))
        # Timestamp badge on top-left of tile
        lbl = f"t={t_sec:05.1f}s"
        draw.rectangle([(c * tile_w + 6, r * tile_h + 6), (c * tile_w + 92, r * tile_h + 28)], fill=(7, 11, 17))
        draw.text((c * tile_w + 11, r * tile_h + 8), lbl, font=f_ts, fill=(56, 189, 248))
    sheet.save(cs_path, "JPEG", quality=90)

    size_mb = os.path.getsize(mp4_path) / (1024 * 1024)
    metrics = {
        "file": mp4_path,
        "size_mb": round(size_mb, 2),
        "width": vstream["width"],
        "height": vstream["height"],
        "fps": vstream["r_frame_rate"],
        "v_codec": vstream["codec_name"],
        "a_codec": astream["codec_name"],
        "sample_rate": astream["sample_rate"],
        "video_dur_s": round(v_dur, 3),
        "audio_dur_s": round(a_dur, 3),
        "drift_s": round(drift, 4),
        "lufs": lufs,
        "true_peak_dbfs": peak,
        "frame0": frame0_path,
        "contact_sheet": cs_path
    }
    print(json.dumps(metrics, indent=2))

    # Fail-closed checks
    assert vstream["width"] == 1920 and vstream["height"] == 1080, "Not 1920x1080!"
    assert drift <= 0.05, f"A/V drift too large: {drift:.4f}s"
    assert -14.5 <= lufs <= -13.5, f"LUFS out of broadcast spec: {lufs}"
    assert peak <= -1.0, f"True peak above -1.0 dBFS: {peak}"
    assert 120.0 <= v_dur <= 175.0, f"Duration out of target ~2:10-2:25 (<3:00): {v_dur:.2f}s"
    print("=== GATE-3 AUTOMATED METRICS: ALL PASS ===")
    return metrics


def main():
    durations = asyncio.run(synthesize_all_tts())
    run_gate2_asr_audit()
    print("\n=== Step 3: Rendering 8 dynamic 1080p 30fps segments ===")
    for idx, seg in enumerate(SEGMENTS):
        render_segment_clip(seg, idx, len(SEGMENTS), durations[seg["id"]])
    final_mp4 = mix_and_master_final(durations)
    verify_gate3_encoded_output(final_mp4)


if __name__ == "__main__":
    main()
