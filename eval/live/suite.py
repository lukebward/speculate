#!/usr/bin/env python3
"""Speculate manual benchmark suite: paired OFF/ON headless Claude Code sessions.

For every workflow: untimed warm-up sessions with Speculate ON, then held-out
pairs on unseen targets in alternating order. Each MCP call is timed from its
stream-json tool_use event to the matching tool_result; result bytes are hashed
so served-from-prefetch results can be compared with fresh OFF results.
`/speculate` "All sessions" counters are captured around each block to get
per-workflow served/wasted deltas.

Usage: BENCH_CWD=/dir/with/github/mcp python3 suite.py OUT.jsonl [workflow ...]
Env:   BENCH_MODEL (default haiku), BENCH_PLUGIN_DIR (test a local build
       instead of the installed plugin), BENCH_MCP_CONFIG.
"""
import hashlib, json, os, re, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
CWD = os.environ.get("BENCH_CWD", os.getcwd())
MODEL = os.environ.get("BENCH_MODEL", "haiku")
MCP_CONFIG = os.environ.get("BENCH_MCP_CONFIG", os.path.join(HERE, "public-mcp.json"))
PLUGIN_DIR = os.environ.get("BENCH_PLUGIN_DIR")
DENY = "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,Agent,Task"
TIMEOUT = 300

def gh(*t): return ",".join(f"mcp__github__{x}" for x in t)
NO_OTHER = " Use only the tools named; do not use any other tool."

W = {}
def wf(name, group, tools, prompt, warm, held, mcp=False):
    W[name] = dict(group=group, tools=tools, prompt=prompt, warm=warm, held=held, mcp=mcp)

# ---- GitHub (hosted MCP) ----
wf("gh_pr_url", "github", gh("pull_request_read"),
   "Using the GitHub pull_request_read tool, summarize this pull request and the files it changes in three sentences: {t}" + NO_OTHER,
   ["https://github.com/cli/cli/pull/15296", "https://github.com/pulumi/pulumi/pull/26066", "https://github.com/vercel/next.js/pull/103079"],
   ["https://github.com/astral-sh/uv/pull/23627", "https://github.com/denoland/deno/pull/37310",
    "https://github.com/microsoft/vscode/pull/352670", "https://github.com/cli/cli/pull/15281"])
wf("gh_list_prs", "github", gh("list_pull_requests", "pull_request_read"),
   "Using the GitHub tools, list the open pull requests in {t} (perPage 5), then read the most recent one with pull_request_read and summarize it in two sentences." + NO_OTHER,
   ["cli/cli", "pulumi/pulumi", "vercel/next.js"],
   ["astral-sh/uv", "denoland/deno", "microsoft/vscode", "rust-lang/rust"])
wf("gh_search_issues", "github", gh("search_issues", "issue_read"),
   "Using the GitHub tools, search issues with the query 'repo:{t} is:issue is:open label:bug' (perPage 5), then read the first result with issue_read and summarize it in two sentences." + NO_OTHER,
   ["cli/cli", "pulumi/pulumi", "vercel/next.js"],
   ["microsoft/vscode", "denoland/deno", "astral-sh/uv", "rust-lang/rust"])
wf("gh_dir_readme", "github", gh("get_file_contents"),
   "Using the GitHub get_file_contents tool, list the root directory of {t}, then read its README.md and say in two sentences what the project is." + NO_OTHER,
   ["cli/cli", "pulumi/pulumi", "vercel/next.js"],
   ["astral-sh/uv", "denoland/deno", "pallets/flask", "sveltejs/svelte"])
wf("gh_commits", "github", gh("list_commits", "get_commit"),
   "Using the GitHub tools, list the latest commits on the default branch of {t} (perPage 5), then read the most recent commit with get_commit and describe what it changed in two sentences." + NO_OTHER,
   ["cli/cli", "pulumi/pulumi", "vercel/next.js"],
   ["astral-sh/uv", "denoland/deno", "pallets/flask", "sveltejs/svelte"])

# ---- Public no-auth MCP servers (via --mcp-config) ----
wf("mslearn", "public", "mcp__mslearn__microsoft_docs_search,mcp__mslearn__microsoft_docs_fetch",
   "Using the Microsoft Learn tools, search the docs for '{t}', then fetch the page of the top result with microsoft_docs_fetch and summarize it in two sentences." + NO_OTHER,
   ["Azure Functions triggers", "Bicep modules", "Entra ID app registration"],
   ["AKS node pools", "Cosmos DB partition keys", "Azure Service Bus topics", "Key Vault secrets rotation"], mcp=True)
wf("openaidocs", "public", "mcp__openaidocs__search_openai_docs,mcp__openaidocs__fetch_openai_doc",
   "Using the OpenAI docs tools, search for '{t}', then fetch the top result with fetch_openai_doc and summarize it in two sentences." + NO_OTHER,
   ["function calling", "structured outputs", "batch API"],
   ["rate limits", "embeddings", "streaming responses", "fine-tuning"], mcp=True)
wf("nuxt", "public", "mcp__nuxt__list-blog-posts,mcp__nuxt__get-blog-post",
   "Using the Nuxt tools, list the blog posts, then get the {t} post with get-blog-post and summarize it in two sentences." + NO_OTHER,
   ["most recent", "second most recent", "third most recent"],
   ["fourth most recent", "fifth most recent", "sixth most recent", "seventh most recent"], mcp=True)
wf("deepwiki", "public", "mcp__deepwiki__read_wiki_structure,mcp__deepwiki__read_wiki_contents",
   "Using the DeepWiki tools, read the wiki structure for {t}, then read the wiki contents and give a three-sentence architecture overview." + NO_OTHER,
   ["facebook/react", "pallets/flask", "golang/go"],
   ["vercel/next.js", "django/django", "rust-lang/cargo", "sveltejs/svelte"], mcp=True)
wf("context7", "public", "mcp__context7__resolve-library-id,mcp__context7__query-docs",
   "Using the Context7 tools, resolve the library id for '{t}', then query its docs for how to get started, and answer in three sentences." + NO_OTHER,
   ["react", "fastapi", "prisma"],
   ["tailwindcss", "django", "express", "pandas"], mcp=True)
wf("cf_docs_control", "control", "mcp__cfdocs__search_cloudflare_documentation",
   "Using the Cloudflare documentation search tool once, answer in two sentences: {t}" + NO_OTHER,
   ["Workers KV limits", "Durable Objects alarms", "R2 presigned URLs"],
   ["D1 migrations", "Queues batching", "Pages Functions routing", "Workers cron triggers"], mcp=True)

# ---- Personal claude.ai connectors (raw output stays local) ----
wf("notion", "connector", "mcp__claude_ai_Notion__notion-search,mcp__claude_ai_Notion__notion-fetch",
   "Using the Notion tools, search my workspace for '{t}', then fetch the top result and summarize it in two sentences." + NO_OTHER,
   ["onboarding", "roadmap", "oncall"], ["incident", "launch", "pricing", "hiring"])
wf("slack", "connector", "mcp__claude_ai_Slack__slack_search_public,mcp__claude_ai_Slack__slack_read_thread",
   "Using the Slack tools, search public channels for '{t}', then read the thread of the top result and summarize it in two sentences." + NO_OTHER,
   ["deploy", "release", "outage"], ["migration", "customer", "bug", "demo"])
wf("drive", "connector", "mcp__claude_ai_Google_Drive__search_files,mcp__claude_ai_Google_Drive__read_file_content",
   "Using the Google Drive tools (not the bff96005 one), search my files for '{t}', then read the content of the top result and summarize it in two sentences." + NO_OTHER,
   ["planning", "notes", "design"], ["budget", "proposal", "review", "meeting"])
wf("metabase", "connector", "mcp__claude_ai_Metabase__search,mcp__claude_ai_Metabase__get_content",
   "Using the Metabase tools, search for '{t}', then get the content of the top result and describe what it shows in two sentences." + NO_OTHER,
   ["revenue", "users", "signups"], ["churn", "usage", "deployments", "customers"])

# ---- Adversarial: unpredictable mixed GitHub reads (ON only; measures waste) ----
ADV = [("get_latest_release", "Get the latest release of {t}"), ("list_branches", "List 5 branches of {t}"),
       ("list_tags", "List 5 tags of {t}"), ("get_file_contents", "Read LICENSE in {t}"),
       ("list_issues", "List 3 closed issues in {t}"), ("list_commits", "List 3 commits by date in {t}")]


def plugin_args(on):
    if PLUGIN_DIR:
        a = ["--settings", json.dumps({"enabledPlugins": {"speculate@speculate": False}})]
        return a + (["--plugin-dir", PLUGIN_DIR] if on else [])
    return ["--settings", json.dumps({"enabledPlugins": {"speculate@speculate": on}})]


def run(prompt, on, tools, mcp):
    cmd = ["claude", "-p", prompt, "--output-format", "stream-json", "--verbose",
           *plugin_args(on), "--allowedTools", tools, "--disallowedTools", DENY,
           "--permission-mode", "default", "--model", MODEL]
    if mcp: cmd += ["--mcp-config", MCP_CONFIG]
    t0 = time.monotonic()
    p = subprocess.Popen(cmd, cwd=CWD, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, text=True)
    pending, calls, result = {}, [], None
    try:
        for line in p.stdout:
            now = time.monotonic()
            if now - t0 > TIMEOUT: p.kill(); break
            try: ev = json.loads(line)
            except Exception: continue
            if not isinstance(ev, dict): continue
            msg = ev.get("message")
            content = msg.get("content") if isinstance(msg, dict) else None
            for c in content if isinstance(content, list) else []:
                if c.get("type") == "tool_use":
                    pending[c["id"]] = (now, c["name"], c.get("input"))
                elif c.get("type") == "tool_result" and c.get("tool_use_id") in pending:
                    s, name, inp = pending.pop(c["tool_use_id"])
                    body = c.get("content")
                    # Compare text, not block wrapping: a served result is a
                    # content-block array where the host records a string.
                    txt = body if isinstance(body, str) else "\n".join(
                        b.get("text", "") for b in body or [] if isinstance(b, dict))
                    calls.append({"tool": name, "ms": round((now - s) * 1000, 1), "input": inp,
                                  "error": bool(c.get("is_error")),
                                  "sha": hashlib.sha256(txt.encode()).hexdigest()[:16], "bytes": len(txt)})
            if ev.get("type") == "result": result = ev
    finally:
        p.wait()
    r = result or {}
    return {"wall_s": round(time.monotonic() - t0, 2), "calls": calls, "turns": r.get("num_turns"),
            "cost": r.get("total_cost_usd"), "api_ms": r.get("duration_api_ms"), "ok": r.get("subtype") == "success"}


def spec_totals():
    out = subprocess.run(["claude", "-p", "/speculate", *plugin_args(True)], cwd=CWD, stdin=subprocess.DEVNULL,
                         capture_output=True, text=True, timeout=180).stdout
    tail = out.split("All sessions", 1)[-1]
    g = lambda pat: int((re.search(pat, tail) or [0, 0])[1])
    return {"served": g(r"Served from prefetch: (\d+)"), "started": g(r"Prefetches started: (\d+)"),
            "wasted": g(r"wasted: (\d+)")}


def emit(f, rec):
    f.write(json.dumps(rec) + "\n"); f.flush()
    if rec.get("kind") == "session":
        mcp = [c for c in rec["calls"] if c["tool"].startswith("mcp__")]
        print(f"{rec['wf']:17} {rec['phase']:5} {'ON ' if rec['on'] else 'OFF'} {str(rec['target'])[-34:]:34} "
              f"wall={rec['wall_s']:6.1f}s " + ", ".join(f"{c['tool'].split('__')[-1]}:{c['ms']:.0f}" for c in mcp),
              flush=True)
    else:
        print(json.dumps(rec), flush=True)


def block(f, name, sessions):
    before = spec_totals()
    for s in sessions:
        emit(f, {"kind": "session", "wf": name, **s[0], **run(*s[1:])})
    after = spec_totals()
    emit(f, {"kind": "spec_delta", "wf": name, **{k: after[k] - before[k] for k in after}})


def main():
    out, only = sys.argv[1], set(sys.argv[2:])
    with open(out, "a") as f:
        for name, w in W.items():
            if only and name not in only: continue
            sess = []
            for t in w["warm"]:
                sess.append(({"phase": "warm", "on": True, "target": t, "group": w["group"]},
                             w["prompt"].format(t=t), True, w["tools"], w["mcp"]))
            for i, t in enumerate(w["held"]):
                for on in ([False, True] if i % 2 == 0 else [True, False]):
                    sess.append(({"phase": "held", "on": on, "target": t, "group": w["group"]},
                                 w["prompt"].format(t=t), on, w["tools"], w["mcp"]))
            block(f, name, sess)
        if not only or "adversarial" in only:
            repos = ["golang/go", "nodejs/node", "python/cpython", "kubernetes/kubernetes", "rust-lang/rust", "apple/swift"]
            sess = []
            for i, repo in enumerate(repos):
                tool, text = ADV[i % len(ADV)]
                sess.append(({"phase": "adv", "on": True, "target": f"{tool}:{repo}", "group": "control"},
                             "Using the GitHub tools: " + text.format(t=repo) + ". Answer in one sentence." + NO_OTHER,
                             True, gh(tool), False))
            block(f, "adversarial", sess)
    print("DONE", flush=True)


if __name__ == "__main__":
    main()
