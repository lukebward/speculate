/**
 * Two live failures, as unit tests: an optional argument seen once must not
 * veto a transition, and an owner that only appears as the second-to-last
 * segment of a URL must be derivable.
 */
import { describe, expect, it } from 'vitest';
import { TransitionLearner } from '../src/learner.js';

let t = 0;
const now = () => t;
const mk = (tool: string, args: Record<string, unknown>, parsed: unknown, ts: number) =>
  ({ server: 'github', tool, args, result: { content: [] }, parsed, timestamp: ts, latencyMs: 5 });

describe('optional arguments', () => {
  it('omits an argument absent from most observations instead of dropping the transition', () => {
    const L = new TransitionLearner({ now });
    let base = 0;
    const repos: Array<[string, string, Record<string, unknown>]> = [
      ['cli', 'cli', {}], ['pulumi', 'pulumi', {}],
      ['vercel', 'next.js', { fields: ['name', 'type'] }], // one stray optional arg
      ['astral-sh', 'uv', {}], ['denoland', 'deno', {}],
    ];
    for (const [o, r, extra] of repos) {
      base += 1_000_000; t = base;
      L.observe(mk('get_file_contents', { owner: o, repo: r, path: '/' }, [{ name: 'README.md' }], base));
      t = base + 10;
      L.observe(mk('get_file_contents', { owner: o, repo: r, path: 'README.md', ...extra }, null, base + 10));
    }
    base += 1_000_000; t = base;
    const preds = L.predict(mk('get_file_contents', { owner: 'pallets', repo: 'flask', path: '/' }, [{ name: 'README.md' }], base));
    expect(preds.map((p) => p.args)).toContainEqual({ owner: 'pallets', repo: 'flask', path: 'README.md' });
  });

  it('still includes an argument present in most observations', () => {
    const L = new TransitionLearner({ now });
    let base = 0;
    for (const [o, r, withDetail] of [['a', 'x', true], ['b', 'y', true], ['c', 'z', false], ['d', 'w', true]] as const) {
      base += 1_000_000; t = base;
      L.observe(mk('list_commits', { owner: o, repo: r }, [{ sha: `${r}-sha` }], base));
      t = base + 10;
      L.observe(mk('get_commit', { owner: o, repo: r, sha: `${r}-sha`, ...(withDetail ? { detail: 'stats' } : {}) }, null, base + 10));
    }
    base += 1_000_000; t = base;
    const preds = L.predict(mk('list_commits', { owner: 'e', repo: 'v' }, [{ sha: 'v-sha' }], base));
    expect(preds[0]?.args).toEqual({ owner: 'e', repo: 'v', sha: 'v-sha', detail: 'stats' });
  });

  it('absent counts survive export and import', () => {
    const L = new TransitionLearner({ now });
    let base = 0;
    for (const extra of [{}, {}, { fields: ['a'] }, {}]) {
      base += 1_000_000; t = base;
      L.observe(mk('a', { id: 1 }, null, base));
      t = base + 10;
      L.observe(mk('b', { id: 1, ...extra }, null, base + 10));
    }
    const M = new TransitionLearner({ now });
    M.importState(JSON.parse(JSON.stringify(L.exportState())));
    base += 1_000_000; t = base;
    expect(M.predict(mk('a', { id: 7 }, null, base))[0]?.args).toEqual({ id: 7 });
  });
});

describe('parent path segment transform', () => {
  it('derives owner from .../repos/<owner>/<repo> even after owner==repo sightings', () => {
    const L = new TransitionLearner({ now });
    let base = 0;
    const items = (o: string, r: string) => ({ items: [{ number: 7, repository_url: `https://api.github.com/repos/${o}/${r}` }] });
    for (const [o, r] of [['cli', 'cli'], ['pulumi', 'pulumi'], ['vercel', 'next.js'], ['microsoft', 'vscode'], ['denoland', 'deno']]) {
      base += 1_000_000; t = base;
      L.observe(mk('search_issues', { query: `repo:${o}/${r} is:open` }, items(o, r), base));
      t = base + 10;
      L.observe(mk('issue_read', { owner: o, repo: r, issue_number: 7, method: 'get' }, null, base + 10));
    }
    base += 1_000_000; t = base;
    const preds = L.predict(mk('search_issues', { query: 'repo:astral-sh/uv is:open' }, items('astral-sh', 'uv'), base));
    expect(preds[0]?.args).toEqual({ owner: 'astral-sh', repo: 'uv', issue_number: 7, method: 'get' });
  });
});
