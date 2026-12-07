# Commands

Speculate adds one slash command.

## `/speculate`

Shows whether speculation is active and paying for itself:

- **Status:** `active`, `learning`, `waiting on permissions`, or `off for this session` (with the reason if managed settings skip plugin `PreToolUse` hooks).
- **This session:** calls served from a prefetch (ready, or still in flight when the model asked), real MCP calls, prefetches started and wasted, the estimated time saved and the same estimate net of real calls that waited behind a prefetch, and next-call recall at 1 and at 3.
- **All sessions:** the same counters summed across every session.
- **Known MCP tools:** how many tools Speculate has seen run, and how many of them are prefetchable reads.
- **Skipped predictions:** the most common reasons a prediction was not started this session, in plain language (such as `needs permission approval`, `not read-only`, `too fast to be worth prefetching`, or `already prefetched`).
- **Actionable hints:** when predictions are skipped because a read-only tool prompts for permission, `/speculate` lists the exact tool names to allow in `/permissions`.

Saved time is estimated: a served call is credited with the upstream time its
prefetch took, and a joined call with the time the prefetch had already run.

## `/speculate forget`

Deletes everything Speculate has learned and its cumulative totals, in the
store and in the running session.
