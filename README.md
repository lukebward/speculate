# Speculate

[![npm](https://img.shields.io/npm/v/speculate-mcp)](https://www.npmjs.com/package/speculate-mcp)
[![CI](https://github.com/lukebward/speculate/actions/workflows/ci.yml/badge.svg)](https://github.com/lukebward/speculate/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/lukebward/speculate)](LICENSE)

**Stop waiting on MCP tools in Claude Code.**

Speculate is a zero-config Claude Code plugin that learns your read-only MCP patterns, prefetches the likely next read while Claude is thinking, and returns the exact result immediately when Claude asks for it. No proxy, no wrapped server configs, no extra credentials.

![Real v1.3.0 benchmark across 171 Claude Code sessions at 1x speed: median session MCP wait drops 44% from 1,294 ms to 723 ms (54 of 122 calls under 100 ms), with 69 prefetches served and 27 unused](docs/assets/v13-benchmark.gif)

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

Measured in Claude Code (`v1.3.0`, 171 sessions across 15 workflows + adversarial control, 4 held-out OFF/ON pairs each, starting from nothing learned):

| Workflow | Session MCP wait (OFF → ON) | First call (OFF → ON) | Served / unused |
| --- | ---: | ---: | ---: |
| **GitHub** · PR URL → read | 1,888 → **861 ms** (-54%) | 912 → **11 ms** | 7 / 7 |
| **GitHub** · search issues → read | 2,002 → **494 ms** (-75%) | 752 → **12 ms** | 9 / 1 |
| **GitHub** · list commits → get | 1,486 → **373 ms** (-75%) | 764 → **11 ms** | 6 / 5 |
| **GitHub** · dir → README | 2,108 → **1,606 ms** (-24%) | 1,062 → 974 ms | 3 / 2 |
| **GitHub** · list PRs → read | 2,004 → **1,840 ms** (-8%) | 974 → 978 ms | 5 / 2 |
| **Notion** · search → fetch | 1,284 → **18 ms** (-99%) | 666 → **9 ms** | 10 / 0 |
| **Microsoft Learn** · search → fetch | 695 → **20 ms** (-97%) | 496 → **11 ms** | 10 / 0 |
| **OpenAI Docs** · search → fetch | 354 → **143 ms** (-60%) | 270 → **10 ms** | 9 / 0 |
| **Slack** · search → thread | 1,154 → **508 ms** (-56%) | 544 → 456 ms | 3 / 5 |
| **Nuxt Docs** · list → read post | 171 → **85 ms** (-50%) | 79 → **8 ms** | 4 / 1 |
| **Google Drive** · search → read | 1,380 → **1,186 ms** (-14%) | 766 → 431 ms | 3 / 2 |

*Four more workflows (Metabase, Context7, DeepWiki, Cloudflare Docs) were not helped: 0 served, 1 unused prefetch between them. An adversarial mixed-read control made 1 unused prefetch. Total across all 171 sessions: **69 served, 27 unused**; median session MCP wait dropped **1,294 → 723 ms (-44%)**, with 54 of 122 ON calls returning in under 100 ms. Session wall time did not measurably change (dominated by model time). Nothing in the predictor names a server, tool, or argument: the same code learned every row. See [benchmark methodology & full results](https://lukebward.github.io/speculate/design/local-learning-benchmark/) for full data, earlier runs, and limits.*

## How it works

1. **Learns locally** — records recurring read-only MCP call sequences, and how a prompt's links and wording map to its first call, directly from your sessions.
2. **Prefetches while Claude thinks** — starts likely first and follow-up reads over Claude Code's existing MCP connections.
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
