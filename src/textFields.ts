/**
 * Labeled values in text results (§5.1 extension).
 *
 * Many MCP servers answer in markdown or prose rather than JSON, and many that
 * do answer in JSON wrap a markdown document in a single string field. The
 * identifiers a follow-up call needs are still there, as labeled lines:
 *
 *   - Context7-compatible library ID: /vitest-dev/vitest
 *   Channel: #team-cloud (ID: C06FGL1QBLJ)
 *   Message_ts: 1796241497.654519
 *
 * extractLabeledFields() turns those into `{ label: [value, ...] }`, values in
 * document order, so the learner can address them with ordinary parsed paths
 * (`$fields.channel_id.0`). It adds hypotheses only: a value is used for a
 * prediction only after the learner has seen it explain a real call, exactly
 * like a JSON path, and the whole thing fails closed to null.
 *
 * Bounded so a huge or hostile result degrades to fewer fields, never to
 * CPU or state blowup.
 */

const MAX_SCAN_CHARS = 65_536;
const MAX_LABELS = 64;
const MAX_VALUES_PER_LABEL = 10;
const MAX_VALUE_LENGTH = 256;
/** A string needs this many labeled lines before it counts as a record. */
const MIN_LABELED_LINES = 2;
/** Walk bounds for string leaves inside a JSON result. */
const MAX_JSON_DEPTH = 3;
const MAX_JSON_STRINGS = 64;

export type LabeledFields = Record<string, string[]>;

// "- **Label**: value", "* Label: value", "Label: value". The label starts
// with a letter, is short, and is not itself a URL scheme ("https: //...").
const LINE = /^\s*(?:[-*•>]\s+)?(?:\*\*|__)?([A-Za-z][A-Za-z0-9 _./-]{0,47}?)(?:\*\*|__)?\s*:\s+(\S.*?)\s*$/;
// "(ID: C06FGL1QBLJ)" inside a value: the label's own identifier.
const INLINE_ID = /\(\s*(?:ID|Id|id)\s*:\s*([^\s()]+)\s*\)/g;

function normalizeLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function cleanValue(value: string): string {
  let v = value.trim();
  // Strip one layer of inline-code, bold, or quote wrapping.
  for (const [open, close] of [['`', '`'], ['**', '**'], ['"', '"'], ["'", "'"]] as const) {
    if (v.length > open.length + close.length && v.startsWith(open) && v.endsWith(close)) {
      v = v.slice(open.length, v.length - close.length).trim();
    }
  }
  return v;
}

function add(out: LabeledFields, label: string, value: string): void {
  if (label.length === 0 || value.length === 0 || value.length > MAX_VALUE_LENGTH) return;
  if (label === '__proto__' || label === 'constructor' || label === 'prototype') return;
  let list = Object.prototype.hasOwnProperty.call(out, label) ? out[label] : undefined;
  if (!list) {
    if (Object.keys(out).length >= MAX_LABELS) return;
    list = [];
    out[label] = list;
  }
  if (list.length < MAX_VALUES_PER_LABEL) list.push(value);
}

/** Labeled values of one text, or null when it does not read as a record. */
export function extractLabeledFields(text: string, into: LabeledFields = {}): LabeledFields | null {
  if (typeof text !== 'string' || text.length === 0) return null;
  const local: Array<[string, string]> = [];
  for (const line of text.slice(0, MAX_SCAN_CHARS).split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (!m) continue;
    const label = normalizeLabel(m[1]!);
    if (label === 'http' || label === 'https') continue;
    const raw = m[2]!;
    local.push([label, cleanValue(raw)]);
    for (const id of raw.matchAll(INLINE_ID)) local.push([`${label}_id`, cleanValue(id[1]!)]);
  }
  const labeledLines = new Set(local.map(([label]) => label)).size;
  if (labeledLines < MIN_LABELED_LINES) return null;
  for (const [label, value] of local) add(into, label, value);
  return Object.keys(into).length > 0 ? into : null;
}

/** Labeled values from the string leaves of a parsed JSON value, or null. */
export function extractFieldsFromJson(value: unknown): LabeledFields | null {
  const out: LabeledFields = {};
  let strings = 0;
  let found = false;
  const walk = (v: unknown, depth: number): void => {
    if (depth > MAX_JSON_DEPTH || strings >= MAX_JSON_STRINGS) return;
    if (typeof v === 'string') {
      if (v.length < 24 || !v.includes('\n')) return;
      strings++;
      if (extractLabeledFields(v, out)) found = true;
    } else if (Array.isArray(v)) {
      for (const item of v.slice(0, 16)) walk(item, depth + 1);
    } else if (v !== null && typeof v === 'object') {
      for (const child of Object.values(v as Record<string, unknown>).slice(0, 32)) walk(child, depth + 1);
    }
  };
  try {
    walk(value, 0);
  } catch {
    return null;
  }
  return found ? out : null;
}
