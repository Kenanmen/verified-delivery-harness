// The examiner checks a BUILT product: CHECK_TARGET is the build folder
// (with src/ and mold.json). Without it, the template itself is checked.
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type * as DecideMod from "../../templates/refund-desk/src/decide.js";
import type * as ReaderMod from "../../templates/refund-desk/src/reader.js";
import type * as AppMod from "../../templates/refund-desk/src/app.js";
import type { Policy } from "../../templates/refund-desk/src/policy.js";

const root = process.env.CHECK_TARGET ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../templates/refund-desk");
const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(path.join(root, "src", file)).href)) as T;

export const decideMod = await load<typeof DecideMod>("decide.ts");
export const readerMod = await load<typeof ReaderMod>("reader.ts");
export const appMod = await load<typeof AppMod>("app.ts");

// The policy the build was made with (from its mold), or the template's version 1.
export const policy: Policy = (() => {
  try {
    return JSON.parse(readFileSync(path.join(root, "mold.json"), "utf8")).policy as Policy;
  } catch {
    return { version: "policy-v1", refundWindowDays: 30, holidayWindow: null, lateWindowEndDay: 60, lateCreditBonusPct: 0,
      defectCoverDays: 365, labelFee: 8, incompleteDeductionPct: 15, approvalLimit: 250, maxReturnsIn90Days: 3,
      approvalChannel: "#refund-approvals", signature: "Halden Trail Support" };
  }
})();
export const target = root;
