// Sends good and bad requests to the front door and checks which get through.
import { signBody } from "../src/auth.js";
import { frontDoorUrl, getSecret } from "./fake-sim-hours.js";

const secret = getSecret();
const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
const now = Math.floor(Date.now() / 1000);
const baseHeaders = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

async function send(name: string, headers: Record<string, string>, sentBody = body) {
  const res = await fetch(frontDoorUrl, {
    method: "POST",
    headers: { ...baseHeaders, ...headers },
    body: sentBody,
  });
  return { name, status: res.status };
}

const sig = (t: number, b = body, s = secret) => `t=${t},v1=${signBody(s, t, b)}`;

const cases = [
  { expect: "rejected", ...(await send("no headers at all", {})) },
  { expect: "rejected", ...(await send("wrong bearer secret", { Authorization: "Bearer nope", "X-SimHours-Signature": sig(now) })) },
  { expect: "rejected", ...(await send("no signature", { Authorization: `Bearer ${secret}` })) },
  { expect: "rejected", ...(await send("signed with wrong secret", { Authorization: `Bearer ${secret}`, "X-SimHours-Signature": sig(now, body, "wrong") })) },
  { expect: "rejected", ...(await send("body changed after signing", { Authorization: `Bearer ${secret}`, "X-SimHours-Signature": sig(now) }, body.replace("tools/list", "tools/call"))) },
  { expect: "rejected", ...(await send("old timestamp (1 hour ago)", { Authorization: `Bearer ${secret}`, "X-SimHours-Signature": sig(now - 3600) })) },
  { expect: "accepted", ...(await send("correctly signed", { Authorization: `Bearer ${secret}`, "X-SimHours-Signature": sig(now) })) },
];

let allPassed = true;
for (const c of cases) {
  const got = c.status === 401 ? "rejected" : "accepted";
  const pass = got === c.expect;
  allPassed &&= pass;
  console.log(`${pass ? "PASS" : "FAIL"}  ${c.name.padEnd(30)} expected ${c.expect}, got HTTP ${c.status}`);
}
console.log(allPassed ? "\nAll auth checks passed." : "\nSome auth checks FAILED.");
process.exit(allPassed ? 0 : 1);
