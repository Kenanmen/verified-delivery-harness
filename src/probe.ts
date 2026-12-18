// The probe: before any code is written, look at real data. A model picks
// read-only calls on the client's PRACTICE systems (factory token), the harness
// runs them, and the samples show the builder and the examiner the true shapes
// (field names, money units, date formats). Nothing that changes data is called.
import { extractJson, type Models } from "./models.js";
import type { Mold } from "./mold.js";

export interface Sample {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  result: string; // JSON, cut to a few thousand characters
}

const READ = /(^|_)(get|list|search|find|lookup|read|view|show|query|fetch|count|capacity|status|history|availability|check|describe|inventory|stock|balance|returns)(_|$)/i;
const CHANGE = /(^|_)(set|create|update|delete|refund|charge|confirm|reject|post|send|reply|note|request|issue|credit|exchange|label|replacement|merge|cancel|approve|book|reserve|assign|close|add|remove|notify|pay|transfer|void|capture|release|ship|reset|mark|report)(_|$)/i;
const HARNESS_TOOLS = /^(view|ask_person|mark_build_complete|report_change_live|practice_reset)$/;

export function readOnlyTools(tools: { name: string; inputSchema?: any }[]) {
  return tools.filter((t) => !HARNESS_TOOLS.test(t.name) && READ.test(t.name) && !CHANGE.test(t.name) && !t.inputSchema?.properties?.idempotency_key);
}

export function schemaText(tools: { name: string; description?: string; inputSchema?: any }[]) {
  return tools
    .filter((t) => !HARNESS_TOOLS.test(t.name))
    .map((t) => `- ${t.name}${t.description ? `: ${t.description.replace(/\s+/g, " ").slice(0, 300)}` : ""}\n  input: ${JSON.stringify(t.inputSchema?.properties ?? {})}${t.inputSchema?.required ? ` required: ${JSON.stringify(t.inputSchema.required)}` : ""}`)
    .join("\n");
}

export async function probe(args: {
  world: { call<T = any>(tool: string, a: Record<string, unknown>): Promise<T> };
  tools: { name: string; description?: string; inputSchema?: any }[];
  mold: Mold;
  hints: string; // text that may contain ids (brief, answers)
  models: Models;
  record: (e: Record<string, unknown>) => Promise<void>;
}): Promise<{ samples: Sample[]; tokens: number; model: string }> {
  const readable = readOnlyTools(args.tools);
  if (readable.length === 0) return { samples: [], tokens: 0, model: "none" };
  const samples: Sample[] = [];
  let tokens = 0, model = "none";
  const run = async (calls: { tool: string; args: Record<string, unknown> }[]) => {
    for (const c of calls.slice(0, 10)) {
      if (!readable.some((t) => t.name === c?.tool)) continue;
      if (samples.some((s) => s.tool === c.tool && JSON.stringify(s.args) === JSON.stringify(c.args ?? {}))) continue;
      try {
        const res = await args.world.call(c.tool, c.args ?? {});
        samples.push({ tool: c.tool, args: c.args ?? {}, ok: true, result: JSON.stringify(res).slice(0, 3000) });
      } catch (err) {
        samples.push({ tool: c.tool, args: c.args ?? {}, ok: false, result: String(err).slice(0, 300) });
      }
      await args.record({ type: "probe", ...samples[samples.length - 1] });
    }
  };
  const ask = async (prompt: string) => {
    const r = await args.models.chat({ role: "discovery", label: "probe", json: true, maxTokens: 1500, messages: [{ role: "user", content: prompt }] });
    tokens += r.tokens_in + r.tokens_out;
    model = `${r.provider}:${r.model}`;
    return extractJson<any>(r.text);
  };
  const base =
    `We will build an app for this client. Before writing code we read sample data from the client's PRACTICE systems with read-only calls.\n` +
    `App summary: ${args.mold.summary}\nWork it receives: ${args.mold.work.map((w) => w.kind).join(", ")}\n\n` +
    `Read-only tools:\n${schemaText(readable)}\n\nText that may contain example ids:\n${args.hints.slice(0, 3000)}\n\n`;
  // First, every read tool that needs no argument, with no filter: real records if any exist.
  // (A model guessing filters, e.g. dates, often gets empty lists back.)
  await run(readable.filter((t) => !(t.inputSchema?.required ?? []).length && /list|search|find|query|index|all/i.test(t.name)).map((t) => ({ tool: t.name, args: {} })));
  try {
    const first = await ask(base + `Results so far:\n${samples.map((s) => `${s.tool}(${JSON.stringify(s.args)}) -> ${s.result.slice(0, 1200)}`).join("\n") || "(none)"}\n\nPick up to 8 calls that show what the data looks like: list or search first (empty or broad queries), then get one example of each kind of record. JSON: {"calls":[{"tool":"...","args":{...}}]}`);
    await run(first?.calls ?? []);
    if (samples.some((s) => s.ok)) {
      const second = await ask(base + `Results so far:\n${samples.map((s) => `${s.tool}(${JSON.stringify(s.args)}) -> ${s.result.slice(0, 1500)}`).join("\n")}\n\nUsing ids seen in these results, pick up to 6 more calls that fetch single records you have not seen yet. JSON: {"calls":[{"tool":"...","args":{...}}]}`);
      await run(second?.calls ?? []);
    }
  } catch (err) {
    await args.record({ type: "probe_failed", error: String(err).slice(0, 500) });
  }
  return { samples, tokens, model };
}

export function samplesText(samples: Sample[]) {
  const ok = samples.filter((s) => s.ok);
  return ok.length ? ok.map((s) => `${s.tool}(${JSON.stringify(s.args)}) returned:\n${s.result}`).join("\n\n") : "(no samples could be read)";
}

// The field names real records use, per read tool (from the samples), for checking
// that test data is shaped like the real thing. Lists are looked into.
export function shapes(samples: Sample[]): Record<string, Set<string>> {
  const out: Record<string, Set<string>> = {};
  const walk = (v: unknown, prefix: string, keys: Set<string>, depth: number) => {
    if (depth > 3 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v.slice(0, 5)) walk(x, prefix, keys, depth + 1);
      return;
    }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      keys.add(k);
      walk(x, `${prefix}${k}.`, keys, depth + 1);
    }
  };
  for (const s of samples.filter((x) => x.ok)) {
    try {
      const v = JSON.parse(s.result);
      const keys = (out[s.tool] ??= new Set());
      walk(v, "", keys, 0);
    } catch {}
  }
  for (const k of Object.keys(out)) if (out[k].size === 0) delete out[k];
  return out;
}

// Field names a check's fixture uses that real records of that tool never have.
export function shapeProblems(check: { world?: Record<string, unknown> }, known: Record<string, Set<string>>, top: Record<string, Set<string>> = {}): string[] {
  const problems: string[] = [];
  for (const [tool, f] of Object.entries(check.world ?? {})) {
    // A tool with no sample of its own takes the field names seen on the same system (orders_list -> orders_get).
    const prefix = tool.split("_")[0];
    const sameSystem = Object.entries(known).filter(([t]) => t.split("_")[0] === prefix).flatMap(([, k]) => [...k]);
    const real = known[tool] ?? (sameSystem.length ? new Set(sameSystem) : undefined);
    if (!real) continue;
    const used = new Set<string>();
    const walk = (v: unknown, depth: number) => {
      if (depth > 3 || v === null || typeof v !== "object") return;
      if (Array.isArray(v)) return v.slice(0, 5).forEach((x) => walk(x, depth + 1));
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        used.add(k);
        walk(x, depth + 1);
      }
    };
    const entries = Array.isArray(f) ? f : [f];
    for (const e of entries as any[]) walk(e && typeof e === "object" && ("returns" in e || "match" in e) ? e.returns : e, 0);
    const unknown = [...used].filter((k) => !real.has(k));
    if (unknown.length) problems.push(`${tool} fixture uses field names the real data does not have: ${unknown.join(", ")}. Real ${tool} records use: ${[...real].join(", ")}`);
    // Top-level fields every real record of this tool has, missing from the fixture's record.
    const always = top[tool];
    if (always) {
      for (const e of entries as any[]) {
        const rec = e && typeof e === "object" && ("returns" in e || "match" in e) ? e.returns : e;
        if (!rec || typeof rec !== "object" || Array.isArray(rec)) continue;
        const missing = [...always].filter((k) => !(k in rec));
        if (missing.length && missing.length < always.size) problems.push(`${tool} fixture leaves out fields every real record has: ${missing.join(", ")} (give them values that fit the case).`);
      }
    }
  }
  return problems;
}

// The top-level fields that EVERY sampled single record of a tool has (from "get"-style samples).
export function topFields(samples: Sample[]): Record<string, Set<string>> {
  const out: Record<string, Set<string>> = {};
  for (const s of samples.filter((x) => x.ok)) {
    let v: any;
    try { v = JSON.parse(s.result); } catch { continue; }
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    // A list answer ({orders:[...]}): its items are records of the same system's "get" tool.
    const listKey = Object.keys(v).find((k) => Array.isArray(v[k]) && v[k].length && typeof v[k][0] === "object");
    const records: { tool: string; rec: any }[] = listKey
      ? v[listKey].slice(0, 5).map((rec: any) => ({ tool: s.tool.replace(/_(list|search|find|query|index|all)$/, "_get"), rec }))
      : [{ tool: s.tool, rec: v }];
    for (const { tool, rec } of records) {
      const keys = new Set(Object.keys(rec));
      out[tool] = out[tool] ? new Set([...out[tool]].filter((k) => keys.has(k))) : keys;
    }
  }
  return out;
}
