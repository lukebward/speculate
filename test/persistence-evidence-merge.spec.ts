import { it, expect } from 'vitest';
import { TransitionLearner } from '../src/learner.js';
let t = 0; const now = () => t;
const mk = (tool: string, args: Record<string, unknown>, parsed: unknown, ts: number) =>
  ({ server: 'github', tool, args, result: { content: [] }, parsed, timestamp: ts, latencyMs: 5 });
const list = (o: string, r: string) => [{ sha: `${o}-${r}-sha1`, html_url: `https://github.com/${o}/${r}/commit/x` }, { sha: 'zz' }];
it('repo arg is learned from repo, not owner, after owner==repo warm-ups', () => {
  const L = new TransitionLearner({ now });
  let base = 0;
  for (const [o, r] of [['cli', 'cli'], ['pulumi', 'pulumi'], ['vercel', 'next.js'], ['astral-sh', 'uv'], ['denoland', 'deno']]) {
    base += 1_000_000; t = base;
    L.observe(mk('list_commits', { owner: o, repo: r, perPage: 5 }, list(o, r), base));
    t = base + 10;
    L.observe(mk('get_commit', { owner: o, repo: r, sha: `${o}-${r}-sha1` }, {}, base + 10));
  }
  base += 1_000_000; t = base;
  const preds = L.predict(mk('list_commits', { owner: 'pallets', repo: 'flask', perPage: 5 }, list('pallets', 'flask'), base));
  console.log(JSON.stringify(preds.map(p => p.args)));
  expect(preds[0]?.args).toMatchObject({ owner: 'pallets', repo: 'flask' });
});
it('same, with no owner==repo warm-ups (control)', () => {
  const L = new TransitionLearner({ now });
  let base = 0;
  for (const [o, r] of [['vercel', 'next.js'], ['astral-sh', 'uv'], ['denoland', 'deno']]) {
    base += 1_000_000; t = base;
    L.observe(mk('list_commits', { owner: o, repo: r, perPage: 5 }, list(o, r), base));
    t = base + 10;
    L.observe(mk('get_commit', { owner: o, repo: r, sha: `${o}-${r}-sha1` }, {}, base + 10));
  }
  base += 1_000_000; t = base;
  const preds = L.predict(mk('list_commits', { owner: 'pallets', repo: 'flask', perPage: 5 }, list('pallets', 'flask'), base));
  console.log(JSON.stringify(preds.map(p => p.args)));
  expect(preds[0]?.args).toMatchObject({ owner: 'pallets', repo: 'flask' });
});
import { MemoryCodec } from '../src/persistence.js';
it('across sessions via MemoryCodec save/load', () => {
  let store: unknown = undefined;
  let base = 0;
  const session = (fn: (L: TransitionLearner) => unknown) => {
    const codec = new MemoryCodec(now);
    const L = new TransitionLearner({ now });
    const st = codec.load(store);
    if (st) L.importState(st.learner);
    const out = fn(L);
    store = codec.encode({ learner: L.exportState(), ruleFeedback: {} } as never, store);
    return out;
  };
  for (const [o, r] of [['cli', 'cli'], ['pulumi', 'pulumi'], ['vercel', 'next.js'], ['astral-sh', 'uv'], ['denoland', 'deno']]) {
    session(L => {
      base += 1_000_000; t = base;
      L.observe(mk('list_commits', { owner: o, repo: r, perPage: 5 }, list(o, r), base));
      t = base + 10;
      L.observe(mk('get_commit', { owner: o, repo: r, sha: `${o}-${r}-sha1` }, {}, base + 10));
    });
  }
  const preds = session(L => { base += 1_000_000; t = base;
    return L.predict(mk('list_commits', { owner: 'pallets', repo: 'flask', perPage: 5 }, list('pallets', 'flask'), base)); }) as { args: unknown }[];
  const tr = (store as any).learner.transitions[0];
  for (const tp of tr.templates) if (tp.name === 'repo' || tp.name === 'owner')
    console.log(tp.name, JSON.stringify(tp.sources.map((s: any) => [s.kind, s.key ?? s.repr, +s.score.toFixed(2), s.solo])));
  console.log(JSON.stringify(preds.map(p => p.args)));
  expect(preds[0]?.args).toMatchObject({ owner: 'pallets', repo: 'flask' });
});
