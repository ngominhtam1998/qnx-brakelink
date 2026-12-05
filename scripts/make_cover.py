#!/usr/bin/env python3
"""Generate crisp 1200x675 Devpost/GitHub cover graphic for QNX-BrakeLink."""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, "media")
SHOT = os.path.join(MEDIA, "shot_04_ham_failover.png")
OUT = os.path.join(MEDIA, "cover_1200x675.png")

W, H = 1200, 675

def load_font(size, bold=False, mono=False):
    candidates = []
    if mono:
        candidates = [
            "C:/Windows/Fonts/cascadiacode.ttf",
            "C:/Windows/Fonts/consolab.ttf" if bold else "C:/Windows/Fonts/consola.ttf",
        ]
    elif bold:
        candidates = [
            "C:/Windows/Fonts/segoeuib.ttf",
            "C:/Windows/Fonts/arialbd.ttf",
        ]
    else:
        candidates = [
            "C:/Windows/Fonts/segoeui.ttf",
            "C:/Windows/Fonts/arial.ttf",
        ]
    for p in candidates:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()

def main():
    img = Image.new("RGBA", (W, H), (7, 11, 17, 255))
    draw = ImageDraw.Draw(img)

    # Subtle radial blue/red automotive HUD glow backdrop
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-120, -100, 560, 480), fill=(56, 189, 248, 36))
    gd.ellipse((740, 260, 1320, 780), fill=(239, 68, 68, 28))
    gd.ellipse((420, 420, 920, 800), fill=(34, 197, 94, 22))
    glow = glow.filter(ImageFilter.GaussianBlur(72))
    img = Image.alpha_composite(img, glow)
    draw = ImageDraw.Draw(img)

    # Fine cockpit telemetry grid lines
    for x in range(0, W, 48):
        draw.line([(x, 0), (x, H)], fill=(30, 46, 69, 45), width=1)
    for y in range(0, H, 48):
        draw.line([(0, y), (W, y)], fill=(30, 46, 69, 45), width=1)

    # Top accent hairline
    draw.rectangle([(0, 0), (W, 4)], fill=(56, 189, 248, 255))

    # Left hero column
    lx = 52
    f_badge = load_font(15, bold=True, mono=True)
    f_title = load_font(62, bold=True)
    f_sub = load_font(22, bold=False)
    f_sub_b = load_font(22, bold=True)
    f_chip = load_font(15, bold=True, mono=True)
    f_kpi_v = load_font(24, bold=True, mono=True)
    f_kpi_l = load_font(13, bold=False)

    # Top pills (dynamically sized for crisp padding)
    b1 = "ISO 26262 ASIL-D"
    b2 = "QNX 8.0 · AUTOMOTIVE & MOBILITY"
    w1 = draw.textbbox((0, 0), b1, font=f_badge)[2] + 28
    w2 = draw.textbbox((0, 0), b2, font=f_badge)[2] + 28
    draw.rounded_rectangle([(lx, 44), (lx + w1, 76)], radius=6, fill=(56, 189, 248, 255))
    draw.text((lx + 14, 51), b1, font=f_badge, fill=(7, 11, 17, 255))

    draw.rounded_rectangle([(lx + w1 + 12, 44), (lx + w1 + 12 + w2, 76)], radius=6, fill=(13, 22, 36, 230), outline=(56, 189, 248, 170), width=1)
    draw.text((lx + w1 + 26, 51), b2, font=f_badge, fill=(56, 189, 248, 255))

    # Title
    draw.text((lx, 102), "QNX-BrakeLink", font=f_title, fill=(241, 245, 249, 255))

    # Subtitle (crisp 2-line hierarchy)
    draw.text((lx, 182), "Deterministic CAN-FD 2-of-3 TMR Voter", font=f_sub_b, fill=(56, 189, 248, 255))
    draw.text((lx, 214), "& Fail-Operational Brake-by-Wire Monitor", font=f_sub, fill=(203, 213, 225, 255))

    # Feature bullets with color-coded bars
    bullets = [
        ((34, 197, 94),  "77 GHz Radar · Solid-State LiDAR · Stereo Vision"),
        ((56, 189, 248), "CRC-16/CCITT-FALSE + 4-bit Alive Replay Guard"),
        ((245, 158, 11), "QNX 8.0 HAM Sub-15 ms Hot Restart (11.4 ms)"),
        ((239, 68, 68),  "ISO 26262 .secpol FFI + Fixed-Point C11 ↔ JS"),
    ]
    by = 274
    for col, text in bullets:
        draw.rounded_rectangle([(lx, by + 5), (lx + 6, by + 23)], radius=2, fill=(*col, 255))
        draw.text((lx + 18, by + 3), text, font=load_font(17, bold=False), fill=(226, 232, 240, 255))
        by += 36

    # Right live cockpit preview card (cropped cleanly to highlight ADAS + HAM failover)
    px, py, pw, ph = 568, 52, 586, 442
    # Shadow glow behind card
    card_glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    cgd = ImageDraw.Draw(card_glow)
    cgd.rounded_rectangle([(px - 6, py - 6), (px + pw + 6, py + ph + 6)], radius=16, fill=(56, 189, 248, 70))
    card_glow = card_glow.filter(ImageFilter.GaussianBlur(18))
    img = Image.alpha_composite(img, card_glow)
    draw = ImageDraw.Draw(img)

    # Frame bezel
    draw.rounded_rectangle([(px - 3, py - 3), (px + pw + 3, py + ph + 3)], radius=13, fill=(13, 20, 32, 255), outline=(56, 189, 248, 220), width=2)

    shot = Image.open(SHOT).convert("RGBA")
    # Crop cleanly to the dual-canvas ADAS + HAM telemetry cluster (zero cut-off sidebar!)
    crop = shot.crop((10, 140, 892, 706)).resize((pw, ph), Image.Resampling.LANCZOS)
    mask = Image.new("L", (pw, ph), 0)
    ImageDraw.Draw(mask).rounded_rectangle([(0, 0), (pw, ph)], radius=10, fill=255)
    img.paste(crop, (px, py), mask)

    # Floating live proof tag on top-right of screenshot card
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([(px + pw - 216, py + ph - 36), (px + pw - 10, py + ph - 8)], radius=5, fill=(7, 11, 17, 235), outline=(245, 158, 11, 255), width=1)
    draw.text((px + pw - 204, py + ph - 30), "HAM RESTART: 11.4 ms", font=f_chip, fill=(252, 211, 77, 255))

    # Bottom KPI bar (4 verified metrics across full width)
    kpis = [
        ("2,640 Ticks", "C11 ↔ JS Bit-Exact (0 Drift)", (34, 197, 94)),
        ("11.40 ms", "QNX HAM Hot Restart (<15 ms)", (245, 158, 11)),
        ("0 Collisions", "5 ISO 26262 Fault Scenarios", (56, 189, 248)),
        ("21 / 21 PASS", "MSVC /W4 /WX · 0 Warnings", (239, 68, 68)),
    ]
    kw = (W - 104 - 36) // 4
    ky = 536
    for i, (val, lbl, col) in enumerate(kpis):
        kx = lx + i * (kw + 12)
        draw.rounded_rectangle([(kx, ky), (kx + kw, ky + 92)], radius=9, fill=(13, 20, 32, 240), outline=(30, 46, 69, 255), width=1)
        draw.rectangle([(kx + 1, ky + 12), (kx + 5, ky + 80)], fill=(*col, 255))
        draw.text((kx + 18, ky + 16), val, font=f_kpi_v, fill=(*col, 255))
        draw.text((kx + 18, ky + 52), lbl, font=f_kpi_l, fill=(148, 163, 184, 255))

    # Subtle bottom footer bar
    draw.text((lx, 643), "QNX Global Hackathon 2026 · Track 2: Best Automotive & Mobility · github.com/ngominhtam1998/qnx-brakelink", font=load_font(13, mono=True), fill=(100, 116, 139, 255))

    img.convert("RGB").save(OUT, "PNG", optimize=True)
    print(f"Generated {OUT} ({W}x{H})")

if __name__ == "__main__":
    main()
