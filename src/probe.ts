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
  try {
    const first = await ask(base + `Pick up to 8 calls that show what the data looks like: list or search first (empty or broad queries), then get one example of each kind of record. JSON: {"calls":[{"tool":"...","args":{...}}]}`);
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
