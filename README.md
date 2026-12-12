# Speculate

[![npm](https://img.shields.io/npm/v/speculate-mcp)](https://www.npmjs.com/package/speculate-mcp)
[![CI](https://github.com/lukebward/speculate/actions/workflows/ci.yml/badge.svg)](https://github.com/lukebward/speculate/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/lukebward/speculate)](LICENSE)

**Stop waiting on MCP tools in Claude Code.**

Speculate is a zero-config Claude Code plugin that learns your read-only MCP patterns, prefetches the likely next read while Claude is thinking, and returns the exact result immediately when Claude asks for it. No proxy, no wrapped server configs, no extra credentials.

![Real GitHub MCP benchmark across 18 Claude Code sessions at 1x speed: median MCP wait drops 52% from 2,397 ms to 1,152 ms (predicted read 1,464 ms to 10 ms), with 14 prefetch hits and 10 extra read-only calls](docs/assets/tradeoff.gif)

## Install

Requires **Claude Code 2.1.296+**:

```bash
claude plugin install speculate --marketplace lukebward/speculate
```

Then use Claude Code normally (run `/reload-plugins` in any open session).

> **Permissions:** Speculate only prefetches read-only MCP tools that can run without prompting. Allow your read-only MCP tools in `/permissions` (for example `mcp__github__issue_read`), then run `/speculate` to see time saved and any tools still waiting on approval.

<details>
<summary>Other install options (in-session, npm, local checkout, upgrading from 0.x)</summary>

**Inside Claude Code:**
```text
/plugin install speculate --marketplace lukebward/speculate
```

**From npm (Node.js 18+):**
```bash
npm install -g speculate-mcp
speculate install
```

**Try without installing:**
```bash
git clone https://github.com/lukebward/speculate
claude --plugin-dir ./speculate
```

**Upgrading from 0.x:** `speculate install` restores MCP servers wrapped by 0.x's local proxy and removes the old auto-wrap plugin.

</details>

## Benchmarks

Paired OFF vs ON sessions in Claude Code across four live hosted MCP servers (medians of 3 held-out runs per workflow):

| Server | Workflow | Wait (OFF → ON) | Saved |
| --- | --- | ---: | ---: |
| **GitHub** | `URL → issue_read` | 1,486 ms → **9 ms** | **-99%** |
| **GitHub** | `list_issues → issue_read` | 1,376 ms → **410 ms** | **-70%** |
| **Microsoft Learn** | `docs_search → docs_fetch` | 281 ms → **10 ms** | **-96%** |
| **OpenAI Docs** | `search_docs → fetch_doc` | 96 ms → **9 ms** | **-91%** |
| **Nuxt Docs** | `list-blog-posts → get-blog-post` | 75 ms → **9 ms** | **-89%** |

*17 of 18 prefetches served (1 wasted). Actual savings depend on upstream latency and repeated workflows. See [benchmark methodology & full results](https://lukebward.github.io/speculate/design/local-learning-benchmark/) for per-run data, connector benchmarks, and offline eval.*

## How it works

1. **Learns locally** — records recurring read-only MCP call sequences and prompt URLs directly from your sessions.
2. **Prefetches while Claude thinks** — starts likely follow-up reads over Claude Code's existing MCP connections.
3. **Serves exact matches only** — returns prefetched results immediately (or joins an in-flight call); everything else runs normally.

## Usage

Run `/speculate` inside Claude Code to check if it's helping:

```text
Speculate — active

This session
  Served from prefetch: 4 (3 ready, 1 in flight)
  Real MCP calls: 9
  Prefetches started: 5, wasted: 1
  Estimated time saved: 2.1 s
```

- `/speculate` — live stats, waste, and any predicted tools waiting on `/permissions`
- `/speculate forget` — reset learned patterns and stats
- `/plugin disable speculate` or `/plugin uninstall speculate` — turn off or remove

## Safety & limits

- **Read-only only** — verified by Claude Code's `readOnlyHint`; writes are never prefetched.
- **Respects permissions** — only prefetches calls already allowed without prompting.
- **Hooks stay in charge** — `PreToolUse` hooks still run before any prefetched result is served.
- **Memory-only, single-use, 30 s TTL** — never written to disk; flushed on any write or shell tool.
- **MCP tools only** — built-in tools (`Read`, `Bash`, `Grep`) aren't prefetched; missed predictions still make an upstream read (tracked in `/speculate`).

See [safety and storage](https://lukebward.github.io/speculate/safety/) for full rules and edge cases.

## Docs

[Getting started](https://lukebward.github.io/speculate/getting-started/) · [Commands](https://lukebward.github.io/speculate/commands/) · [Safety & storage](https://lukebward.github.io/speculate/safety/) · [Design & benchmarks](https://lukebward.github.io/speculate/design/) · [Contributing](CONTRIBUTING.md) · [MIT License](LICENSE)
