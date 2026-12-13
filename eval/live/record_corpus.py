#!/usr/bin/env python3
"""Record a replay corpus: real headless Claude Code sessions with Speculate OFF,
keeping every MCP call's arguments, full result and wall-clock timing.

Sessions with the plugin off never touch its store, so they run in parallel.
Output is one JSON object per session. Results from personal connectors are
private: the corpus stays out of the repository.

Usage: BENCH_CWD=/dir/with/github/mcp python3 record_corpus.py OUT.jsonl dev|test [jobs]
"""
import json, os, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
sys.argv_saved = sys.argv; sys.argv = [sys.argv[0], "/dev/null"]
import suite as S
OUT, SPLIT = sys.argv_saved[1], sys.argv_saved[2]
JOBS = int(sys.argv_saved[3]) if len(sys.argv_saved) > 3 else 4
CWD = os.environ.get("BENCH_CWD", os.getcwd())
MCP = os.path.join(S.HERE, "public-mcp.json")
TEST = {
 "gh_pr_url": "https://github.com/fastapi/fastapi/pull/16909 https://github.com/pallets/flask/pull/5918 https://github.com/sveltejs/svelte/pull/19664 https://github.com/golang/go/pull/84021 https://github.com/nodejs/node/pull/68242 https://github.com/python/cpython/pull/163579 https://github.com/kubernetes/kubernetes/pull/144911 ".split(),
 "gh_list_prs": ["fastapi/fastapi", "pallets/flask", "sveltejs/svelte", "golang/go", "nodejs/node", "python/cpython", "django/django"],
 "gh_search_issues": ["fastapi/fastapi", "pallets/flask", "sveltejs/svelte", "golang/go", "nodejs/node", "python/cpython", "django/django"],
 "gh_dir_readme": ["fastapi/fastapi", "golang/go", "nodejs/node", "python/cpython", "django/django", "rust-lang/rust", "microsoft/vscode"],
 "gh_commits": ["fastapi/fastapi", "golang/go", "nodejs/node", "python/cpython", "django/django", "rust-lang/rust", "microsoft/vscode"],
 "deepwiki": ["fastapi/fastapi", "pallets/flask", "golang/go", "nodejs/node", "django/django", "sveltejs/svelte", "denoland/deno"],
 "context7": ["fastapi", "flask", "svelte", "django", "express", "vue", "tailwindcss"],
 "cf_docs_control": None,
 "notion": ["roadmap", "onboarding", "retro", "budget", "design", "security", "release"],
 "slack": ["deploy", "outage", "release", "review", "question", "update", "plan"],
 "drive": ["roadmap", "notes", "plan", "report", "summary", "draft", "agenda"],
 "metabase": None,
 "mslearn": ["Azure Storage lifecycle", "App Service deployment slots", "Azure Monitor alerts", "Logic Apps connectors", "Azure SQL elastic pools", "Event Grid subscriptions", "Container Apps scaling"],
 "openaidocs": ["vision", "moderation", "assistants", "realtime API", "prompt caching", "image generation", "audio transcription"],
 "nuxt": ["eighth most recent", "ninth most recent", "tenth most recent", "eleventh most recent", "twelfth most recent", "thirteenth most recent", "fourteenth most recent"],
}

def one(job):
    wf, w, target, idx = job
    prompt = w["prompt"].format(t=target)
    cmd = ["claude", "-p", prompt, "--output-format", "stream-json", "--verbose",
           "--settings", json.dumps({"enabledPlugins": {"speculate@speculate": False}}),
           "--allowedTools", w["tools"], "--disallowedTools", S.DENY, "--permission-mode", "default", "--model", S.MODEL]
    if w["mcp"]: cmd += ["--mcp-config", MCP]
    t0 = time.monotonic()
    p = subprocess.Popen(cmd, cwd=CWD, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    pending, calls, ok, end = {}, [], False, None
    for line in p.stdout:
        now = time.monotonic() - t0
        if now > 300: p.kill(); break
        try: ev = json.loads(line)
        except Exception: continue
        if not isinstance(ev, dict): continue
        msg = ev.get("message"); content = msg.get("content") if isinstance(msg, dict) else None
        for c in content if isinstance(content, list) else []:
            if not isinstance(c, dict): continue
            if c.get("type") == "tool_use" and str(c.get("name", "")).startswith("mcp__"):
                pending[c["id"]] = (now, c["name"], c.get("input") or {})
            elif c.get("type") == "tool_result" and c.get("tool_use_id") in pending:
                s, name, inp = pending.pop(c["tool_use_id"])
                _, server, tool = name.split("__", 2)
                body = c.get("content")
                blocks = body if isinstance(body, list) else [{"type": "text", "text": body if isinstance(body, str) else ""}]
                calls.append({"server": server, "tool": tool, "args": inp, "start": round(s * 1000), "end": round(now * 1000),
                              "isError": bool(c.get("is_error")), "result": blocks})
        if ev.get("type") == "result": ok, end = not ev.get("is_error"), now
    p.wait()
    calls.sort(key=lambda c: c["start"])
    return {"wf": wf, "idx": idx, "target": target, "prompt": prompt, "tools": w["tools"].split(","), "ok": ok,
            "endMs": round((end or 0) * 1000), "calls": calls}

jobs = []
for wf, w in S.W.items():
    targets = (w["warm"] + w["held"]) if SPLIT == "dev" else TEST.get(wf)
    if not targets: targets = w["warm"] + w["held"]  # fixed-query workflows: a second sample of the same targets
    jobs += [(wf, w, t, i) for i, t in enumerate(targets)]
done = 0
with ThreadPoolExecutor(JOBS) as ex, open(OUT, "w") as f:
    for rec in ex.map(one, jobs):
        f.write(json.dumps(rec) + "\n"); f.flush(); done += 1
        print(done, len(jobs), rec["wf"], rec["target"][-30:], "ok" if rec["ok"] else "FAILED", [f"{c['tool']}:{c['end']-c['start']}" for c in rec["calls"]], flush=True)
print("DONE")
