/**
 * Session replay: run recorded Claude Code sessions through the real
 * Speculator on a simulated clock, and count what it would have served,
 * wasted and saved.
 *
 * The corpus (eval/live/record_corpus.py) holds real sessions recorded with
 * Speculate off: the prompt, and every MCP call's arguments, full result and
 * wall-clock start and end. Replay drives the same hook sequence the mod
 * does (sessionStart, prompt, serve, observe / observeServed, close), with
 * memory carried from session to session through the persistence codec.
 *
 * A prefetch is answered from the session's own recording when the agent
 * made exactly that call (after the call's recorded latency), and otherwise
 * costs a typical latency and can never be claimed. Calls keep their recorded
 * order and overlap: a call that started while another was running still
 * starts alongside it, and a call that followed another starts the same
 * think-time after it, however much sooner that one now finished.
 *
 * Deterministic, so two builds can be compared exactly on the same sessions.
 * It is a model: the agent's calls are fixed to what it did with Speculate
 * off, and the host's permission check always allows.
 *
 * Usage: tsx eval/live/replay-sessions.ts CORPUS.jsonl [--train OTHER.jsonl] [--json]
 *   CORPUS alone: per workflow, the first WARM sessions teach and the rest score.
 *   --train: every session of OTHER teaches first; every session of CORPUS scores.
 */
import { readFileSync } from 'node:fs';
import { Speculator, mcpToolName, type SpeculationIo } from '../../src/speculator.js';
import { MemoryCodec } from '../../src/persistence.js';
import { canonicalKey } from '../../src/keys.js';
import type { ToolResult } from '../../src/types.js';

interface RecordedCall {
  server: string;
  tool: string;
  args: Record<string, unknown>;
  start: number;
  end: number;
  isError: boolean;
  result: ToolResult['content'];
}
interface RecordedSession {
  wf: string;
  idx: number;
  target: string;
  prompt: string;
  tools: string[];
  ok: boolean;
  endMs: number;
  calls: RecordedCall[];
}

const WARM = 3;
/** How long before its first call a session's prompt was submitted (capped by the recording). */
const PROMPT_LEAD_MS = 2_000;
const UNKNOWN_LATENCY_MS = 800;
const JOIN_WAIT_MS = 8_500;
/** Servers whose tools carry no read-only hint, so the host reports them as not read-only. */
const NOT_READ_ONLY = new Set(['deepwiki']);

class Clock {
  now = 1_800_000_000_000;
  private timers: Array<{ at: number; seq: number; run: () => void }> = [];
  private seq = 0;
  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.timers.push({ at: this.now + Math.max(0, ms), seq: this.seq++, run: resolve });
    });
  }
  /** Runs the earliest timer; false when none is left. */
  step(): boolean {
    if (this.timers.length === 0) return false;
    this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
    const next = this.timers.shift()!;
    this.now = Math.max(this.now, next.at);
    next.run();
    return true;
  }
  clear(): void {
    this.timers = [];
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

export interface SessionScore {
  wf: string;
  server: string;
  calls: number;
  hits: number;
  joins: number;
  recordedWaitMs: number;
  replayWaitMs: number;
  started: number;
  wasted: number;
  recordedEndMs: number;
  replayEndMs: number;
}

async function replaySession(
  session: RecordedSession,
  store: { value: unknown },
  clock: Clock,
  typicalLatency: Map<string, number>,
): Promise<SessionScore> {
  const now = (): number => clock.now;
  const codec = new MemoryCodec(now);
  const spec = new Speculator({}, { now });
  spec.importMemory(codec.load(store.value));

  const byKey = new Map<string, RecordedCall>();
  for (const call of session.calls) {
    if (call.isError) continue;
    const key = canonicalKey(call.server, call.tool, call.args);
    if (!byKey.has(key)) byKey.set(key, call);
  }
  const io: SpeculationIo = {
    async call(server, tool, args) {
      const recorded = byKey.get(canonicalKey(server, tool, args));
      await clock.sleep(recorded ? recorded.end - recorded.start : typicalLatency.get(`${server} ${tool}`) ?? UNKNOWN_LATENCY_MS);
      return recorded ? { content: recorded.result } : { content: [{ type: 'text', text: '{}' }] };
    },
    async authorize() {
      return true;
    },
    sleep: (ms) => clock.sleep(ms),
  };

  const calls = session.calls;
  const t0 = clock.now;
  const lead = calls.length > 0 ? Math.min(calls[0]!.start, PROMPT_LEAD_MS) : 0;
  const promptAt = calls.length > 0 ? calls[0]!.start - lead : 0; // recorded time of prompt submit
  spec.sessionStart(session.tools, io);
  spec.prompt(session.prompt, '/workspace', io);

  const simStart: number[] = [];
  const simEnd: number[] = [];
  const startGate = calls.map(() => deferred());
  const endGate = calls.map(() => deferred());
  const score: SessionScore = {
    wf: session.wf, server: calls[0]?.server ?? '', calls: 0, hits: 0, joins: 0,
    recordedWaitMs: 0, replayWaitMs: 0, started: 0, wasted: 0, recordedEndMs: 0, replayEndMs: 0,
  };

  const tasks = calls.map(async (call, i) => {
    // When does this call start? After the latest earlier call that had
    // finished by then, by the same gap; else alongside the call it overlapped.
    let after = -1;
    for (let j = 0; j < i; j++) if (calls[j]!.end <= call.start && (after === -1 || calls[j]!.end > calls[after]!.end)) after = j;
    if (after >= 0) {
      await endGate[after]!.promise;
      await clock.sleep(simEnd[after]! + (call.start - calls[after]!.end) - clock.now);
    } else if (i > 0) {
      await startGate[i - 1]!.promise;
      await clock.sleep(simStart[i - 1]! + (call.start - calls[i - 1]!.start) - clock.now);
    } else {
      await clock.sleep(t0 + (call.start - promptAt) - clock.now);
    }
    simStart[i] = clock.now;
    startGate[i]!.resolve();

    const latency = call.end - call.start;
    const claim = await spec.serve(call.server, call.tool, call.args, io, undefined, JOIN_WAIT_MS);
    const started = spec.beginReal(call.server);
    if (claim) {
      claim.commit();
      spec.observeServed(call.server, call.tool, call.args, claim, io);
      if (claim.source === 'hit') score.hits++;
      else score.joins++;
    } else {
      await clock.sleep(latency);
      const readOnly = !NOT_READ_ONLY.has(call.server);
      spec.observe(
        call.server, call.tool, call.args,
        { result: { content: call.result, isError: call.isError }, isReadOnly: readOnly, servable: !call.isError, isError: call.isError, latencyMs: latency },
        io, started,
      );
    }
    simEnd[i] = clock.now;
    score.calls++;
    score.recordedWaitMs += latency;
    score.replayWaitMs += simEnd[i]! - simStart[i]!;
    endGate[i]!.resolve();
  });

  let pending = tasks.length;
  for (const task of tasks) void task.then(() => { pending--; }, () => { pending--; });
  for (;;) {
    await flush();
    if (pending === 0) break;
    if (!clock.step()) break;
  }
  // Let prefetches issued by the last call land or not, as they would while the model writes its answer.
  const tailUntil = clock.now + 2_000;
  for (;;) {
    await flush();
    if (clock.now >= tailUntil || !clock.step()) break;
  }
  spec.close();
  await flush();
  clock.clear();

  const stats = spec.stats();
  score.started = stats.speculativeCalls;
  score.wasted = stats.speculativeCalls - score.hits - score.joins;
  const last = calls.length - 1;
  score.recordedEndMs = last >= 0 ? calls[last]!.end - promptAt : 0;
  score.replayEndMs = last >= 0 ? Math.max(...simEnd.filter((v) => v !== undefined)) - t0 : 0;
  store.value = JSON.parse(JSON.stringify(codec.encode(spec.exportMemory(), store.value)));
  clock.now += 60_000;
  return score;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

function load(path: string): RecordedSession[] {
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as RecordedSession)
    .filter((s) => s.ok)
    .map((s) => ({ ...s, tools: s.tools.map((name) => (name.startsWith('mcp__') ? name : mcpToolName('unknown', name))) }));
}

function typical(sessions: RecordedSession[]): Map<string, number> {
  const samples = new Map<string, number[]>();
  for (const s of sessions) for (const c of s.calls) {
    const key = `${c.server} ${c.tool}`;
    samples.set(key, [...(samples.get(key) ?? []), c.end - c.start]);
  }
  return new Map([...samples].map(([key, v]) => [key, v.sort((a, b) => a - b)[Math.floor(v.length / 2)]!]));
}

export async function replay(scored: RecordedSession[], train: RecordedSession[] | null): Promise<SessionScore[]> {
  const clock = new Clock();
  const store = { value: null as unknown };
  const latency = typical([...scored, ...(train ?? [])]);
  const out: SessionScore[] = [];
  if (train) {
    for (const session of train) await replaySession(session, store, clock, latency);
    for (const session of scored) out.push(await replaySession(session, store, clock, latency));
    return out;
  }
  const seen = new Map<string, number>();
  for (const session of scored) {
    const n = seen.get(session.wf) ?? 0;
    seen.set(session.wf, n + 1);
    const result = await replaySession(session, store, clock, latency);
    if (n >= WARM) out.push(result);
  }
  return out;
}

export function summarize(scores: SessionScore[]): Record<string, Record<string, number>> {
  const rows: Record<string, Record<string, number>> = {};
  const add = (name: string, s: SessionScore): void => {
    const r = (rows[name] ??= { sessions: 0, calls: 0, hits: 0, joins: 0, started: 0, wasted: 0, savedMs: 0, recordedWaitMs: 0, sessionSavedMs: 0 });
    r['sessions']! += 1;
    r['calls']! += s.calls;
    r['hits']! += s.hits;
    r['joins']! += s.joins;
    r['started']! += s.started;
    r['wasted']! += s.wasted;
    r['savedMs']! += s.recordedWaitMs - s.replayWaitMs;
    r['recordedWaitMs']! += s.recordedWaitMs;
    r['sessionSavedMs']! += s.recordedEndMs - s.replayEndMs;
  };
  for (const s of scores) {
    add(s.wf, s);
    add('TOTAL', s);
  }
  return rows;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  const trainAt = argv.indexOf('--train');
  const train = trainAt >= 0 ? load(argv[trainAt + 1]!) : null;
  const corpus = argv.find((a, i) => !a.startsWith('--') && (trainAt < 0 || i !== trainAt + 1));
  if (!corpus) throw new Error('usage: replay-sessions.ts CORPUS.jsonl [--train OTHER.jsonl] [--json]');
  const rows = summarize(await replay(load(corpus), train));
  if (json) {
    console.log(JSON.stringify(rows));
    return;
  }
  const pad = (v: string | number, n: number): string => String(v).padStart(n);
  console.log(`${'workflow'.padEnd(18)}${pad('sess', 5)}${pad('calls', 6)}${pad('hits', 5)}${pad('joins', 6)}${pad('started', 8)}${pad('wasted', 7)}${pad('saved ms', 10)}${pad('of wait', 8)}${pad('ms/sess', 9)}`);
  for (const [name, r] of Object.entries(rows)) {
    const share = r['recordedWaitMs']! > 0 ? `${Math.round((100 * r['savedMs']!) / r['recordedWaitMs']!)}%` : '-';
    console.log(`${name.padEnd(18)}${pad(r['sessions']!, 5)}${pad(r['calls']!, 6)}${pad(r['hits']!, 5)}${pad(r['joins']!, 6)}${pad(r['started']!, 8)}${pad(r['wasted']!, 7)}${pad(Math.round(r['savedMs']!), 10)}${pad(share, 8)}${pad(Math.round(r['sessionSavedMs']! / r['sessions']!), 9)}`);
  }
}

if (process.argv[1]?.endsWith('replay-sessions.ts')) {
  main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
}
