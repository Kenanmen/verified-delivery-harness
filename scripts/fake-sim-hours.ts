// Plays Sim Hours: an MCP client that signs every request like the real one.
import { Client, StreamableHTTPClientTransport, type FetchLike } from "@modelcontextprotocol/client";
import { signBody } from "../src/auth.js";

export const frontDoorUrl = new URL(process.env.FRONT_DOOR_URL ?? "http://localhost:3000/mcp");

export function getSecret(): string {
  const secret = process.env.SIMHOURS_REGISTRATION_SECRET;
  if (!secret) throw new Error("Set SIMHOURS_REGISTRATION_SECRET (same value as the server).");
  return secret;
}

// Adds the two Sim Hours headers to each request the MCP client sends.
export function signingFetch(secret: string): FetchLike {
  return async (url, init) => {
    const body = init?.body ?? "";
    if (typeof body !== "string") throw new Error("Expected a string body to sign.");
    const t = Math.floor(Date.now() / 1000);
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${secret}`);
    headers.set("X-SimHours-Signature", `t=${t},v1=${signBody(secret, t, body)}`);
    return fetch(url, { ...init, headers });
  };
}

export async function connect(): Promise<Client> {
  const client = new Client({ name: "fake-sim-hours", version: "0.0.1" });
  await client.connect(
    new StreamableHTTPClientTransport(frontDoorUrl, { fetch: signingFetch(getSecret()) }),
  );
  return client;
}
