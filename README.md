# Speculate

[![npm](https://img.shields.io/npm/v/speculate-mcp)](https://www.npmjs.com/package/speculate-mcp)
[![CI](https://github.com/lukebward/speculate/actions/workflows/ci.yml/badge.svg)](https://github.com/lukebward/speculate/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/lukebward/speculate)](LICENSE)

**Stop waiting on MCP tools in Claude Code.**

Speculate is a zero-config Claude Code plugin that learns your read-only MCP patterns, prefetches the likely next read while Claude is thinking, and returns the exact result immediately when Claude asks for it. No proxy, no wrapped server configs, no extra credentials.

![Real v1.2.0 benchmark across 138 Claude Code sessions at 1x speed: median MCP wait drops 21% from 1,746 ms to 1,388 ms (follow-up calls 875 ms to 328 ms), with 31 prefetch hits and 40 extra read-only calls](docs/assets/v12-benchmark.gif)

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

Measured in Claude Code (`v1.2.0`, 138 sessions across 12 workflows + adversarial control, 4 held-out OFF/ON pairs each):

| Server & workflow | Total MCP wait (OFF → ON) | Follow-up wait (OFF → ON) | Hits / extra reads |
| --- | ---: | ---: | ---: |
| **GitHub** · PR URL → read | 1,810 → **833 ms** (-54%) | 937 → **641 ms** | 8 / 11 |
| **GitHub** · list PRs → read | 1,982 → **1,366 ms** (-31%) | 1,136 → **17 ms** | 5 / 18 |
| **GitHub** · search issues → read | 2,467 → **1,409 ms** (-43%) | 1,406 → **556 ms** | 3 / 1 |
| **GitHub** · dir → README | 2,240 → **1,598 ms** (-29%) | 1,176 → **322 ms** | 4 / 2 |
| **GitHub** · list commits → get | 1,486 → 1,647 ms (+11%) | 813 → 816 ms | 1 / 3 |
| **Notion** · search → fetch | 1,329 → **862 ms** (-35%) | 454 → **12 ms** | 5 / 0 |
| **Google Drive** · search → read | 1,682 → **1,428 ms** (-15%) | 582 → **334 ms** | 3 / 0 |
| **Slack** · search → thread | 782 → **695 ms** (-11%) | 264 → **145 ms** | 2 / 4 |

*Four additional workflows (Metabase, Context7, DeepWiki, Cloudflare Docs) stayed at 0 prefetches by design; an adversarial mixed-read control made 1 unused prefetch. Total across all 138 sessions: **31 hits, 40 extra read-only calls**. Session wall time did not measurably change (dominated by model time). See [benchmark methodology & full results](https://lukebward.github.io/speculate/design/local-learning-benchmark/) for full data, earlier public-server runs, and limits.*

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
