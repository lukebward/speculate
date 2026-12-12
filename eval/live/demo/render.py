#!/usr/bin/env python3
"""Render an event log from record.py into a side-by-side GIF at real speed.

Each tool call is a row with a bar that grows for as long as the call is
waiting, so the difference between a network round trip and a prefetched
result is visible without reading numbers. All times come from the log.

Usage: render.py events.jsonl out.gif
"""
import json, os, shutil, subprocess, sys, tempfile, textwrap
from PIL import Image, ImageDraw, ImageFont

LOG, OUT = sys.argv[1], sys.argv[2]
S = 2                                   # supersample, downscaled by ffmpeg
W, PW, PAD = 1000, 500, 22              # final px: canvas, pane width, padding
FPS, HOLD = 12.5, 4.0
BAR_MS, BAR_W = 1200, 250               # bar full scale
SERVED_MS = 100                         # below this a call cannot have been a network round trip
FD = os.path.expanduser("~/.local/share/fonts/JetBrainsMonoNerd/")
def F(name, px): return ImageFont.truetype(FD + f"JetBrainsMonoNerdFont{name}.ttf", px * S)
f_title, f_label, f_big = F("-Bold", 17), F("-Bold", 13), F("-Bold", 26)
f_mono, f_monob, f_small, f_text = F("Mono-Regular", 14), F("Mono-Bold", 14), F("Mono-Regular", 12), F("Propo-Regular", 13)
BG, PANE, LINE = (13, 15, 20), (20, 23, 31), (38, 42, 54)
FG, DIM, FAINT = (226, 229, 235), (139, 146, 163), (84, 90, 106)
AMBER, GREEN, BLUE, TRACK = (245, 166, 35), (52, 211, 153), (110, 168, 254), (32, 36, 47)

rows = [json.loads(l) for l in open(LOG)]
meta, events = rows[0], rows[1:]
done = {s: next(e["t"] for e in events if e["side"] == s and e["kind"] == "done") for s in ("off", "on")}
end_t = max(done.values())
max_calls = max(sum(1 for e in events if e["side"] == s and e["kind"] == "call") for s in ("off", "on"))
TEXT_LINES, ROW_H = 5, 50
TOP = 92
PANE_H = 46 + max_calls * ROW_H + 14 + TEXT_LINES * 19 + 16 + 62
H = TOP + PANE_H + 44


def state(side, t):
    calls, text, by_id = [], "", {}
    for e in events:
        if e["side"] != side or e["t"] > t: continue
        if e["kind"] == "call":
            c = dict(name=e["name"], method=e["args"].get("method"), start=e["t"], end=None); by_id[e["id"]] = c; calls.append(c)
        elif e["kind"] == "result": by_id[e["id"]]["end"] = e["t"]
        elif e["kind"] == "text": text += e["text"]
    return calls, text


def tw(d, xy, s, font, fill, anchor="la"):
    d.text((xy[0] * S, xy[1] * S), s, font=font, fill=fill, anchor=anchor)


def rr(d, box, r, fill):
    d.rounded_rectangle([v * S for v in box], radius=r * S, fill=fill)


def pane(d, side, x0, t):
    accent = GREEN if side == "on" else AMBER
    calls, text = state(side, t)
    fin = t >= done[side]
    rr(d, (x0 + 8, TOP, x0 + PW - 8, TOP + PANE_H), 10, PANE)
    x, y, xr = x0 + PAD, TOP + 16, x0 + PW - PAD
    tw(d, (x, y), "WITH SPECULATE" if side == "on" else "WITHOUT SPECULATE", f_label, accent)
    waiting = any(c["end"] is None for c in calls)
    status = "done" if fin else "waiting on GitHub" if waiting else "writing" if text.strip() else "thinking"
    if not fin: status += "." * (1 + int(t * 2.5) % 3)
    tw(d, (xr, y), status, f_small, accent if fin else DIM, "ra")
    y += 30
    spans, cur = sorted((c["start"], c["end"] if c["end"] is not None else t) for c in calls), None
    wait_ms = 0.0  # wall time with at least one call outstanding (parallel calls are not double counted)
    for a, b in spans:
        if cur is None or a > cur[1]:
            if cur: wait_ms += (cur[1] - cur[0]) * 1000
            cur = [a, b]
        else: cur[1] = max(cur[1], b)
    if cur: wait_ms += (cur[1] - cur[0]) * 1000
    for i in range(max_calls):
        if i < len(calls):
            c = calls[i]
            ms = ((c["end"] if c["end"] is not None else t) - c["start"]) * 1000
            served = c["end"] is not None and ms < SERVED_MS
            color = GREEN if served else AMBER
            d.ellipse([(x) * S, (y + 5) * S, (x + 8) * S, (y + 13) * S], fill=BLUE)
            tw(d, (x + 16, y), c["name"], f_monob, FG)
            if c["method"]: tw(d, (x + 16 + f_monob.getlength(c["name"] + " ") / S, y), c["method"], f_mono, DIM)
            by = y + 25
            rr(d, (x + 16, by, x + 16 + BAR_W, by + 8), 4, TRACK)
            bw = max(8, min(BAR_W, BAR_W * ms / BAR_MS))
            rr(d, (x + 16, by, x + 16 + bw, by + 8), 4, color)
            label = f"{ms:,.0f} ms"
            tw(d, (x + 16 + BAR_W + 12, by - 6), label, f_monob if c["end"] is not None else f_mono, color)
            if served:
                tw(d, (x + 16 + BAR_W + 12 + f_monob.getlength(label + " ") / S, by - 5), "prefetched", f_small, GREEN)
        y += ROW_H
    y += 14
    lines = textwrap.wrap(" ".join(text.replace("**", "").replace("`", "").replace("#", "").split()), 54)
    more = len(lines) > TEXT_LINES
    for i, ln in enumerate(lines[:TEXT_LINES]):
        if more and i == TEXT_LINES - 1: ln = ln[:50].rstrip() + " …"
        tw(d, (x, y + i * 19), ln, f_text, DIM)
    y += TEXT_LINES * 19 + 16
    d.line([(x) * S, y * S, xr * S, y * S], fill=LINE, width=S)
    y += 14
    tw(d, (x, y - 2), "TOOL WAIT", f_small, FAINT); tw(d, (x, y + 14), f"{wait_ms:,.0f} ms", f_big, accent)
    tw(d, (xr, y - 2), "SESSION", f_small, FAINT, "ra")
    tw(d, (xr, y + 14), f"{min(t, done[side]):.1f} s", f_big, FG if fin else DIM, "ra")


def frame(t):
    im = Image.new("RGB", (W * S, H * S), BG); d = ImageDraw.Draw(im)
    tw(d, (PAD + 8, 18), "Speculate", f_title, AMBER)
    tw(d, (W - PAD - 8, 22), "two real Claude Code sessions, started together, real speed", f_small, DIM, "ra")
    rr(d, (8, 48, W - 8, 82), 8, PANE)
    p = meta["prompt"]; room = 108
    tw(d, (PAD + 8, 56), ">", f_monob, BLUE)
    tw(d, (PAD + 26, 56), p if len(p) <= room else p[:room - 1] + "…", f_mono, FG)
    pane(d, "off", 0, t); pane(d, "on", PW, t)
    tw(d, (PAD + 8, H - 30), f"Claude {meta['model'].title()} · GitHub's hosted MCP server · a pull request neither session had seen", f_small, FAINT)
    return im


tmp = tempfile.mkdtemp(dir=os.path.dirname(os.path.abspath(OUT)))
n = int(end_t * FPS) + 2
times = [i / FPS for i in range(n)]
listing = []
for i, t in enumerate(times):
    path = os.path.join(tmp, f"{i:05d}.png"); frame(t).save(path)
    listing.append((path, HOLD if i == n - 1 else 1 / FPS))
with open(os.path.join(tmp, "list.txt"), "w") as f:
    for p, dur in listing: f.write(f"file '{p}'\nduration {dur:.3f}\n")
    f.write(f"file '{listing[-1][0]}'\n")
pal = os.path.join(tmp, "pal.png")
base = ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", os.path.join(tmp, "list.txt")]
sc = f"scale={W}:-1:flags=lanczos"
subprocess.run(base + ["-vf", f"{sc},palettegen=max_colors=96:stats_mode=diff", pal], check=True)
subprocess.run(base + ["-i", pal, "-lavfi", f"{sc}[x];[x][1:v]paletteuse=dither=none", "-fps_mode", "vfr", OUT], check=True)
shutil.copy(listing[-1][0], OUT.replace(".gif", "-last.png"))
shutil.copy(listing[int(n * 0.45)][0], OUT.replace(".gif", "-mid.png"))
shutil.rmtree(tmp)
print("frames", n, "done", done, "size", os.path.getsize(OUT), "px", W, H)
