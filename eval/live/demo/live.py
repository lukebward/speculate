#!/usr/bin/env python3
"""One pane of the demo: run a real headless Claude Code session and print its
events as they arrive — the prompt, each MCP call with its measured wait, and
the answer as it streams. Timings are wall-clock, measured here.

Usage: live.py on|off "PROMPT" "ALLOWED,TOOLS" [MODEL]
"""
import json, os, subprocess, sys, textwrap, time

ON = sys.argv[1] == "on"
PROMPT, TOOLS = sys.argv[2], sys.argv[3]
MODEL = sys.argv[4] if len(sys.argv) > 4 else "haiku"
PLUGIN_DIR = os.environ.get("BENCH_PLUGIN_DIR")
WIDTH = 88
DIM, RST, B = "\x1b[2m", "\x1b[0m", "\x1b[1m"
BLUE, GREEN, AMBER, GREY = "\x1b[38;5;75m", "\x1b[38;5;78m", "\x1b[38;5;214m", "\x1b[38;5;245m"

if PLUGIN_DIR:
    plug = ["--settings", json.dumps({"enabledPlugins": {"speculate@speculate": False}})]
    if ON: plug += ["--plugin-dir", PLUGIN_DIR]
else:
    plug = ["--settings", json.dumps({"enabledPlugins": {"speculate@speculate": ON}})]
cmd = ["claude", "-p", PROMPT, "--output-format", "stream-json", "--verbose", "--include-partial-messages",
       *plug, "--allowedTools", TOOLS, "--disallowedTools", "Bash,Edit,Write,WebFetch,WebSearch,Agent",
       "--permission-mode", "default", "--model", MODEL]

def out(s=""):
    sys.stdout.write(s); sys.stdout.flush()

out(f"{B}>{RST} " + f"\n  ".join(textwrap.wrap(PROMPT, WIDTH - 2)) + "\n\n")
t0 = time.monotonic()
p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
pending, total_wait, col, streamed = {}, 0.0, 0, False

def brief(inp):
    keep = {k: v for k, v in (inp or {}).items() if k in ("owner", "repo", "pullNumber", "issue_number", "method", "path", "sha", "perPage")}
    if isinstance(keep.get("sha"), str): keep["sha"] = keep["sha"][:7]
    return ", ".join(f"{k}={v}" for k, v in keep.items())

word = ""

def flush_word():
    global col, word
    if not word: return
    if col and col + len(word) > WIDTH:
        out("\n"); col = 0
    out(word); col += len(word); word = ""

def write_text(text):
    """Word-wrap streamed answer text to the pane width."""
    global col, word
    for ch in text:
        if ch == "\n":
            flush_word(); out("\n"); col = 0
        elif ch == " ":
            flush_word()
            if col and col < WIDTH: out(" "); col += 1
        else:
            word += ch

for line in p.stdout:
    now = time.monotonic()
    try: ev = json.loads(line)
    except Exception: continue
    if not isinstance(ev, dict): continue
    if ev.get("type") == "stream_event":
        d = (ev.get("event") or {}).get("delta") or {}
        if d.get("type") == "text_delta":
            streamed = True; write_text(d.get("text", ""))
        continue
    msg = ev.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    for c in content if isinstance(content, list) else []:
        if c.get("type") == "tool_use" and c["name"].startswith("mcp__"):
            flush_word()
            if col: out("\n"); col = 0
            name = c["name"].split("__")[-1]
            pending[c["id"]] = (now, name)
            out(f"{BLUE}●{RST} {B}github:{name}{RST}{GREY}({brief(c.get('input'))}){RST}\n  {AMBER}waiting on api.githubcopilot.com…{RST}")
        elif c.get("type") == "tool_result" and c.get("tool_use_id") in pending:
            s, name = pending.pop(c["tool_use_id"])
            ms = (now - s) * 1000; total_wait += ms
            colr = GREEN if ms < 100 else AMBER
            out(f"\r\x1b[2K  {colr}✓ returned in {ms:,.0f} ms{RST}\n\n")
    if ev.get("type") == "result":
        if not streamed and isinstance(ev.get("result"), str): write_text(ev["result"])
        flush_word()
        if col: out("\n")
        out(f"\n{DIM}MCP wait {total_wait:,.0f} ms · session {now - t0:.1f} s{RST}\n")
p.wait()
time.sleep(600)
