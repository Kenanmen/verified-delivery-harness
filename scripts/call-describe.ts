// Calls `describe` the way Sim Hours would: signed.
import { connect } from "./fake-sim-hours.js";

const client = await connect();

const tools = await client.listTools();
console.log("Tools offered:", tools.tools.map((t) => t.name));

const started = Date.now();
const result = await client.callTool({ name: "describe", arguments: {} });
console.log(`describe answered in ${Date.now() - started} ms:`);
console.log(JSON.stringify(result.structuredContent, null, 2));

await client.close();
