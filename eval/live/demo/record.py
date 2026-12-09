#!/usr/bin/env python3
"""Record two real interactive Claude Code sessions (Speculate OFF | ON) side by side.

Both run in tmux panes started at the same instant; each pane is snapshotted
(with ANSI colors) every ~100 ms with wall-clock timestamps. Output: a
frames.jsonl consumed by render.py. Nothing is staged: what is captured is
what the TUI drew, when it drew it.

Usage: record.py OUT.jsonl "PROMPT" "ALLOWED,TOOLS" [MODEL]
Env:   BENCH_CWD (dir with the MCP server), BENCH_PLUGIN_DIR (local build for
       the ON pane; otherwise the installed plugin is toggled).
"""
import json, os, shlex, subprocess, sys, time

SESSION = "specdemo"
COLS, ROWS = 92, 30
CWD = os.environ.get("BENCH_CWD", os.getcwd())
PLUGIN_DIR = os.environ.get("BENCH_PLUGIN_DIR")
OUT, PROMPT, TOOLS = sys.argv[1], sys.argv[2], sys.argv[3]
MODEL = sys.argv[4] if len(sys.argv) > 4 else ""
MAX_S = 90


def tmux(*a):
    return subprocess.run(["tmux", *a], capture_output=True, text=True).stdout


def cmd(on):
    # Each pane runs live.py: a real headless session printing its events live.
    here = os.path.dirname(os.path.abspath(__file__))
    parts = [os.path.join(here, "venv/bin/python"), os.path.join(here, "live.py"),
             "on" if on else "off", PROMPT, TOOLS] + ([MODEL] if MODEL else [])
    return f"cd {shlex.quote(CWD)} && clear && " + " ".join(shlex.quote(p) for p in parts)


tmux("kill-session", "-t", SESSION)
tmux("new-session", "-d", "-s", SESSION, "-x", str(COLS * 2 + 1), "-y", str(ROWS), "bash", "--norc")
tmux("split-window", "-h", "-t", SESSION, "-l", str(COLS), "bash", "--norc")
tmux("set-option", "-t", SESSION, "status", "off")
time.sleep(0.5)
left, right = tmux("list-panes", "-t", SESSION, "-F", "#{pane_id}").split()[:2]
# Type the command in both panes, then press Enter in both back to back.
tmux("send-keys", "-t", left, "-l", cmd(False))
tmux("send-keys", "-t", right, "-l", cmd(True))
time.sleep(0.5)
t0 = time.monotonic()
tmux("send-keys", "-t", left, "Enter"); tmux("send-keys", "-t", right, "Enter")

with open(OUT, "w") as f:
    last, idle_since = None, None
    while time.monotonic() - t0 < MAX_S:
        t = time.monotonic() - t0
        a = tmux("capture-pane", "-e", "-p", "-t", left)
        b = tmux("capture-pane", "-e", "-p", "-t", right)
        f.write(json.dumps({"t": round(t, 3), "off": a, "on": b}) + "\n")
        if (a, b) == last:
            idle_since = idle_since if idle_since is not None else t
            if t > 15 and t - idle_since > 8: break  # both settled
        else:
            idle_since = None
        last = (a, b)
        time.sleep(0.1)
tmux("kill-session", "-t", SESSION)
print("recorded", OUT)
