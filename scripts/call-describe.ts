// Plays Sim Hours: connects to the front door and calls `describe`.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const url = new URL(process.env.FRONT_DOOR_URL ?? "http://localhost:3000/mcp");
const client = new Client({ name: "fake-sim-hours", version: "0.0.1" });
await client.connect(new StreamableHTTPClientTransport(url));

const tools = await client.listTools();
console.log("Tools offered:", tools.tools.map((t) => t.name));

const started = Date.now();
const result = await client.callTool({ name: "describe", arguments: {} });
console.log(`describe answered in ${Date.now() - started} ms:`);
console.log(JSON.stringify(result.structuredContent, null, 2));

await client.close();
