#!/usr/bin/env python3
"""Render a minimal real-speed GIF showing Speculate's real benchmark gain
and tradeoff directly from eval/live/results/2026-12-08-github-default-model.jsonl.

Left panel:  median total MCP wait (Without vs With Speculate) animated at 1x
             real speed across all 6 held-out GitHub MCP pairs.
Right panel: all 24 real prefetches across the 18-session run (14 hits vs 10
             extra read-only calls).

Usage: render.py [out.gif] [results.jsonl]
"""
import argparse
import json
import os
import shutil
import statistics
import subprocess
import tempfile
from PIL import Image, ImageDraw, ImageFont

DEFAULT_RESULTS = "eval/live/results/2026-12-08-github-default-model.jsonl"
# Exact /speculate totals across all 18 sessions of that run
# (recorded in docs/design/local-learning-benchmark.md).
TOTAL_SESSIONS = 18
PREFETCH_HITS = 14
PREFETCH_EXTRA = 10
TOTAL_PREFETCHES = PREFETCH_HITS + PREFETCH_EXTRA  # 24

S = 2
W, H = 820, 312
FPS = 25
LEAD_S = 0.28
HOLD_S = 3.80

# Palette (GitHub dark-friendly slate)
BG = (13, 17, 23)
CARD = (19, 24, 32)
BORDER = (36, 43, 54)
TRACK = (28, 34, 44)
DOT_EMPTY = (31, 38, 49)

FG = (240, 244, 248)
SUB = (145, 154, 166)
MUTED = (96, 106, 120)

AMBER = (232, 152, 66)
AMBER_DIM = (176, 120, 58)
GREEN = (52, 211, 153)
GREEN_BG = (17, 50, 39)
GREEN_BORDER = (34, 99, 75)
CORAL = (224, 108, 117)


def load_metrics(jsonl_path):
    rows = [json.loads(line) for line in open(jsonl_path)]
    held = [r for r in rows if r.get("phase") == "held"]
    off_tot = [sum(c["ms"] for c in r["calls"] if c["tool"].startswith("mcp__")) for r in held if not r["on"]]
    on_tot = [sum(c["ms"] for c in r["calls"] if c["tool"].startswith("mcp__")) for r in held if r["on"]]
    off_hit = [
        c["ms"]
        for r in held
        if not r["on"]
        for c in r["calls"]
        if c["tool"] == "mcp__github__issue_read" and c["input"].get("method") == "get"
    ]
    on_hit = [
        c["ms"]
        for r in held
        if r["on"]
        for c in r["calls"]
        if c["tool"] == "mcp__github__issue_read" and c["input"].get("method") == "get"
    ]
    return {
        "off_ms": statistics.median(off_tot),
        "on_ms": statistics.median(on_tot),
        "hit_off_ms": statistics.median(off_hit),
        "hit_on_ms": statistics.median(on_hit),
    }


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
F_SUB = load_sans(12, "Regular")
F_KICKER = load_sans(11, "SemiBold")
F_LABEL = load_sans(13, "Medium")
F_NUM = load_mono(13, bold=True)
F_BIG = load_mono(24, bold=True)
F_STAT = load_sans(12, "Medium")
F_SMALL = load_sans(11, "Regular")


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


def fmt_ms(ms):
    return f"{int(ms + 0.5):,} ms"


def draw_frame(elapsed_ms, metrics, finished):
    off_ms = metrics["off_ms"]
    on_ms = metrics["on_ms"]
    hit_off = metrics["hit_off_ms"]
    hit_on = metrics["hit_on_ms"]
    pct_saved = round((1.0 - on_ms / off_ms) * 100)
    progress = min(1.0, elapsed_ms / off_ms) if off_ms > 0 else 1.0

    im = Image.new("RGB", (W * S, H * S), BG)
    d = ImageDraw.Draw(im)

    # Outer border
    rr(d, (1, 1, W - 1, H - 1), 12, BG, outline=BORDER, width=1)

    # Minimal header
    tw(d, 24, 29, "Speculate", F_TITLE, FG, anchor="lm")
    tw(d, W - 24, 29, f"GitHub MCP · {TOTAL_SESSIONS} real Claude Code sessions", F_SUB, SUB, anchor="rm")

    # Two side-by-side panels
    top, bot = 54, H - 20
    left_box = (18, top, 468, bot)
    right_box = (484, top, W - 18, bot)
    rr(d, left_box, 10, CARD, outline=BORDER, width=1)
    rr(d, right_box, 10, CARD, outline=BORDER, width=1)

    # ================= LEFT PANEL: MCP WAIT (1x REAL SPEED) =================
    lx0, lx1 = left_box[0] + 24, left_box[2] - 24
    bar_w = lx1 - lx0
    bar_h = 16

    tw(d, lx0, top + 24, "MCP WAIT", F_KICKER, MUTED, anchor="lm")
    tw(d, lx1, top + 24, "1× real speed", F_SMALL, MUTED, anchor="rm")

    cur_off = min(elapsed_ms, off_ms)
    cur_on = min(elapsed_ms, on_ms)
    off_done = elapsed_ms >= off_ms
    on_done = elapsed_ms >= on_ms

    # Without bar
    y1 = top + 64
    tw(d, lx0, y1, "Without", F_LABEL, SUB, anchor="lm")
    tw(d, lx1, y1, fmt_ms(cur_off), F_NUM, AMBER if off_done else AMBER_DIM, anchor="rm")
    rr(d, (lx0, y1 + 14, lx1, y1 + 14 + bar_h), 5, TRACK)
    if cur_off > 0:
        w_off = max(10, bar_w * (cur_off / off_ms))
        rr(d, (lx0, y1 + 14, lx0 + w_off, y1 + 14 + bar_h), 5, AMBER)

    # With Speculate bar
    y2 = top + 126
    tw(d, lx0, y2, "With Speculate", F_LABEL, FG, anchor="lm")
    tw(d, lx1, y2, fmt_ms(cur_on), F_NUM, GREEN, anchor="rm")
    rr(d, (lx0, y2 + 14, lx1, y2 + 14 + bar_h), 5, TRACK)
    if cur_on > 0:
        w_on = max(10, bar_w * (cur_on / off_ms))
        rr(d, (lx0, y2 + 14, lx0 + w_on, y2 + 14 + bar_h), 5, GREEN)

    # Bottom takeaway inside left panel
    d.line([(px(lx0), px(bot - 58)), (px(lx1), px(bot - 58))], fill=(29, 36, 47), width=px(1))
    live_pct = round((1.0 - on_ms / cur_off) * 100) if cur_off > on_ms else 0
    if finished or off_done:
        live_pct = pct_saved
    pct_col = GREEN if live_pct > 0 else MUTED
    tw(d, lx0, bot - 29, f"-{live_pct}%", F_BIG, pct_col, anchor="lm")
    pct_w = F_BIG.getlength(f"-{live_pct}%") / S
    tw(d, lx0 + pct_w + 8, bot - 26, "wait", F_STAT, SUB if live_pct > 0 else MUTED, anchor="lm")
    if finished or off_done:
        tw(d, lx1, bot - 26, f"hit: {int(hit_off + 0.5):,} → {int(hit_on + 0.5)} ms", F_SMALL, SUB, anchor="rm")

    # ================= RIGHT PANEL: PREFETCH TRADEOFF (24 DOTS) =================
    rx0, rx1 = right_box[0] + 24, right_box[2] - 24
    tw(d, rx0, top + 24, "PREFETCHES", F_KICKER, MUTED, anchor="lm")
    tw(d, rx1, top + 24, f"{TOTAL_PREFETCHES} total", F_SMALL, MUTED, anchor="rm")

    # 3 rows x 8 columns = 24 circles
    cols, rows_n = 8, 3
    dot_d = 18
    grid_w = rx1 - rx0
    gap_x = (grid_w - cols * dot_d) / (cols - 1)
    gap_y = 14
    gy0 = top + 64

    lit = TOTAL_PREFETCHES if finished else int(round(progress * TOTAL_PREFETCHES))
    lit_hits = min(lit, PREFETCH_HITS)
    lit_extra = max(0, lit - PREFETCH_HITS)

    for idx in range(TOTAL_PREFETCHES):
        r = idx // cols
        c = idx % cols
        cx0 = rx0 + c * (dot_d + gap_x)
        cy0 = gy0 + r * (dot_d + gap_y)
        if idx < lit:
            col = GREEN if idx < PREFETCH_HITS else CORAL
        else:
            col = DOT_EMPTY
        d.ellipse([px(cx0), px(cy0), px(cx0 + dot_d), px(cy0 + dot_d)], fill=col)

    # Bottom counts inside right panel
    d.line([(px(rx0), px(bot - 58)), (px(rx1), px(bot - 58))], fill=(29, 36, 47), width=px(1))

    # Hits count
    tw(d, rx0, bot - 29, f"{lit_hits}", F_BIG, GREEN, anchor="lm")
    hw = F_BIG.getlength(f"{lit_hits}") / S
    tw(d, rx0 + hw + 8, bot - 26, "hits", F_STAT, SUB, anchor="lm")

    # Extra reads count (right side)
    mid_x = rx0 + 130
    tw(d, mid_x, bot - 29, f"{lit_extra}", F_BIG, CORAL if lit_extra > 0 else MUTED, anchor="lm")
    ew = F_BIG.getlength(f"{lit_extra}") / S
    tw(d, mid_x + ew + 8, bot - 26, "extra reads", F_STAT, SUB, anchor="lm")

    return im


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", nargs="?", default="docs/assets/tradeoff.gif")
    ap.add_argument("results", nargs="?", default=DEFAULT_RESULTS)
    args = ap.parse_args()

    metrics = load_metrics(args.results)
    end_ms = metrics["off_ms"]

    out_path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    tmp = tempfile.mkdtemp(dir=os.path.dirname(out_path))

    try:
        schedule = [(0.0, False, LEAD_S)]
        step_ms = 1000.0 / FPS
        t_ms = step_ms
        while t_ms < end_ms:
            schedule.append((t_ms, False, 1.0 / FPS))
            t_ms += step_ms
        schedule.append((end_ms, True, HOLD_S))

        paths = []
        for i, (ms, fin, dur) in enumerate(schedule):
            p = os.path.join(tmp, f"{i:04d}.png")
            draw_frame(ms, metrics, fin).save(p)
            paths.append((p, dur))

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
        print(
            f"wrote {out_path} ({os.path.getsize(out_path):,} bytes, {len(paths)} frames, {W}x{H}) "
            f"off={metrics['off_ms']:.0f}ms on={metrics['on_ms']:.0f}ms "
            f"hit={metrics['hit_off_ms']:.0f}->{metrics['hit_on_ms']:.0f}ms"
        )
    finally:
        shutil.rmtree(tmp)


if __name__ == "__main__":
    main()
