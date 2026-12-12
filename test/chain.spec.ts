/**
 * Chaining: a prefetched result that lands is itself predicted from, one step
 * ahead, so a call the agent makes alongside the first is already fetched.
 */
import { describe, expect, it } from 'vitest';
import { Speculator, type RealOutcome, type SpeculationIo } from '../src/speculator.js';
import { canonicalKey } from '../src/keys.js';
import type { ToolResult } from '../src/types.js';

const S = 'github';
const ARGS = { repo: 'acme/api' };
const text = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

function harness() {
  let t = 1_000_000;
  const spec = new Speculator({}, { now: () => t });
  const issued: string[] = [];
  let allowances = Infinity;
  const io: SpeculationIo = {
    async call(_server, tool, args) {
      issued.push(tool);
      return text({ tool, ...args });
    },
    async authorize() {
      return allowances-- > 0;
    },
  };
  const outcome = (tool: string): RealOutcome => ({
    result: text({ tool, ...ARGS }),
    isReadOnly: true,
    servable: true,
    isError: false,
    latencyMs: 400,
  });
  async function real(tool: string) {
    const claim = await spec.serve(S, tool, ARGS, io);
    const started = spec.beginReal(S);
    if (claim) {
      claim.commit();
      spec.observeServed(S, tool, ARGS, claim, io);
    } else {
      t += 400;
      spec.observe(S, tool, ARGS, outcome(tool), io, started);
    }
    t += 100;
    await settle();
    return claim;
  }
  /** Teaches the sequence twice, with an unrelated call between rounds. */
  async function teach(...tools: string[]) {
    for (let round = 0; round < 2; round++) {
      for (const tool of tools) await real(tool);
      spec.close();
    }
    issued.length = 0;
  }
  return { spec, io, issued, real, teach, allowOnly: (n: number) => { allowances = n; } };
}

describe('chaining from a prefetched result', () => {
  it('prefetches the step after a prefetched call before the agent asks for either', async () => {
    const h = harness();
    await h.teach('list', 'get', 'files');
    await h.real('list');
    expect(h.issued).toEqual(['get', 'files']);
    expect(h.spec.cache.has(canonicalKey(S, 'files', ARGS))).toBe(true);
    // Both follow-ups are answered from the cache, in either order.
    expect((await h.real('files'))?.source).toBe('hit');
    expect((await h.real('get'))?.source).toBe('hit');
  });

  it('goes one step only', async () => {
    const h = harness();
    await h.teach('list', 'get', 'files', 'diff');
    await h.real('list');
    expect(h.issued).toEqual(['get', 'files']);
  });

  it('accounts a chained prefetch under its own rule', async () => {
    const h = harness();
    await h.teach('list', 'get', 'files');
    await h.real('list');
    const feedback = h.spec.exportMemory().ruleFeedback;
    expect(Object.keys(feedback).some((id) => id.startsWith('chain:learned:github:get→files'))).toBe(true);
  });

  it('does not chain from a result the host would no longer serve', async () => {
    const h = harness();
    await h.teach('list', 'get', 'files');
    // Permission to prefetch `get` is granted, then withdrawn before it lands.
    h.allowOnly(1);
    await h.real('list');
    expect(h.issued).toEqual(['get']);
  });

  it('does not chain when nothing is known to follow', async () => {
    const h = harness();
    await h.teach('list', 'get');
    await h.real('list');
    expect(h.issued).toEqual(['get']);
  });
});
