/**
 * Prediction engine (DESIGN.md §5): turns each observed real call into a
 * ranked, validated, feedback-weighted batch of predicted next calls.
 *
 * Pipeline per observed call: parse result (§5.1, fail closed) → run matching
 * rules (§5.2, contained) → validate/normalize predictions → per-rule
 * feedback scoring (§5.6) → batch dedupe on canonical key → rank and cap.
 */
import type { ToolResult } from './types.js';
import { canonicalKey } from './keys.js';
import { extractFieldsFromJson, extractLabeledFields, type LabeledFields } from './textFields.js';
import type { LatencyEstimator } from './latency.js';
import type { CandidateCalibration } from './calibration.js';
import type {
  DecisionEvent,
  ObservedCall,
  Prediction,
} from './types.js';

/** Per-rule outcome counters consumed by the §5.6 feedback loop. */
export interface RuleFeedback {
  hits: number;
  wasted: number;
  speculated: number;
}

/** The slice of the metrics module the predictor depends on. */
export interface PredictorMetrics {
  record(ev: DecisionEvent): void;
  ruleFeedback(ruleId: string): RuleFeedback;
}

export interface PredictorOptions {
  /** Per-trigger prediction cap (§5.6). */
  maxPerTrigger: number;
  metrics: PredictorMetrics;
  /**
   * Server-agnostic learned-transition predictor (§5.3 Tier 2). Observes
   * every served call; its predictions join the same validate/feedback/
   * dedupe/cap pipeline as rule output.
   */
  learner?: {
    observe(call: ObservedCall): void;
    predict(call: ObservedCall): Prediction[];
    /** Session-opening reads worth prefetching at proxy start (§13.15). */
    openerPredictions?(server: string): Prediction[];
  };
  /** Shared persisted latency source used by adaptive admission. */
  latency?: LatencyEstimator;
  /** Correctness calibration used for ranking and adaptive admission. */
  calibration?: CandidateCalibration;
  admission?: Record<string, { enabled: boolean; minExpectedSavedMs: number }>;
  /** Admission for servers `admission` does not list. */
  defaultAdmission?: { enabled: boolean; minExpectedSavedMs: number };
}

/** A completed real call, as reported by the proxy core. */
export interface CompletedCall {
  server: string;
  tool: string;
  args: Record<string, unknown>;
  result: ToolResult;
  latencyMs: number;
  timestamp: number;
  /** Whether this real call was eligible to have been prefetched. */
  eligibleTarget?: boolean;
}

/** A rule must have speculated at least this often before feedback can mute it. */
const FEEDBACK_MIN_SPECULATED = 8;
/** Below this Laplace-smoothed hit rate a well-sampled rule is suppressed. */
const FEEDBACK_EFFECTIVENESS_FLOOR = 0.15;
/** Wasted session-start prefetches, never claimed, after which an opener stops. */
const OPENER_FEEDBACK_MAX_WASTED = 3;
const DEFAULT_MIN_EXPECTED_SAVED_MS = 15;
/** Rule-id prefix of predictions chained from a prefetched result. */
export const CHAIN_RULE_PREFIX = 'chain:';
/**
 * A chained prediction is issued only when it and the prefetch it follows
 * each score at least this. Learned confidence tops out at 0.55, so this
 * admits a transition's first-choice arguments once it has been seen twice
 * and nothing weaker.
 */
const CHAIN_MIN_CONFIDENCE = 0.4;
/** Chained predictions issued per prefetched result. */
const CHAIN_MAX_PREDICTIONS = 1;
const UNKNOWN_UPSTREAM_LATENCY_MS = 100;

interface ScoredPrediction {
  prediction: Prediction;
  /** Stable rule/alternative identity without argument material. */
  candidateId: string;
  /** Calibrated next-call probability, or legacy feedback-weighted score. */
  score: number;
  /** Emission order, used as the stable tie-break when ranking. */
  order: number;
}

export interface ResolvedCandidate {
  tool: string;
  args: Record<string, unknown>;
  confidence: number;
  expectedLatencyMs?: number;
  candidateId: string;
  ruleId: string;
}

export class Predictor {
  private readonly learner: PredictorOptions['learner'];
  private readonly maxPerTrigger: number;
  private readonly metrics: PredictorMetrics;
  private readonly admission: Record<string, { enabled: boolean; minExpectedSavedMs: number }>;
  private readonly defaultAdmission: { enabled: boolean; minExpectedSavedMs: number };
  private readonly latency: LatencyEstimator | undefined;
  private readonly calibration: CandidateCalibration | undefined;
  /** Last ranked batch emitted on each server, for real recall@K telemetry. */
  private readonly pendingEvaluation = new Map<string, PendingCandidateEvaluation[]>();

  constructor(opts: PredictorOptions) {
    this.learner = opts.learner;
    this.maxPerTrigger = opts.maxPerTrigger;
    this.metrics = opts.metrics;
    this.admission = opts.admission ?? {};
    // Embedders that do not opt into an admission policy retain the
    // predictor's historical fixed-cap behavior.
    this.defaultAdmission = opts.defaultAdmission ?? {
      enabled: false,
      minExpectedSavedMs: DEFAULT_MIN_EXPECTED_SAVED_MS,
    };
    this.latency = opts.latency;
    this.calibration = opts.calibration;
  }

  observe(call: CompletedCall): Prediction[] {
    this.evaluatePreviousBatch(call);
    if (call.eligibleTarget !== false) this.latency?.observe(call.server, call.tool, call.latencyMs);
    // §5.1 result access: structuredContent first, then generic JSON-in-text
    // sniffing (most servers serialize JSON into a text block), fail closed
    // to null. A parse failure costs a prefetch, never correctness.
    const parsed = parseResult(call.result);

    const observed: ObservedCall = {
      server: call.server,
      tool: call.tool,
      args: call.args,
      result: call.result,
      parsed,
      timestamp: call.timestamp,
      latencyMs: call.latencyMs,
    };

    const candidates: ScoredPrediction[] = [];
    let order = 0;

    // §5.3 Tier 2: the learner sees every served call and proposes learned
    // transitions through the validation/feedback/dedupe/cap pipeline.
    // It is best-effort — a learner failure never costs a real call.
    if (this.learner) {
      try {
        this.learner.observe(observed);
        for (const raw of this.learner.predict(observed)) {
          const learnedId =
            typeof (raw as { ruleId?: unknown } | null)?.ruleId === 'string'
              ? (raw as { ruleId: string }).ruleId
              : 'learned:unknown';
          const p = validatePrediction(raw, call.server, learnedId, 'next');
          if (!p) continue;
          const candidate = this.scoreCandidate(p, p.ruleId, order++, call.timestamp);
          if (candidate) candidates.push(candidate);
        }
      } catch {
        // Learner errors are contained; the real call is unaffected.
      }
    }

    return this.selectBatch(candidates, call.server, call.timestamp);
  }

  /**
   * Chaining: what is likely to follow a call that was prefetched and has
   * landed but that the agent has not made yet. Nothing is learned here and
   * no next-call evaluation is armed: the call has not happened. At most one
   * prediction is returned, and only when it and the prefetch it follows are
   * each likely enough, so a wrong first guess costs one more upstream
   * call and no more.
   */
  chainFrom(call: CompletedCall, parentConfidence: number): Prediction[] {
    if (!this.learner) return [];
    const observed: ObservedCall = {
      server: call.server,
      tool: call.tool,
      args: call.args,
      result: call.result,
      parsed: parseResult(call.result),
      timestamp: call.timestamp,
      latencyMs: call.latencyMs,
    };
    const candidates: ScoredPrediction[] = [];
    let order = 0;
    try {
      for (const raw of this.learner.predict(observed)) {
        const learnedId =
          typeof (raw as { ruleId?: unknown } | null)?.ruleId === 'string'
            ? (raw as { ruleId: string }).ruleId
            : 'learned:unknown';
        // Its own rule id: a chained prefetch is a longer bet than the rule it
        // borrows, and its waste must not mute that rule's ordinary use.
        const p = validatePrediction(raw, call.server, `${CHAIN_RULE_PREFIX}${learnedId}`, 'next');
        if (!p) continue;
        const candidate = this.scoreCandidate(p, p.ruleId, order++, call.timestamp);
        if (!candidate) continue;
        if (parentConfidence < CHAIN_MIN_CONFIDENCE || candidate.score < CHAIN_MIN_CONFIDENCE) {
          this.recordSuppressed(p, 'chain-low-confidence', call.timestamp);
          continue;
        }
        p.chained = true;
        candidates.push(candidate);
      }
    } catch {
      return [];
    }
    return this.selectBatch(candidates, call.server, call.timestamp, false, CHAIN_MAX_PREDICTIONS);
  }

  /**
   * §13.15 session-start priming: the learner's persisted opening reads for
   * `server`, run through the same feedback/dedupe/cap pipeline as any
   * trigger-driven batch. Returns [] when nothing qualifies; never throws.
   */
  sessionStart(server: string): Prediction[] {
    if (!this.learner?.openerPredictions) return [];

    const candidates: ScoredPrediction[] = [];
    let order = 0;
    try {
      for (const raw of this.learner.openerPredictions(server)) {
        const openerId =
          typeof (raw as { ruleId?: unknown } | null)?.ruleId === 'string'
            ? (raw as { ruleId: string }).ruleId
            : 'opener:unknown';
        const p = validatePrediction(raw, server, openerId, 'standing');
        if (!p) continue;
        const candidate = this.scoreCandidate(p, p.ruleId, order++);
        if (candidate) candidates.push(candidate);
      }
    } catch {
      return [];
    }
    return this.selectBatch(candidates, server);
  }

  admitResolved(
    server: string,
    resolved: readonly ResolvedCandidate[],
    options: { timestamp: number; trackNextCall: boolean },
  ): Prediction[] {
    const candidates: ScoredPrediction[] = [];
    for (const [order, candidate] of resolved.entries()) {
      const prediction = validatePrediction(candidate, server, candidate.ruleId, 'next');
      if (!prediction) continue;
      const scored = this.scoreCandidate(
        prediction,
        candidate.candidateId,
        order,
        options.timestamp,
        true,
      );
      if (scored) candidates.push(scored);
    }
    return this.selectBatch(candidates, server, options.timestamp, options.trackNextCall);
  }

  /**
   * Shared batch tail: dedupe on canonical cache key (keeping the
   * higher-scored prediction; the key is stamped so the executor reuses it
   * instead of recomputing), rank by score, cap (§5.6), and record events.
   */
  private selectBatch(
    candidates: ScoredPrediction[],
    server: string,
    timestamp?: number,
    trackNextCall = true,
    cap = this.maxPerTrigger,
  ): Prediction[] {
    const byKey = new Map<string, ScoredPrediction>();
    for (const cand of candidates) {
      const key = dedupeKey(cand.prediction, cand.order);
      if (!key.startsWith('\x00unkeyable:')) cand.prediction.key = key;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, cand);
      } else if (cand.score > existing.score) {
        this.recordSuppressed(existing.prediction, 'dedup', timestamp);
        byKey.set(key, cand);
      } else {
        this.recordSuppressed(cand.prediction, 'dedup', timestamp);
      }
    }

    const ranked = [...byKey.values()].sort(
      (a, b) => this.utility(b) - this.utility(a) || b.score - a.score || a.order - b.order,
    );
    // Quality telemetry measures the predictor at the shipped rank cap before
    // latency admission. Otherwise a deliberately suppressed 5 ms Git call
    // appears as a model miss, making it impossible to distinguish "wrong"
    // from "right but not worth issuing" in day-to-day diagnostics.
    const evaluated = ranked.slice(0, this.maxPerTrigger);
    const admission = Object.hasOwn(this.admission, server)
      ? this.admission[server]!
      : this.defaultAdmission;
    const useful = admission.enabled
      ? ranked.filter((candidate) => {
          if (this.utility(candidate) >= admission.minExpectedSavedMs) return true;
          this.recordSuppressed(candidate.prediction, 'low-utility', timestamp);
          return false;
        })
      : ranked;
    const kept = useful.slice(0, cap);
    for (const cut of useful.slice(kept.length)) {
      this.recordSuppressed(cut.prediction, 'per-trigger-cap', timestamp);
    }

    for (const { prediction } of kept) {
      this.metrics.record({
        type: 'predicted',
        server: prediction.server,
        tool: prediction.tool,
        ruleId: prediction.ruleId,
        confidence: prediction.confidence,
        timestamp,
      });
    }
    const admitted = new Set(kept);
    if (trackNextCall) this.pendingEvaluation.set(server, evaluated.map((candidate, index) => {
      const { prediction } = candidate;
      return {
        key: dedupeKey(prediction, index),
        tool: prediction.tool,
        ruleId: prediction.ruleId,
        candidateId: candidate.candidateId,
        rank: index + 1,
        probability:
          this.calibration ? candidate.score : prediction.confidence,
        baseConfidence: prediction.confidence,
        admitted: admitted.has(candidate),
      };
    }));
    return kept.map((c) => c.prediction);
  }

  /**
   * Compare the exact next eligible real call with the batch produced after
   * the prior call on this server. This measures predictor recall separately
   * from policy, budget, upstream latency, and TTL timing—the cache hit rate
   * deliberately combines all of those and cannot diagnose model quality.
   */
  private evaluatePreviousBatch(call: CompletedCall): void {
    const prior = this.pendingEvaluation.get(call.server);
    if (prior === undefined) return; // first call: no preceding opportunity
    this.pendingEvaluation.delete(call.server);
    if (call.eligibleTarget === false) return;
    let rank: number | undefined;
    try {
      const actual = canonicalKey(call.server, call.tool, call.args);
      const at = prior.findIndex((candidate) => candidate.key === actual);
      if (at >= 0) rank = at + 1;
      for (const candidate of prior) {
        const correct = candidate.key === actual;
        this.calibration?.observe(candidate.candidateId, correct, call.timestamp);
        this.metrics.record({
          type: 'candidate_evaluated',
          server: call.server,
          tool: candidate.tool,
          ruleId: candidate.ruleId,
          candidateId: candidate.candidateId,
          rank: candidate.rank,
          probability: candidate.probability,
          baseConfidence: candidate.baseConfidence,
          admitted: candidate.admitted,
          correct,
          timestamp: call.timestamp,
        });
      }
    } catch {
      // Unkeyable real args are not a measurable cache opportunity.
      return;
    }
    this.metrics.record({
      type: 'prediction_evaluated',
      server: call.server,
      tool: call.tool,
      rank,
      candidateCount: prior.length,
      timestamp: call.timestamp,
    });
  }

  private utility(candidate: ScoredPrediction): number {
    const prediction = candidate.prediction;
    const latency = this.latency
      ? this.latency.estimate(
          prediction.server,
          prediction.tool,
          prediction.expectedLatencyMs,
        ).conservativeMs
      : (prediction.expectedLatencyMs !== undefined && prediction.expectedLatencyMs >= 0
          ? prediction.expectedLatencyMs
          : UNKNOWN_UPSTREAM_LATENCY_MS);
    return candidate.score * latency;
  }

  /** Apply the operational cutoff and source-appropriate correctness score. */
  private scoreCandidate(
    prediction: Prediction,
    candidateId: string,
    order: number,
    timestamp?: number,
    operationallyWeighted = false,
  ): ScoredPrediction | null {
    const feedback = this.metrics.ruleFeedback(prediction.ruleId);
    const operational = effectiveness(feedback);
    // A correct next-call prediction may still expire before use. Retain
    // operational waste protection alongside next-call calibration.
    if (
      (feedback.speculated >= FEEDBACK_MIN_SPECULATED &&
        operational < FEEDBACK_EFFECTIVENESS_FLOOR) ||
      // An opener fires once per session start, with nothing derived from the
      // session: one that has never been claimed after a few tries is not
      // going to be, and each try is a full upstream call.
      (prediction.ruleId.startsWith('opener:') &&
        feedback.hits < 0.5 &&
        feedback.wasted >= OPENER_FEEDBACK_MAX_WASTED)
    ) {
      this.recordSuppressed(prediction, 'feedback', timestamp);
      return null;
    }
    const calibrated = this.calibration
      ? this.calibration.probability(candidateId, prediction.confidence).probability
      : prediction.confidence;
    const terminalMass = feedback.hits + feedback.wasted;
    const operationalWeight = this.calibration
      ? (operationallyWeighted
          ? 1 - Math.min(1, terminalMass) * (1 - operational)
          : 1)
      : operational;
    return {
      prediction,
      candidateId,
      score: calibrated * operationalWeight,
      order,
    };
  }

  private recordSuppressed(prediction: Prediction, reason: string, timestamp?: number): void {
    this.metrics.record({
      type: 'suppressed',
      server: prediction.server,
      tool: prediction.tool,
      ruleId: prediction.ruleId,
      reason,
      confidence: prediction.confidence,
      timestamp,
    });
  }
}

interface PendingCandidateEvaluation {
  key: string;
  tool: string;
  ruleId: string;
  candidateId: string;
  rank: number;
  probability: number;
  baseConfidence: number;
  admitted: boolean;
}

/**
 * §5.1 structured result access, exported for tests: `structuredContent`
 * when present and non-null; otherwise generic JSON-in-text parsing.
 */
export function parseResult(result: ToolResult): unknown | null {
  const structured: unknown = result.structuredContent;
  if (structured !== undefined && structured !== null) return structured;
  const json = genericJsonText(result);
  if (json !== null) return withLabeledFields(json, extractFieldsFromJson(json));
  return labeledText(result);
}

/** Key under which labeled text values are exposed to the learner. */
export const LABELED_FIELDS_KEY = '$fields';

/**
 * A JSON object gains a `$fields` sibling holding labeled values found in its
 * markdown string leaves; every existing path is unchanged. Arrays and
 * objects that already use the key are returned as they are.
 */
function withLabeledFields(json: unknown, fields: LabeledFields | null): unknown {
  if (fields === null || json === null || typeof json !== 'object' || Array.isArray(json)) return json;
  if (Object.prototype.hasOwnProperty.call(json, LABELED_FIELDS_KEY)) return json;
  return { ...(json as Record<string, unknown>), [LABELED_FIELDS_KEY]: fields };
}

/** A text-only result whose lines read as a labeled record, or null. */
function labeledText(result: ToolResult): unknown | null {
  if (result.isError) return null;
  const fields: LabeledFields = {};
  let found = false;
  for (const text of resultTexts(result)) {
    if (extractLabeledFields(text, fields)) found = true;
  }
  return found ? { [LABELED_FIELDS_KEY]: fields } : null;
}

function resultTexts(result: ToolResult): string[] {
  const out: string[] = [];
  for (const block of result.content ?? []) {
    if (block.type === 'text' && typeof block.text === 'string') out.push(block.text);
    else if (
      block.type === 'resource' &&
      'resource' in block &&
      typeof (block.resource as { text?: unknown }).text === 'string'
    ) out.push((block.resource as { text: string }).text);
  }
  return out;
}

/** Best-effort JSON extraction from text/resource blocks; null otherwise. */
function genericJsonText(result: ToolResult): unknown | null {
  if (result.isError) return null;
  for (const block of result.content ?? []) {
    const text =
      block.type === 'text' && typeof block.text === 'string'
        ? block.text
        : block.type === 'resource' &&
            'resource' in block &&
            typeof (block.resource as { text?: unknown }).text === 'string'
          ? ((block.resource as { text: string }).text)
          : null;
    if (text === null) continue;
    const parsed = parseJsonTextCandidate(text);
    if (parsed.ok) return parsed.value;
  }
  return null;
}

function parseJsonTextCandidate(text: string): { ok: true; value: unknown } | { ok: false } {
  const parse = (candidate: string): { ok: true; value: unknown } | { ok: false } => {
    const trimmed = candidate.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return { ok: false };
    try {
      return { ok: true, value: JSON.parse(trimmed) as unknown };
    } catch {
      return { ok: false };
    }
  };

  const direct = parse(text);
  if (direct.ok) return direct;
  // Exact fenced blocks are common in MCP text results and unambiguous.
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const fenced = parse(match[1] ?? '');
    if (fenced.ok) return fenced;
  }
  // Prose prefix followed by a JSON value occupying the remainder.
  const starts = [text.indexOf('{'), text.indexOf('[')].filter((at) => at >= 0);
  if (starts.length === 0) return { ok: false };
  const start = Math.min(...starts);
  const rest = parse(text.slice(start));
  if (rest.ok) return rest;
  // A JSON value inside an envelope with a closing suffix, such as
  // `<data boundary="...">{...}</data>`: the value ends at the last bracket
  // that matches its opener, and the suffix after it must be markup only.
  const close = text[start] === '{' ? '}' : ']';
  const end = text.lastIndexOf(close);
  if (end > start && /^\s*(?:<\/[A-Za-z][\w-]*>\s*)*$/.test(text.slice(end + 1))) {
    return parse(text.slice(start, end + 1));
  }
  return { ok: false };
}

/** Laplace-smoothed per-rule hit rate (§5.6): (hits + 1) / (hits + wasted + 2). */
function effectiveness(fb: RuleFeedback): number {
  return (fb.hits + 1) / (fb.hits + fb.wasted + 2);
}

/**
 * Normalize one rule-emitted prediction, or reject it as malformed:
 * - server is forced to the trigger call's server (predictions never cross servers);
 * - ruleId is forced to the emitting rule (feedback must land on the right rule);
 * - tool must be a non-empty string, args a plain object;
 * - confidence must be a number (clamped into [0,1]).
 */
function validatePrediction(
  raw: unknown,
  server: string,
  ruleId: string,
  horizon: 'next' | 'standing',
): Prediction | null {
  if (raw === null || typeof raw !== 'object') return null;
  const p = raw as {
    tool?: unknown;
    args?: unknown;
    confidence?: unknown;
    expectedLatencyMs?: unknown;
  };
  if (typeof p.tool !== 'string' || p.tool.length === 0) return null;
  if (typeof p.args !== 'object' || p.args === null || Array.isArray(p.args)) return null;
  if (typeof p.confidence !== 'number' || Number.isNaN(p.confidence)) return null;
  return {
    server,
    tool: p.tool,
    args: p.args as Record<string, unknown>,
    confidence: Math.min(1, Math.max(0, p.confidence)),
    ...(typeof p.expectedLatencyMs === 'number' &&
    Number.isFinite(p.expectedLatencyMs) &&
    p.expectedLatencyMs >= 0
      ? { expectedLatencyMs: p.expectedLatencyMs }
      : {}),
    ruleId,
    // Timing follows the entrypoint: trigger batches predict the next
    // call; only session-start predictions may outlive the next real call.
    horizon,
  };
}

/** Canonical key for in-batch dedupe; degrades rather than throws. */
function dedupeKey(p: Prediction, order: number): string {
  // Raw args, no canonicalization. Per-server canonicalizers used to fold a
  // missing argument into the server's default so both spellings shared a
  // key; they were removed with profiles because guessing a default wrong
  // does not merely miss a cache share, it serves one query's answer for
  // another. The cost is a missed merge, which is the safe direction.
  try {
    return canonicalKey(p.server, p.tool, p.args);
  } catch {
    // Unkeyable args (cycles, exotic values): fall back to emission order so
    // the prediction is still deduped against itself and nothing else.
    return `${p.server}:${p.tool}:#${order}`;
  }
}
