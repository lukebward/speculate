/**
 * The `/speculate` report: what it tells the person beyond the counters.
 */
import { describe, expect, it } from 'vitest';
import { formatReport } from '../src/report.js';
import { CLAIM_BYPASSED, Speculator } from '../src/speculator.js';

describe('formatReport', () => {
  it('says speculation is running by saying nothing about it being off', () => {
    const spec = new Speculator();
    const report = formatReport(spec.stats(), null, {});
    expect(report).not.toMatch(/off for this session/i);
    expect(report).toContain('Speculate — learning');
  });

  it('says so, and why, when speculation stopped itself', () => {
    const report = formatReport({ ...new Speculator().stats(), halted: CLAIM_BYPASSED }, null, {});
    expect(report).toMatch(/off for this session/i);
    expect(report).toMatch(/PreToolUse/);
  });

  it('shows an actionable permission tip and plain-English reasons when host-permission blocks prefetches', () => {
    const spec = new Speculator();
    spec.metrics.record({
      type: 'suppressed',
      server: 'github',
      tool: 'get_issue',
      reason: 'host-permission',
    });
    const tools = {
      github: {
        get_issue: { readOnly: true, servable: true, shapes: ['issue_number,owner,repo'], lastSeen: 1 },
      },
    };
    const report = formatReport(spec.stats(), null, tools);
    expect(report).toContain('Speculate — waiting on permissions');
    expect(report).toContain('needs permission approval (1)');
    expect(report).toContain('mcp__github__get_issue');
    expect(report).toContain('/permissions');
  });

  it('clears the permission tip once a tool successfully prefetches', () => {
    const spec = new Speculator();
    spec.metrics.record({
      type: 'suppressed',
      server: 'github',
      tool: 'get_issue',
      reason: 'host-permission',
    });
    spec.metrics.record({
      type: 'speculated',
      server: 'github',
      tool: 'get_issue',
    });
    const tools = {
      github: {
        get_issue: { readOnly: true, servable: true, shapes: ['issue_number,owner,repo'], lastSeen: 1 },
      },
    };
    const report = formatReport(spec.stats(), null, tools);
    expect(report).toContain('Speculate — active');
    expect(report).not.toContain('Action needed:');
  });

  it('escapes control characters in blocked tool names', () => {
    const spec = new Speculator();
    const report = formatReport(
      { ...spec.stats(), permissionBlockedTools: ['mcp__gh__bad\x1btool'] },
      null,
      {},
    );
    expect(report).toContain('mcp__gh__bad?tool');
    expect(report).not.toContain('\x1b');
  });
});
