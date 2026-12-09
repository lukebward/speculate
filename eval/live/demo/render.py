#!/usr/bin/env python3
"""Render frames.jsonl (from record.py) into a real-time side-by-side GIF.

Each pane snapshot is replayed through a pyte terminal emulator and drawn with
Pillow. Frame durations are the real capture intervals. The only overlays are
labels and a per-pane elapsed clock that stops when that pane last changed.

Usage: render.py frames.jsonl out.gif "subtitle" ["footer note"] [start_s]
"""
import json, os, shutil, subprocess, sys, tempfile
import pyte
from PIL import Image, ImageDraw, ImageFont

FR, OUT, SUB = sys.argv[1], sys.argv[2], sys.argv[3]
NOTE = sys.argv[4] if len(sys.argv) > 4 else ""
START = float(sys.argv[5]) if len(sys.argv) > 5 else 0.0  # trim shell startup
COLS, ROWS = 92, 30
SHOW = int(os.environ.get("GIF_ROWS", ROWS))  # rows drawn (the pane itself stays ROWS tall)
FONT_DIR = os.path.expanduser("~/.local/share/fonts/JetBrainsMonoNerd/")
S = 2  # render at 2x, downscale for crisp text
FS = 13 * S
font = ImageFont.truetype(FONT_DIR + "JetBrainsMonoNerdFontMono-Regular.ttf", FS)
bold = ImageFont.truetype(FONT_DIR + "JetBrainsMonoNerdFontMono-Bold.ttf", FS)
hfont = ImageFont.truetype(FONT_DIR + "JetBrainsMonoNerdFontMono-Bold.ttf", 15 * S)
sfont = ImageFont.truetype(FONT_DIR + "JetBrainsMonoNerdFontMono-Regular.ttf", 12 * S)
CW = round(font.getlength("M")); CH = round(FS * 1.32)
PAD = 14 * S; HDR = 58 * S; FTR = 30 * S; GAP = 2 * S
PW = COLS * CW + 2 * PAD
W = PW * 2 + GAP; H = HDR + SHOW * CH + 2 * PAD + FTR
BG = (22, 24, 31); PANE = (16, 17, 23); FG = (220, 223, 228); DIM = (130, 136, 150)
AMBER = (245, 166, 35); GREEN = (52, 211, 153)
NAMED = {"black": (40, 42, 54), "red": (239, 83, 80), "green": (102, 187, 106), "brown": (229, 192, 123),
         "yellow": (229, 192, 123), "blue": (97, 175, 239), "magenta": (198, 120, 221), "cyan": (86, 182, 194),
         "white": (220, 223, 228)}
BRIGHT = {"brightblack": (110, 116, 130), "brightred": (255, 120, 117), "brightgreen": (152, 230, 140),
          "brightbrown": (255, 220, 140), "brightyellow": (255, 220, 140), "brightblue": (140, 200, 255),
          "brightmagenta": (230, 160, 250), "brightcyan": (130, 220, 230), "brightwhite": (255, 255, 255)}


def col(c, default):
    if c in NAMED: return NAMED[c]
    if c in BRIGHT: return BRIGHT[c]
    if isinstance(c, str) and len(c) == 6:
        try: return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))
        except ValueError: pass
    return default


def screen(text):
    sc = pyte.Screen(COLS, ROWS); st = pyte.Stream(sc)
    st.feed(text.rstrip("\n").replace("\n", "\r\n"))
    return sc


def draw_pane(d, sc, x0, y0):
    for y in range(SHOW):
        row = sc.buffer[y]
        for x in range(COLS):
            ch = row[x]
            fg = col(ch.fg, FG); bg = col(ch.bg, None)
            if ch.reverse: fg, bg = (bg or PANE), fg
            px, py = x0 + x * CW, y0 + y * CH
            if bg: d.rectangle([px, py, px + CW - 1, py + CH - 1], fill=bg)
            if ch.data.strip():
                d.text((px, py + S), ch.data, font=bold if ch.bold else font, fill=fg)


frames = [json.loads(l) for l in open(FR)]
frames = [dict(fr, t=fr["t"] - START) for fr in frames if fr["t"] >= START]


def done_at(key):  # last time this pane's content changed
    last, t_last = None, 0
    for fr in frames:
        if fr[key] != last: last, t_last = fr[key], fr["t"]
    return t_last


done = {"off": done_at("off"), "on": done_at("on")}
end_t = max(done.values()) + 3.0
frames = [fr for fr in frames if fr["t"] <= end_t]

tmp = tempfile.mkdtemp(dir=os.path.dirname(os.path.abspath(OUT)))
listing, prev_key, last_path = [], None, None
for i, fr in enumerate(frames):
    t = fr["t"]
    clock = {k: min(t, done[k]) for k in done}
    key = (fr["off"], fr["on"], round(clock["off"], 1), round(clock["on"], 1))
    nxt = frames[i + 1]["t"] if i + 1 < len(frames) else t + 3.0
    dur = max(nxt - t, 0.02)
    if key == prev_key:
        listing[-1][1] += dur; continue
    prev_key = key
    im = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(im)
    d.text((PAD, 10 * S), "Speculate", font=hfont, fill=AMBER)
    d.text((PAD + hfont.getlength("Speculate  "), 12 * S), SUB, font=sfont, fill=DIM)
    for idx, (k, label, accent) in enumerate((("off", "WITHOUT SPECULATE", AMBER), ("on", "WITH SPECULATE", GREEN))):
        x0 = idx * (PW + GAP)
        d.text((x0 + PAD, 34 * S), label, font=sfont, fill=accent)
        fin = t >= done[k]
        ctext = f"{clock[k]:5.1f} s" + ("  done" if fin else "")
        d.text((x0 + PW - PAD - sfont.getlength(ctext), 34 * S), ctext, font=sfont, fill=accent if fin else FG)
        d.rectangle([x0, HDR, x0 + PW - 1, HDR + SHOW * CH + 2 * PAD], fill=PANE)
        draw_pane(d, screen(fr[k]), x0 + PAD, HDR + PAD)
    d.text((PAD, H - FTR + 7 * S), "Real Claude Code sessions, recorded live, played back at real speed. Same prompt, started together.",
           font=sfont, fill=DIM)
    if NOTE: d.text((W - PAD - sfont.getlength(NOTE), H - FTR + 7 * S), NOTE, font=sfont, fill=DIM)
    path = os.path.join(tmp, f"{i:05d}.png"); im.save(path)
    listing.append([path, dur]); last_path = path

with open(os.path.join(tmp, "list.txt"), "w") as f:
    for p, dur in listing: f.write(f"file '{p}'\nduration {dur:.3f}\n")
    f.write(f"file '{last_path}'\n")
pal = os.path.join(tmp, "pal.png")
base = ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", os.path.join(tmp, "list.txt")]
subprocess.run(base + ["-vf", "scale=iw/2:-1:flags=lanczos,palettegen=max_colors=128:stats_mode=diff", pal], check=True)
subprocess.run(base + ["-i", pal, "-lavfi", "scale=iw/2:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=none",
                       "-fps_mode", "vfr", OUT], check=True)
shutil.copy(last_path, OUT.replace(".gif", "-last.png"))
shutil.rmtree(tmp)
print("frames", len(listing), "done", done, "size", os.path.getsize(OUT))
