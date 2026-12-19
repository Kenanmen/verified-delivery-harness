// The arbiter: a third model, neither the builder's nor the examiner's.
//  1. Before any code is written, it reviews each check against the rules it
//     claims to test. A check it finds wrong goes back to the EXAMINER to fix.
//  2. During the gate, when a check keeps failing, it decides whether the app or
//     the check is wrong. Only the examiner ever changes a check; the builder
//     never sees one. Every verdict is recorded.
import { extractJson, type Models } from "./models.js";
import type { Mold } from "./mold.js";
import type { Check } from "../checks/gate/runner.js";

const SYSTEM = `You are an independent reviewer in a software factory. You judge whether acceptance checks follow from the client's rules. You are strict and fair: a check is wrong only if what it expects contradicts the rules, demands something the rules do not require, or uses data that cannot be right. Demanding exact wording the rules do not fix, a particular read call, or an idempotency key value is demanding something the rules do not require. Missing detail is not wrong. Statuses follow the Factory contract: "handled" = finished, "deferred" = accepted and will finish later (waiting for an approval or the customer), "rejected" = cannot be done. Answer only with JSON.`;

const rulesFor = (mold: Mold, ids: string[]) =>
  mold.rules.filter((r) => ids.includes(r.id)).map((r) => `${r.id}: ${r.text}`).join("\n") || "(no rule ids given)";

export async function reviewChecks(args: { mold: Mold; checks: Check[]; models: Models; record: (e: Record<string, unknown>) => Promise<void> }) {
  const wrong: { id: string; problem: string }[] = [];
  let tokens = 0, model = "none";
  for (let i = 0; i < args.checks.length; i += 6) {
    const batch = args.checks.slice(i, i + 6);
    try {
      const r = await args.models.chat({
        role: "arbiter",
        label: `arbiter review ${i / 6 + 1}`,
        json: true,
        maxTokens: 2000,
        messages: [
          { role: "system", content: SYSTEM },
          {
            role: "user",
            content:
              `All rules:\n${args.mold.rules.map((r) => `${r.id}: ${r.text}`).join("\n")}\n\nDefaults (assumed):\n${args.mold.defaults.map((d) => d.decision).join("\n")}\n\n` +
              `Checks to review (world = what the client's systems return; expect = what the app must or must not do):\n${batch.map((c) => JSON.stringify(c)).join("\n")}\n\n` +
              `For each check: does every expectation follow from the rules it names (and the facts in its world)? Check amounts and dates by working them out.\nJSON: {"verdicts":[{"id":"...","ok":true|false,"problem":"what is wrong, if anything"}]}`,
          },
        ],
      });
      tokens += r.tokens_in + r.tokens_out;
      model = `${r.provider}:${r.model}`;
      for (const v of extractJson<any>(r.text)?.verdicts ?? []) if (v && v.ok === false && batch.some((c) => c.id === v.id)) wrong.push({ id: String(v.id), problem: String(v.problem ?? "") });
    } catch (err) {
      await args.record({ type: "arbiter_review_failed", error: String(err).slice(0, 300) });
    }
  }
  await args.record({ type: "arbiter_review", checks: args.checks.length, wrong });
  return { wrong, tokens, model };
}

export async function judgeDispute(args: { mold: Mold; check: Check; failures: string[]; trace?: string; models: Models }) {
  const r = await args.models.chat({
    role: "arbiter",
    label: `arbiter dispute ${args.check.id}`,
    json: true,
    maxTokens: 1500,
    messages: [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content:
          `Rules this check tests:\n${rulesFor(args.mold, args.check.rules)}\n\nOther rules:\n${args.mold.rules.filter((r) => !args.check.rules.includes(r.id)).map((r) => `${r.id}: ${r.text}`).join("\n")}\n\n` +
          `The check:\n${JSON.stringify(args.check)}\n\nThe app failed it, again after a fix:\n${args.failures.join("\n")}\n\n` +
          (args.trace ? `What the app actually did (each call with its answer, then its status):\n${args.trace}\n\n` : "") +
          `Who is wrong by the rules: the app ("app_wrong") or the check ("check_wrong")? JSON: {"verdict":"app_wrong|check_wrong","reason":"..."}`,
      },
    ],
  });
  const j = extractJson<any>(r.text);
  return { verdict: j?.verdict === "check_wrong" ? ("check_wrong" as const) : ("app_wrong" as const), reason: String(j?.reason ?? ""), tokens: r.tokens_in + r.tokens_out, model: `${r.provider}:${r.model}` };
}
