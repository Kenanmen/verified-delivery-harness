// Plays Sim Hours over HTTPS: an MCP client that signs every request with
// Standard Webhooks headers, as the Factory contract v1 guide describes.
import { randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport, type FetchLike } from "@modelcontextprotocol/client";
import { signMessage } from "../src/auth.js";

export const frontDoorUrl = new URL(process.env.FRONT_DOOR_URL ?? "http://localhost:3000/mcp");

export function getSecret(): string {
  const secret = process.env.SIMHOURS_SIGNING_SECRET;
  if (!secret) throw new Error("Set SIMHOURS_SIGNING_SECRET (same value as the server).");
  return secret;
}

export function signedHeaders(secret: string, body: string, webhookId = `msg_${randomUUID()}`, t = Math.floor(Date.now() / 1000)) {
  return { "webhook-id": webhookId, "webhook-timestamp": String(t), "webhook-signature": signMessage(secret, webhookId, t, body) };
}

// Adds the three signing headers to each request the MCP client sends.
export function signingFetch(secret: string): FetchLike {
  return async (url, init) => {
    const body = init?.body ?? "";
    if (typeof body !== "string") throw new Error("Expected a string body to sign.");
    const headers = new Headers(init?.headers);
    for (const [k, v] of Object.entries(signedHeaders(secret, body))) headers.set(k, v);
    return fetch(url, { ...init, headers });
  };
}

export async function connect(url: URL = frontDoorUrl): Promise<Client> {
  const client = new Client({ name: "fake-sim-hours", version: "0.0.2" });
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: signingFetch(getSecret()) }));
  return client;
}
