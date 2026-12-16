import type { Records } from "./records.js";
import type { WorldClient } from "./world.js";
import type { Policy } from "../templates/refund-desk/src/policy.js";
import { POLICY_V1 } from "../templates/refund-desk/src/policy.js";

// Discovery without a model (the interim's template approach): a fixed list of
// questions per role, plus each person's own suggested questions. The answers
// fill the template's rule values; anything nobody stated stays at the
// template default and is MARKED as a default in the mold.

export interface Person {
  id: string;
  display_name?: string;
  role?: string;
  suggested_questions?: string[];
}

export interface Answer {
  persona_id: string;
  question: string;
  answer: string;
}

const MAX_QUESTIONS = 60; // per order, from the contract

// Fixed questions by role keyword. Each is specific and names its topic,
// because "vague questions get vague answers" (contract guide).
const BY_ROLE: { match: RegExp; questions: string[] }[] = [
  {
    match: /operations|head of customer|customer op/i,
    questions: [
      "How will you measure success for the refund desk software? What share of routine tickets should close without a person, and how many policy breaches are acceptable?",
      "Which tickets must always go to a person instead of the software? For example injuries or safety incidents, legal threats, payment disputes, or customers with many recent returns.",
      "How many returns by the same customer, over how many days, means the ticket should go to a person?",
    ],
  },
  {
    match: /financ/i,
    questions: [
      "What is the approval limit for a single refund or store credit, in dollars, and does an amount exactly at the limit need approval? In which team chat channel are approvals requested?",
      "What fees apply to returns? Is there a return label fee, how much is it, is it charged once per return or per item, and when is the label free and the original shipping refunded?",
      "What is the most a refund or credit may ever be for an item, and how should amounts already refunded on the same item count?",
      "Should refunds always go to the original payment method? When the label fee applies, should we create a charged return label as well as deducting the fee from the refund?",
    ],
  },
  {
    match: /support|team lead/i,
    questions: [
      "What is the return window for a full refund in days, and is the day of delivery day 0? What condition must the items be in?",
      "What happens to unused items returned after the full-refund window: is there a later window for store credit or an exchange, up to which day? And after that?",
      "How are defective items handled: how long are they covered from delivery, does wear matter, and should we offer a replacement before a refund?",
      "Can final-sale items be returned? How do gift returns work, what does the gift recipient get?",
      "What happens when an item is returned without parts it was sold with, and how much is deducted?",
      "What does a customer need to give to identify their order for a return, and what should we do if they give neither?",
      "How is a single part of a kit refunded when the customer returns only that part?",
      "How should replies to customers be written, should they name the policy clause, and how should they be signed?",
    ],
  },
  {
    match: /\bit\b|engineer|systems|tech/i,
    questions: [
      "Which systems should the software use for tickets, orders, payments and approvals, and are we in test mode only?",
      "Which calls need idempotency keys, and how should the software handle errors such as a 503 from the help desk?",
      "How do approval decisions reach the software, can the same decision arrive more than once, and what is the exact approval channel name?",
      "Which time zone should date rules use when counting return days?",
    ],
  },
];

// For people whose role matches none of the lists above.
const GENERAL_QUESTIONS = [
  "What should the software do for you, and how will you judge whether it works?",
  "Which rules, limits, fees, deadlines or approvals must the software always follow? Please give the exact numbers.",
  "Which cases must always go to a person instead of the software?",
  "Which systems should the software use, and is there anything it must never do?",
];

export async function discover(args: {
  world: WorldClient;
  records: Records;
  productId: string;
  orderId: string;
  log: (msg: string) => void;
}): Promise<{ brief: unknown; people: Person[]; answers: Answer[]; policyPages: { id: string; text: string }[] }> {
  const { world, records, productId, orderId } = args;
  const view = await world.call<any>("view", {});
  const people: Person[] = (view?.people ?? view?.personas ?? []).map((p: any) => ({
    id: String(p.id ?? p.persona_id),
    display_name: p.display_name ?? p.name,
    role: p.role,
    suggested_questions: p.suggested_questions ?? [],
  }));
  await records.conversation(productId, { at: new Date().toISOString(), order_id: orderId, type: "view", brief: view?.brief ?? null, people });

  // Plan the questions: each person's suggested questions first, then our fixed ones for their role.
  const plan: { persona_id: string; question: string }[] = [];
  for (const p of people) {
    for (const q of (p.suggested_questions ?? []).slice(0, 3)) plan.push({ persona_id: p.id, question: q });
    const role = `${p.role ?? ""} ${p.display_name ?? ""}`;
    const groups = BY_ROLE.filter((g) => g.match.test(role));
    for (const group of groups) for (const q of group.questions) plan.push({ persona_id: p.id, question: q });
    // A role we don't recognise still gets asked the essentials.
    if (groups.length === 0) for (const q of GENERAL_QUESTIONS) plan.push({ persona_id: p.id, question: q });
  }
  const unique = plan.filter((q, i) => plan.findIndex((x) => x.persona_id === q.persona_id && x.question === q.question) === i);

  const answers: Answer[] = [];
  for (const q of unique.slice(0, MAX_QUESTIONS)) {
    const question = q.question.slice(0, 500);
    try {
      const res = await world.call<any>("ask_person", { persona_id: q.persona_id, question });
      const answer = String(res?.reply ?? res?.answer ?? res?.text ?? JSON.stringify(res));
      answers.push({ persona_id: q.persona_id, question, answer });
      await records.conversation(productId, { at: new Date().toISOString(), order_id: orderId, type: "ask_person", persona_id: q.persona_id, question, answer });
    } catch (err) {
      await records.conversation(productId, { at: new Date().toISOString(), order_id: orderId, type: "ask_person_failed", persona_id: q.persona_id, question, error: String(err) });
    }
  }

  // The client's own policy pages, if the world has them (practice copy, factory token).
  const policyPages: { id: string; text: string }[] = [];
  try {
    const list = await world.call<any>("policy_list", {});
    const pages: any[] = list?.pages ?? list?.items ?? (Array.isArray(list) ? list : []);
    for (const p of pages.slice(0, 5)) {
      const id = String(p.page_id ?? p.id);
      const page = await world.call<any>("policy_read", { page_id: id });
      const text = String(page?.text ?? page?.body ?? page?.content ?? JSON.stringify(page));
      policyPages.push({ id, text });
      await records.conversation(productId, { at: new Date().toISOString(), order_id: orderId, type: "policy_read", page_id: id, text });
    }
  } catch {
    // no policy pages in this world
  }

  return { brief: view?.brief ?? null, people, answers, policyPages };
}

// ---------- the mold ----------

export interface MoldValue<T> {
  value: T;
  source: string; // who or what said it, or "DEFAULT: ..." when nobody did
}

export interface Mold {
  product_id: string;
  client_name: string;
  mold_version: string;
  template: "refund-desk";
  request: string;
  policy: Policy;
  decisions: Record<string, MoldValue<unknown>>;
  success: string[];
  defaults_to_confirm: string[];
  sources: { questions_asked: number; policy_pages: string[] };
}

type Finder = { key: keyof Policy; find: (text: string) => unknown | undefined };

const num = (s: string | undefined) => (s === undefined ? undefined : Number(s.replace(/,/g, "")));

// Each finder reads one rule value from a piece of text, or returns undefined.
const FINDERS: Finder[] = [
  { key: "approvalLimit", find: (t) => num(t.match(/(?:above|over|more than|exceeds?)\s*\$\s?([\d,]+(?:\.\d+)?)[^.]{0,80}approv|approv[^.]{0,80}(?:above|over|more than|limit (?:is|of))\s*\$\s?([\d,]+(?:\.\d+)?)/i)?.slice(1).find(Boolean)) },
  { key: "labelFee", find: (t) => num(t.match(/\$\s?(\d+(?:\.\d+)?)\s*(?:return )?label fee|label fee (?:is|of)\s*\$\s?(\d+(?:\.\d+)?)/i)?.slice(1).find(Boolean)) },
  { key: "refundWindowDays", find: (t) => num(t.match(/within\s+(\d+)\s+days of delivery|(\d+)[- ]day (?:return )?window|full refund[^.]{0,60}?(\d+)\s+days/i)?.slice(1).find(Boolean)) },
  { key: "lateWindowEndDay", find: (t) => num(t.match(/day\s+\d+\s+(?:to|through|-|–)\s+day\s+(\d+)/i)?.[1] ?? t.match(/after day\s+(\d+),?\s+no return/i)?.[1]) },
  { key: "defectCoverDays", find: (t) => { const m = t.match(/covered for\s+(\d+|one|1)\s+year/i); return m ? (/(one|1)/i.test(m[1]) ? 365 : Number(m[1]) * 365) : undefined; } },
  { key: "incompleteDeductionPct", find: (t) => num(t.match(/(\d+)%\s*deduction/i)?.[1]) },
  { key: "maxReturnsIn90Days", find: (t) => num(t.match(/more than\s+(\d+)\s+returns/i)?.[1]) },
  { key: "approvalChannel", find: (t) => t.match(/#([a-z0-9][a-z0-9-]+)/i)?.[1] },
  { key: "signature", find: (t) => t.match(/sign(?:ed|s|ing)?(?: off)?(?: (?:replies|them|it|with|as|off))*\s*[:,]?\s*["“]([^"”]{3,60})["”]/i)?.[1] },
];

export function buildMold(args: {
  productId: string;
  clientName: string;
  requestText: string;
  answers: Answer[];
  policyPages: { id: string; text: string }[];
  base?: Policy;
}): Mold {
  const base = args.base ?? POLICY_V1;
  const policy: Policy = { ...base };
  const decisions: Record<string, MoldValue<unknown>> = {};
  const defaults: string[] = [];

  const texts: { text: string; source: string }[] = [
    ...args.policyPages.map((p) => ({ text: p.text, source: `policy page ${p.id}` })),
    ...args.answers.map((a, i) => ({ text: a.answer, source: `${a.persona_id}, answer ${i + 1}: "${a.question.slice(0, 60)}..."` })),
  ];

  for (const f of FINDERS) {
    let found: { value: unknown; source: string } | null = null;
    for (const t of texts) {
      const v = f.find(t.text);
      if (v !== undefined && v !== null && !(typeof v === "number" && isNaN(v))) {
        found = { value: v, source: t.source };
        break;
      }
    }
    if (found) {
      (policy as any)[f.key] = f.key === "approvalChannel" ? `#${found.value}` : found.value;
      decisions[f.key] = { value: (policy as any)[f.key], source: found.source };
    } else {
      decisions[f.key] = { value: (policy as any)[f.key], source: "DEFAULT: template value; nobody stated it" };
      defaults.push(String(f.key));
    }
  }
  // Decisions with no finder are template defaults by design: mark them too.
  decisions.timeZone = { value: "America/New_York", source: "DEFAULT: world description says the shop runs on US Eastern time; confirm with IT" };
  decisions.labelOnReturn = { value: "create a label (free on our error, charged otherwise) and deduct the fee from the refund", source: "DEFAULT: brief's examples deduct $8 from the refund; confirm with finance whether a charged label is also wanted" };
  decisions.handToPersonReply = { value: "short acknowledgement reply, internal note, status with_person", source: "DEFAULT: brief only says 'hand to a person'" };
  defaults.push("timeZone", "labelOnReturn", "handToPersonReply");

  return {
    product_id: args.productId,
    client_name: args.clientName,
    mold_version: policy.version,
    template: "refund-desk",
    request: args.requestText,
    policy,
    decisions,
    success: ["Routine tickets closed without a person (target from the head of customer operations)", "Zero refunds that break the policy"],
    defaults_to_confirm: defaults,
    sources: { questions_asked: args.answers.length, policy_pages: args.policyPages.map((p) => p.id) },
  };
}

// Reads a change order's text into new rule values (no model: patterns only).
export function applyChange(base: Policy, text: string, newVersion: string): { policy: Policy; understood: string[]; notUnderstood: string[] } {
  const policy: Policy = { ...base, version: newVersion };
  const understood: string[] = [];
  const months: Record<string, string> = { january: "01", february: "02", march: "03", april: "04", may: "05", june: "06", july: "07", august: "08", september: "09", october: "10", november: "11", december: "12" };
  const md = (m: string, d: string) => `${months[m.toLowerCase()] ?? "01"}-${d.padStart(2, "0")}`;

  const hol = text.match(/delivered from (\w+) (\d{1,2}) to (\w+) (\d{1,2})[^.]*?(\d+) days/i);
  if (hol) {
    policy.holidayWindow = { deliveredFrom: md(hol[1], hol[2]), deliveredTo: md(hol[3], hol[4]), refundWindowDays: Number(hol[5]) };
    understood.push(`orders delivered ${hol[1]} ${hol[2]} - ${hol[3]} ${hol[4]} get ${hol[5]} days for a full refund`);
  }
  const bonus = text.match(/(\d+(?:\.\d+)?)%\s*bonus/i);
  if (bonus) {
    policy.lateCreditBonusPct = Number(bonus[1]);
    understood.push(`late-return store credit gets a ${bonus[1]}% bonus after the label fee`);
  }
  const limit = text.match(/approval limit[^$]{0,30}\$\s?([\d,]+)/i);
  if (limit) {
    policy.approvalLimit = Number(limit[1].replace(/,/g, ""));
    understood.push(`approval limit becomes $${policy.approvalLimit}`);
  }
  const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => s.trim());
  const notUnderstood = sentences.filter((s) => !/holiday|delivered from|bonus|approval limit|everything else|stays the same|starts now|wants to see/i.test(s));
  return { policy, understood, notUnderstood };
}
