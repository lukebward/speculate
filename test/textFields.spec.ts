/**
 * Labeled values in text results: extraction, parseResult integration, and
 * learning a follow-up call's arguments from text-only and markdown-in-JSON
 * results (fixtures mirror the formats of live Context7, Slack and Metabase
 * results; the content is synthetic).
 */
import { describe, expect, it } from 'vitest';
import { extractLabeledFields } from '../src/textFields.js';
import { parseResult } from '../src/predictor.js';
import { TransitionLearner } from '../src/learner.js';
import type { ToolResult } from '../src/types.js';

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });

const context7 = (lib: string, ids: string[]) => text(
  'Available Libraries:\n\n' + ids.map((id, i) => [
    `- Title: ${lib} ${i}`,
    `- Context7-compatible library ID: ${id}`,
    `- Description: The ${lib} docs, variant ${i}.`,
    `- Code Snippets: ${1000 - i}`,
    '----------',
  ].join('\n')).join('\n'));

const slack = (channel: string, ts: string) => text(JSON.stringify({
  results: `# Search Results for: \n\n## Messages (2 results)\n### Result 1 of 2\nChannel: #team (ID: ${channel})\n` +
    `From: Someone <a@example.com> (ID: U0000001)\nMessage_ts: ${ts}\nReply count: 3\n` +
    `Permalink: [link](https://example.slack.com/archives/${channel}/p${ts.replace('.', '')})\nText: \n> hello\n` +
    `### Result 2 of 2\nChannel: #other (ID: C9999999)\nMessage_ts: 1700000000.000001\n`,
}));

describe('extractLabeledFields', () => {
  it('reads list-style labeled lines in document order', () => {
    const f = extractLabeledFields('- Title: A\n- Library ID: /a/b\n- Title: B\n- Library ID: /c/d\n');
    expect(f).toEqual({ title: ['A', 'B'], library_id: ['/a/b', '/c/d'] });
  });
  it('lifts inline (ID: X) markers to <label>_id', () => {
    const f = extractLabeledFields('Channel: #x (ID: C123)\nFrom: Bo (ID: U9)\n');
    expect(f?.channel_id).toEqual(['C123']);
    expect(f?.from_id).toEqual(['U9']);
  });
  it('ignores prose with fewer than two distinct labels', () => {
    expect(extractLabeledFields('Note: this is just a sentence.')).toBeNull();
    expect(extractLabeledFields('plain prose\nmore prose')).toBeNull();
  });
  it('does not treat a URL scheme as a label', () => {
    expect(extractLabeledFields('https: //x\nhttp: //y\n')).toBeNull();
  });
  it('refuses prototype-polluting labels', () => {
    const f = extractLabeledFields('__proto__: x\nconstructor: y\nname: z\nid: 1\n');
    expect(Object.getPrototypeOf(f)).toBe(Object.prototype);
    expect(Object.keys(f!)).not.toContain('constructor');
    expect(Object.keys(f!)).not.toContain('__proto__');
    expect(f).toMatchObject({ name: ['z'], id: ['1'] });
  });
});

describe('parseResult with labeled text', () => {
  it('exposes a text-only record under $fields', () => {
    const parsed = parseResult(context7('vitest', ['/vitest-dev/vitest', '/websites/vitest_dev'])) as Record<string, any>;
    expect(parsed.$fields.context7_compatible_library_id).toEqual(['/vitest-dev/vitest', '/websites/vitest_dev']);
  });
  it('adds $fields beside JSON whose string leaves hold a markdown record, keeping every JSON path', () => {
    const parsed = parseResult(slack('C0123', '1796241497.654519')) as Record<string, any>;
    expect(typeof parsed.results).toBe('string');
    expect(parsed.$fields.channel_id[0]).toBe('C0123');
    expect(parsed.$fields.message_ts[0]).toBe('1796241497.654519');
  });
  it('leaves plain JSON exactly as it was', () => {
    expect(parseResult(text('{"a":1,"b":"x"}'))).toEqual({ a: 1, b: 'x' });
    expect(parseResult(text('[{"body":"Title: a\\nState: b"}]'))).toEqual([{ body: 'Title: a\nState: b' }]);
  });
  it('parses JSON inside a closing-tag envelope', () => {
    const r = text('<data boundary="abc">\n{"data":[{"type":"question","id":1454}]}\n</data>');
    expect(parseResult(r)).toEqual({ data: [{ type: 'question', id: 1454 }] });
  });
  it('still refuses JSON followed by prose', () => {
    expect(parseResult(text('{"a":1} and then some words'))).toBeNull();
  });
});

describe('learning follow-up arguments from text results', () => {
  let t = 0;
  const now = () => t;
  const call = (server: string, tool: string, args: Record<string, unknown>, result: ToolResult, ts: number) =>
    ({ server, tool, args, result, parsed: parseResult(result), timestamp: ts, latencyMs: 5 });

  it('Context7: resolve-library-id (text) -> query-docs libraryId', () => {
    const L = new TransitionLearner({ now });
    const libs: Array<[string, string[]]> = [['react', ['/reactjs/react.dev', '/facebook/react']], ['fastapi', ['/fastapi/fastapi']]];
    let base = 0;
    for (const [lib, ids] of libs) {
      base += 1_000_000; t = base;
      L.observe(call('context7', 'resolve-library-id', { libraryName: lib }, context7(lib, ids), base));
      t = base + 10;
      L.observe(call('context7', 'query-docs', { libraryId: ids[0], query: 'start' }, text('docs'), base + 10));
    }
    base += 1_000_000; t = base;
    const preds = L.predict(call('context7', 'resolve-library-id', { libraryName: 'vitest' }, context7('vitest', ['/vitest-dev/vitest']), base));
    expect(preds.map((p) => p.tool)).toContain('query-docs');
    // libraryId is derived; the free-text query is not, so only an exact
    // repeat of the query would be prefetched — the template stays honest.
    const qd = preds.find((p) => p.tool === 'query-docs');
    expect(qd?.args.libraryId).toBe('/vitest-dev/vitest');
  });

  it('Slack: search (markdown in JSON) -> read_thread channel_id + message_ts', () => {
    const L = new TransitionLearner({ now });
    const hits: Array<[string, string]> = [['C0AAAA1', '1796000000.000101'], ['C0BBBB2', '1796000001.000202']];
    let base = 0;
    for (const [ch, ts] of hits) {
      base += 1_000_000; t = base;
      L.observe(call('slack', 'search', { q: 'x' }, slack(ch, ts), base));
      t = base + 10;
      L.observe(call('slack', 'read_thread', { channel_id: ch, message_ts: ts }, text('{}'), base + 10));
    }
    base += 1_000_000; t = base;
    const preds = L.predict(call('slack', 'search', { q: 'y' }, slack('C0CCCC3', '1796000002.000303'), base));
    expect(preds[0]?.args).toEqual({ channel_id: 'C0CCCC3', message_ts: '1796000002.000303' });
  });
});
