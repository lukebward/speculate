/**
 * Prompt URLs (DESIGN.md §13): a link in the person's prompt names the first
 * read, on any server.
 *
 * Nothing here knows a host, a tool or an argument name. When a prompt holds
 * exactly one URL and the turn's first read takes its arguments from that
 * URL (a path segment, a number in the path, or the whole link), the mapping
 * is remembered as a rule: this host, this path shape, this tool, these
 * argument sources. Seen twice, the rule prefetches the read the moment the
 * next prompt with a link of the same shape is submitted, before the model
 * has read it.
 *
 * A path shape is the segment count plus the segments that were not used as
 * arguments, which must match literally (`pull` in `/o/r/pull/7`). So a link
 * to a sub-resource (`/o/r/pull/7/files`) is a different shape and predicts
 * nothing until it has been learned in its own right. A rule whose read uses
 * the whole link applies to any path on its host.
 */
import { stableStringify } from './keys.js';
import type { SecretGuard } from './privacy.js';

/** Where one argument of the predicted call comes from. */
export type UrlArgSource =
  | { kind: 'segment'; index: number; as: 'string' | 'number' }
  | { kind: 'url' }
  | { kind: 'const'; repr: string };

export interface UrlRule {
  server: string;
  tool: string;
  host: string;
  /** Per path segment: the literal it must equal, or null where an argument reads it. Null: any path. */
  shape: Array<string | null> | null;
  args: Record<string, UrlArgSource>;
  /** Prompts whose first read this rule reproduced exactly. */
  count: number;
  /** Prompts this rule matched whose first read was something else. */
  misses: number;
  lastSeen: number;
}

export interface PromptUrl {
  raw: string;
  host: string;
  segments: string[];
}

export interface UrlPrediction {
  server: string;
  tool: string;
  args: Record<string, unknown>;
  ruleId: string;
  count: number;
}

const MAX_PROMPT_CHARS = 2_000;
const MAX_SEGMENTS = 12;
const MAX_RULES = 200;
const MAX_CONST_REPR = 200;
const MAX_ARGS = 16;
const MIN_OBSERVATIONS = 2;
/** A rule fires only while it has been right for at least this share of the prompts it matched. */
const MIN_SHARE = 0.5;
const URL_PATTERN = /https?:\/\/[^\s"'`<>()[\]{}]+/gi;

/**
 * The one URL in a short prompt, or null: no link, several links, a pasted
 * code block, or a long dump are all "the prompt does not name one read".
 */
export function promptUrl(text: string): PromptUrl | null {
  const input = text.trim();
  if (input.length > MAX_PROMPT_CHARS || input.includes('```')) return null;
  const found = input.match(URL_PATTERN);
  if (!found || found.length !== 1) return null;
  const raw = found[0]!.replace(/[.,;:!?]+$/, '');
  const rest = raw.slice(raw.indexOf('://') + 3);
  const slash = rest.search(/[/?#]/);
  const host = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase();
  if (host.length === 0 || host.includes('@')) return null; // never keep credentials in a URL
  const path = slash === -1 ? '' : rest.slice(slash).split(/[?#]/, 1)[0]!;
  const segments: string[] = [];
  for (const part of path.split('/')) {
    if (part.length === 0) continue;
    try {
      segments.push(decodeURIComponent(part));
    } catch {
      segments.push(part);
    }
  }
  if (segments.length > MAX_SEGMENTS) return null;
  return { raw, host, segments };
}

function ruleKey(rule: Pick<UrlRule, 'server' | 'tool' | 'host' | 'shape' | 'args'>): string {
  return stableStringify([rule.server, rule.tool, rule.host, rule.shape, rule.args]);
}

function matches(rule: UrlRule, url: PromptUrl): boolean {
  if (rule.host !== url.host) return false;
  if (rule.shape === null) return true;
  if (rule.shape.length !== url.segments.length) return false;
  return rule.shape.every((literal, i) => literal === null || literal === url.segments[i]);
}

function materialize(rule: UrlRule, url: PromptUrl): Record<string, unknown> | null {
  const args: Record<string, unknown> = {};
  for (const [name, source] of Object.entries(rule.args)) {
    if (source.kind === 'url') args[name] = url.raw;
    else if (source.kind === 'const') {
      try {
        args[name] = JSON.parse(source.repr) as unknown;
      } catch {
        return null;
      }
    } else {
      const segment = url.segments[source.index];
      if (segment === undefined) return null;
      if (source.as === 'string') args[name] = segment;
      else {
        const n = Number(segment);
        if (!Number.isSafeInteger(n) || String(n) !== segment) return null;
        args[name] = n;
      }
    }
  }
  return args;
}

/** The rule one observed call implies, or null when no argument came from the URL. */
function derive(url: PromptUrl, server: string, tool: string, args: Record<string, unknown>, now: number): UrlRule | null {
  const names = Object.keys(args);
  if (names.length === 0 || names.length > MAX_ARGS) return null;
  const sources: Record<string, UrlArgSource> = {};
  const used = new Set<number>();
  let wholeUrl = false;
  for (const name of names) {
    const value = args[name];
    if (typeof value === 'string' && (value === url.raw || value === `${url.raw}/`)) {
      sources[name] = { kind: 'url' };
      wholeUrl = true;
      continue;
    }
    const text = typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : null;
    // When a value appears in several segments (`/cli/cli/`), take one no
    // other argument has claimed, so two arguments do not read the same one.
    let index = -1;
    if (text !== null) {
      index = url.segments.findIndex((segment, i) => segment === text && !used.has(i));
      if (index < 0) index = url.segments.indexOf(text);
    }
    if (index >= 0) {
      sources[name] = { kind: 'segment', index, as: typeof value === 'number' ? 'number' : 'string' };
      used.add(index);
      continue;
    }
    let repr: string;
    try {
      repr = stableStringify(value);
    } catch {
      return null;
    }
    if (repr === undefined || repr.length > MAX_CONST_REPR) return null;
    sources[name] = { kind: 'const', repr };
  }
  if (used.size === 0 && !wholeUrl) return null;
  return {
    server,
    tool,
    host: url.host,
    shape: used.size === 0 ? null : url.segments.map((segment, i) => (used.has(i) ? null : segment)),
    args: sources,
    count: 1,
    misses: 0,
    lastSeen: now,
  };
}

export class PromptUrlRules {
  private readonly rules = new Map<string, UrlRule>();
  private readonly now: () => number;
  private mutations = 0;

  constructor(opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
  }

  get revision(): number {
    return this.mutations;
  }

  /** The turn's first read after a prompt holding `url`. */
  observe(url: PromptUrl, server: string, tool: string, args: Record<string, unknown>): void {
    const now = this.now();
    const actual = stableStringify(args);
    let touched = false;
    // A rule already known that reproduces this call exactly is confirmed,
    // however else the call could be read: a link whose segments repeat
    // (`/cli/cli/`) is ambiguous alone, and must not start a rival rule.
    let reproduced = false;
    for (const rule of this.rules.values()) {
      if (rule.server !== server || rule.tool !== tool || !matches(rule, url)) continue;
      const predicted = materialize(rule, url);
      if (!predicted || stableStringify(predicted) !== actual) continue;
      rule.count += 1;
      rule.lastSeen = now;
      reproduced = true;
      touched = true;
    }
    const derived = reproduced ? null : derive(url, server, tool, args, now);
    const confirmed = derived ? ruleKey(derived) : null;
    for (const [key, rule] of this.rules) {
      if (key === confirmed || !matches(rule, url)) continue;
      if (reproduced) {
        const predicted = materialize(rule, url);
        if (rule.server === server && rule.tool === tool && predicted && stableStringify(predicted) === actual) continue;
      }
      rule.misses += 1;
      touched = true;
    }
    if (derived && confirmed !== null) {
      const existing = this.rules.get(confirmed);
      if (existing) {
        existing.count += 1;
        existing.lastSeen = now;
      } else {
        this.rules.set(confirmed, derived);
        this.evict();
      }
      touched = true;
    }
    if (touched) this.mutations++;
  }

  /** The best-evidenced read per server for a prompt holding `url`. */
  predict(url: PromptUrl): UrlPrediction[] {
    const best = new Map<string, { rule: UrlRule; args: Record<string, unknown> }>();
    for (const rule of this.rules.values()) {
      if (rule.count < MIN_OBSERVATIONS || rule.count / (rule.count + rule.misses) < MIN_SHARE) continue;
      if (!matches(rule, url)) continue;
      const args = materialize(rule, url);
      if (!args) continue;
      const prior = best.get(rule.server);
      // A rule for this exact path shape is more specific than a whole-link rule.
      const better = !prior ||
        (rule.shape !== null && prior.rule.shape === null) ||
        ((rule.shape === null) === (prior.rule.shape === null) && rule.count > prior.rule.count);
      if (better) best.set(rule.server, { rule, args });
    }
    return [...best.values()].map(({ rule, args }) => ({
      server: rule.server,
      tool: rule.tool,
      args,
      // No host and no argument values: feedback is per (server, tool).
      ruleId: `intent:url:${rule.server}:${rule.tool}`,
      count: rule.count,
    }));
  }

  private evict(): void {
    if (this.rules.size <= MAX_RULES) return;
    const weakest = [...this.rules.entries()].sort((a, b) => a[1].count - b[1].count || a[1].lastSeen - b[1].lastSeen);
    for (const [key] of weakest.slice(0, this.rules.size - MAX_RULES)) this.rules.delete(key);
  }

  exportState(): UrlRule[] {
    return [...this.rules.values()].map((rule) => ({ ...rule, shape: rule.shape ? [...rule.shape] : null, args: { ...rule.args } }));
  }

  importState(raw: unknown): void {
    this.rules.clear();
    for (const rule of validRules(raw)) this.rules.set(ruleKey(rule), rule);
    this.evict();
  }
}

function validSource(raw: unknown): UrlArgSource | null {
  if (raw === null || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (s['kind'] === 'url') return { kind: 'url' };
  if (s['kind'] === 'const' && typeof s['repr'] === 'string' && s['repr'].length <= MAX_CONST_REPR) {
    return { kind: 'const', repr: s['repr'] };
  }
  if (
    s['kind'] === 'segment' && Number.isInteger(s['index']) &&
    (s['index'] as number) >= 0 && (s['index'] as number) < MAX_SEGMENTS &&
    (s['as'] === 'string' || s['as'] === 'number')
  ) {
    return { kind: 'segment', index: s['index'] as number, as: s['as'] };
  }
  return null;
}

function validRules(raw: unknown): UrlRule[] {
  if (!Array.isArray(raw)) return [];
  const out: UrlRule[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256;
    const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
    if (!text(r['server']) || !text(r['tool']) || !text(r['host'])) continue;
    if (!count(r['count']) || !count(r['misses']) || !count(r['lastSeen'])) continue;
    const shapeRaw = r['shape'];
    let shape: Array<string | null> | null = null;
    if (shapeRaw !== null) {
      if (!Array.isArray(shapeRaw) || shapeRaw.length > MAX_SEGMENTS) continue;
      if (!shapeRaw.every((s) => s === null || (typeof s === 'string' && s.length <= 256))) continue;
      shape = shapeRaw as Array<string | null>;
    }
    const argsRaw = r['args'];
    if (argsRaw === null || typeof argsRaw !== 'object' || Array.isArray(argsRaw)) continue;
    const args: Record<string, UrlArgSource> = {};
    let ok = true;
    for (const [name, source] of Object.entries(argsRaw as Record<string, unknown>)) {
      const valid = validSource(source);
      if (!valid || name.length === 0 || name.length > 128) {
        ok = false;
        break;
      }
      args[name] = valid;
    }
    if (!ok || Object.keys(args).length === 0 || Object.keys(args).length > MAX_ARGS) continue;
    out.push({ server: r['server'], tool: r['tool'], host: r['host'], shape, args, count: r['count'], misses: r['misses'], lastSeen: r['lastSeen'] });
  }
  return out;
}

/** Drops malformed, expired, and credential-shaped rules before storage. */
export function sanitizeUrlRules(
  raw: unknown,
  cutoff: number,
  guard: SecretGuard,
): { value: UrlRule[]; removedSensitive: number; removedExpired: number } {
  const value: UrlRule[] = [];
  let removedSensitive = 0;
  let removedExpired = 0;
  for (const rule of validRules(raw)) {
    if (rule.lastSeen < cutoff) {
      removedExpired++;
      continue;
    }
    const sensitive =
      guard.isSensitive(rule.server) || guard.isSensitive(rule.tool) || guard.isSensitive(rule.host) ||
      (rule.shape ?? []).some((literal) => literal !== null && guard.isSensitive(literal)) ||
      Object.entries(rule.args).some(([name, source]) =>
        guard.isSensitive(name) || (source.kind === 'const' && guard.isSensitive(source.repr, name)));
    if (sensitive) {
      removedSensitive++;
      continue;
    }
    value.push(rule);
  }
  return { value, removedSensitive, removedExpired };
}

/** Per rule, the copy with more evidence wins; rules either side learned alone are kept. */
export function mergeUrlRules(a: unknown, b: unknown): UrlRule[] {
  const out = new Map<string, UrlRule>();
  for (const rule of [...validRules(a), ...validRules(b)]) {
    const key = ruleKey(rule);
    const prior = out.get(key);
    if (!prior) out.set(key, rule);
    else {
      out.set(key, {
        ...rule,
        count: Math.max(prior.count, rule.count),
        misses: Math.max(prior.misses, rule.misses),
        lastSeen: Math.max(prior.lastSeen, rule.lastSeen),
      });
    }
  }
  return [...out.values()].sort((x, y) => y.count - x.count || y.lastSeen - x.lastSeen).slice(0, MAX_RULES);
}
