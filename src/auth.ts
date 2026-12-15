import { createHmac, timingSafeEqual } from "node:crypto";

// Checks that a request really came from Sim Hours and is fresh (Factory contract v1):
//   Authorization: Bearer <registration secret>
//   X-SimHours-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export interface VerifyInput {
  authorization: string | undefined;
  signature: string | undefined;
  rawBody: Buffer;
  secret: string;
  nowSeconds: number;
  toleranceSeconds: number;
}

// Computes the signature exactly as Sim Hours does.
export function signBody(secret: string, t: number, rawBody: Buffer | string): string {
  return createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest("hex");
}

// Compares two strings in constant time, so an attacker can't guess
// the right value one character at a time by measuring response times.
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function verifySimHoursRequest(input: VerifyInput): VerifyResult {
  // 1. The shared secret.
  if (!input.authorization || !safeEqual(input.authorization, `Bearer ${input.secret}`)) {
    return { ok: false, reason: "missing or wrong bearer secret" };
  }

  // 2. The signature header: "t=<seconds>,v1=<hex>".
  if (!input.signature) {
    return { ok: false, reason: "missing X-SimHours-Signature" };
  }
  const parts = new Map(
    input.signature.split(",").map((part) => {
      const i = part.indexOf("=");
      return [part.slice(0, i).trim(), part.slice(i + 1).trim()] as const;
    }),
  );
  const tText = parts.get("t");
  const v1 = parts.get("v1");
  if (!tText || !/^\d+$/.test(tText) || !v1) {
    return { ok: false, reason: "malformed X-SimHours-Signature" };
  }

  // 3. Freshness: reject old (replayed) or far-future timestamps.
  const t = Number(tText);
  if (Math.abs(input.nowSeconds - t) > input.toleranceSeconds) {
    return { ok: false, reason: `timestamp outside ${input.toleranceSeconds}s window` };
  }

  // 4. The body was signed with the secret and not changed on the way.
  const expected = signBody(input.secret, t, input.rawBody);
  if (!safeEqual(v1, expected)) {
    return { ok: false, reason: "signature mismatch" };
  }

  return { ok: true };
}
