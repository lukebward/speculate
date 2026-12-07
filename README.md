# Speculate

[![npm](https://img.shields.io/npm/v/speculate-mcp)](https://www.npmjs.com/package/speculate-mcp)
[![CI](https://github.com/lukebward/speculate/actions/workflows/ci.yml/badge.svg)](https://github.com/lukebward/speculate/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/lukebward/speculate)](LICENSE)

**Cut the time Claude Code spends waiting on MCP tools.**

Speculate is a zero-config Claude Code mod that learns which read-only MCP calls tend to follow which, prefetches the likely next read while Claude is still thinking, and returns the exact result immediately when Claude asks for it.

```text
Without Speculate
  think ──► list_issues (600ms) ──► think ──► get_issue #42 (600ms) ──► answer

With Speculate
  think ──► list_issues (600ms) ──► think ────────────────────────────► answer
                                    └── prefetch get_issue #42 ──► instant hit
```

No proxy. No wrapped server configs. No extra credentials. Speculate runs inside Claude Code over your existing MCP connections and leaves every other call untouched.

## Quick start

Requires **Claude Code 2.1.296+**. Install in one command:

```bash
claude plugin install speculate --marketplace lukebward/speculate
```

Then just use Claude Code normally (run `/reload-plugins` in any session already open).

> **Important:** Speculate only prefetches read-only MCP tools that Claude Code can run **without prompting**. Allow your read-only MCP tools in `/permissions` (for example `mcp__github__get_issue`), then run `/speculate` anytime to see time saved, waste, and whether any predicted tools are waiting on permissions.

<details>
<summary>Other install options (in-session, npm, local checkout, upgrading from 0.x)</summary>

**Inside a Claude Code session:**
```text
/plugin install speculate --marketplace lukebward/speculate
```
Answer `y` to add the marketplace and choose the `user` scope.

**From npm (Node.js 18+):**
```bash
npm install -g speculate-mcp
speculate install
```
Claude Code runs the mod straight from the npm package, so `npm update -g speculate-mcp` updates it.

**Try without installing:**
```bash
git clone https://github.com/lukebward/speculate
claude --plugin-dir ./speculate
```

**Upgrading from 0.x:** Speculate 0.25 and earlier wrapped MCP server registrations in a local proxy. `speculate install` restores them first using 0.25's own `off` and removes 0.x's auto-wrap plugin. Until you run it, local servers wrapped by 0.x keep working through a plain pass-through.

</details>

## How it works

1. **Learns your MCP call patterns locally.** Every real MCP call runs normally. Speculate learns recurring transitions (like `list_issues` → `get_issue` using an ID from the list) and each session's usual opening reads.
2. **Prefetches while Claude thinks.** As soon as a call returns — or the moment you submit a prompt with a GitHub PR/issue URL or directory listing — Speculate starts the likely read-only follow-up through Claude Code's own MCP connection.
3. **Serves exact matches only.** When Claude asks for the exact same server, tool, and arguments, Speculate hands back the prefetched bytes immediately (or joins an in-flight call). Everything else runs normally.

In offline replay across repeated multi-step MCP workflow archetypes (`npm run eval`, 1,470 pairs), the local transition learner achieves **85.9% recall@3** (and stays conservative at **8.7%** on unpredictable traffic). Real wall-clock savings depend on your MCP servers' latency and how repetitive your workflows are — run `/speculate` to see whether it is paying for itself on your workload.

## Check if it's helping

Run `/speculate` inside Claude Code:

```text
Speculate — active

This session
  Served from prefetch: 4 (3 ready, 1 in flight)
  Real MCP calls: 9
  Prefetches started: 5, wasted: 1
  Estimated time saved: 2.1 s (net of waits behind prefetches: 2.1 s)
  Next-call recall: 75% at 1, 100% at 3

Known MCP tools: 6, prefetchable reads: 5
```

- If predictions are blocked because Claude Code asks for permission on a read-only tool, `/speculate` lists the exact tool names to allow in `/permissions`.
- Run `/speculate forget` to wipe everything Speculate has learned and reset totals.
- Run `/plugin disable speculate` or `/plugin uninstall speculate` to turn it off or remove it.

## Safety by default

- **Read-only only, verified by Claude Code.** A tool becomes eligible only after a real call reports `isReadOnly` (from the server's `readOnlyHint`). Unknown means no; writes are never prefetched.
- **Strictly permission-gated.** A prefetch starts only if your permission settings would run that exact call without asking, checked before launch, on arrival, and before serving. It never triggers a permission prompt.
- **PreToolUse hooks stay in charge.** Served calls still run through your `PreToolUse` hooks first. If any hook denies, asks, or rewrites the call, the prefetch is discarded and the real call runs untouched.
- **Exact bytes, single use, short TTL, memory only.** Results are never modified, never written to disk, used at most once, and discarded after 30 seconds. Any non-read-only MCP call flushes that server's buffer; any non-read-only built-in tool (shell command, file edit, etc.) flushes all servers.

See [safety and storage](https://lukebward.github.io/speculate/safety/) for full rules and what is stored locally.

## Limits

- **MCP tools only.** Built-in tools (`Read`, `Bash`, `Grep`, etc.) are not prefetched.
- **Extra upstream reads on misses.** Unused prefetches still hit the upstream MCP server (and count toward rate limits/quota). `/speculate` shows wasted prefetches alongside time saved so you can judge the trade-off.
- **PostToolUse hooks.** A served call does not re-run `PostToolUse` (the prefetch itself already ran through `PreToolUse` and `PostToolUse`). Tools targeted by a specific `PostToolUse` matcher are excluded from speculation automatically.
- **Managed environments.** Where managed Claude Code settings prevent plugin `PreToolUse` hooks from running, Speculate cannot serve results; after two unservable claims in a row, it disables itself for the session and reports why in `/speculate`.
- **Slow in-flight reads.** An in-flight prefetch is joined only if the tool's learned latency suggests it will finish within ~8 seconds; slower reads run normally instead.

## Documentation

- [Getting started](https://lukebward.github.io/speculate/getting-started/) — install, permissions setup, verify, uninstall
- [Commands](https://lukebward.github.io/speculate/commands/) — `/speculate` and `/speculate forget`
- [Safety and storage](https://lukebward.github.io/speculate/safety/) — eligibility, hooks, invalidation, local persistence
- [Design](https://lukebward.github.io/speculate/design/) — architecture, learning model, benchmark history
- [Contributing](CONTRIBUTING.md) — unit tests, mod test kit, offline eval

[MIT license](LICENSE)
