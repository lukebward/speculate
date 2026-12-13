/** Learned link-to-first-read rules: no host, tool or argument name is built in. */
import { describe, expect, it } from 'vitest';
import { mergeUrlRules, promptUrl, PromptUrlRules, sanitizeUrlRules } from '../src/promptUrls.js';
import { createSecretGuard } from '../src/privacy.js';

const url = (text: string) => promptUrl(text)!;

describe('promptUrl', () => {
  it('finds the one link in a short prompt', () => {
    expect(promptUrl('look at https://Example.com/a/b%20c/7?x=1#frag.')).toEqual({
      raw: 'https://Example.com/a/b%20c/7?x=1#frag',
      host: 'example.com',
      segments: ['a', 'b c', '7'],
    });
  });

  it('declines no link, two links, code blocks, credentials, and long dumps', () => {
    expect(promptUrl('no link here')).toBeNull();
    expect(promptUrl('https://a.example/1 and https://a.example/2')).toBeNull();
    expect(promptUrl('```\nhttps://a.example/1\n```')).toBeNull();
    expect(promptUrl('https://user:pw@a.example/1')).toBeNull();
    expect(promptUrl(`https://a.example/1 ${'x'.repeat(2100)}`)).toBeNull();
  });
});

describe('PromptUrlRules', () => {
  it('needs two observations, then fills arguments from path segments', () => {
    const rules = new PromptUrlRules({ now: () => 1 });
    rules.observe(url('https://git.example/o/r/merge/7'), 'git', 'read_merge', { org: 'o', project: 'r', number: 7, view: 'summary' });
    expect(rules.predict(url('https://git.example/a/b/merge/9'))).toEqual([]);
    rules.observe(url('https://git.example/p/q/merge/8'), 'git', 'read_merge', { org: 'p', project: 'q', number: 8, view: 'summary' });
    expect(rules.predict(url('https://git.example/a/b/merge/9'))).toEqual([
      { server: 'git', tool: 'read_merge', args: { org: 'a', project: 'b', number: 9, view: 'summary' }, ruleId: 'intent:url:git:read_merge', count: 2 },
    ]);
    // Another literal, another length, another host: not this rule.
    expect(rules.predict(url('https://git.example/a/b/issue/9'))).toEqual([]);
    expect(rules.predict(url('https://git.example/a/b/merge/9/files'))).toEqual([]);
    expect(rules.predict(url('https://other.example/a/b/merge/9'))).toEqual([]);
    // A segment that must be a number is not coerced from something else.
    expect(rules.predict(url('https://git.example/a/b/merge/latest'))).toEqual([]);
  });

  it('reads a link whose segments repeat the same way as any other', () => {
    const rules = new PromptUrlRules({ now: () => 1 });
    const see = (o: string, r: string, n: number) =>
      rules.observe(url(`https://git.example/${o}/${r}/merge/${n}`), 'git', 'read_merge', { org: o, project: r, number: n });
    see('cli', 'cli', 7); // both names equal: each argument still reads its own segment
    see('acme', 'api', 8);
    expect(rules.exportState()).toHaveLength(1);
    expect(rules.predict(url('https://git.example/x/y/merge/9'))).toMatchObject([{ args: { org: 'x', project: 'y', number: 9 }, count: 2 }]);
    see('same', 'same', 10);
    expect(rules.exportState()).toMatchObject([{ count: 3, misses: 0 }]);
  });

  it('learns a read that takes the whole link, for any path on the host', () => {
    const rules = new PromptUrlRules({ now: () => 1 });
    rules.observe(url('https://docs.example/guide/start'), 'docs', 'fetch', { url: 'https://docs.example/guide/start' });
    rules.observe(url('https://docs.example/api/v2/auth'), 'docs', 'fetch', { url: 'https://docs.example/api/v2/auth' });
    expect(rules.predict(url('https://docs.example/x'))).toMatchObject([{ tool: 'fetch', args: { url: 'https://docs.example/x' } }]);
  });

  it('learns nothing from a first read that takes nothing from the link', () => {
    const rules = new PromptUrlRules({ now: () => 1 });
    for (const n of [1, 2, 3]) rules.observe(url(`https://git.example/o/r/merge/${n}`), 'notes', 'search', { query: 'release' });
    expect(rules.exportState()).toEqual([]);
  });

  it('stops firing once the first read is usually something else', () => {
    const rules = new PromptUrlRules({ now: () => 1 });
    const read = (n: number) => rules.observe(url(`https://git.example/o/r/merge/${n}`), 'git', 'read_merge', { org: 'o', project: 'r', number: n });
    const other = (n: number) => rules.observe(url(`https://git.example/o/r/merge/${n}`), 'git', 'list_checks', { ref: 'main' });
    read(1); read(2);
    expect(rules.predict(url('https://git.example/o/r/merge/3'))).toHaveLength(1);
    other(3); other(4); other(5);
    expect(rules.predict(url('https://git.example/o/r/merge/6'))).toEqual([]);
  });

  it('survives export, sanitize, merge and import', () => {
    const a = new PromptUrlRules({ now: () => 100 });
    a.observe(url('https://git.example/o/r/merge/7'), 'git', 'read_merge', { org: 'o', project: 'r', number: 7 });
    a.observe(url('https://git.example/o/r/merge/8'), 'git', 'read_merge', { org: 'o', project: 'r', number: 8 });
    const clean = sanitizeUrlRules(a.exportState(), 0, createSecretGuard());
    expect(clean.removedSensitive).toBe(0);
    const merged = mergeUrlRules(clean.value, a.exportState());
    expect(merged).toHaveLength(1);
    expect(merged[0]!.count).toBe(2);
    const b = new PromptUrlRules({ now: () => 200 });
    b.importState(JSON.parse(JSON.stringify(merged)));
    expect(b.predict(url('https://git.example/x/y/merge/1'))).toMatchObject([{ args: { org: 'x', project: 'y', number: 1 } }]);
    // Expired and malformed entries are dropped, not trusted.
    expect(sanitizeUrlRules(a.exportState(), 1_000, createSecretGuard()).removedExpired).toBe(1);
    b.importState([{ server: 'git' }, 7, null]);
    expect(b.exportState()).toEqual([]);
  });

  it('drops a rule holding a credential-shaped constant', () => {
    const rules = new PromptUrlRules({ now: () => 1 });
    rules.observe(url('https://git.example/o/r'), 'git', 'read', { org: 'o', repo: 'r', note: 'Bearer abcdefghijklmnop123456' });
    const clean = sanitizeUrlRules(rules.exportState(), 0, createSecretGuard());
    expect(clean.value).toEqual([]);
    expect(clean.removedSensitive).toBe(1);
  });
});
