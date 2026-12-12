#!/usr/bin/env python3
"""Render the live MCP benchmark results as a real-speed animated GIF.

Each row replays the median measured wait time (Without vs With Speculate)
at 1x real speed on a shared 0..1,500 ms axis so the difference between a
network round trip (~1.5 s) and a prefetched result (~9 ms) is felt directly.

Data source: paired OFF/ON Claude Code sessions against 4 live hosted MCP
servers (see docs/design/local-learning-benchmark.md).

Usage: render.py [out.gif] [--preview-dir DIR]
"""
import argparse
import os
import shutil
import subprocess
import tempfile
from PIL import Image, ImageDraw, ImageFont

# Real paired held-out medians from docs/design/local-learning-benchmark.md
ROWS = [
    ("GitHub", "URL -> issue_read", 1486, 8.7),
    ("GitHub", "list_issues -> issue_read", 1376, 410.0),
    ("Microsoft Learn", "docs_search -> docs_fetch", 281, 10.0),
    ("OpenAI Docs", "search_docs -> fetch_doc", 96, 8.9),
    ("Nuxt Docs", "list-blog-posts -> get-blog-post", 75, 8.5),
]

S = 2  # 2x supersample, downscaled with lanczos
W, H = 880, 386
FPS = 25
LEAD_S = 0.32
HOLD_S = 3.60
MAX_MS = 1500
END_MS = max(r[2] for r in ROWS)  # 1,486 ms

# Palette (GitHub dark-friendly slate)
BG = (13, 17, 23)
CARD = (19, 24, 32)
BORDER = (36, 43, 54)
GRID = (30, 36, 46)
TRACK = (28, 34, 44)
FG = (240, 244, 248)
SUB = (145, 154, 166)
MUTED = (92, 101, 114)
AMBER = (232, 152, 66)
AMBER_DIM = (182, 124, 62)
GREEN = (52, 211, 153)
BADGE_BG = (17, 50, 39)
BADGE_BORDER = (34, 99, 75)
PLAYHEAD = (180, 192, 208)


def load_sans(px, weight="Regular"):
    candidates = [
        "/usr/share/fonts/adwaita-sans-fonts/AdwaitaSans-Regular.ttf",
        "/usr/share/fonts/abattis-cantarell-vf-fonts/Cantarell-VF.otf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            font = ImageFont.truetype(path, px * S)
            try:
                font.set_variation_by_name(weight)
            except Exception:
                pass
            return font
    return ImageFont.load_default()


def load_mono(px, bold=False):
    jb_dir = os.path.expanduser("~/.local/share/fonts/JetBrainsMonoNerd/")
    candidates = [
        jb_dir + ("JetBrainsMonoNerdFontMono-Bold.ttf" if bold else "JetBrainsMonoNerdFontMono-Regular.ttf"),
        jb_dir + ("JetBrainsMonoNerdFont-Bold.ttf" if bold else "JetBrainsMonoNerdFont-Regular.ttf"),
        "/usr/share/fonts/adwaita-mono-fonts/" + ("AdwaitaMono-Bold.ttf" if bold else "AdwaitaMono-Regular.ttf"),
        "/usr/share/fonts/truetype/dejavu/" + ("DejaVuSansMono-Bold.ttf" if bold else "DejaVuSansMono.ttf"),
    ]
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, px * S)
    return ImageFont.load_default()


F_TITLE = load_sans(17, "Bold")
F_SUB = load_sans(12, "Regular")
F_LEGEND = load_sans(12, "Medium")
F_SERVER = load_sans(13, "SemiBold")
F_WORKFLOW = load_mono(11, bold=False)
F_AXIS = load_mono(10, bold=False)
F_NUM = load_mono(12, bold=False)
F_NUM_BOLD = load_mono(12, bold=True)
F_CLOCK = load_mono(13, bold=True)
F_BADGE = load_mono(11, bold=True)
F_FOOT = load_sans(11, "Regular")


def px(v):
    return int(round(v * S))


def tw(d, x, y, text, font, fill, anchor="la"):
    d.text((px(x), px(y)), text, font=font, fill=fill, anchor=anchor)


def rr(d, box, r, fill, outline=None, width=1):
    d.rounded_rectangle(
        [px(v) for v in box],
        radius=px(r),
        fill=fill,
        outline=outline,
        width=px(width) if outline else 0,
    )


def fmt_ms(ms):
    return f"{int(ms + 0.5):,}"


def draw_frame(elapsed_ms, finished):
    im = Image.new("RGB", (W * S, H * S), BG)
    d = ImageDraw.Draw(im)

    # Outer frame card
    rr(d, (1, 1, W - 1, H - 1), 12, BG, outline=BORDER, width=1)

    # Header
    tw(d, 26, 30, "Speculate", F_TITLE, FG, anchor="lm")
    title_w = F_TITLE.getlength("Speculate") / S
    tw(d, 26 + title_w + 12, 31, "Live MCP wait · 1× real speed", F_SUB, SUB, anchor="lm")

    # Legend + live clock (top right)
    clock_x = W - 26
    clock_str = f"{min(elapsed_ms, END_MS):,.0f} ms"
    tw(d, clock_x, 31, clock_str, F_CLOCK, FG if finished else SUB, anchor="rm")

    # Legend dots left of clock
    leg_x = clock_x - 98
    tw(d, leg_x, 31, "With Speculate", F_LEGEND, SUB, anchor="rm")
    dot2_x = leg_x - F_LEGEND.getlength("With Speculate") / S - 10
    d.ellipse([px(dot2_x - 4), px(27), px(dot2_x + 4), px(35)], fill=GREEN)

    leg1_x = dot2_x - 20
    tw(d, leg1_x, 31, "Without", F_LEGEND, SUB, anchor="rm")
    dot1_x = leg1_x - F_LEGEND.getlength("Without") / S - 10
    d.ellipse([px(dot1_x - 4), px(27), px(dot1_x + 4), px(35)], fill=AMBER)

    # Chart panel
    chart_top = 60
    chart_bot = 342
    rr(d, (18, chart_top, W - 18, chart_bot), 10, CARD, outline=BORDER, width=1)

    # Column geometry
    label_x = 34
    bar_x0 = 278
    bar_w = 330
    bar_x1 = bar_x0 + bar_w
    num_x = bar_x1 + 16
    badge_xr = W - 34

    # Axis labels + vertical gridlines
    axis_y = chart_top + 14
    grid_top = chart_top + 32
    grid_bot = chart_bot - 14
    for tick in (0, 500, 1000, 1500):
        tx = bar_x0 + bar_w * (tick / MAX_MS)
        d.line([(px(tx), px(grid_top)), (px(tx), px(grid_bot))], fill=GRID, width=px(1))
        lbl = "0" if tick == 0 else f"{tick:,} ms"
        anchor = "la" if tick == 0 else ("ra" if tick == 1500 else "ma")
        tw(d, tx, axis_y, lbl, F_AXIS, MUTED, anchor=anchor)

    # Rows
    row_top0 = chart_top + 42
    row_h = 48
    bar_h = 8
    bar_gap = 6

    for idx, (server, workflow, off_ms, on_ms) in enumerate(ROWS):
        ry = row_top0 + idx * row_h

        # Subtle row separator
        if idx > 0:
            d.line([(px(32), px(ry - 6)), (px(W - 32), px(ry - 6))], fill=(25, 31, 41), width=px(1))

        # Server & workflow label
        tw(d, label_x, ry + 2, server, F_SERVER, FG)
        wf_display = workflow.replace("->", "→")
        tw(d, label_x, ry + 21, wf_display, F_WORKFLOW, SUB)

        # Bar tracks
        by_off = ry + 6
        by_on = by_off + bar_h + bar_gap
        rr(d, (bar_x0, by_off, bar_x1, by_off + bar_h), 4, TRACK)
        rr(d, (bar_x0, by_on, bar_x1, by_on + bar_h), 4, TRACK)

        # Current animated durations
        cur_off = min(elapsed_ms, off_ms)
        cur_on = min(elapsed_ms, on_ms)

        if cur_off > 0:
            w_off = max(6, bar_w * (cur_off / MAX_MS))
            rr(d, (bar_x0, by_off, bar_x0 + w_off, by_off + bar_h), 4, AMBER)

        if cur_on > 0:
            w_on = max(8, bar_w * (cur_on / MAX_MS))
            rr(d, (bar_x0, by_on, bar_x0 + w_on, by_on + bar_h), 4, GREEN)

        # Right-side readout: off -> on ms (vertically centered with bars)
        row_mid = by_off + bar_h + bar_gap / 2
        off_done = elapsed_ms >= off_ms
        on_done = elapsed_ms >= on_ms
        if elapsed_ms > 0:
            off_txt = f"{fmt_ms(cur_off)}"
            on_txt = f"{fmt_ms(cur_on)} ms"
            tw(d, num_x + 42, row_mid, off_txt, F_NUM, AMBER if off_done else AMBER_DIM, anchor="rm")
            tw(d, num_x + 54, row_mid, "→", F_NUM, MUTED, anchor="mm")
            tw(d, num_x + 66, row_mid, on_txt, F_NUM_BOLD if on_done else F_NUM, GREEN, anchor="lm")

        # Reduction badge (appears as soon as row finishes)
        if off_done:
            pct = round((1.0 - on_ms / off_ms) * 100)
            b_txt = f"-{pct}%"
            bw = 52
            bh = 22
            bx0 = badge_xr - bw
            by0 = row_mid - bh / 2
            rr(d, (bx0, by0, badge_xr, by0 + bh), 6, BADGE_BG, outline=BADGE_BORDER, width=1)
            tw(d, bx0 + bw / 2, row_mid, b_txt, F_BADGE, GREEN, anchor="mm")

    # Playhead during live sweep
    if 0 < elapsed_ms < END_MS:
        px_x = bar_x0 + bar_w * (elapsed_ms / MAX_MS)
        d.line([(px(px_x), px(grid_top)), (px(px_x), px(grid_bot))], fill=PLAYHEAD, width=px(1))

    # Minimal footer
    tw(d, 26, H - 27, "Paired Claude Code runs on 4 live hosted MCP servers (medians)", F_FOOT, MUTED)
    tw(d, W - 26, H - 27, "17 / 18 prefetches served", F_FOOT, SUB, anchor="ra")

    return im


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", nargs="?", default="docs/assets/benchmark.gif")
    ap.add_argument("--preview-dir", default=None)
    args = ap.parse_args()

    out_path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    tmp = tempfile.mkdtemp(dir=os.path.dirname(out_path))

    try:
        # Build frame schedule:
        # 1) Brief lead-in at 0 ms
        # 2) Real-speed frames from 40 ms to END_MS at FPS (40 ms/frame)
        # 3) Clean finished frame held for HOLD_S
        schedule = [(0.0, False, LEAD_S)]
        step_ms = 1000.0 / FPS
        t_ms = step_ms
        while t_ms < END_MS:
            schedule.append((t_ms, False, 1.0 / FPS))
            t_ms += step_ms
        schedule.append((float(END_MS), True, HOLD_S))

        paths = []
        for i, (ms, fin, dur) in enumerate(schedule):
            p = os.path.join(tmp, f"{i:04d}.png")
            draw_frame(ms, fin).save(p)
            paths.append((p, dur))

        if args.preview_dir:
            os.makedirs(args.preview_dir, exist_ok=True)
            for tag, idx in [("start", 0), ("early", 2), ("mid", len(paths) // 2), ("end", len(paths) - 1)]:
                shutil.copy(paths[idx][0], os.path.join(args.preview_dir, f"{tag}.png"))

        list_txt = os.path.join(tmp, "list.txt")
        with open(list_txt, "w") as f:
            for p, dur in paths:
                f.write(f"file '{p}'\nduration {dur:.4f}\n")
            f.write(f"file '{paths[-1][0]}'\n")

        pal = os.path.join(tmp, "pal.png")
        base = ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list_txt]
        sc = f"scale={W}:-1:flags=lanczos"
        subprocess.run(base + ["-vf", f"{sc},palettegen=max_colors=96:stats_mode=diff", pal], check=True)
        subprocess.run(
            base + ["-i", pal, "-lavfi", f"{sc}[x];[x][1:v]paletteuse=dither=none", "-fps_mode", "vfr", out_path],
            check=True,
        )
        print(f"wrote {out_path} ({os.path.getsize(out_path):,} bytes, {len(paths)} frames, {W}x{H})")
    finally:
        shutil.rmtree(tmp)


if __name__ == "__main__":
    main()
