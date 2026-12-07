/**
 * The `/speculate` report: is speculation paying for itself here?
 *
 * Counts only: no arguments, keys, or results. Tool and server names come
 * from the host's own configuration and are escaped before display.
 */
import type { UsageCounters } from './metrics.js';
import type { ToolFacts } from './tools.js';
import type { StatsReport } from './types.js';

/** The `halted` reason a host that skips the mod's PreToolUse hook leads to. */
const HOOK_SKIPPED = 'pre-tool-use-skipped';
const MAX_SHOWN_BLOCKED_TOOLS = 5;

const REASON_LABELS: Record<string, string> = {
  'host-permission': 'needs permission approval',
  'policy:not-read-only': 'not read-only',
  'policy:unknown': 'tool not seen yet',
  'policy:not-servable': 'result format not servable',
  'policy:tool-hooks': 'watched by PostToolUse hook',
  'policy:suspended:auth': 'paused after auth error',
  'policy:suspended:tool-unavailable': 'tool unavailable',
  'low-utility': 'too fast to be worth prefetching',
  dedup: 'already prefetched',
  'already-called': 'already called by model',
  feedback: 'muted by low hit rate',
  'per-trigger-cap': 'per-call prefetch limit',
  'superseded-next-call': 'superseded by next call',
  'cache-invalidation': 'cleared by a write',
  'budget:per-minute': 'rate limit reached',
  'budget:stdio-busy': 'server busy',
  'budget:concurrency': 'server busy',
  'queue-expired': 'queue expired',
  'queue-full': 'queue full',
  'session-end': 'session ended',
};

export function formatReport(
  session: StatsReport & {
    cache: { ready: number; inFlight: number };
    halted?: string | null;
    permissionBlockedTools?: readonly string[];
  },
  totals: unknown,
  tools: ToolFacts,
): string {
  const lifetime = usage(totals);
  const known = Object.entries(tools).flatMap(([server, byTool]) =>
    Object.entries(byTool).map(([tool, fact]) => ({ server, tool, fact })),
  );
  const reads = known.filter(({ fact }) => fact.readOnly && fact.servable);
  const served = session.hits + session.joins;
  const lifetimeServed = lifetime ? lifetime.hits + lifetime.joins : 0;
  const blocked = (session.permissionBlockedTools ?? []).filter((name) => name.length > 0);
  const permissionBlocks = session.suppressed['host-permission'] ?? 0;

  const status = session.halted
    ? 'off for this session'
    : (blocked.length > 0 || (session.permissionBlockedTools === undefined && permissionBlocks > 0)) &&
        served === 0 &&
        session.speculativeCalls === 0
      ? 'waiting on permissions'
      : known.length === 0 || (session.speculativeCalls === 0 && lifetimeServed === 0)
        ? 'learning'
        : 'active';

  const lines = [`Speculate — ${status}`];
  if (session.halted) {
    lines.push(
      '',
      session.halted === HOOK_SKIPPED
        ? 'Off for this session. Claude Code ran calls Speculate held prefetched results for without asking its PreToolUse hook, which is where a result is handed over (managed settings that allow only managed hooks do this). Prefetching could only add upstream calls here, so it stopped.'
        : `Off for this session (${escape(session.halted)}).`,
    );
  }
  lines.push(
    '',
    'This session',
    `  Served from prefetch: ${served} (${session.hits} ready, ${session.joins} in flight)`,
    `  Real MCP calls: ${session.realCalls}`,
    `  Prefetches started: ${session.speculativeCalls}, wasted: ${session.wasted}`,
    `  Estimated time saved: ${duration(session.estimatedSavedMs)} (net of waits behind prefetches: ${signed(session.netEstimatedSavedMs)})`,
    `  Next-call recall: ${percent(session.predictionQuality.recallAt1)} at 1, ${percent(session.predictionQuality.recallAt3)} at 3`,
  );
  if (lifetime) {
    lines.push(
      '',
      'All sessions',
      `  Served from prefetch: ${lifetimeServed}`,
      `  Prefetches started: ${lifetime.speculativeCalls}, wasted: ${lifetime.wasted}${lifetimeServed > 0 ? ` (${(lifetime.wasted / lifetimeServed).toFixed(2)} per served call)` : ''}`,
      `  Estimated time saved: ${duration(lifetime.estimatedSavedMs)} (net: ${signed(lifetime.estimatedSavedMs - lifetime.estimatedAddedWaitMs)})`,
    );
  }
  lines.push(
    '',
    `Known MCP tools: ${known.length}, prefetchable reads: ${reads.length}`,
  );
  const suppressed = Object.entries(session.suppressed).sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (suppressed.length > 0) {
    lines.push(`  Skipped predictions: ${suppressed.map(([reason, n]) => `${labelReason(reason)} (${n})`).join(', ')}`);
  }

  if (!session.halted) {
    if (blocked.length > 0) {
      const shown = blocked.slice(0, MAX_SHOWN_BLOCKED_TOOLS).map((name) => `  ${escape(name)}`);
      if (blocked.length > MAX_SHOWN_BLOCKED_TOOLS) {
        shown.push(`  ...and ${blocked.length - MAX_SHOWN_BLOCKED_TOOLS} more`);
      }
      lines.push(
        '',
        'Action needed: Speculate predicted read-only calls that currently prompt for permission:',
        ...shown,
        'Allow them in /permissions so Speculate can prefetch them automatically.',
      );
    } else if (session.permissionBlockedTools === undefined && permissionBlocks > 0) {
      lines.push(
        '',
        'Action needed: Speculate skipped predictions because Claude Code would ask for permission. Allow your read-only MCP tools in /permissions so Speculate can prefetch them.',
      );
    } else if (known.length === 0) {
      lines.push(
        '',
        'Nothing learned yet. Use any MCP server as normal — Speculate learns read-only call patterns automatically and prefetches tools allowed in /permissions.',
      );
    } else if (reads.length === 0) {
      lines.push(
        '',
        'No prefetchable read-only MCP tools seen yet. Speculate only prefetches tools whose server marks them read-only.',
      );
    } else if (session.speculativeCalls === 0 && lifetimeServed === 0) {
      lines.push(
        '',
        'Learning call patterns from this session. Prefetching starts once a read pattern repeats for tools allowed without prompting in /permissions.',
      );
    }
  }
  return lines.join('\n');
}

function labelReason(reason: string): string {
  return REASON_LABELS[reason] ?? escape(reason);
}

function usage(raw: unknown): UsageCounters | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const n = (key: string): number => {
    const v = value[key];
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
  };
  return {
    hits: n('hits'),
    joins: n('joins'),
    misses: n('misses'),
    speculativeCalls: n('speculativeCalls'),
    wasted: n('wasted'),
    estimatedSavedMs: n('estimatedSavedMs'),
    estimatedAddedWaitMs: n('estimatedAddedWaitMs'),
    predictionOpportunities: n('predictionOpportunities'),
    predictionOffered: n('predictionOffered'),
    predictionHitsAt1: n('predictionHitsAt1'),
    predictionHitsAt3: n('predictionHitsAt3'),
    nearMisses: n('nearMisses'),
    nearMissDistanceOne: n('nearMissDistanceOne'),
  };
}

function duration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`;
  return `${(ms / 60_000).toFixed(1)} min`;
}

function signed(ms: number): string {
  return ms < 0 ? `-${duration(-ms)}` : duration(ms);
}

function percent(value: number | null): string {
  return value === null ? 'n/a' : `${Math.round(value * 100)}%`;
}

function escape(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
}
