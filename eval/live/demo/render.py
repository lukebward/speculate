#!/usr/bin/env python3
"""Render a minimalist animated timeline GIF showing how Speculate works
and its core tradeoff: faster responses on prefetch hits vs extra read-only
calls on misses.

Usage: render.py [out.gif] [--preview-dir DIR]
"""
import argparse
import os
import shutil
import subprocess
import tempfile
from PIL import Image, ImageDraw, ImageFont

S = 2  # 2x supersample for crisp typography and edges
W, H = 820, 324
FPS = 25
ANIM_S = 3.8
HOLD_S = 3.2
LEAD_S = 0.25

# Palette (GitHub dark-friendly slate)
BG = (13, 17, 23)
CARD = (19, 24, 32)
BORDER = (36, 43, 54)
DIVIDER = (29, 35, 46)
TRACK = (25, 31, 41)

FG = (240, 244, 248)
SUB = (145, 154, 166)
MUTED = (96, 106, 120)

CLAUDE_FILL = (47, 57, 74)
CLAUDE_BORDER = (70, 84, 108)
CLAUDE_TEXT = (206, 214, 226)

WAIT_FILL = (217, 138, 56)
WAIT_TEXT = (22, 16, 8)

HIT_FILL = (46, 204, 146)
HIT_DARK = (18, 56, 43)
HIT_BORDER = (38, 118, 88)
HIT_TEXT = (9, 28, 21)

MISS_FILL = (92, 42, 48)
MISS_BORDER = (168, 76, 86)
MISS_TEXT = (242, 148, 156)

SAVED_BG = (17, 46, 37)
SAVED_BORDER = (34, 96, 74)

# Timeline units (total = 100 units across 620 px)
# Identical Claude thinking blocks on both tracks: 22, 22, 16 = 60 units
# Without: 2 blocking MCP waits of 20 units each -> finishes at 100
# With Speculate: prefetches run during Claude blocks; hits take ~1 unit -> finishes at 62
T_MAX = 100.0

WITHOUT_SEGS = [
    (0.0, 22.0, "claude"),
    (22.0, 42.0, "wait"),
    (42.0, 64.0, "claude"),
    (64.0, 84.0, "wait"),
    (84.0, 100.0, "claude"),
]

WITH_SEGS = [
    (0.0, 22.0, "claude"),
    (22.0, 23.2, "hit"),
    (23.2, 45.2, "claude"),
    (45.2, 46.4, "hit"),
    (46.4, 62.4, "claude"),
]

# Background prefetches: (start, end, lane, kind)
# lane 0 = upper sub-lane, lane 1 = lower sub-lane
PREFETCHES = [
    (3.0, 19.5, 0, "hit"),    # prefetched during turn 1 -> ready before turn 1 ends
    (26.0, 42.5, 0, "hit"),   # prefetched during turn 2 -> hit
    (28.0, 43.5, 1, "miss"),  # speculative guess during turn 2 -> unused extra read
]

WITH_END = WITH_SEGS[-1][1]      # 62.4
WITHOUT_END = WITHOUT_SEGS[-1][1]  # 100.0


def load_sans(px_size, weight="Regular"):
    candidates = [
        "/usr/share/fonts/adwaita-sans-fonts/AdwaitaSans-Regular.ttf",
        "/usr/share/fonts/abattis-cantarell-vf-fonts/Cantarell-VF.otf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            font = ImageFont.truetype(path, px_size * S)
            try:
                font.set_variation_by_name(weight)
            except Exception:
                pass
            return font
    return ImageFont.load_default()


def load_mono(px_size, bold=False):
    jb_dir = os.path.expanduser("~/.local/share/fonts/JetBrainsMonoNerd/")
    candidates = [
        jb_dir + ("JetBrainsMonoNerdFontMono-Bold.ttf" if bold else "JetBrainsMonoNerdFontMono-Regular.ttf"),
        "/usr/share/fonts/adwaita-mono-fonts/" + ("AdwaitaMono-Bold.ttf" if bold else "AdwaitaMono-Regular.ttf"),
        "/usr/share/fonts/truetype/dejavu/" + ("DejaVuSansMono-Bold.ttf" if bold else "DejaVuSansMono.ttf"),
    ]
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, px_size * S)
    return ImageFont.load_default()


F_TITLE = load_sans(16, "Bold")
F_LABEL = load_sans(13, "SemiBold")
F_BLOCK = load_sans(12, "SemiBold")
F_SUBBLOCK = load_sans(10, "SemiBold")
F_TAG = load_sans(11, "Medium")
F_DONE = load_sans(11, "SemiBold")
F_SAVED = load_sans(11, "SemiBold")


def px(v):
    return int(round(v * S))


def tw(d, x, y, text, font, fill, anchor="la"):
    d.text((px(x), px(y)), text, font=font, fill=fill, anchor=anchor)


def rr(d, box, r, fill, outline=None, width=1):
    x0, y0, x1, y1 = box
    if x1 <= x0 or y1 <= y0:
        return
    rad = min(r, (x1 - x0) / 2, (y1 - y0) / 2)
    d.rounded_rectangle(
        [px(x0), px(y0), px(x1), px(y1)],
        radius=px(rad),
        fill=fill,
        outline=outline,
        width=px(width) if outline else 0,
    )


def dashed_vline(d, x, y0, y1, color, dash=4, gap=4):
    y = y0
    while y < y1:
        y_end = min(y + dash, y1)
        d.line([(px(x), px(y)), (px(x), px(y_end))], fill=color, width=px(1))
        y += dash + gap


def draw_frame(u, finished):
    im = Image.new("RGB", (W * S, H * S), BG)
    d = ImageDraw.Draw(im)

    # Outer border
    rr(d, (1, 1, W - 1, H - 1), 12, BG, outline=BORDER, width=1)

    # Minimal header
    tw(d, 26, 28, "Speculate", F_TITLE, FG, anchor="lm")

    # Inner card
    card_top = 52
    card_bot = 272
    rr(d, (18, card_top, W - 18, card_bot), 10, CARD, outline=BORDER, width=1)

    # Geometry
    label_x = 34
    tx0 = 154
    tw_px = 616
    tx1 = tx0 + tw_px

    def ux(val):
        return tx0 + tw_px * (val / T_MAX)

    # Row Y positions
    bar_h = 30
    y_without = 84
    y_div = 140
    y_with = 160
    sub_h = 18
    sub_y0 = y_with + bar_h + 10
    sub_y1 = sub_y0 + sub_h + 6

    # Row divider
    d.line([(px(32), px(y_div)), (px(W - 32), px(y_div))], fill=DIVIDER, width=px(1))

    # Row labels
    tw(d, label_x, y_without + bar_h / 2, "Without", F_LABEL, SUB, anchor="lm")
    tw(d, label_x, y_with + bar_h / 2, "With Speculate", F_LABEL, FG, anchor="lm")

    # Subtle background tracks
    rr(d, (tx0, y_without, tx1, y_without + bar_h), 6, TRACK)
    rr(d, (tx0, y_with, tx1, y_with + bar_h), 6, TRACK)

    # Saved-wait highlight once With Speculate finishes
    if u > WITH_END:
        sav_x0 = ux(WITH_END) + 4
        sav_x1 = ux(min(u, WITHOUT_END))
        if sav_x1 - sav_x0 > 6:
            rr(d, (sav_x0, y_with, sav_x1, y_with + bar_h), 6, SAVED_BG, outline=SAVED_BORDER, width=1)
            dashed_vline(d, ux(WITH_END), y_without + bar_h + 4, y_with - 4, HIT_BORDER)
            if sav_x1 - sav_x0 >= 76:
                tw(d, (sav_x0 + sav_x1) / 2, y_with + bar_h / 2, "time saved", F_SAVED, HIT_FILL, anchor="mm")

    # Draw WITHOUT segments
    for a, b, kind in WITHOUT_SEGS:
        if u <= a:
            continue
        cur_b = min(u, b)
        x0, x1 = ux(a), ux(cur_b)
        seg_w = x1 - x0
        if kind == "claude":
            rr(d, (x0 + 1, y_without, x1 - 1, y_without + bar_h), 6, CLAUDE_FILL, outline=CLAUDE_BORDER, width=1)
            if seg_w >= 54:
                tw(d, (x0 + x1) / 2, y_without + bar_h / 2, "Claude", F_BLOCK, CLAUDE_TEXT, anchor="mm")
        elif kind == "wait":
            rr(d, (x0 + 1, y_without, x1 - 1, y_without + bar_h), 6, WAIT_FILL)
            if seg_w >= 64:
                tw(d, (x0 + x1) / 2, y_without + bar_h / 2, "MCP wait", F_BLOCK, WAIT_TEXT, anchor="mm")

    # Draw WITH SPECULATE main segments
    for a, b, kind in WITH_SEGS:
        if u <= a:
            continue
        cur_b = min(u, b)
        x0, x1 = ux(a), ux(cur_b)
        seg_w = x1 - x0
        if kind == "claude":
            rr(d, (x0 + 1, y_with, x1 - 1, y_with + bar_h), 6, CLAUDE_FILL, outline=CLAUDE_BORDER, width=1)
            if seg_w >= 54:
                tw(d, (x0 + x1) / 2, y_with + bar_h / 2, "Claude", F_BLOCK, CLAUDE_TEXT, anchor="mm")
        elif kind == "hit":
            # Crisp thin emerald bar representing instant prefetched hit (~10 ms)
            hx1 = max(x1, x0 + 6)
            rr(d, (x0, y_with, hx1, y_with + bar_h), 3, HIT_FILL)

    # Draw background prefetch sub-lanes under WITH SPECULATE
    for a, b, lane, kind in PREFETCHES:
        if u <= a:
            continue
        cur_b = min(u, b)
        done = u >= b
        x0, x1 = ux(a), ux(cur_b)
        sy = sub_y0 if lane == 0 else sub_y1
        seg_w = x1 - x0
        serve_u = 22.6 if a < 20 else 45.8
        resolved = u >= serve_u

        if kind == "hit":
            fill = HIT_DARK if resolved else (24, 48, 44)
            outline = HIT_FILL if resolved else HIT_BORDER
            rr(d, (x0, sy, x1, sy + sub_h), 5, fill, outline=outline, width=1)
            if seg_w >= 68:
                lbl = "prefetch  ✓" if resolved else "prefetch"
                tw(d, (x0 + x1) / 2, sy + sub_h / 2, lbl, F_SUBBLOCK, HIT_FILL, anchor="mm")
            # L-shaped connector feeding prefetched result directly into the instant hit
            if resolved:
                cx = ux(serve_u)
                mid_y = sy + sub_h / 2
                d.line([(px(x1 + 1), px(mid_y)), (px(cx), px(mid_y))], fill=HIT_FILL, width=px(1.5))
                d.line([(px(cx), px(mid_y)), (px(cx), px(y_with + bar_h + 1))], fill=HIT_FILL, width=px(1.5))
        else:
            # Starts as a normal prefetch in flight; turns coral once Claude doesn't use it
            if resolved:
                fill, outline, txt_col = MISS_FILL, MISS_BORDER, MISS_TEXT
                lbl = "extra read  ×"
            else:
                fill, outline, txt_col = (24, 48, 44), HIT_BORDER, HIT_FILL
                lbl = "prefetch"
            rr(d, (x0, sy, x1, sy + sub_h), 5, fill, outline=outline, width=1)
            if seg_w >= 72:
                tw(d, (x0 + x1) / 2, sy + sub_h / 2, lbl, F_SUBBLOCK, txt_col, anchor="mm")

    # Playhead line during animation
    if 0 < u < T_MAX:
        px_x = ux(u)
        d.line([(px(px_x), px(y_without - 6)), (px(px_x), px(sub_y1 + sub_h + 4))], fill=(140, 154, 174), width=px(1))

    # Minimal 2-item tradeoff legend in footer
    fy = H - 26
    lx = 26
    d.ellipse([px(lx), px(fy - 4), px(lx + 8), px(fy + 4)], fill=HIT_FILL)
    tw(d, lx + 15, fy, "Hit: skips MCP wait", F_TAG, SUB, anchor="lm")

    mx = 222
    d.ellipse([px(mx), px(fy - 4), px(mx + 8), px(fy + 4)], fill=MISS_BORDER)
    tw(d, mx + 15, fy, "Miss: extra read-only call", F_TAG, SUB, anchor="lm")

    rx = W - 26
    tw(d, rx, fy, "Never blocks · read-only only", F_TAG, MUTED, anchor="rm")

    return im


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", nargs="?", default="docs/assets/overview.gif")
    ap.add_argument("--preview-dir", default=None)
    args = ap.parse_args()

    out_path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    tmp = tempfile.mkdtemp(dir=os.path.dirname(out_path))

    try:
        n_anim = int(round(ANIM_S * FPS))
        schedule = [(0.0, False, LEAD_S)]
        for i in range(1, n_anim):
            u = T_MAX * (i / n_anim)
            schedule.append((u, False, 1.0 / FPS))
        schedule.append((T_MAX, True, HOLD_S))

        paths = []
        for i, (u, fin, dur) in enumerate(schedule):
            p = os.path.join(tmp, f"{i:04d}.png")
            draw_frame(u, fin).save(p)
            paths.append((p, dur))

        if args.preview_dir:
            os.makedirs(args.preview_dir, exist_ok=True)
            for tag, frac in [("early", 0.25), ("mid", 0.55), ("late", 0.80), ("end", 1.0)]:
                idx = min(len(paths) - 1, int(round((len(paths) - 1) * frac)))
                shutil.copy(paths[idx][0], os.path.join(args.preview_dir, f"{tag}.png"))

        list_txt = os.path.join(tmp, "list.txt")
        with open(list_txt, "w") as f:
            for p, dur in paths:
                f.write(f"file '{p}'\nduration {dur:.4f}\n")
            f.write(f"file '{paths[-1][0]}'\n")

        pal = os.path.join(tmp, "pal.png")
        base = ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list_txt]
        sc = f"scale={W}:-1:flags=lanczos"
        subprocess.run(base + ["-vf", f"{sc},palettegen=max_colors=128:stats_mode=full", pal], check=True)
        subprocess.run(
            base + ["-i", pal, "-lavfi", f"{sc}[x];[x][1:v]paletteuse=dither=none", "-fps_mode", "vfr", out_path],
            check=True,
        )
        print(f"wrote {out_path} ({os.path.getsize(out_path):,} bytes, {len(paths)} frames, {W}x{H})")
    finally:
        shutil.rmtree(tmp)


if __name__ == "__main__":
    main()
