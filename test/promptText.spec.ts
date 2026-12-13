/** Learned prompt-words-to-first-read rules: no server, tool or argument name is built in. */
import { describe, expect, it } from 'vitest';
import { mergeTextRules, promptText, PromptTextRules, sanitizeTextRules } from '../src/promptText.js';
import { createSecretGuard } from '../src/privacy.js';

const text = (t: string) => promptText(t)!;

describe('promptText', () => {
  it('finds quoted phrases, a/b pairs and integers, outside links', () => {
    const p = text(`look in acme/web-app.v2 for "flaky test", top 5 please; see https://x.example/a/b/7 and don't stop`);
    expect(p.spans).toEqual({
      quoted: ['flaky test'],
      pair: ['acme/web-app.v2'],
      left: ['acme'],
      right: ['web-app.v2'],
      number: ['5'],
    });
    // An apostrophe is not a quote, and a deeper path is not a pair.
    expect(text("it's a/b/c and o'clock").spans.quoted).toEqual([]);
    expect(text('see a/b/c').spans.pair).toEqual([]);
  });

  it('declines code blocks and long dumps', () => {
    expect(promptText('```\nfind "x"\n```')).toBeNull();
    expect(promptText(`find "x" ${'y '.repeat(1100)}`)).toBeNull();
  });
});

describe('PromptTextRules', () => {
  const ask = (repo: string, n: number) => `list the open merge requests in ${repo} (first ${n}) and summarize the newest`;

  it('needs two observations, then fills arguments from the prompt', () => {
    const rules = new PromptTextRules({ now: () => 1 });
    rules.observe(text(ask('acme/api', 5)), 'git', 'list_merges', { org: 'acme', project: 'api', first: 5, state: 'open' }, true);
    expect(rules.predict(text(ask('x/y', 5)))).toEqual([]);
    rules.observe(text(ask('kit/web', 5)), 'git', 'list_merges', { org: 'kit', project: 'web', first: 5, state: 'open' }, true);
    expect(rules.predict(text(ask('x/y', 5)))).toEqual([
      { server: 'git', tool: 'list_merges', args: { org: 'x', project: 'y', first: 5, state: 'open' }, ruleId: 'intent:text:git:list_merges', count: 2 },
    ]);
    // Other words around the same spans: another kind of prompt.
    expect(rules.predict(text('close every merge request in x/y (first 5)'))).toEqual([]);
    // A prompt without the spans a rule needs predicts nothing.
    expect(rules.predict(text('list the open merge requests in this repository and summarize the newest'))).toEqual([]);
  });

  it('settles an ambiguous reading from later prompts, and never guesses between tied readings', () => {
    const rules = new PromptTextRules({ now: () => 1 });
    const read = (o: string, r: string) =>
      rules.observe(text(ask(`${o}/${r}`, 5)), 'git', 'list_merges', { org: o, project: r }, true);
    read('cli', 'cli');
    read('deno', 'deno');
    // org=left,project=left and org=left,project=right are equally evidenced and disagree here.
    expect(rules.predict(text(ask('x/y', 5)))).toEqual([]);
    // Agreeing readings are no guess.
    expect(rules.predict(text(ask('z/z', 5)))).toMatchObject([{ args: { org: 'z', project: 'z' } }]);
    read('vercel', 'next.js');
    expect(rules.predict(text(ask('x/y', 5)))).toMatchObject([{ args: { org: 'x', project: 'y' } }]);
  });

  it('reads a span inside a longer value and inside a one-item list', () => {
    const rules = new PromptTextRules({ now: () => 1 });
    const q = (t: string) => `search the drive for '${t}' then open the top file`;
    for (const t of ['budget', 'roadmap']) {
      rules.observe(text(q(t)), 'drive', 'search', { q: `fullText contains '${t}'`, terms: [t] }, true);
    }
    expect(rules.predict(text(q('hiring')))).toMatchObject([{ args: { q: "fullText contains 'hiring'", terms: ['hiring'] } }]);
  });

  it('learns nothing from arguments the model paraphrased', () => {
    const rules = new PromptTextRules({ now: () => 1 });
    const q = (t: string) => `resolve the library '${t}' and explain how to start`;
    rules.observe(text(q('react')), 'docs', 'resolve', { name: 'react', topic: 'getting started with React' }, true);
    rules.observe(text(q('vue')), 'docs', 'resolve', { name: 'vue', topic: 'how to start a Vue app' }, true);
    expect(rules.predict(text(q('svelte')))).toEqual([]);
    // Nothing from the prompt at all: no rule.
    const none = new PromptTextRules({ now: () => 1 });
    none.observe(text(q('react')), 'docs', 'list', { page: 1 }, true);
    expect(none.exportState()).toEqual([]);
  });

  it('stops firing after a miss or once wrong more often than right, and resumes when confirmed', () => {
    const rules = new PromptTextRules({ now: () => 1 });
    const q = (t: string) => `search the team wiki for '${t}' and summarize the top page`;
    const right = (t: string) => rules.observe(text(q(t)), 'wiki', 'search', { query: t }, true);
    const wrong = (t: string) => rules.observe(text(q(t)), 'wiki', 'search', { query: t, limit: 3 }, true);
    right('a'); right('b'); right('c');
    expect(rules.predict(text(q('x')))).toHaveLength(1);
    wrong('d');
    expect(rules.predict(text(q('x')))).toEqual([]);
    right('d2');
    expect(rules.predict(text(q('x')))).toHaveLength(1);
    rules.unanswered(text(q('e')));
    expect(rules.predict(text(q('x')))).toEqual([]);
    right('f');
    expect(rules.predict(text(q('x')))).toMatchObject([{ args: { query: 'x' } }]);
    // A call that is not a read teaches nothing and is a miss for every rule the prompt matched.
    rules.observe(text(q('g')), 'wiki', 'delete_page', { query: 'g' }, false);
    wrong('h'); wrong('i');
    expect(rules.predict(text(q('x')))).toEqual([]);
  });

  it('keeps hashed context words, never prompt text', () => {
    const rules = new PromptTextRules({ now: () => 1 });
    rules.observe(text("search the vault for 'zebra'"), 'v', 'search', { query: 'zebra' }, true);
    const stored = JSON.stringify(rules.exportState());
    expect(stored).not.toContain('vault');
    expect(stored).not.toContain('zebra');
  });

  it('survives export, sanitize, merge and import', () => {
    const q = (t: string) => `search the team wiki for '${t}' and summarize the top page`;
    const a = new PromptTextRules({ now: () => 100 });
    a.observe(text(q('a')), 'wiki', 'search', { query: 'a', limit: 5 }, true);
    a.observe(text(q('b')), 'wiki', 'search', { query: 'b', limit: 5 }, true);
    const clean = sanitizeTextRules(a.exportState(), 0, createSecretGuard());
    expect(clean.removedSensitive).toBe(0);
    const merged = mergeTextRules(clean.value, a.exportState());
    expect(merged).toHaveLength(1);
    expect(merged[0]!.count).toBe(2);
    const b = new PromptTextRules({ now: () => 200 });
    b.importState(JSON.parse(JSON.stringify(merged)));
    expect(b.predict(text(q('z')))).toMatchObject([{ args: { query: 'z', limit: 5 } }]);
    expect(sanitizeTextRules(a.exportState(), 1_000, createSecretGuard()).removedExpired).toBe(1);
    b.importState([{ server: 'wiki' }, 7, null, { ...merged[0], args: { limit: { kind: 'const', repr: '5' } } }]);
    expect(b.exportState()).toEqual([]);
  });

  it('drops a rule holding a credential-shaped constant', () => {
    const rules = new PromptTextRules({ now: () => 1 });
    rules.observe(text("search for 'x' now"), 'wiki', 'search', { query: 'x', auth: 'Bearer abcdefghijklmnop123456' }, true);
    const clean = sanitizeTextRules(rules.exportState(), 0, createSecretGuard());
    expect(clean.value).toEqual([]);
    expect(clean.removedSensitive).toBeGreaterThan(0);
  });
});
