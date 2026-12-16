import { createHmac, timingSafeEqual } from "node:crypto";

// Verifies that an HTTPS call came from Sim Hours and is fresh, per the
// Factory contract v1 guide (Standard Webhooks):
//   webhook-id:        unique id of this message (a retry re-sends the same id)
//   webhook-timestamp: unix seconds when it was sent
//   webhook-signature: "v1,<base64 HMAC-SHA256 of '{id}.{timestamp}.{raw body}'>"
//                      (may hold several space-separated signatures)
// The key is the whsec_ secret: the part after "whsec_", base64-decoded.
// Over the Relay transport nothing is signed; this is for HTTPS only.

export type VerifyResult = { ok: true; webhookId: string } | { ok: false; reason: string };

export interface VerifyInput {
  webhookId: string | undefined;
  webhookTimestamp: string | undefined;
  webhookSignature: string | undefined;
  rawBody: Buffer;
  secret: string; // "whsec_..."
  nowSeconds: number;
  toleranceSeconds: number; // the guide: reject timestamps more than 5 minutes off
}

function keyFrom(secret: string): Buffer {
  return Buffer.from(secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret, "base64");
}

// Computes the signature exactly as Sim Hours does (also used by our test client).
export function signMessage(secret: string, webhookId: string, timestamp: number, rawBody: Buffer | string): string {
  const sig = createHmac("sha256", keyFrom(secret))
    .update(`${webhookId}.${timestamp}.`)
    .update(rawBody)
    .digest("base64");
  return `v1,${sig}`;
}

// Compares in constant time, so response timing can't reveal the right value.
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function verifySimHoursRequest(input: VerifyInput): VerifyResult {
  const { webhookId, webhookTimestamp, webhookSignature } = input;
  if (!webhookId || !webhookTimestamp || !webhookSignature) {
    return { ok: false, reason: "missing webhook-id, webhook-timestamp or webhook-signature" };
  }
  if (!/^\d+$/.test(webhookTimestamp)) return { ok: false, reason: "malformed webhook-timestamp" };

  const t = Number(webhookTimestamp);
  if (Math.abs(input.nowSeconds - t) > input.toleranceSeconds) {
    return { ok: false, reason: `timestamp outside ${input.toleranceSeconds}s window` };
  }

  const expected = signMessage(input.secret, webhookId, t, input.rawBody);
  const matches = webhookSignature
    .split(" ")
    .map((s) => s.trim())
    .filter(Boolean)
    .some((candidate) => safeEqual(candidate, expected));
  if (!matches) return { ok: false, reason: "signature mismatch" };

  return { ok: true, webhookId };
}
