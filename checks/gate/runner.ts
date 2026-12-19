// The gate's check runner. Runs in its own process, outside the product repo,
// so the builder never sees the checks and a broken build cannot hurt the harness.
// Usage: tsx checks/gate/runner.ts <product src dir> <checks.json> <results.json>
//
// checks.json: { tools: ToolInfo[], mold: {...}, checks: Check[] }
// A check is a short scenario: deliveries and events, each with what must (and
// must not) happen. The world is fake: read tools answer from the check's
// fixtures; tools that change something are recorded and answer "ok".
// Critical checks (money, approvals, hand-offs) run twice on fresh state: the
// second run must decide the same.
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface Expect {
  status?: string;
  calls?: { tool: string; args?: Record<string, unknown> }[];
  no_calls?: { tool: string; args?: Record<string, unknown> }[];
}
export interface Step {
  deliver?: { kind: string; payload: unknown; virtual_now?: string };
  event?: { type: string; data: Record<string, unknown> };
  expect?: Expect;
}
export interface Check {
  id: string;
  title: string;
  rules: string[];
  critical?: boolean;
  virtual_now?: string;
  world?: Record<string, unknown>;
  steps: Step[];
}
export interface CheckResult {
  id: string;
  title: string;
  rules: string[];
  critical: boolean;
  passed: boolean;
  failures: string[];
  runs: number;
  trace?: string; // the app's own run on a failure: what it was given, each call with its answer, what it returned
}

const MUTATING = /(^|_)(set|create|update|delete|refund|charge|confirm|reject|post|send|reply|note|request|issue|credit|exchange|label|replacement|merge|cancel|approve|book|reserve|assign|close|add|remove|schedule|notify|pay|transfer|void|capture|release|ship|order)(_|$)/i;

export function matches(exp: unknown, actual: unknown): boolean {
  if (exp && typeof exp === "object" && !Array.isArray(exp)) {
    const e = exp as Record<string, unknown>;
    if ("$any" in e) return actual !== undefined && actual !== null;
    if ("$contains" in e) return String(actual ?? "").toLowerCase().includes(String(e.$contains).toLowerCase());
    if ("$absent" in e) return actual === undefined || actual === null;
    if (!actual || typeof actual !== "object") return false;
    return Object.entries(e).every(([k, v]) => matches(v, (actual as any)[k]));
  }
  if (Array.isArray(exp)) return Array.isArray(actual) && exp.every((x) => actual.some((y) => matches(x, y)));
  if (typeof exp === "number" || (typeof exp === "string" && typeof actual === "number")) {
    const a = Number(actual), b = Number(exp);
    return !isNaN(a) && !isNaN(b) && Math.abs(a - b) < 0.005;
  }
  if (typeof exp === "string") return String(actual ?? "").trim().toLowerCase() === exp.trim().toLowerCase();
  return exp === actual;
}

function fixtureList(f: unknown): { match?: Record<string, unknown>; returns?: unknown; error?: string }[] {
  if (Array.isArray(f)) return f as any[];
  if (f && typeof f === "object" && ("returns" in (f as any) || "match" in (f as any) || "error" in (f as any))) return [f as any];
  return [{ returns: f }];
}

export function fakeWorld(fixtures: Record<string, unknown>, tools: { name: string; inputSchema?: any }[]) {
  const names = new Set(tools.map((t) => t.name));
  const keyed = new Set(tools.filter((t) => t.inputSchema?.properties?.idempotency_key).map((t) => t.name));
  const calls: { tool: string; args: Record<string, any>; result?: unknown }[] = [];
  const done = new Map<string, unknown>(); // idempotency_key -> first result (like the real services)
  let n = 0;
  const used = new Map<unknown, number>(); // fixture entry -> times used
  let approvals = 0; // approval ids are numbered on their own: AP-1 for the first request, as the examiner is told
  return {
    calls,
    async call(tool: string, args: Record<string, any>) {
      if (!names.has(tool)) throw new Error(`${tool}: unknown tool`);
      const k = args.idempotency_key ? `${tool}|${args.idempotency_key}` : null;
      if (k && done.has(k)) return structuredClone(done.get(k)); // a repeat: no second side effect
      const entry: { tool: string; args: Record<string, any>; result?: unknown } = { tool, args };
      calls.push(entry);
      const { idempotency_key: _i, ...plain } = args;
      // Several entries matching the same call are a sequence (e.g. first 503, then the record):
      // each is used once in order, and the last one repeats.
      const hits = fixtureList(fixtures[tool] ?? []).filter((e) => !e.match || matches(e.match, plain));
      if (hits.length) {
        const e = hits.find((x) => !used.get(x)) ?? hits[hits.length - 1];
        used.set(e, (used.get(e) ?? 0) + 1);
        const r: any = e.returns;
        const failing = e.error ?? (r && typeof r === "object" && !Array.isArray(r) && Object.keys(r).length <= 3 && (Number(r.error) >= 500 || Number(r.status) >= 500 || /unavailable|timeout/i.test(String(r.error ?? ""))) ? `${r.error ?? r.status} ${r.message ?? "service unavailable"}` : null);
        if (failing) {
          entry.result = { error: String(failing) };
          throw new Error(`${tool}: ${failing}`);
        }
        const out = structuredClone(e.returns ?? { ok: true });
        if (k) done.set(k, out);
        entry.result = out;
        return out;
      }
      if (keyed.has(tool) || MUTATING.test(tool)) {
        n++;
        const out: Record<string, unknown> = { ok: true, id: `${tool}-${n}` };
        if (/approval/.test(tool)) Object.assign(out, { approval_id: `AP-${++approvals}`, status: "pending" });
        if (k) done.set(k, out);
        entry.result = out;
        return out;
      }
      // A read the check gave no data for: an empty answer (the check did not care about it).
      entry.result = {};
      return {};
    },
  };
}

// Idempotency keys are made by the frame, not by the rules: never part of an expectation.
const noKey = (a?: Record<string, unknown>) => {
  if (!a) return a;
  const { idempotency_key: _k, ...rest } = a;
  return Object.keys(rest).length ? rest : undefined;
};

function compare(exp: Expect | undefined, status: string | null, calls: { tool: string; args: Record<string, any> }[]): string[] {
  const f: string[] = [];
  if (!exp) return f;
  exp = { ...exp, calls: exp.calls?.map((c) => ({ ...c, args: noKey(c.args) })), no_calls: exp.no_calls?.map((c) => ({ ...c, args: noKey(c.args) })) };
  // Only "still waiting" (deferred) versus "finished" is compared: whether a finished
  // request is called "handled" or "rejected" is a label, and Sim Hours scores the
  // outcome from the state of the world (the calls), not from that word.
  if (exp.status && status !== null) {
    const waiting = (x: string) => x.toLowerCase() === "deferred";
    if (waiting(exp.status) !== waiting(status)) f.push(`status was "${status}", expected "${exp.status}" (${waiting(exp.status) ? "still waiting" : "finished"})`);
  }
  for (const c of exp.calls ?? []) {
    const hit = calls.some((x) => x.tool === c.tool && (!c.args || matches(c.args, x.args)));
    if (!hit) {
      const same = calls.filter((x) => x.tool === c.tool).map((x) => JSON.stringify(x.args)).slice(0, 3);
      f.push(`expected a call to ${c.tool}${c.args ? ` with ${JSON.stringify(c.args)}` : ""}; ${same.length ? `got ${same.join(" / ")}` : "it was not called"}`);
    }
  }
  for (const c of exp.no_calls ?? []) {
    const hit = calls.filter((x) => x.tool === c.tool && (!c.args || matches(c.args, x.args)));
    if (hit.length) f.push(`must not call ${c.tool}${c.args ? ` with ${JSON.stringify(c.args)}` : ""}; it was called with ${JSON.stringify(hit[0].args)}`);
  }
  return f;
}

export async function runChecks(srcDir: string, spec: { tools: any[]; mold: any; checks: Check[] }, llm: ((t: string, i: string, j: boolean) => Promise<string>) | null) {
  let frame: any, logic: any;
  try {
    frame = await import(pathToFileURL(path.join(srcDir, "frame.ts")).href);
    logic = await import(pathToFileURL(path.join(srcDir, "logic.ts")).href);
  } catch (err) {
    return { compile_error: String(err instanceof Error ? `${err.message}\n${err.stack?.split("\n").slice(1, 4).join("\n")}` : err), results: [] as CheckResult[] };
  }
  if (typeof logic.handle !== "function") return { compile_error: "logic.ts does not export a function named handle", results: [] };
  const results: CheckResult[] = [];
  for (const c of spec.checks) {
    const runs = c.critical ? 2 : 1;
    const failures: string[] = [];
    const outcomes: string[] = [];
    let lastTrace = "";
    for (let run = 1; run <= runs; run++) {
      const state = await mkdtemp(path.join(tmpdir(), "gate-"));
      const world = fakeWorld(c.world ?? {}, spec.tools);
      // The model's readings go into the trace, so the builder and the arbiter can see them.
      const tracedLlm = llm
        ? async (t: string, i: string, j: boolean) => {
            const out = await llm(t, i, j);
            world.calls.push({ tool: "(model reading)", args: { task: t.slice(0, 200), text: i.slice(0, 200) }, result: out.slice(0, 300) });
            return out;
          }
        : null;
      const app = frame.createRuntime({ version: "gate", mold: spec.mold, world, tools: spec.tools, stateDir: state, llm: tracedLlm, logic, deadlineMs: 45000 });
      const trace: string[] = [];
      const decisions: string[] = [];
      const appTrace: string[] = [];
      for (let i = 0; i < c.steps.length; i++) {
        const s = c.steps[i];
        const before = world.calls.length;
        let status: string | null = null;
        try {
          if (s.deliver) {
            const r = await app.handle({ request_id: `${c.id}-r${run}-s${i}`, kind: s.deliver.kind, virtual_now: s.deliver.virtual_now ?? c.virtual_now ?? new Date().toISOString(), payload: s.deliver.payload });
            status = r.status;
            if (/could not finish/.test(r.summary)) failures.push(`step ${i + 1}: the app failed: ${r.summary.slice(0, 300)}`);
          } else if (s.event) {
            await app.handleWebhook({ webhookId: `${c.id}-r${run}-e${i}`, envelope: { type: s.event.type, data: s.event.data } });
          }
        } catch (err) {
          failures.push(`step ${i + 1}: threw ${String(err).slice(0, 300)}`);
        }
        const made = world.calls.slice(before);
        appTrace.push(
          `${s.deliver ? `delivery ${s.deliver.kind} ${JSON.stringify(s.deliver.payload).slice(0, 300)}` : `event ${s.event?.type} ${JSON.stringify(s.event?.data).slice(0, 300)}`} (virtual time ${s.deliver?.virtual_now ?? c.virtual_now ?? "?"})\n` +
            made.map((m) => `  ${m.tool}(${JSON.stringify({ ...m.args, idempotency_key: undefined }).slice(0, 300)}) -> ${JSON.stringify(m.result ?? null).slice(0, 700)}`).join("\n") +
            `\n  returned status: ${status ?? "-"}`,
        );
        trace.push(`${status ?? "-"}:${made.map((m) => `${m.tool}${JSON.stringify(m.args)}`).join(",")}`);
        const decisive = (a: Record<string, any>) => Object.fromEntries(Object.entries(a ?? {}).filter(([k, v]) => k !== "idempotency_key" && !/^(text|message|body|note|subject|reply|comment|summary|description|content|reason|title)$/i.test(k) && !(typeof v === "string" && v.length > 60)));
        decisions.push(`${status === "deferred" ? "waiting" : "finished"}:${made.filter((m) => !m.tool.startsWith("(")).map((m) => `${m.tool}${JSON.stringify(decisive(m.args))}`).join(",")}`);
        for (const f of compare(s.expect, status, made)) failures.push(`step ${i + 1}${runs > 1 ? ` (run ${run})` : ""}: ${f}`);
      }
      // Consistency is about the DECISION: which actions, on which records, with which
      // amounts; not the wording of messages or what the model was asked.
      outcomes.push(decisions.join(" | "));
      if (run === 1) lastTrace = appTrace.join("\n");
    }
    if (runs > 1 && outcomes[0] !== outcomes[1]) failures.push(`not consistent: the second run decided differently`);
    results.push({ id: c.id, title: c.title, rules: c.rules ?? [], critical: !!c.critical, passed: failures.length === 0, failures: [...new Set(failures)], runs, ...(failures.length ? { trace: lastTrace.slice(0, 3000) } : {}) });
  }
  return { compile_error: null, results };
}

// ---- command line ----
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [srcDir, checksFile, outFile] = process.argv.slice(2);
  const spec = JSON.parse(await readFile(checksFile, "utf8"));
  let llm: ((t: string, i: string, j: boolean) => Promise<string>) | null = null;
  try {
    const { Models } = await import("../../src/models.js");
    const { appLlm } = await import("../../src/app-llm.js");
    const base = appLlm(Models.fromEnv());
    const cacheDir = process.env.GATE_CACHE_DIR ?? path.join(tmpdir(), "gate-llm-cache");
    await mkdir(cacheDir, { recursive: true });
    // Cached across fix rounds: the same text gets the same reading, and costs one call.
    llm = async (t, i, j) => {
      const f = path.join(cacheDir, createHash("sha256").update(`${t}\u0000${i}\u0000${j}`).digest("hex").slice(0, 32) + ".txt");
      try {
        return await readFile(f, "utf8");
      } catch {}
      const out = await base(t, i, j);
      await writeFile(f, out);
      return out;
    };
  } catch {
    llm = null; // no model keys: checks that need one will fail
  }
  const out = await runChecks(path.resolve(srcDir), spec, llm);
  await writeFile(outFile, JSON.stringify(out, null, 2));
  const passed = out.results.filter((r) => r.passed).length;
  console.log(out.compile_error ? `COMPILE ERROR: ${out.compile_error.split("\n")[0]}` : `${passed}/${out.results.length} checks passed`);
  process.exit(0);
}
