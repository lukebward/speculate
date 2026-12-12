#!/usr/bin/env python3
"""Render a minimal 1x real-speed GIF showing Speculate's v1.2.0 live benchmark
gain and tradeoff directly from eval/live/results/2026-12-08-suite-improve-prediction.summary.json.

Left panel:  median total MCP wait (Without vs With Speculate) across the 8
             active workflows, animated at 1x real speed, plus follow-up median.
Right panel: total prefetches across all 138 sessions (31 hits vs 40 extra
             read-only calls).

Usage: render.py [out.gif] [summary.json]
"""
import argparse
import json
import os
import shutil
import statistics
import subprocess
import tempfile
from PIL import Image, ImageDraw, ImageFont

DEFAULT_SUMMARY = "eval/live/results/2026-12-08-suite-improve-prediction.summary.json"
TOTAL_SESSIONS = 138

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

FG = (240, 244, 248)
SUB = (145, 154, 166)
MUTED = (96, 106, 120)

AMBER = (232, 152, 66)
AMBER_DIM = (176, 120, 58)
GREEN = (52, 211, 153)
CORAL = (224, 108, 117)


def load_metrics(summary_path):
    rows = json.load(open(summary_path))
    active = [r for r in rows if r.get("n_pairs") and r.get("started", 0) > 0]
    return {
        "off_ms": statistics.median(r["mcp_wait_off"] for r in active),
        "on_ms": statistics.median(r["mcp_wait_on"] for r in active),
        "fu_off_ms": statistics.median(r["followup_off"] for r in active),
        "fu_on_ms": statistics.median(r["followup_on"] for r in active),
        "hits": sum(r.get("served", 0) for r in rows),
        "extra": sum(r.get("wasted", 0) for r in rows),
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


def draw_frame(elapsed_ms, m, finished):
    off_ms, on_ms = m["off_ms"], m["on_ms"]
    fu_off, fu_on = m["fu_off_ms"], m["fu_on_ms"]
    hits, extra = m["hits"], m["extra"]
    total_prefetches = hits + extra
    pct_saved = round((1.0 - on_ms / off_ms) * 100)
    progress = min(1.0, elapsed_ms / off_ms) if off_ms > 0 else 1.0

    im = Image.new("RGB", (W * S, H * S), BG)
    d = ImageDraw.Draw(im)

    # Outer border
    rr(d, (1, 1, W - 1, H - 1), 12, BG, outline=BORDER, width=1)

    # Minimal header
    tw(d, 24, 29, "Speculate", F_TITLE, FG, anchor="lm")
    tw(d, W - 24, 29, f"v1.2.0 · {TOTAL_SESSIONS} real Claude Code sessions", F_SUB, SUB, anchor="rm")

    # Two balanced side-by-side cards
    top, bot = 54, H - 20
    left_box = (18, top, 444, bot)
    right_box = (460, top, W - 18, bot)
    rr(d, left_box, 10, CARD, outline=BORDER, width=1)
    rr(d, right_box, 10, CARD, outline=BORDER, width=1)

    bar_h = 16
    y1 = top + 64
    y2 = top + 126

    # ================= LEFT CARD: MCP WAIT (1x REAL SPEED) =================
    lx0, lx1 = left_box[0] + 24, left_box[2] - 24
    lbar_w = lx1 - lx0

    tw(d, lx0, top + 24, "MCP WAIT (MEDIAN)", F_KICKER, MUTED, anchor="lm")
    tw(d, lx1, top + 24, "1× real speed", F_SMALL, MUTED, anchor="rm")

    cur_off = min(elapsed_ms, off_ms)
    cur_on = min(elapsed_ms, on_ms)
    off_done = elapsed_ms >= off_ms

    # Without bar
    tw(d, lx0, y1, "Without", F_LABEL, SUB, anchor="lm")
    tw(d, lx1, y1, fmt_ms(cur_off), F_NUM, AMBER if off_done else AMBER_DIM, anchor="rm")
    rr(d, (lx0, y1 + 14, lx1, y1 + 14 + bar_h), 5, TRACK)
    if cur_off > 0:
        w_off = max(10, lbar_w * (cur_off / off_ms))
        rr(d, (lx0, y1 + 14, lx0 + w_off, y1 + 14 + bar_h), 5, AMBER)

    # With Speculate bar
    tw(d, lx0, y2, "With Speculate", F_LABEL, FG, anchor="lm")
    tw(d, lx1, y2, fmt_ms(cur_on), F_NUM, GREEN, anchor="rm")
    rr(d, (lx0, y2 + 14, lx1, y2 + 14 + bar_h), 5, TRACK)
    if cur_on > 0:
        w_on = max(10, lbar_w * (cur_on / off_ms))
        rr(d, (lx0, y2 + 14, lx0 + w_on, y2 + 14 + bar_h), 5, GREEN)

    # Bottom stat inside left card
    d.line([(px(lx0), px(bot - 58)), (px(lx1), px(bot - 58))], fill=(29, 36, 47), width=px(1))
    live_pct = round((1.0 - on_ms / cur_off) * 100) if cur_off > on_ms else 0
    if finished or off_done:
        live_pct = pct_saved
    pct_col = GREEN if live_pct > 0 else MUTED
    tw(d, lx0, bot - 29, f"-{live_pct}%", F_BIG, pct_col, anchor="lm")
    pct_w = F_BIG.getlength(f"-{live_pct}%") / S
    tw(d, lx0 + pct_w + 8, bot - 26, "total", F_STAT, SUB if live_pct > 0 else MUTED, anchor="lm")
    if finished or off_done:
        tw(d, lx1, bot - 26, f"follow-up: {int(fu_off + 0.5)} → {int(fu_on + 0.5)} ms", F_SMALL, SUB, anchor="rm")

    # ================= RIGHT CARD: PREFETCH TRADEOFF =================
    rx0, rx1 = right_box[0] + 24, right_box[2] - 24
    rbar_w = rx1 - rx0
    max_count = max(hits, extra)

    tw(d, rx0, top + 24, "PREFETCHES", F_KICKER, MUTED, anchor="lm")
    tw(d, rx1, top + 24, f"{total_prefetches} total", F_SMALL, MUTED, anchor="rm")

    cur_hits = hits if finished else int(round(progress * hits))
    cur_extra = extra if finished else int(round(progress * extra))

    # Hits bar
    tw(d, rx0, y1, "Hits", F_LABEL, FG, anchor="lm")
    tw(d, rx1, y1, f"{cur_hits}", F_NUM, GREEN, anchor="rm")
    rr(d, (rx0, y1 + 14, rx1, y1 + 14 + bar_h), 5, TRACK)
    if cur_hits > 0:
        wh = max(10, rbar_w * (cur_hits / max_count))
        rr(d, (rx0, y1 + 14, rx0 + wh, y1 + 14 + bar_h), 5, GREEN)

    # Extra reads bar
    tw(d, rx0, y2, "Extra reads", F_LABEL, SUB, anchor="lm")
    tw(d, rx1, y2, f"{cur_extra}", F_NUM, CORAL, anchor="rm")
    rr(d, (rx0, y2 + 14, rx1, y2 + 14 + bar_h), 5, TRACK)
    if cur_extra > 0:
        we = max(10, rbar_w * (cur_extra / max_count))
        rr(d, (rx0, y2 + 14, rx0 + we, y2 + 14 + bar_h), 5, CORAL)

    # Bottom counts inside right card
    d.line([(px(rx0), px(bot - 58)), (px(rx1), px(bot - 58))], fill=(29, 36, 47), width=px(1))
    tw(d, rx0, bot - 29, f"{cur_hits}", F_BIG, GREEN, anchor="lm")
    hw = F_BIG.getlength(f"{cur_hits}") / S
    tw(d, rx0 + hw + 8, bot - 26, "hits", F_STAT, SUB, anchor="lm")

    mid_x = rx0 + 126
    tw(d, mid_x, bot - 29, f"{cur_extra}", F_BIG, CORAL if cur_extra > 0 else MUTED, anchor="lm")
    ew = F_BIG.getlength(f"{cur_extra}") / S
    tw(d, mid_x + ew + 8, bot - 26, "extra reads", F_STAT, SUB, anchor="lm")

    return im


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", nargs="?", default="docs/assets/v12-benchmark.gif")
    ap.add_argument("summary", nargs="?", default=DEFAULT_SUMMARY)
    args = ap.parse_args()

    m = load_metrics(args.summary)
    end_ms = m["off_ms"]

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
            draw_frame(ms, m, fin).save(p)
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
            f"total={m['off_ms']:.0f}->{m['on_ms']:.0f}ms fu={m['fu_off_ms']:.0f}->{m['fu_on_ms']:.0f}ms "
            f"hits={m['hits']} extra={m['extra']}"
        )
    finally:
        shutil.rmtree(tmp)


if __name__ == "__main__":
    main()
