#!/usr/bin/env python3
"""Record two real headless Claude Code sessions (Speculate off | on) started
together, as a timestamped event log for render.py.

Every event carries wall-clock seconds since the shared start. Nothing is
staged: the log is what each session's stream emitted, when it emitted it.

Usage: record.py OUT.jsonl "PROMPT" "ALLOWED,TOOLS" [MODEL]
Env:   BENCH_CWD (dir where the MCP server is registered), BENCH_PLUGIN_DIR
       (local build for the ON side; otherwise the installed plugin is toggled).
"""
import json, os, subprocess, sys, threading, time

OUT, PROMPT, TOOLS = sys.argv[1], sys.argv[2], sys.argv[3]
MODEL = sys.argv[4] if len(sys.argv) > 4 else "haiku"
CWD = os.environ.get("BENCH_CWD", os.getcwd())
PLUGIN_DIR = os.environ.get("BENCH_PLUGIN_DIR")
KEEP = ("method", "owner", "repo", "pullNumber", "issue_number", "path", "sha", "perPage", "query")
lock, events = threading.Lock(), []


def command(on):
    if PLUGIN_DIR:
        plug = ["--settings", json.dumps({"enabledPlugins": {"speculate@speculate": False}})]
        if on: plug += ["--plugin-dir", PLUGIN_DIR]
    else:
        plug = ["--settings", json.dumps({"enabledPlugins": {"speculate@speculate": on}})]
    return ["claude", "-p", PROMPT, "--output-format", "stream-json", "--verbose", "--include-partial-messages",
            *plug, "--allowedTools", TOOLS, "--disallowedTools", "Bash,Edit,Write,WebFetch,WebSearch,Agent",
            "--permission-mode", "default", "--model", MODEL]


def emit(t0, side, kind, **kw):
    with lock: events.append(dict(t=round(time.monotonic() - t0, 3), side=side, kind=kind, **kw))


def run(side, t0):
    p = subprocess.Popen(command(side == "on"), cwd=CWD, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, text=True)
    pending, streamed = set(), False
    for line in p.stdout:
        try: ev = json.loads(line)
        except Exception: continue
        if not isinstance(ev, dict): continue
        if ev.get("type") == "stream_event":
            d = (ev.get("event") or {}).get("delta") or {}
            if d.get("type") == "text_delta" and d.get("text"):
                streamed = True; emit(t0, side, "text", text=d["text"])
            continue
        msg = ev.get("message")
        content = msg.get("content") if isinstance(msg, dict) else None
        for c in content if isinstance(content, list) else []:
            if not isinstance(c, dict): continue
            if c.get("type") == "tool_use" and str(c.get("name", "")).startswith("mcp__"):
                pending.add(c["id"])
                args = {k: v for k, v in (c.get("input") or {}).items() if k in KEEP}
                emit(t0, side, "call", id=c["id"], name=c["name"].split("__")[-1], args=args)
            elif c.get("type") == "tool_result" and c.get("tool_use_id") in pending:
                pending.discard(c["tool_use_id"])
                emit(t0, side, "result", id=c["tool_use_id"], error=bool(c.get("is_error")))
        if ev.get("type") == "result":
            if not streamed and isinstance(ev.get("result"), str): emit(t0, side, "text", text=ev["result"])
            emit(t0, side, "done", ok=not ev.get("is_error"))
    p.wait()


t0 = time.monotonic()
threads = [threading.Thread(target=run, args=(s, t0)) for s in ("off", "on")]
for th in threads: th.start()
for th in threads: th.join()
events.sort(key=lambda e: e["t"])
with open(OUT, "w") as f:
    f.write(json.dumps({"kind": "meta", "prompt": PROMPT, "model": MODEL}) + "\n")
    for e in events: f.write(json.dumps(e) + "\n")
for side in ("off", "on"):
    starts = {e["id"]: e for e in events if e["side"] == side and e["kind"] == "call"}
    for e in events:
        if e["side"] == side and e["kind"] == "result":
            s = starts[e["id"]]
            print(side, s["name"], s["args"].get("method", ""), f"{(e['t'] - s['t']) * 1000:.0f} ms")
    print(side, "done at", [e["t"] for e in events if e["side"] == side and e["kind"] == "done"])
