/**
 * Prompt text (DESIGN.md §13): words in the person's prompt name the first
 * read, on any server. The sibling of promptUrls.ts for prompts whose target
 * is not a link.
 *
 * Nothing here knows a server, a tool or an argument name. A prompt is cut
 * into spans of three generic shapes: quoted phrases, `a/b` pairs (usable
 * whole or as either half) and integers. When the turn's first read takes an
 * argument from a span (the whole value, one item of a one-item list, or a
 * part of a string with constant text around it), the mapping is remembered as a rule: this server and
 * tool, each argument's source (span kind and position, or a constant). Seen
 * twice, the rule prefetches the read the moment the next prompt of the same
 * kind is submitted.
 *
 * "The same kind" is learned too: a rule keeps the words (hashed, never the
 * text) that every prompt confirming it shared, with the spans cut out, and
 * applies only to a prompt holding all of them. So a rule learned from "search
 * the wiki for 'x'" does not fire on "search the tracker for 'x'".
 *
 * An argument whose value can be read more than one way (a number that is
 * also in the prompt, an `owner/repo` whose halves are equal) yields one
 * candidate rule per reading; the reading the next prompts confirm wins, and
 * the others collect misses; equally evidenced readings that disagree on a
 * prompt fire nothing. A rule that matched a prompt whose first call was
 * something else, or that ended without any call, counts a miss. It fires
 * only while it has been right more often than wrong and was not wrong on the
 * last prompt it matched; it keeps learning while it rests, so a confirmation
 * revives it.
 * Arguments the model paraphrases never repeat a source, so their rules never
 * reach two observations.
 */
import { stableStringify } from './keys.js';
import type { SecretGuard } from './privacy.js';

type SpanKind = 'quoted' | 'pair' | 'left' | 'right' | 'number';

/** Where one argument of the predicted call comes from. */
export type TextArgSource =
  | {
    kind: 'span';
    from: SpanKind;
    index: number;
    as: 'string' | 'number';
    list: boolean;
    /** Constant text around the span inside a string value (`label:{span} is:open`). */
    affix?: [string, string];
  }
  | { kind: 'const'; repr: string };

export interface TextRule {
  server: string;
  tool: string;
  args: Record<string, TextArgSource>;
  /** Hashes of the words every confirming prompt held, spans cut out. */
  anchors: string[];
  /** Prompts whose first read this rule reproduced exactly. */
  count: number;
  /** Prompts this rule matched whose first read was something else, or nothing. */
  misses: number;
  /** Misses since the rule was last confirmed. */
  streak: number;
  lastSeen: number;
}

export interface PromptText {
  spans: Record<SpanKind, string[]>;
  /** Hashes of the prompt's words outside its spans. */
  words: Set<string>;
}

export interface TextPrediction {
  server: string;
  tool: string;
  args: Record<string, unknown>;
  ruleId: string;
  count: number;
}

const MAX_PROMPT_CHARS = 2_000;
const MAX_SPANS = 8;
const MAX_SPAN_CHARS = 200;
const MAX_ANCHORS = 64;
const MAX_RULES = 200;
const MAX_CONST_REPR = 200;
const MAX_ARGS = 16;
/** Readings kept per observed call when some argument is ambiguous. */
const MAX_READINGS = 16;
const MIN_OBSERVATIONS = 2;
/** A rule wrong this many times in a row rests until a prompt confirms it again. */
const MAX_STREAK = 1;
/** A rule whose shared context has shrunk below this many words is too broad to fire. */
const MIN_ANCHORS = 3;
/** A span this short inside a longer value is more likely coincidence than source. */
const MIN_AFFIXED_SPAN = 3;
const SPAN_KINDS: readonly SpanKind[] = ['quoted', 'pair', 'left', 'right', 'number'];

const URL_PATTERN = /https?:\/\/[^\s"'`<>()[\]{}]+/gi;
const QUOTED_PATTERNS: readonly RegExp[] = [
  /(?<![\w'])'([^'\n]{1,200}?)'(?!\w)/g,
  /(?<![\w"])"([^"\n]{1,200}?)"(?!\w)/g,
  /`([^`\n]{1,200}?)`/g,
  /‘([^‘’\n]{1,200}?)’/g,
  /“([^“”\n]{1,200}?)”/g,
];
const PAIR_PATTERN = /(?<![\w./-])([A-Za-z0-9][\w.-]{0,99})\/([\w.-]{0,99}\w)(?![\w/])/g;
const NUMBER_PATTERN = /(?<![\w./:-])\d{1,9}(?![\w/]|\.\d)/g;
const WORD_PATTERN = /[a-z][a-z0-9_-]*/g;

/** FNV-1a: words are kept as hashes, so a rule never stores prompt text. */
function hashWord(word: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** In order of appearance: [start, end, value] for each match of `pattern`'s group 1 (or whole match). */
function scan(text: string, pattern: RegExp): Array<[number, number, string]> {
  const out: Array<[number, number, string]> = [];
  for (const m of text.matchAll(pattern)) out.push([m.index!, m.index! + m[0].length, m[1] ?? m[0]]);
  return out;
}

/** The spans and context words of a prompt, or null for a long dump or a code block. */
export function promptText(text: string): PromptText | null {
  const input = text.trim();
  if (input.length === 0 || input.length > MAX_PROMPT_CHARS || input.includes('```')) return null;
  const plain = input.replace(URL_PATTERN, ' ');

  const quotedHits = QUOTED_PATTERNS.flatMap((p) => scan(plain, p))
    .filter(([, , v]) => v.trim().length > 0 && v.length <= MAX_SPAN_CHARS)
    .sort((a, b) => a[0] - b[0]);
  const pairMatches = [...plain.matchAll(PAIR_PATTERN)];
  const pairHits = pairMatches.map((m): [number, number, string] => [m.index!, m.index! + m[0].length, m[0]]);
  const pairs = pairMatches.map((m) => [m[1]!, m[2]!] as const);
  const numberHits = scan(plain, NUMBER_PATTERN);

  const spans: Record<SpanKind, string[]> = {
    quoted: quotedHits.map(([, , v]) => v).slice(0, MAX_SPANS),
    pair: pairHits.map(([, , v]) => v).slice(0, MAX_SPANS),
    left: pairs.map(([l]) => l).slice(0, MAX_SPANS),
    right: pairs.map(([, r]) => r).slice(0, MAX_SPANS),
    number: numberHits.map(([, , v]) => v).slice(0, MAX_SPANS),
  };
  // Context: the prompt with every span (and quote contents) cut out.
  const cut = new Array<boolean>(plain.length).fill(false);
  for (const [start, end] of [...quotedHits, ...pairHits, ...numberHits]) for (let i = start; i < end; i++) cut[i] = true;
  let rest = '';
  for (let i = 0; i < plain.length; i++) rest += cut[i] ? ' ' : plain[i];
  const words = new Set<string>();
  for (const w of rest.toLowerCase().match(WORD_PATTERN) ?? []) words.add(hashWord(w));
  return { spans, words };
}

function ruleKey(rule: Pick<TextRule, 'server' | 'tool' | 'args'>): string {
  return stableStringify([rule.server, rule.tool, rule.args]);
}

function spanValue(source: Extract<TextArgSource, { kind: 'span' }>, prompt: PromptText): unknown {
  const text = prompt.spans[source.from][source.index];
  if (text === undefined) return undefined;
  let value: unknown = source.affix ? `${source.affix[0]}${text}${source.affix[1]}` : text;
  if (source.as === 'number') {
    const n = Number(text);
    if (!Number.isSafeInteger(n) || String(n) !== text) return undefined;
    value = n;
  }
  return source.list ? [value] : value;
}

function materialize(rule: TextRule, prompt: PromptText): Record<string, unknown> | null {
  const args: Record<string, unknown> = {};
  for (const [name, source] of Object.entries(rule.args)) {
    if (source.kind === 'const') {
      try {
        args[name] = JSON.parse(source.repr) as unknown;
      } catch {
        return null;
      }
    } else {
      const value = spanValue(source, prompt);
      if (value === undefined) return null;
      args[name] = value;
    }
  }
  return args;
}

function inContext(rule: TextRule, prompt: PromptText): boolean {
  return rule.anchors.every((a) => prompt.words.has(a));
}

/** Every span an argument's value can be read from. */
function spanSources(value: unknown, prompt: PromptText): TextArgSource[] {
  const list = Array.isArray(value) && value.length === 1;
  const item = list ? (value as unknown[])[0] : value;
  const as = typeof item === 'number' ? 'number' : 'string';
  const text = typeof item === 'string' ? item : typeof item === 'number' && Number.isSafeInteger(item) ? String(item) : null;
  if (text === null || text.length === 0) return [];
  const out: TextArgSource[] = [];
  for (const from of SPAN_KINDS) {
    prompt.spans[from].forEach((span, index) => {
      if (span === text) out.push({ kind: 'span', from, index, as, list });
      else if (as === 'string' && span.length >= MIN_AFFIXED_SPAN && text.length <= MAX_CONST_REPR) {
        const at = text.indexOf(span);
        if (at >= 0) out.push({ kind: 'span', from, index, as, list, affix: [text.slice(0, at), text.slice(at + span.length)] });
      }
    });
  }
  return out;
}

/** The rules one observed call implies: one per reading of its arguments; [] when none takes a span. */
function derive(prompt: PromptText, server: string, tool: string, args: Record<string, unknown>, now: number): TextRule[] {
  const names = Object.keys(args).sort();
  if (names.length === 0 || names.length > MAX_ARGS) return [];
  const choices: TextArgSource[][] = [];
  let anySpan = false;
  for (const name of names) {
    const value = args[name];
    const options = spanSources(value, prompt);
    if (options.length > 0) anySpan = true;
    let repr: string | undefined;
    try {
      repr = stableStringify(value);
    } catch {
      repr = undefined;
    }
    if (repr !== undefined && repr.length <= MAX_CONST_REPR) options.push({ kind: 'const', repr });
    if (options.length === 0) return [];
    choices.push(options);
  }
  if (!anySpan) return [];
  let readings: TextArgSource[][] = [[]];
  for (const options of choices) {
    const next: TextArgSource[][] = [];
    for (const partial of readings) {
      for (const option of options) {
        if (next.length >= MAX_READINGS) break;
        next.push([...partial, option]);
      }
    }
    readings = next;
  }
  const anchors = [...prompt.words].slice(0, MAX_ANCHORS).sort();
  const out: TextRule[] = [];
  for (const reading of readings) {
    if (reading.every((s) => s.kind === 'const')) continue;
    const sources: Record<string, TextArgSource> = {};
    names.forEach((name, i) => { sources[name] = reading[i]!; });
    out.push({ server, tool, args: sources, anchors, count: 1, misses: 0, streak: 0, lastSeen: now });
  }
  return out;
}

function spanCount(rule: TextRule): number {
  return Object.values(rule.args).filter((s) => s.kind === 'span').length;
}

export class PromptTextRules {
  private readonly rules = new Map<string, TextRule>();
  private readonly now: () => number;
  private mutations = 0;

  constructor(opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
  }

  get revision(): number {
    return this.mutations;
  }

  /**
   * The turn's first call after `prompt`. A read teaches; any call counts a
   * miss on every rule the prompt matched that did not predict it.
   */
  observe(prompt: PromptText, server: string, tool: string, args: Record<string, unknown>, isReadOnly: boolean): void {
    const now = this.now();
    const derived = isReadOnly ? derive(prompt, server, tool, args, now) : [];
    const confirmed = new Set(derived.map(ruleKey));
    let touched = this.miss(prompt, confirmed);
    for (const rule of derived) {
      const key = ruleKey(rule);
      const existing = this.rules.get(key);
      if (existing) {
        existing.count += 1;
        existing.streak = 0;
        existing.lastSeen = now;
        existing.anchors = existing.anchors.filter((a) => prompt.words.has(a));
      } else {
        this.rules.set(key, rule);
      }
      touched = true;
    }
    this.evict();
    if (touched) this.mutations++;
  }

  /** The turn ended without any MCP call: every rule the prompt matched was wrong. */
  unanswered(prompt: PromptText): void {
    if (this.miss(prompt, new Set())) this.mutations++;
  }

  private miss(prompt: PromptText, confirmed: Set<string>): boolean {
    let touched = false;
    for (const [key, rule] of this.rules) {
      if (confirmed.has(key) || !inContext(rule, prompt) || !materialize(rule, prompt)) continue;
      rule.misses += 1;
      rule.streak += 1;
      touched = true;
    }
    return touched;
  }

  /** The best-evidenced read per server for `prompt`. */
  predict(prompt: PromptText): TextPrediction[] {
    const best = new Map<string, { rule: TextRule; args: Record<string, unknown>; call: string; tied: boolean }>();
    for (const rule of this.rules.values()) {
      // Fires only while right more often than wrong, and not wrong on the last prompt it matched.
      if (rule.count < MIN_OBSERVATIONS || rule.count <= rule.misses || rule.streak >= MAX_STREAK) continue;
      if (rule.anchors.length < MIN_ANCHORS || !inContext(rule, prompt)) continue;
      const args = materialize(rule, prompt);
      if (!args) continue;
      const call = stableStringify([rule.tool, args]);
      const prior = best.get(rule.server);
      if (!prior || rule.count > prior.rule.count) {
        best.set(rule.server, { rule, args, call, tied: false });
      } else if (rule.count === prior.rule.count) {
        // Readings with equal evidence that disagree on this prompt are a guess: none fires.
        if (call !== prior.call) prior.tied = true;
        else if (spanCount(rule) > spanCount(prior.rule)) prior.rule = rule;
      }
    }
    return [...best.values()].filter((b) => !b.tied).map(({ rule, args }) => ({
      server: rule.server,
      tool: rule.tool,
      args,
      // No words and no argument values: feedback is per (server, tool).
      ruleId: `intent:text:${rule.server}:${rule.tool}`,
      count: rule.count,
    }));
  }

  private evict(): void {
    if (this.rules.size <= MAX_RULES) return;
    const weakest = [...this.rules.entries()].sort((a, b) => a[1].count - b[1].count || a[1].lastSeen - b[1].lastSeen);
    for (const [key] of weakest.slice(0, this.rules.size - MAX_RULES)) this.rules.delete(key);
  }

  exportState(): TextRule[] {
    return [...this.rules.values()].map((rule) => ({ ...rule, args: { ...rule.args }, anchors: [...rule.anchors] }));
  }

  importState(raw: unknown): void {
    this.rules.clear();
    for (const rule of validRules(raw)) this.rules.set(ruleKey(rule), rule);
    this.evict();
  }
}

function validSource(raw: unknown): TextArgSource | null {
  if (raw === null || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (s['kind'] === 'const' && typeof s['repr'] === 'string' && s['repr'].length <= MAX_CONST_REPR) {
    return { kind: 'const', repr: s['repr'] };
  }
  if (
    s['kind'] === 'span' && SPAN_KINDS.includes(s['from'] as SpanKind) &&
    Number.isInteger(s['index']) && (s['index'] as number) >= 0 && (s['index'] as number) < MAX_SPANS &&
    (s['as'] === 'string' || s['as'] === 'number') && typeof s['list'] === 'boolean'
  ) {
    const source: TextArgSource = { kind: 'span', from: s['from'] as SpanKind, index: s['index'] as number, as: s['as'], list: s['list'] };
    const affix = s['affix'];
    if (affix === undefined) return source;
    if (
      s['as'] !== 'string' || !Array.isArray(affix) || affix.length !== 2 ||
      !affix.every((a) => typeof a === 'string') || (affix[0] as string).length + (affix[1] as string).length > MAX_CONST_REPR
    ) return null;
    return { ...source, affix: [affix[0] as string, affix[1] as string] };
  }
  return null;
}

function validRules(raw: unknown): TextRule[] {
  if (!Array.isArray(raw)) return [];
  const out: TextRule[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256;
    const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
    if (!text(r['server']) || !text(r['tool'])) continue;
    if (!count(r['count']) || !count(r['misses']) || !count(r['lastSeen'])) continue;
    const streak = r['streak'] === undefined ? 0 : r['streak'];
    if (!count(streak)) continue;
    const anchors = r['anchors'];
    if (!Array.isArray(anchors) || anchors.length > MAX_ANCHORS) continue;
    if (!anchors.every((a) => typeof a === 'string' && /^[0-9a-z]{1,8}$/.test(a))) continue;
    const argsRaw = r['args'];
    if (argsRaw === null || typeof argsRaw !== 'object' || Array.isArray(argsRaw)) continue;
    const args: Record<string, TextArgSource> = {};
    let ok = true;
    for (const [name, source] of Object.entries(argsRaw as Record<string, unknown>)) {
      const valid = validSource(source);
      if (!valid || name.length === 0 || name.length > 128) {
        ok = false;
        break;
      }
      args[name] = valid;
    }
    const n = Object.keys(args).length;
    if (!ok || n === 0 || n > MAX_ARGS || Object.values(args).every((s) => s.kind === 'const')) continue;
    out.push({
      server: r['server'], tool: r['tool'], args, anchors: [...(anchors as string[])].sort(),
      count: r['count'], misses: r['misses'], streak, lastSeen: r['lastSeen'],
    });
  }
  return out;
}

/** Drops malformed, expired, and credential-shaped rules before storage. */
export function sanitizeTextRules(
  raw: unknown,
  cutoff: number,
  guard: SecretGuard,
): { value: TextRule[]; removedSensitive: number; removedExpired: number } {
  const value: TextRule[] = [];
  let removedSensitive = 0;
  let removedExpired = 0;
  for (const rule of validRules(raw)) {
    if (rule.lastSeen < cutoff) {
      removedExpired++;
      continue;
    }
    const sensitive =
      guard.isSensitive(rule.server) || guard.isSensitive(rule.tool) ||
      Object.entries(rule.args).some(([name, source]) =>
        guard.isSensitive(name) ||
        (source.kind === 'const' && guard.isSensitive(source.repr, name)) ||
        (source.kind === 'span' && source.affix !== undefined && source.affix.some((a) => a.length > 0 && guard.isSensitive(a, name))));
    if (sensitive) {
      removedSensitive++;
      continue;
    }
    value.push(rule);
  }
  return { value, removedSensitive, removedExpired };
}

/**
 * Per rule, the copy with more evidence wins its counts; the context is what
 * both copies' prompts shared. Rules either side learned alone are kept.
 */
export function mergeTextRules(a: unknown, b: unknown): TextRule[] {
  const out = new Map<string, TextRule>();
  for (const rule of [...validRules(a), ...validRules(b)]) {
    const key = ruleKey(rule);
    const prior = out.get(key);
    if (!prior) out.set(key, rule);
    else {
      const shared = new Set(rule.anchors);
      out.set(key, {
        ...rule,
        anchors: prior.anchors.filter((x) => shared.has(x)),
        count: Math.max(prior.count, rule.count),
        misses: Math.max(prior.misses, rule.misses),
        // The copy seen last knows the current run of misses.
        streak: rule.lastSeen >= prior.lastSeen ? rule.streak : prior.streak,
        lastSeen: Math.max(prior.lastSeen, rule.lastSeen),
      });
    }
  }
  return [...out.values()].sort((x, y) => y.count - x.count || y.lastSeen - x.lastSeen).slice(0, MAX_RULES);
}
