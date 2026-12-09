#!/usr/bin/env python3
"""Paired OFF/ON benchmark of the Speculate mod on GitHub Hosted MCP workflows.

Runs headless `claude -p` sessions, toggling Speculate per session with
--settings (global settings are not changed), and times each MCP call from its
stream-json `tool_use` event to the matching `tool_result`.

Requirements: Speculate installed as `speculate@speculate`, and a GitHub MCP
server named `github` (https://api.githubcopilot.com/mcp) reachable from
BENCH_CWD. Each run is a real model session and costs API usage.

Usage: BENCH_CWD=/path/with/github/mcp python3 eval/live/github-bench.py [out.jsonl]
"""
import json, subprocess, sys, time, os

CWD = os.environ.get("BENCH_CWD", os.getcwd())
OUT = sys.argv[1] if len(sys.argv) > 1 else "github-bench-results.jsonl"
ALLOWED = ",".join(f"mcp__github__{t}" for t in [
    "issue_read", "list_issues", "search_issues", "pull_request_read",
    "list_pull_requests", "get_file_contents", "list_commits", "get_me"])

WF = {
    "list_then_read": (
        "Use only the GitHub MCP tools. List the open issues in {repo} (most recent first, "
        "perPage 5), then read the single most recent issue in full with issue_read, "
        "and summarize it in two sentences.",
        {"warm": ["cli/cli", "vercel/next.js", "pulumi/pulumi"],
         "held": ["microsoft/vscode", "denoland/deno", "astral-sh/uv"]}),
    "url_issue": (
        "Use only the GitHub MCP tools. Summarize this issue in two sentences: {repo}",
        {"warm": ["https://github.com/cli/cli/issues/10000",
                  "https://github.com/pulumi/pulumi/issues/15000",
                  "https://github.com/vercel/next.js/issues/60000"],
         "held": ["https://github.com/microsoft/vscode/issues/200000",
                  "https://github.com/denoland/deno/issues/20000",
                  "https://github.com/astral-sh/uv/issues/5000"]}),
}

def run(prompt, on):
    settings = json.dumps({"enabledPlugins": {"speculate@speculate": on}})
    cmd = ["claude", "-p", prompt, "--output-format", "stream-json", "--verbose",
           "--settings", settings, "--allowedTools", ALLOWED]
    t0 = time.monotonic()
    p = subprocess.Popen(cmd, cwd=CWD, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    pending, calls, result = {}, [], None
    for line in p.stdout:
        now = time.monotonic()
        try: ev = json.loads(line)
        except Exception: continue
        msg = ev.get("message") or {}
        for c in msg.get("content") or [] if isinstance(msg.get("content"), list) else []:
            if c.get("type") == "tool_use":
                pending[c["id"]] = (now, c["name"], c.get("input"))
            elif c.get("type") == "tool_result" and c.get("tool_use_id") in pending:
                s, name, inp = pending.pop(c["tool_use_id"])
                calls.append({"tool": name, "ms": round((now - s) * 1000, 1), "input": inp,
                              "error": bool(c.get("is_error"))})
        if ev.get("type") == "result": result = ev
    p.wait()
    return {"wall_s": round(time.monotonic() - t0, 2), "calls": calls,
            "turns": (result or {}).get("num_turns"), "cost": (result or {}).get("total_cost_usd"),
            "api_ms": (result or {}).get("duration_api_ms")}

def record(rec):
    with open(OUT, "a") as f: f.write(json.dumps(rec) + "\n")
    mcp = [c for c in rec["calls"] if c["tool"].startswith("mcp__github")]
    print(f"{rec['wf']:15} {rec['phase']:5} {'ON ' if rec['on'] else 'OFF'} {rec['target'][-40:]:40} "
          f"wall={rec['wall_s']:6.1f}s mcp=" + ", ".join(f"{c['tool'].split('__')[-1]}:{c['ms']:.0f}ms" for c in mcp),
          flush=True)

if __name__ == "__main__":
    open(OUT, "w").close()
    for wf, (tmpl, sets) in WF.items():
        for t in sets["warm"]:
            record({"wf": wf, "phase": "warm", "on": True, "target": t, **run(tmpl.format(repo=t), True)})
        for i, t in enumerate(sets["held"]):
            order = [False, True] if i % 2 == 0 else [True, False]
            for on in order:
                record({"wf": wf, "phase": "held", "on": on, "target": t, **run(tmpl.format(repo=t), on)})
    print("DONE")
