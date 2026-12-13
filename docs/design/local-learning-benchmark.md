# Benchmark methodology and results

This page is the authoritative guide to Speculate's performance instruments.
Every result must identify its source revision, workload, latency conditions,
training/held-out split, and accounting. Historical release results below are
snapshots of those versions, not measurements of the current release.

## Live hosted MCP measurements (v1.1.1, 2026-12-07)

Measured inside Claude Code `2.1.337` (headless `--output-format stream-json`,
Haiku model) against four live third-party hosted HTTP MCP servers: three
requiring no credentials (`Microsoft Learn`, `OpenAI Developer Docs`, `Nuxt Docs`)
and `GitHub Hosted MCP`.

Each workflow ran 1–3 untimed warm-up sessions followed by 3 held-out paired
sessions in alternating OFF/ON order (`OFF`/`ON`, `ON`/`OFF`, `OFF`/`ON`) on
unseen queries, URLs, or repositories (except Nuxt's repeated opener + detail
workflow). Tool wait was measured from the `tool_use` event to its matching
`tool_result` event on stdout; served/wasted counts came from `/speculate`
deltas across the 3 held-out sessions.

| Hosted MCP server | Auth | Workflow | Target call wait (OFF → ON median) | Total MCP wait (OFF → ON median) | Held-out served / wasted |
| --- | --- | --- | ---: | ---: | ---: |
| **GitHub Hosted MCP** (`https://api.githubcopilot.com/mcp/`) | token | Prompt URL → `issue_read` (3 unseen issues) | 1,486 ms → **8.7 ms** (-99%) | 1,486 ms → **8.7 ms** | 3 / 0 |
| **GitHub Hosted MCP** (`https://api.githubcopilot.com/mcp/`) | token | `list_issues` → `issue_read` (3 unseen repos) | 1,376 ms → **410 ms** (-70%, joins) | 2,318 ms → **1,305 ms** (-44%) | 3 / 0 |
| **Microsoft Learn** (`https://learn.microsoft.com/api/mcp`) | none | `microsoft_docs_search` → `microsoft_docs_fetch` (3 unseen queries) | 281 ms → **10.0 ms** (-96%) | 904 ms → 1,013 ms\* | 3 / 0 |
| **OpenAI Developer Docs** (`https://developers.openai.com/mcp`) | none | `search_openai_docs` → `fetch_openai_doc` (3 unseen queries) | 96 ms → **8.9 ms** (-91%) | 282 ms → **233 ms** (-17%) | 2 / 1 |
| **Nuxt Docs** (`https://nuxt.com/mcp`) | none | `list-blog-posts` → `get-blog-post` (opener + follow-up) | 75 ms → **8.5 ms** (-89%) | 157 ms → **17.7 ms** (-89%) | 6 / 0 |

\* On Microsoft Learn, upstream `microsoft_docs_search` latency varied widely
across runs (407–1,005 ms) and held-out query 2 triggered a second fetch on
both arms, so the 3-run total-wait median reflects upstream search jitter even
though all 3 predicted `microsoft_docs_fetch` calls hit in 8.5–10.5 ms (vs
210–353 ms OFF, 0 wasted).

**Limits:** These are favorable, structured multi-step read workflows with
small sample sizes (3 held-out pairs per server) subject to live network
variance. They demonstrate real end-to-end serving against live third-party
HTTP MCP servers, not a universal task-time speedup across arbitrary traffic.

## Live GitHub paired re-run (v1.1.1, 2026-12-08)

An independent re-run of the GitHub workflows with the default (Opus-class)
model instead of Haiku, using `eval/live/github-bench.py` in Claude Code
`2.1.339`. Speculate was toggled per session with `--settings`. Each workflow
ran 3 untimed warm-up sessions with Speculate ON, then 3 held-out pairs in
alternating order (`OFF`/`ON`, `ON`/`OFF`, `OFF`/`ON`) on unseen repositories
or issue URLs. Raw per-call data:
`eval/live/results/2026-12-08-github-default-model.jsonl`.

| Workflow | Total GitHub MCP wait (OFF → ON median) | `issue_read` wait (OFF → ON median) | Session wall time (OFF → ON median) |
| --- | ---: | ---: | ---: |
| `list_issues` → `issue_read` (vscode, deno, uv) | 2,404 ms → **1,287 ms** (-46%) | 1,460 ms → **102 ms** | 13.1 s → 11.8 s (-10%) |
| Prompt URL → `issue_read` get + comments (vscode, deno, uv) | 2,390 ms → **1,046 ms** (-56%) | 1,103 ms → **10 ms** | 8.8 s → 10.5 s |

Six held-out ON calls returned in under 50 ms (none OFF). `/speculate` totals
across all 18 sessions: 14 served, 24 prefetches started, 10 wasted
(0.71 wasted per served call), 15.1 s estimated saved.

**Limits:** Wall time is dominated by model time and is not a reliable signal
at 3 pairs: in 2 of 3 URL-workflow ON sessions the model chose an extra
`pull_request_read` (~0.9 s) that the OFF sessions did not, which outweighed
the ~1.3 s tool-wait saving. Treat the wall-time column as noise-limited.

## First-call prediction (v1.3.0, 2026-12-12)

Two measurements: a deterministic replay of recorded sessions, used to choose
between candidate changes, and the live suite, used to confirm the choice.

### Session replay

`eval/live/record_corpus.py` records real headless sessions with Speculate
off: the prompt and every MCP call's arguments, full result and timing.
`eval/live/replay-sessions.ts` drives the real `Speculator` over them on a
simulated clock, with memory carried between sessions through the persistence
codec. A prefetch is answered from the session's own recording when the agent
made exactly that call, and otherwise costs a typical latency and can never be
claimed. It is a model: the agent's calls are fixed to what it did with
Speculate off, and the permission check always allows. Corpora hold private
connector results and are not committed.

Two corpora of 105 sessions each (15 workflows, 7 sessions per workflow, none
failed): a development set, and a held-out set with different targets. Held-out
scores train on the whole development set and score every held-out session.

| Build (held-out, 105 sessions, 212 calls) | Hits | Joins | Started | Unused | Tool wait removed |
|---|---:|---:|---:|---:|---:|
| Baseline: learned link rule only | 40 | 6 | 59 | 13 | 23% |
| + first call from prompt wording (shipped) | 80 | 5 | 106 | 21 | 39% |
| same, resting a rule after two misses, not one | 81 | 5 | 111 | 25 | 40% |
| Baseline + abstain on indistinguishable argument sources | 43 | 12 | 74 | 19 | 25% |
| Baseline + learn where tasks end | 40 | 12 | 69 | 17 | 25% |
| Baseline + prefetch when the trigger call starts | 40 | 6 | 59 | 13 | 23% |

The two middle candidates each lowered unused prefetches on the development
set (11 to 6, and 11 to 9) and raised them on the held-out set, which is why
they were left out. Most remaining unused prefetches are the right tool with
arguments the model varied between runs (an optional `sort` or page size).

### Live suite

`eval/live/suite.py`, 15 workflows and an adversarial control, 3 warm-up
sessions then 4 held-out OFF/ON pairs per workflow, Haiku, from an empty
store: 171 sessions, none failed, $0.77.

| Workflow | Median MCP wait per session (OFF → ON) | First call (OFF → ON) | Follow-up calls (OFF → ON) | Served / started / unused |
| --- | ---: | ---: | ---: | ---: |
| GitHub: PR URL → `pull_request_read` | 1,888 → 861 ms (-54%) | 912 → 11 ms | 871 → 1,598 ms | 7 / 14 / 7 |
| GitHub: `list_pull_requests` → `pull_request_read` | 2,004 → 1,840 ms (-8%) | 974 → 978 ms | 1,049 → 836 ms | 5 / 7 / 2 |
| GitHub: `search_issues` → `issue_read` | 2,002 → 494 ms (-75%) | 752 → 12 ms | 1,250 → 382 ms | 9 / 10 / 1 |
| GitHub: directory → README | 2,108 → 1,606 ms (-24%) | 1,062 → 974 ms | 1,044 → 632 ms | 3 / 5 / 2 |
| GitHub: `list_commits` → `get_commit` | 1,486 → 373 ms (-75%) | 764 → 11 ms | 736 → 362 ms | 6 / 11 / 5 |
| Microsoft Learn: search → fetch | 695 → 20 ms (-97%) | 496 → 11 ms | 204 → 8 ms | 10 / 10 / 0 |
| OpenAI Docs: search → fetch | 354 → 143 ms (-60%) | 270 → 10 ms | 91 → 57 ms | 9 / 9 / 0 |
| Nuxt Docs: list posts → read post | 171 → 85 ms (-50%) | 79 → 8 ms | 75 → 77 ms | 4 / 5 / 1 |
| Notion: search → fetch | 1,284 → 18 ms (-99%) | 666 → 9 ms | 435 → 7 ms | 10 / 10 / 0 |
| Slack: search → read thread | 1,154 → 508 ms (-56%) | 544 → 456 ms | 253 → 127 ms | 3 / 8 / 5 |
| Google Drive: search → read | 1,380 → 1,186 ms (-14%) | 766 → 431 ms | 611 → 160 ms | 3 / 5 / 2 |
| Metabase: search → get content | 1,207 → 1,233 ms | 796 → 746 ms | 432 → 444 ms | 0 / 1 / 1 |
| DeepWiki: structure → contents | 951 → 842 ms | 215 → 199 ms | 627 → 642 ms | 0 / 0 / 0 |
| Context7 | 62 → 69 ms | 62 → 69 ms | n/a | 0 / 0 / 0 |
| Cloudflare docs (single call, control) | 1,229 → 1,424 ms | 1,229 → 1,424 ms | n/a | 0 / 0 / 0 |
| Adversarial mixed GitHub reads (ON only) | n/a | n/a | n/a | 0 / 1 / 1 |

Across the suite 69 calls were served from a prefetch, 96 prefetches were
started and 27 went unused; 54 of 122 MCP calls in ON sessions returned in
under 100 ms. The median session's MCP wait was 1,294 ms OFF and 723 ms ON.
Of 48 served results that could be compared with the paired OFF session's
fresh result for the same call, 40 were identical; the rest are searches and
lists whose contents moved between the two sessions.

Against earlier builds on the same suite:

| Build | Served | Started | Unused | Unused per served | Pairs improved by >100 ms | Median saving per pair | Mean saving per pair |
|---|---:|---:|---:|---:|---:|---:|---:|
| v1.2.0 | 38 | 72 | 34 | 0.89 | 30 of 60 | 115 ms | 445 ms |
| v1.2.2 | 35 | 53 | 18 | 0.51 | 27 of 60 | 54 ms | 473 ms |
| v1.3.0 | 69 | 96 | 27 | 0.39 | 37 of 60 | 304 ms | 456 ms |

Limits. The mean saving per pair does not separate the builds (paired
sign-flip test, p ≈ 0.5): a single pair on a very large pull request, where
the model paged through files differently in its two sessions, swings it by
hundreds of milliseconds. Excluding that pair, v1.3.0 removed 33% of OFF tool
wait, v1.2.2 19% and v1.2.0 18%. The follow-up wait on the PR URL workflow is
that same pair. Counts per server move by one or two between identical runs.
Session wall time did not change measurably. The first read of a turn is
learned from the suite's own repeated prompt wording, which is more regular
than a person's; a rule needs two prompts sharing its wording before it fires.

## Manual live suite (`improve/prediction`, 2026-12-08)

A wider manual suite, run with `eval/live/suite.py` in Claude Code `2.1.339`
on Haiku: 12 workflows across GitHub Hosted MCP, three no-login public
servers, and four personal connectors, plus an adversarial control. Each
workflow ran 3 untimed warm-up sessions with Speculate ON and then 4 held-out
OFF/ON pairs in alternating order on unseen targets (138 sessions, $0.76).
Tool wait is `tool_use` to `tool_result` on the stream; served/started/wasted
are `/speculate` deltas per workflow, warm-ups included. Aggregates:
`eval/live/results/2026-12-08-suite-improve-prediction.summary.json`. Raw rows
are not committed because connector calls carry private identifiers.

The same suite was first run against shipped v1.1.1, which is how the defects
fixed on this branch were found. "Follow-up wait" is the median wait of every
MCP call after a session's first.

| Workflow | v1.1.1 follow-up wait (OFF → ON) | Branch follow-up wait (OFF → ON) | Branch total MCP wait | Branch served / started / wasted |
| --- | ---: | ---: | ---: | ---: |
| GitHub: PR URL → `pull_request_read` | 1,066 → 705 ms | 937 → **641 ms** | 1,810 → **833 ms** (-54%) | 8 / 19 / 11 |
| GitHub: `list_pull_requests` → `pull_request_read` | 770 → 1,207 ms | 1,136 → **17 ms** | 1,982 → **1,366 ms** (-31%) | 5 / 23 / 18 |
| GitHub: `search_issues` → `issue_read` | 1,560 → 1,265 ms | 1,406 → **556 ms** | 2,467 → **1,409 ms** (-43%) | 3 / 4 / 1 |
| GitHub: directory → README (`get_file_contents`) | 1,205 → 1,254 ms | 1,176 → **322 ms** | 2,240 → **1,598 ms** (-29%) | 4 / 6 / 2 |
| GitHub: `list_commits` → `get_commit` | 774 → 868 ms | 813 → 816 ms | 1,486 → 1,647 ms | 1 / 4 / 3 |
| Notion: search → fetch | 451 → 8 ms (7 wasted) | 454 → **12 ms** | 1,329 → **862 ms** (-35%) | 5 / 5 / 0 |
| Slack: search → read thread | 277 → 295 ms | 264 → **145 ms** | 782 → 695 ms (-11%) | 2 / 6 / 4 |
| Google Drive: search → read | 573 → 113 ms | 582 → **334 ms** | 1,682 → 1,428 ms (-15%) | 3 / 3 / 0 |
| Metabase: search → get content | 498 → 465 ms | 368 → 453 ms | 1,296 → 1,305 ms | 0 / 0 / 0 |
| Context7: resolve → query docs | 696 → 705 ms | 626 → 748 ms | 2,036 → 2,161 ms | 0 / 0 / 0 |
| DeepWiki: structure → contents | 685 → 655 ms | 690 → 679 ms | 927 → 996 ms | 0 / 0 / 0 |
| Cloudflare docs (single call, control) | n/a | n/a | 1,664 → 1,475 ms | 0 / 0 / 0 |
| Adversarial mixed GitHub reads (ON only) | 1 wasted | 1 wasted | n/a | 0 / 1 / 1 |

Served results were compared with the paired OFF session's fresh result for
the same call: 13 of 14 texts were identical (the one difference was a pull
request that changed between the two sessions).

What the v1.1.1 run exposed, and what this branch changes:

- **Learning lost across sessions.** The persisted-state merge compared one
  copy's solo-win count with the other's score, so a stale template source
  won every save. After `owner == repo` repositories (`cli/cli`) the learner
  kept predicting `repo = owner`. Fixed in `preferEvidence`.
- **Text results.** Labeled lines in markdown results (and in markdown string
  leaves of JSON results) are exposed to the learner under `$fields`, and JSON
  inside a closing-tag envelope parses. This is what makes Slack derivable.
- **Openers.** An opener must have begun at least half of a server's sessions,
  and stops after 3 unclaimed prefetches. v1.1.1 prefetched one repeated Notion
  search at every session start.
- **Optional arguments.** A usually-absent argument is left out instead of
  dropping the transition; a sometimes-absent one yields both forms of the
  call. Plus a `parent` path-segment transform for `.../repos/<owner>/<repo>`.

**Limits.** Four pairs per workflow on one model and one day; session wall
time moved by under a second either way and is not reported as a result.
Offering both forms of a call raises waste: 40 of 71 prefetches in this run
went unused (1.29 per served call; v1.1.1 on the same suite left 32 of 50
unused, 1.78 per served call, for 18 serves against 31). `get_commit` stayed unreliable because the model passes
`detail` three different ways; an earlier run of the same build served 3 of 4.
Context7's follow-up carries a free-text query, Metabase's a nested object
argument, and DeepWiki sends no `readOnlyHint`: none is predicted, by design
or not yet.

The README's benchmark GIF (`docs/assets/v12-benchmark.gif`) is rendered by
`eval/live/demo/render.py` directly from
`eval/live/results/2026-12-08-suite-improve-prediction.summary.json`, playing
the median total MCP wait across the 8 active workflows (1,746 ms OFF vs
1,388 ms ON, -21%; follow-up median 875 ms vs 328 ms) at 1× real speed
alongside the suite's 71 total prefetches (31 hits and 40 extra read-only
calls). `eval/live/demo/record.py` and `eval/live/demo/recording.jsonl` also
capture a single paired live GitHub PR session (11 ms vs 952 ms on the first
read; 597 ms vs 1,163 ms combined tool wait; 11.7 s vs 12.4 s wall clock).

## Maintained instruments

In v1.0+, Speculate runs as a Claude Code mod rather than an external MCP proxy,
so the proxy-era benchmark harnesses (`npm run bench`, `npm run bench:remote`,
`npm run bench:mock`, and the real filesystem/Git proxy E2Es) were removed with
the proxy. Their methodology and historical results are preserved below as
records of those releases.

| Command | Status in v1.0+ | What it measures | Limits |
| --- | --- | --- | --- |
| `npm run eval` | **Active** | Generic offline replay prediction recall and adversarial floor | No real tool timing or whole-task speedup |
| `npm run test:mod` | **Active** | End-to-end mod behavior inside Claude Code's plugin test kit (`claude plugin test .`) | Simulated clock and mock MCP fixtures |
| `npm run bench` (alias: `bench:repeated`) | Historical (0.x proxy) | Full MCP proxy tool wait on changing repeated workflows, with separate persisted learning per arm | Authored fixtures with injected upstream latency; no claim about ordinary traffic or hosted-service latency |
| `npm run bench:remote` | Historical (0.x proxy) | Alternating off/on sessions against actual hosted MCP servers | Network and service noise; repeats an identical script; requires explicit live opt-in |
| Real filesystem and Git E2Es | Historical (0.x proxy) | Full proxy sessions with actual local operations | Disposable fixtures; inexpensive local reads may cost more to prefetch than they save |
| `npm run bench:mock` | Historical (0.x proxy) | Historical GitHub-rule mechanics example with injected delay | Explicit domain rules and disabled persistence; does not qualify the general learner |

The unused daily-workflow generator had no runner and was removed in v0.20,
along with its unused comparison API. The historical repeated-workflow harness
methodology is preserved below to document how the 0.x results were produced.

## Historical 0.x proxy harnesses: Repeated workflows

Build before running; the driver invokes `dist/src/cli.js` from each target.
The default command compares this checkout with speculation off and on. It uses
three seeds, four training sessions, four held-out sessions, and 120 ms injected
latency. Each arm has independent state, shared only across that arm's sessions
for the same workflow and seed. Execution order rotates across sessions.

```bash
npm run build
npm run bench -- --json repeated.json
```

For a release comparison, build both checkouts and supply a baseline. This adds
an enabled baseline arm (`stable`) alongside off and candidate. `off` runs the
baseline revision; `candidate` defaults to this checkout. `--arms` can select
explicit arms for diagnostic runs.

```bash
npm run bench -- --baseline ../speculate-baseline --candidate . \
  --seeds 1,2,3,4,5 --train 8 --holdout 8 --latency 120 --json repeated-release.json
```

Use a fresh output path for a new comparison. The driver writes a JSON artifact
and adjacent `.progress.log`; an existing compatible artifact is merged by
session identity, while incompatible settings are rejected. Progress reports
are not a substitute for the completed artifact.

Train chronologically on earlier sessions. Held-out identifiers, optional calls,
and ordering change; each request is scored before its result can teach that
arm. Earlier held-out sessions can teach later ones, so this is online
chronological evaluation, not a frozen-model test. Fixture domains belong only
in `bench/` and `test/`. Do not tune production mechanisms on held-out answers.

Report cold and held-out results separately, preserve the unpredictable control,
and compare full output digests for every paired session. A useful prediction
is a ready hit or an in-flight join. A join still waits for unfinished work.
Report those counts separately, together with misses, speculative calls,
upstream calls, predictor recall, wait samples and p50/p95, and state size.

At the final snapshot, every speculative call must have exactly one outcome:

```text
speculative calls = ready hits + in-flight joins + terminal wasted + outstanding
shutdown waste = terminal wasted + outstanding at snapshot
```

Outstanding ready/in-flight work is counted as abandoned on close. Report waste
per useful call as well as absolute waste; ready hit rate alone hides joins and
unused upstream work. Estimated saved time in stats is distinct from measured
tool wait. Driver CPU/RSS does not measure all proxy/server process resources.
Neither tool-wait reductions nor offline recall establish end-to-end task gains.

## Real-server checks

Hosted scenarios require live opt-in. The harness checks each tool's
`readOnlyHint` before calling it and aborts if a requested tool is not explicitly
read-only. The following scenarios need no credential:

```bash
SPECULATE_E2E_LIVE=1 npm run bench:remote -- --scenario context7
SPECULATE_E2E_LIVE=1 npm run bench:remote -- --scenario mslearn
SPECULATE_E2E_LIVE=1 npm run bench:remote -- --scenario mslearn-cold
SPECULATE_E2E_LIVE=1 npm run bench:remote -- --scenario huggingface

# GitHub: config holds a ${VAR} placeholder resolved in the child's environment.
SPECULATE_E2E_LIVE=1 GITHUB_TOKEN=$(gh auth token) npm run bench:remote
```

Report every alternating run, including cold starts and regressions. A warm
median here is runs 2 and 3 of an identical script; it describes a favorable
repeated workflow. Schema-backed candidates can sometimes help a first pass,
while learned transitions require evidence. Host/network changes between
separate runs prevent attributing all timing differences to a source change.

The two opt-in local E2Es use SDK-backed stdio servers, actual filesystem
operations, and a disposable Git repository:

```bash
SPECULATE_REAL_E2E=1 npx vitest run test/filesystem-real-e2e.test.ts
SPECULATE_REAL_E2E=1 npx vitest run test/git-real-e2e.test.ts
```

These real harnesses accept `SPECULATE_E2E_TARGET_ROOT=/path/to/built/checkout`,
so one driver can compare revisions. Machine-readable summaries use the labels
`REMOTE_E2E`, `FILESYSTEM_REAL_E2E`, and `GIT_REAL_E2E`.

## v0.20 qualification against v0.19

This is a simplification and prediction-lifecycle release. Validation on
2026-09-07 used Node 22.23.2 on Linux and the released v0.19.0 commit
`3c503a015bc7f841a77e03d54c4cf7ed1b4cf64a` as the baseline. It does not
establish a general task-speed improvement.

### Paired repeated workflows

The complete comparison ran all five workflows over seeds 1, 2, and 3, with
four training and four held-out sessions per seed and 120 ms injected latency.
All 360 proxy sessions completed, and paired output digests matched. Each
held-out arm contained 336 real tool calls across 60 sessions.

| Held-out metric | Off | v0.19.0 | v0.20.0 |
| --- | ---: | ---: | ---: |
| Ready hits | 0 | 13 | 13 |
| In-flight joins | 0 | 191 | 191 |
| Useful calls / real calls | 0/336 | 204/336 | 204/336 |
| Speculative upstream calls | 0 | 287 | 287 |
| Terminal wasted calls | 0 | 83 | 83 |
| Predictor recall@3 | n/a | 67.8571% | 67.8571% |
| Mean tool wait | 123.42 ms | 96.25 ms | 96.25 ms |
| p95 tool wait | 129.66 ms | 129.42 ms | 129.35 ms |
| Peak state file | 0 bytes | 30,545 bytes | 29,714 bytes |

Cold useful calls also matched at 11/84, with 13 wasted calls in each enabled
arm. The unpredictable control issued no speculation. The candidate preserved
useful work and waste totals; measured wait was effectively unchanged. Removing
duplicate latency storage reduced the peak state file in this fixture, but the
queue-lifetime correction did not demonstrate a throughput gain here.
Supplemental validation overlapped part of this run; sub-millisecond timing
differences should not be attributed to the release.

```bash
npm run bench -- --baseline ../speculate-release-baseline --candidate . \
  --seeds 1,2,3 --train 4 --holdout 4 --latency 120 --json repeated-release.json
```

### Feedback ablation

The operational feedback cutoff remains alongside correctness calibration.
They address different outcomes: a correct prediction can expire before the
real call arrives. Their shared scoring implementation was consolidated.

Two otherwise identical builds differed only in the operational cutoff
(`FEEDBACK_EFFECTIVENESS_FLOOR`: 0.15 versus 0). With seed 1, four training
and four held-out sessions, all five repeated workflows, and 120 ms injected
latency, both builds served 68 useful predictions in 112 held-out calls,
issued 96 speculative calls, and wasted 28. This fixture alone did not show a
reason to delete the cutoff.

A deterministic ablation exercised the production predictor, calibration,
latency model, metrics, and cache with an injected clock. It offered 100 correct
list-to-detail predictions with a 200 ms latency estimate and the normal
30-second TTL. When requests arrived after 30.001 seconds, the cutoff stopped
after eight wasted calls; removing it wasted all 100. With requests at five
seconds, both variants served all 100. The recovery fixture also exposed the
tradeoff: when the first 20 requests arrived too late and later requests were
timely, the cutoff stayed muted, while calibration alone recovered to 80 hits with 20 wasted
calls. That recovery limitation remains; this release does not introduce a
new exploration mechanism. These are controlled fixtures, not live-server
performance measurements.

### Other validation

The default test suite passed 853 tests with seven platform/opt-in skips.
Strict documentation build and the production TypeScript build passed. A clean
package install completed MCP initialization, tool discovery, and a real tool
call against the bundled fixture on Node 18.20.8. Clean builds remove `dist`
before compiling so retired modules cannot remain in a published tarball.

Generic replay recall@3 stayed at 85.9184%, with the adversarial floor at
8.6667% and prediction waste per hit at 1.8480. This corpus models triggered
calls; startup timing is explicitly unmeasured, and constant-argument
transitions now receive the ordinary next-call lifetime.

Both versions passed the real filesystem and Git E2Es using the same current
drivers. Filesystem useful predictions stayed at 30/44 with five terminal
wasted calls. Unconstrained Git stayed at 36/45 with eight wasted calls. In the
cheap-read Git default-admission check, the baseline issued no speculation;
the candidate issued three calls, of which two were useful and one wasted,
before later sessions suppressed speculation. These validation runs overlapped
other local checks and do not isolate a release speedup.

The credential-free live Microsoft Learn check completed three off/on pairs
without tool errors. Candidate useful calls were 2/6, 2/6, and 5/6. Measured off
waits were 1589, 1344, and 1648 ms; on waits were 1387, 1103, and 622 ms.
Outstanding predictions at the final snapshots were 2, 2, and 4, so zero
completed waste at those snapshots does not mean zero terminal waste. This
was a candidate off/on check, not a live comparison with v0.19.

## Historical hosted-server snapshots

These earlier snapshots used three alternating off/on runs each with no
per-server prediction configuration. Warm tool wait is the median of runs 2
and 3, after repeating the identical session.

| Server | Auth | Warm tool wait | Reduction |
| --- | --- | --- | ---: |
| Context7 | none | 9.4 s to 3.1 s | 67% |
| GitHub hosted MCP | token | 5.0 s to 1.6 s | 67% |
| Microsoft Learn | none | 2.3 s to 1.1 s | 54% |
| Hugging Face Hub | none | 259 ms to 139 ms | 46% |

They reported zero completed waste but predated final outstanding-batch
accounting, so they do not establish zero wasted calls. Current harnesses
expose outstanding work and count it as abandoned at shutdown. These are
historical observations, not current-release qualification. Full run history
and caveats remain in the [implementation notes](implementation-notes.md) and
[release notes](releases.md).

## Historical qualification: v0.19 versus v0.18

The upgrade passed the release gates set before measurement. The clearest
benefit is more useful prefetches on repeated workflows whose arguments depend
on earlier calls. These are controlled MCP fixtures with 120 ms injected
upstream latency, not measurements of GitHub or Linear service performance.

### Before and after

Five seeds each ran eight training and eight held-out sessions through the
full MCP proxy. Speculation off, v0.18.0, and the candidate used the same
fixtures with independent persisted state and rotating arm order. The run
contained 1,200 sessions and 6,720 requested calls. Each repeated workflow
below has 200 held-out requests per arm.

| Repeated workflow | v0.18 mean wait | v0.19 mean wait | Reduction | Useful before | Useful after |
| --- | ---: | ---: | ---: | ---: | ---: |
| CI investigation | 83.80 ms | 73.72 ms | 12.03% | 54.5% | 70.0% |
| PR review | 86.79 ms | 80.37 ms | 7.39% | 80.0% | 85.5% |
| Issue triage | 97.99 ms | 82.16 ms | 16.15% | 70.0% | 89.5% |
| Renamed tools | 98.53 ms | 83.60 ms | 15.15% | 69.5% | 90.0% |

"Useful" combines ready cache hits and joins of already-issued speculative
calls. A join still waits for the remaining work; it is not an instant hit.

Across those four workflows (800 requests per enabled arm):

| Metric | v0.18 | v0.19 |
| --- | ---: | ---: |
| Mean measured tool wait | 91.78 ms | 79.96 ms |
| p50 / p95 wait | 108.18 / 140.43 ms | 79.45 / 141.05 ms |
| Ready cache hits | 119 | 104 |
| In-flight joins | 429 | 566 |
| Useful rate | 68.50% | 83.75% |
| Misses | 252 | 130 |
| Speculative calls issued | 768 | 886 |
| Wasted calls, including outstanding at shutdown | 220 | 216 |
| Waste per useful call | 0.401 | 0.322 |
| Total upstream calls | 1,020 | 1,016 |
| Predictor recall@3 | 73.75% | 95.00% |
| Largest observed state file | 20,270 B | 20,554 B |

The pooled mean wait reduction is 12.87%, or 11.81 ms per requested call.
Ready hits decreased; the additional useful work was predominantly joined
in flight. PR-review waste increased from 40 to 56 calls, although its
waste/useful ratio remained below one. Tail latency did not improve.

### Controls and uncertainty

The unpredictable control made 320 held-out requests per arm and issued zero
speculative calls in either version. Its mean wait was 139.94 ms for v0.18 and
128.58 ms for v0.19. The apparent improvement is timing noise, not learning:
the stable arm included a 2,472 ms outlier. Timing spikes affected multiple
arms, including off. Every full output digest matched across all 400 paired
sessions. No outliers were removed from the release-gate calculation.

Cold sessions produced 19 useful calls out of 140 requests in both versions,
with 21 wasted calls each. Mean cold wait changed from 113.29 to 117.29 ms.
The added learner history did not improve cold-start useful rate.

Held-out evaluation is online and chronological: each request is evaluated
before its result can teach that arm. Earlier held-out sessions can inform
later ones. IDs, optional calls, and ordering change; production learner
code contains no workflow names or domain examples. The fixtures remain
authored tests, not a sample of ordinary user traffic. The two passing
fixtures have related branch structures: they show transfer across changed
tools and arguments, with limited evidence of broader workflow diversity.

All five seeds improved the mean over the four repeated workflows. A
10,000-resample seed bootstrap gives an exploratory 95% interval of
11.17–12.32 ms saved per call. With five seeds, this is not a claim of
statistical significance or a prediction of whole-task speedup. Each passing
workflow exceeded 15% in three of five seeds; the renamed aggregate passed
by only 0.15 percentage points. The pooled interval does not establish a
confidence bound above either workflow's threshold. CPU/RSS measurements
cover only the driver.

### Release gates and other checks

The fixed performance gate required at least two varied workflows to reduce
mean wait by at least 15% and improve useful rate by at least 10 percentage
points. Issue triage and renamed tools passed. Waste, negative-control
speculation, exact outputs, and offline recall-regression gates also passed.

The existing offline corpus improved recall@3 from 84.6259% to 85.9184%; its
adversarial floor stayed at 8.6667%. Waste/hit fell from 1.9984 to 1.8480.
Linux and macOS CI passed 868 tests with 7 skips; Windows passed 865 with
10 skips. Node 18 CLI compatibility was checked. The three-platform
[CI run](https://github.com/lukebward/speculate/actions/runs/34157066999)
tested the frozen runtime.

Supplemental results limit the claim. The existing 120 ms filesystem fixture
kept its 30/44 useful rate and changed mean wait from 50.58 to 51.06 ms.
Real local Git changed from 17.98 to 19.08 ms and 24/45 to 18/45 useful calls,
while the off arm itself became faster and admission issued fewer cheap
reads. Live Microsoft Learn produced 10/18 useful calls before and 9/18 after,
with eight terminal wasted calls each. Separate host/network conditions make
those runs unsuitable for isolating an upgrade speedup.

### Reproduce and inspect

The baseline is commit `1371efef3758d6bdf679556867c0c4828a9d6657`.
The frozen candidate is `9d61a06d96ea5749c5382120948ca11854737409`;
later release changes are documentation only. Build both checkouts, then run
the candidate's driver:

```bash
npm run bench:repeated -- --baseline ../speculate-baseline --candidate . \
  --seeds 1,2,3,4,5 --train 8 --holdout 8 --latency 120 --json repeated.json
```

The [release artifacts](https://github.com/lukebward/speculate/releases/tag/v0.19.0)
include raw repeated results, summaries, and source/build hashes. Local path
fields in public copies are normalized; timing samples and output digests
are unchanged.
