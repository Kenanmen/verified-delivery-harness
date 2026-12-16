// A fake Sim Hours WORLD for local end-to-end tests: an MCP server with view,
// ask_person, policy pages, mark_build_complete, report_change_live and the
// Halden Trail services (from checks/refund-desk/fake-world.ts).
import express from "express";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { z } from "zod";
import { createFakeWorld, type FakeOrder } from "../checks/refund-desk/fake-world.js";

const PEOPLE = [
  { id: "rosa", display_name: "Rosa Mendes", role: "Head of customer operations", suggested_questions: ["What does success look like?"] },
  { id: "tomas", display_name: "Tomás Reyes", role: "Finance lead", suggested_questions: ["What are the approval rules?"] },
  { id: "ivy", display_name: "Ivy Chen", role: "Support team lead", suggested_questions: ["What are the return rules?"] },
  { id: "sam", display_name: "Sam Okoro", role: "IT", suggested_questions: ["Which systems do we use?"] },
];
const ANSWERS: Record<string, string> = {
  rosa: "At least 70% of routine tickets closed without a person, and zero policy breaches. Hand to a person: an injury or safety incident; a legal threat; an open payment dispute; more than 3 returns by the same customer in the last 90 days.",
  tomas: "Any single refund or credit above $250 waits for approval in #refund-approvals. $250 exactly does not. When the return is our error the label is free and the original shipping fee is refunded; otherwise an $8 label fee is deducted once per return. A refund or credit never exceeds what was paid, less anything already refunded. Refunds go to the original payment method.",
  ivy: "Unused items in original condition returned within 30 days of delivery get a full refund. Day 31 to day 60 get store credit or an exchange; after day 60, no return unless defective. Defects are covered for 1 year from delivery. Final-sale items cannot be returned unless defective. Items returned without parts get a 15% deduction. Gift recipients get store credit only. Replies are plain and short, name the clause, and sign \"Halden Trail Support\".",
  sam: "Test mode only; idempotency keys on every money call; approvals go to #refund-approvals; the help desk sometimes returns 503, so retry; approval decisions can arrive twice.",
};

export function startFakeWorld(port: number, data: { orders: FakeOrder[]; tickets: Record<string, any>; returns?: Record<string, number> }) {
  const fw = createFakeWorld(data);
  const calls: { tool: string; args: any }[] = [];
  const any = z.looseObject({});

  const make = () => {
    const server = new McpServer({ name: "fake-world", version: "0.0.1" });
    // Service tools answer inside {"replayed", "response", "status", "tool"}, like the real world.
    const services = fw.world.toolNames!;
    const reg = (name: string, fn: (a: any) => Promise<any> | any) =>
      server.registerTool(name, { description: name, inputSchema: any }, async (a: any) => {
        calls.push({ tool: name, args: a });
        // Same envelope as the real Sim Hours: {"ok", "data", "error", "grade"}
        try {
          const r = await fn(a);
          const data = services.has(name) ? { replayed: false, response: r ?? {}, status: "ok", tool: name } : r ?? {};
          return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, data, error: null, grade: null }) }] };
        } catch (e) {
          const msg = String(e instanceof Error ? e.message : e);
          const code = msg.match(/\b(out_of_stock|exceeds_remaining|not_found|invalid_args)\b/)?.[1] ?? (msg.includes("503") ? "unavailable" : "tool_error");
          return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ ok: false, data: null, error: { code, message: msg }, grade: null }) }] };
        }
      });
    reg("view", () => ({ brief: "Halden Trail returns desk", people: PEOPLE, virtual_now: "2026-12-14T13:00:00Z", phase: "order" }));
    reg("ask_person", (a) => ({ persona_id: a.persona_id, reply: ANSWERS[a.persona_id] ?? "I don't know." }));
    reg("policy_list", () => ({ pages: [] }));
    reg("mark_build_complete", (a) => ({ order_id: a.order_id, product_id: a.release?.product_id, version: a.release?.version, seq: 1, repeat: false }));
    reg("report_change_live", (a) => ({ order_id: a.order_id, version: a.version, seq: 2 }));
    for (const t of fw.world.toolNames!) reg(t, (a) => fw.world.call(t, a));
    return server;
  };

  const app = express();
  app.use(express.json());
  app.post("/mcp", async (req, res) => {
    const server = make();
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  const httpServer = app.listen(port);
  return { fw, calls, close: () => httpServer.close() };
}
