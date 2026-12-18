// Reads a change order into a new mold version. The model lists which rules
// change, which are new and which go; each changed rule cites the change order.
import { checkSources, type Mold, type Rule } from "./mold.js";
import { extractJson, type Models } from "./models.js";

export async function readChange(args: {
  mold: Mold;
  orderId: string;
  text: string;
  version: string;
  models: Models;
}): Promise<{ mold: Mold; changed: string[]; removed: string[]; summary: string; tokens: number; model: string }> {
  const { mold } = args;
  const r = await args.models.chat({
    role: "writer",
    label: "change reader",
    json: true,
    maxTokens: 6000,
    messages: [
      { role: "system", content: "You update a software product's rules when the client sends a change order. Keep every number and condition exact. Change only what the client changed. Answer only with JSON." },
      {
        role: "user",
        content:
          `Current rules:\n${mold.rules.map((x) => `${x.id} [${x.category}] (applies to ${x.applies_to.join(", ")}) ${x.text}`).join("\n")}\n\n` +
          `Work kinds: ${mold.work.map((w) => w.kind).join(", ")}\n\n` +
          `The client's change order (id ${args.orderId}):\n"""${args.text}"""\n\n` +
          `Return: {"summary":"one sentence","update":[{"id":"<existing id>","text":"<the full new rule>","quote":"<words of the change order it rests on>"}],` +
          `"add":[{"text":"...","category":"decision|money|approval|escalation|reply|data|system|schedule|other","applies_to":["<kind> or all"],"quote":"..."}],` +
          `"remove":["<id>"],"effective":"when it applies, e.g. tickets opened after the change"}`,
      },
    ],
  });
  const j = extractJson<any>(r.text);
  const source = (quote: string) => ({ kind: "change" as const, ref: args.orderId, quote: String(quote ?? "").slice(0, 200) });
  const rules: Rule[] = mold.rules.map((x) => ({ ...x }));
  const changed: string[] = [];
  for (const u of j?.update ?? []) {
    const i = rules.findIndex((x) => x.id === u?.id);
    if (i < 0 || !u?.text) continue;
    rules[i] = { ...rules[i], text: String(u.text), source: source(u.quote) };
    changed.push(rules[i].id);
  }
  let next = rules.reduce((n, x) => Math.max(n, Number(x.id.replace(/\D/g, "")) || 0), 0);
  for (const a of j?.add ?? []) {
    if (!a?.text) continue;
    const id = `R${++next}`;
    rules.push({ id, text: String(a.text), category: a.category ?? "other", applies_to: Array.isArray(a.applies_to) && a.applies_to.length ? a.applies_to.map(String) : ["all"], source: source(a.quote) });
    changed.push(id);
  }
  const removed = (j?.remove ?? []).map(String).filter((id: string) => rules.some((x) => x.id === id));
  const kept = rules.filter((x) => !removed.includes(x.id));
  const effective = j?.effective ? ` Effective: ${j.effective}.` : "";
  let out: Mold = {
    ...mold,
    mold_version: args.version,
    created_at: new Date().toISOString(),
    rules: kept,
    defaults: [...mold.defaults],
    sources: { ...mold.sources, change_orders: [...mold.sources.change_orders, args.orderId] },
    summary: `${mold.summary} Change ${args.orderId}: ${j?.summary ?? ""}${effective}`.trim(),
  };
  // A changed rule whose quote is not in the change order becomes a default to confirm.
  const ev = { answers: [], docs: [], request: mold.request, changes: [{ id: args.orderId, text: args.text }] };
  const changedRules = out.rules.filter((x) => changed.includes(x.id));
  const checked = checkSources({ ...out, rules: changedRules }, ev);
  out = { ...out, rules: out.rules.filter((x) => !changed.includes(x.id) || checked.mold.rules.some((y) => y.id === x.id)), defaults: checked.mold.defaults };
  return { mold: out, changed: changed.filter((id) => out.rules.some((x) => x.id === id)), removed, summary: String(j?.summary ?? ""), tokens: r.tokens_in + r.tokens_out, model: `${r.provider}:${r.model}` };
}
