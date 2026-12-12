# Speculate

**Cut the time Claude Code spends waiting on MCP tools.** Speculate is a
zero-config Claude Code mod that learns which read-only MCP calls tend to come
next, starts them while Claude is still thinking, and answers the model's call
immediately when it asks for the exact same thing.

```bash
claude plugin install speculate --marketplace lukebward/speculate
```

![Real v1.2.0 benchmark across 138 Claude Code sessions at 1x speed: median MCP wait drops 21% from 1,746 ms to 1,388 ms (follow-up calls 875 ms to 328 ms), with 31 prefetch hits and 40 extra read-only calls](assets/v12-benchmark.gif)

!!! quote "On how this was built"

    Built with heavy use of AI coding agents. Everything here is reviewed and
    tested, but weigh that as you would any other statement about how software
    was made.

<div class="grid cards" markdown>

-   :material-download:{ .lg .middle } **Getting started**

    ---

    One-command install, `/permissions` tip, verify it's helping, uninstall.

    [:octicons-arrow-right-24: Install](getting-started.md)

-   :material-console-line:{ .lg .middle } **Commands**

    ---

    `/speculate` shows live status, time saved, waste, and blocked tools;
    `/speculate forget` clears what was learned.

    [:octicons-arrow-right-24: Commands](commands.md)

-   :material-shield-check:{ .lg .middle } **Safety and storage**

    ---

    Which calls can be prefetched, how permissions and hooks stay in charge, and
    what is kept on disk.

    [:octicons-arrow-right-24: Safety model](safety.md)

-   :material-file-document-outline:{ .lg .middle } **Design**

    ---

    Architecture, prediction, cache semantics, release history, and benchmark
    methodology.

    [:octicons-arrow-right-24: Design spec](design/index.md)

</div>

## What it does

- **Lives inside Claude Code.** Calls go over Claude Code's own MCP
  connections, with its credentials. No server configuration is wrapped or
  rewritten.
- **Learns from real calls.** Transitions between reads, a session's usual
  opening reads, and prompts referencing a GitHub PR/issue URL or directory
  listing.
- **Prefetches only what you already allow.** A tool must have run read-only,
  and your permission settings must already allow the exact call without
  prompting.
- **Answers exact matches only, after your hooks.** A served call still runs
  through your `PreToolUse` hooks. A miss, a write, or any call your hooks
  object to runs exactly as it would have.

## Non-goals

Speculating writes, general response caching, and token savings are outside
scope. The benefit is less wall-clock waiting when a prediction is right; a
workload with poor predictions adds upstream reads, which `/speculate` shows.
