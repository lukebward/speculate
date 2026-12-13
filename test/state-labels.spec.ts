/**
 * A consolidated tool (`pull_request_read` with a `method` argument) is several
 * operations under one name. Each is its own state: what follows `get` is not
 * what follows `get_files`.
 */
import { describe, expect, it } from 'vitest';
import { stateLabel, stateTool, TransitionLearner } from '../src/learner.js';

describe('stateLabel', () => {
  it('appends a selector argument and leaves other tools alone', () => {
    expect(stateLabel('pull_request_read', { method: 'get_files', owner: 'a' })).toBe('pull_request_read@get_files');
    expect(stateLabel('list_issues', { owner: 'a', repo: 'b' })).toBe('list_issues');
    expect(stateLabel('run', { method: 'not an identifier' })).toBe('run');
    expect(stateLabel('run', { method: 7 })).toBe('run');
    expect(stateTool('pull_request_read@get_files')).toBe('pull_request_read');
    expect(stateTool('list_issues')).toBe('list_issues');
  });
});

describe('learning per operation', () => {
  function learner() {
    let t = 1_000;
    const l = new TransitionLearner({ now: () => t });
    const call = (tool: string, args: Record<string, unknown>) => {
      t += 1_000;
      const observed = { server: 'gh', tool, args, result: { content: [] }, parsed: null, timestamp: t, latencyMs: 100 };
      l.observe(observed);
      return l.predict(observed);
    };
    const gap = () => { t += 10 * 60_000; };
    return { call, gap };
  }

  it('predicts get_files after get, and nothing after get_files', () => {
    const { call, gap } = learner();
    for (const n of [1, 2, 3]) {
      call('pull_request_read', { method: 'get', owner: 'o', repo: 'r', pullNumber: n });
      call('pull_request_read', { method: 'get_files', owner: 'o', repo: 'r', pullNumber: n });
      gap();
    }
    const afterGet = call('pull_request_read', { method: 'get', owner: 'o', repo: 'r', pullNumber: 9 });
    expect(afterGet.map((p) => [p.tool, p.args, p.ruleId])).toEqual([
      ['pull_request_read', { method: 'get_files', owner: 'o', repo: 'r', pullNumber: 9 },
        'learned:gh:pull_request_read@get→pull_request_read@get_files'],
    ]);
    const afterFiles = call('pull_request_read', { method: 'get_files', owner: 'o', repo: 'r', pullNumber: 9 });
    expect(afterFiles).toEqual([]);
  });
});
