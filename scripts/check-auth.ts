// Sends good and bad requests to the front door and checks which get through
// (Standard Webhooks signing, per the Factory contract v1 guide).
import { signMessage } from "../src/auth.js";
import { frontDoorUrl, getSecret } from "./fake-sim-hours.js";

const secret = getSecret();
const otherSecret = "whsec_" + Buffer.from("not-the-right-secret-123456").toString("base64");
const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
const now = Math.floor(Date.now() / 1000);
const base = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

async function send(name: string, headers: Record<string, string>, sentBody = body) {
  const res = await fetch(frontDoorUrl, { method: "POST", headers: { ...base, ...headers }, body: sentBody });
  return { name, status: res.status };
}
const h = (id: string, t: number, sig: string) => ({ "webhook-id": id, "webhook-timestamp": String(t), "webhook-signature": sig });

const cases = [
  { expect: "rejected", ...(await send("no headers at all", {})) },
  { expect: "rejected", ...(await send("no signature", { "webhook-id": "m1", "webhook-timestamp": String(now) })) },
  { expect: "rejected", ...(await send("signed with wrong secret", h("m2", now, signMessage(otherSecret, "m2", now, body)))) },
  { expect: "rejected", ...(await send("body changed after signing", h("m3", now, signMessage(secret, "m3", now, body)), body.replace("tools/list", "tools/call"))) },
  { expect: "rejected", ...(await send("webhook-id changed after signing", h("m4-other", now, signMessage(secret, "m4", now, body)))) },
  { expect: "rejected", ...(await send("old timestamp (1 hour ago)", h("m5", now - 3600, signMessage(secret, "m5", now - 3600, body)))) },
  { expect: "accepted", ...(await send("correctly signed", h("m6", now, signMessage(secret, "m6", now, body)))) },
  { expect: "accepted", ...(await send("two signatures, one right", h("m7", now, `v1,AAAA ${signMessage(secret, "m7", now, body)}`))) },
  { expect: "accepted", ...(await send("retry: same webhook-id, new time and signature", h("m6", now + 1, signMessage(secret, "m6", now + 1, body)))) },
];

let allPassed = true;
for (const c of cases) {
  const got = c.status === 401 ? "rejected" : "accepted";
  const pass = got === c.expect;
  allPassed &&= pass;
  console.log(`${pass ? "PASS" : "FAIL"}  ${c.name.padEnd(48)} expected ${c.expect}, got HTTP ${c.status}`);
}
console.log(allPassed ? "\nAll auth checks passed." : "\nSome auth checks FAILED.");
process.exit(allPassed ? 0 : 1);
