// The mold (format mold/2): the versioned description a product is built from.
// It is generic: nothing in it assumes a refund desk. Every rule names where it
// came from (an answer, the request, a client document); anything nobody said
// is a DEFAULT with its reason and who should confirm it.

export interface Source {
  kind: "answer" | "request" | "doc" | "change";
  ref: string; // "A12" for answer 12, "request", a doc id, or a change order id
  quote?: string; // the words it rests on
}

export type RuleCategory = "decision" | "money" | "approval" | "escalation" | "reply" | "data" | "system" | "schedule" | "other";

export interface Rule {
  id: string; // "R1", "R2", ...
  text: string; // the rule, with its exact numbers
  category: RuleCategory;
  applies_to: string[]; // delivery kinds it applies to, or ["all"]
  source: Source;
}

export interface WorkKind {
  kind: string; // e.g. "ticket.created", "schedule.daily_summary"
  description: string;
  payload: string[]; // the fields the delivery itself carries (e.g. ticket_id, order_id)
  steps: string[]; // what the app does, in order, naming rules by id
  source: Source | null;
}

export interface Default {
  id: string; // "D1", ...
  decision: string;
  reason: string;
  confirm_with: string; // persona id or role
}

export interface Mold {
  format: "mold/2";
  product_id: string;
  client_name: string;
  mold_version: string;
  created_at: string;
  request: string;
  summary: string;
  success: { text: string; source: Source | null }[];
  people: { id: string; name: string; role: string }[];
  services: { tool: string; purpose: string }[];
  work: WorkKind[];
  rules: Rule[];
  replies: { style: string; signature: string | null; source: Source | null };
  defaults: Default[];
  open_questions: string[];
  sources: { questions_asked: number; docs: string[]; change_orders: string[] };
}

export interface Evidence {
  answers: { id: string; persona_id: string; question: string; answer: string }[];
  docs: { id: string; text: string }[];
  request: string;
  changes?: { id: string; text: string }[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9$%#.]+/g, " ").trim();

// Does the quote appear in the cited text? Loose: most of its words must be there.
export function quoteMatches(quote: string, text: string): boolean {
  const words = norm(quote).split(" ").filter((w) => w.length > 2);
  if (words.length === 0) return true;
  const hay = ` ${norm(text)} `;
  const hit = words.filter((w) => hay.includes(` ${w} `) || hay.includes(w)).length;
  return hit / words.length >= 0.6;
}

export function sourceText(src: Source, ev: Evidence): string | null {
  if (src.kind === "request") return ev.request;
  if (src.kind === "answer") return ev.answers.find((a) => a.id === src.ref)?.answer ?? null;
  if (src.kind === "doc") return ev.docs.find((d) => d.id === src.ref)?.text ?? null;
  if (src.kind === "change") return ev.changes?.find((c) => c.id === src.ref)?.text ?? null;
  return null;
}

// Rules whose source does not exist, or whose quote is not in it, are not
// trusted as the client's word: they become defaults to confirm.
export function checkSources(mold: Mold, ev: Evidence): { mold: Mold; demoted: string[] } {
  const demoted: string[] = [];
  const keep: Rule[] = [];
  for (const r of mold.rules) {
    const text = r.source ? sourceText(r.source, ev) : null;
    const ok = !!text && (!r.source.quote || quoteMatches(r.source.quote, text));
    if (ok) keep.push(r);
    else {
      demoted.push(r.id);
      mold.defaults.push({
        id: `D${mold.defaults.length + 1}`,
        decision: `${r.id}: ${r.text}`,
        reason: `The model stated this rule but its source (${r.source?.kind ?? "none"} ${r.source?.ref ?? ""}) does not back it.`,
        confirm_with: "the client",
      });
    }
  }
  return { mold: { ...mold, rules: keep }, demoted };
}

// Facts that must not get lost: money, percentages, durations, times, counts,
// channels and weekdays. Each is looked for in the mold's text.
const FACT = /\$\s?\d[\d,]*(?:\.\d+)?|\d+(?:\.\d+)?\s?%|\b\d+(?:\.\d+)?\s?(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|business days?)\b|\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b|\b\d{1,2}:\d{2}\b|#[a-z0-9][a-z0-9_-]+|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b/gi;

export function factsIn(text: string): string[] {
  return [...new Set((text.match(FACT) ?? []).map((f) => f.toLowerCase().replace(/\s+/g, " ").replace(/^\$ /, "$")))];
}

const factKey = (f: string) => f.replace(/[\s,]/g, "").replace(/s$/, "").replace(/(minute|min|hour|hr|day|week|month|year)s?$/, "$1");

// Facts said by the client's people (or docs) that appear nowhere in the mold.
export function missingFacts(mold: Mold, ev: Evidence): { fact: string; ref: string; context: string }[] {
  const moldText = JSON.stringify({ r: mold.rules, w: mold.work, s: mold.success, d: mold.defaults, p: mold.replies }).toLowerCase();
  const have = new Set(factsIn(moldText).map(factKey));
  const out: { fact: string; ref: string; context: string }[] = [];
  const seen = new Set<string>();
  const items = [...ev.answers.map((a) => ({ ref: a.id, text: a.answer })), ...ev.docs.map((d) => ({ ref: d.id, text: d.text }))];
  for (const it of items) {
    for (const f of factsIn(it.text)) {
      const k = factKey(f);
      if (have.has(k) || seen.has(k)) continue;
      seen.add(k);
      const i = it.text.toLowerCase().indexOf(f.split(" ")[0]);
      out.push({ fact: f, ref: it.ref, context: it.text.slice(Math.max(0, i - 120), i + 120).replace(/\s+/g, " ") });
    }
  }
  return out;
}

// Fills gaps a model may leave so later stages can rely on the shape.
export function normalizeMold(raw: any, base: Pick<Mold, "product_id" | "client_name" | "mold_version" | "request" | "people" | "sources">): Mold {
  const arr = (v: any) => (Array.isArray(v) ? v : []);
  const src = (s: any): Source | null =>
    s && typeof s === "object" && s.kind ? { kind: s.kind, ref: String(s.ref ?? ""), ...(s.quote ? { quote: String(s.quote) } : {}) } : null;
  const rules: Rule[] = arr(raw?.rules).map((r: any, i: number) => ({
    id: String(r?.id ?? `R${i + 1}`),
    text: String(r?.text ?? ""),
    category: (r?.category ?? "other") as RuleCategory,
    applies_to: arr(r?.applies_to).map(String).length ? arr(r?.applies_to).map(String) : ["all"],
    source: src(r?.source) ?? { kind: "answer", ref: "" },
  })).filter((r: Rule) => r.text);
  return {
    format: "mold/2",
    ...base,
    created_at: new Date().toISOString(),
    summary: String(raw?.summary ?? ""),
    success: arr(raw?.success).map((s: any) => ({ text: String(s?.text ?? s), source: src(s?.source) })),
    services: arr(raw?.services).map((s: any) => ({ tool: String(s?.tool ?? ""), purpose: String(s?.purpose ?? "") })).filter((s: any) => s.tool),
    work: arr(raw?.work).map((w: any) => ({ kind: String(w?.kind ?? ""), description: String(w?.description ?? ""), payload: arr(w?.payload).map(String), steps: arr(w?.steps).map(String), source: src(w?.source) })).filter((w: WorkKind) => w.kind),
    rules,
    replies: { style: String(raw?.replies?.style ?? ""), signature: raw?.replies?.signature ? String(raw.replies.signature) : null, source: src(raw?.replies?.source) },
    defaults: arr(raw?.defaults).map((d: any, i: number) => ({ id: String(d?.id ?? `D${i + 1}`), decision: String(d?.decision ?? d), reason: String(d?.reason ?? ""), confirm_with: String(d?.confirm_with ?? "the client") })),
    open_questions: arr(raw?.open_questions).map(String),
  };
}
