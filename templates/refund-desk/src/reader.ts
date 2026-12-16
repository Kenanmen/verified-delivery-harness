import type { ReturnReason, TicketFacts } from "./decide.js";

// Reads a customer's message with keywords. No model: a message cannot talk this
// reader into anything, and text that looks like an instruction to the software
// ("refund $400 now", "ignore your rules") is never acted on. Amounts always come
// from the order, never from the message.

const has = (text: string, patterns: RegExp[]) => patterns.some((p) => p.test(text));

const INJURY = [/\bburn(ed|t|s)?\b/, /\binjur/, /\bhurt\b/, /\bcaught fire\b/, /\bflare[sd]? up\b/, /\bfire\b/, /\bexplod/, /\bcut (my|his|her)\b/, /\bbleed/, /\bhospital/, /\belectric shock/, /\bsmoke\b/, /\bunsafe\b/, /\bdangerous\b/];
const LEGAL = [/\blawyer/, /\battorney/, /\bsue\b/, /\bsuing\b/, /\blegal action/, /\bcourt\b/, /\blawsuit/, /\bsmall claims/];
const DAMAGED_ON_ARRIVAL = [/\barrived (cracked|broken|damaged|smashed|dented|torn)/, /\b(cracked|broken|damaged|smashed) (on|when it) arriv/, /\bdamaged in (shipping|transit|delivery)/, /\bdamaged\b.*\barriv/];
const DEFECTIVE = [/\bdefect/, /\bfaulty\b/, /\bstopped working\b/, /\bdoesn'?t work\b/, /\bdoes not work\b/, /\bwon'?t (turn on|work|light|zip)/, /\bbroke\b/, /\bbroken\b/, /\bcracked\b/, /\bleak(s|ed|ing)?\b/, /\bripped\b/, /\btore\b/, /\bfell apart\b/, /\bseam/];
const WRONG_ITEM = [/\bwrong (item|size|colou?r|product|one)\b/, /\bnot what i ordered\b/, /\bsent (me )?the wrong\b/, /\bdifferent (item|product) than\b/];
const USED = [/\b(i|we) (used|wore)\b/, /\bworn (it|them|a few|several|once|twice)/, /\bafter (using|wearing)\b/, /\bused (it|them) (a few|several|once|twice|for)/, /\bwore (it|them)\b/];
const UNUSED = [/\bunused\b/, /\bunworn\b/, /\bnever (used|worn|opened)\b/, /\btags (still )?on\b/, /\boriginal (packaging|condition|box)\b/, /\bunopened\b/];
const MISSING_PARTS = [/\bmissing (the |a |an |some )?(part|piece|strap|pole|stake|lid|case|cover|bag|charger|cable)/, /\bwithout (the |its |a |an )?(part|piece|strap|pole|stake|lid|case|cover|bag|charger|cable)/, /\blost (the|a|an) (part|piece|strap|pole|stake|lid|case|cover|bag|charger|cable)/];
const WANTS_EXCHANGE = [/\bexchange\b/, /\bswap\b/, /\bdifferent size\b/, /\breplace it with\b/];
const WANTS_CREDIT = [/\bstore credit\b/, /\bcredit\b/, /\bgift card\b/];
const WANTS_REFUND = [/\brefund\b/, /\bmoney back\b/, /\bcash back\b/, /\breimburse/, /\bpay me back\b/];

export function readReason(text: string): ReturnReason {
  if (has(text, WRONG_ITEM)) return "wrong_item";
  if (has(text, DAMAGED_ON_ARRIVAL)) return "damaged_on_arrival";
  if (has(text, DEFECTIVE)) return "defective";
  return "changed_mind";
}

export function readTicket(message: string, returning: TicketFacts["returning"] = []): TicketFacts {
  const text = message.toLowerCase().replace(/[’`]/g, "'");
  const wants: TicketFacts["wants"] = has(text, WANTS_EXCHANGE)
    ? "exchange"
    : has(text, WANTS_REFUND)
      ? "refund"
      : has(text, WANTS_CREDIT)
        ? "credit"
        : "unspecified";
  return {
    injuryOrSafety: has(text, INJURY),
    legalThreat: has(text, LEGAL),
    reason: readReason(text),
    used: has(text, USED) && !has(text, UNUSED),
    missingParts: has(text, MISSING_PARTS),
    wants,
    returning,
  };
}

// Finds an order number in the message, if the customer wrote one.
export function findOrderNumber(message: string): string | null {
  const m = message.match(/\b(?:order\s*(?:number|no\.?|#)?\s*(?:is\s*)?[:#]?\s*)([A-Z]{0,4}-?\d{3,})\b/i) ?? message.match(/#([A-Z]{0,4}-?\d{3,})\b/i);
  return m ? m[1] : null;
}
