/** Opener share gate: an opener must have begun enough of a server's sessions. */
import { describe, expect, it } from 'vitest';
import { TransitionLearner } from '../src/learner.js';
import { MemoryCodec } from '../src/persistence.js';

let t = 1_000;
const now = () => t;
const session = (L: TransitionLearner, server: string, tool?: string, args?: Record<string, unknown>) => {
  L.recordServerSession(server);
  if (tool) L.recordOpener(server, tool, args ?? {});
};

describe('opener share gate', () => {
  it('fires an opener that begins most sessions', () => {
    const L = new TransitionLearner({ now });
    for (let i = 0; i < 3; i++) session(L, 'srv', 'list_inbox', { limit: 10 });
    session(L, 'srv', 'search', { q: `x${t++}` });
    expect(L.openerPredictions('srv').map((p) => p.tool)).toEqual(['list_inbox']);
  });

  it('does not fire a repeated first search among many varied sessions', () => {
    const L = new TransitionLearner({ now });
    session(L, 'srv', 'search', { q: 'onboarding' });
    session(L, 'srv', 'search', { q: 'onboarding' });
    for (let i = 0; i < 6; i++) session(L, 'srv', 'search', { q: `topic-${i}` });
    expect(L.openerPredictions('srv')).toEqual([]);
  });

  it('keeps the pre-gate behavior for state without session counts', () => {
    const L = new TransitionLearner({ now });
    L.importState({ transitions: [], openers: [{ server: 'srv', tool: 'list', argsRepr: '{}', count: 2 }] });
    expect(L.openerPredictions('srv').map((p) => p.tool)).toEqual(['list']);
  });

  it('session counts survive save and load', () => {
    let store: unknown;
    for (let i = 0; i < 8; i++) {
      const codec = new MemoryCodec(now);
      const L = new TransitionLearner({ now });
      const st = codec.load(store);
      if (st) L.importState(st.learner);
      session(L, 'srv', 'search', { q: i < 2 ? 'same' : `q${i}` });
      store = codec.encode({ learner: L.exportState(), ruleFeedback: {} } as never, store);
    }
    const L = new TransitionLearner({ now });
    L.importState((store as { learner: unknown }).learner);
    expect((L.exportState().openerSessions ?? {}).srv).toBe(8);
    expect(L.openerPredictions('srv')).toEqual([]);
  });
});
