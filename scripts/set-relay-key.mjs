// Saves the Sim Hours relay key from the clipboard into .env, without the key
// ever being shown, typed or pasted anywhere else.
// Use: press "Copy" next to the relay key in Sim Hours, then type: npm run relay-key
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const key = execSync("pbpaste", { encoding: "utf8" }).trim();
if (!/^swrelay\.v1\.[A-Za-z0-9._-]{20,}$/.test(key)) {
  console.error("The clipboard does not hold a relay key (it should start with swrelay.v1.).");
  console.error("Press Copy next to the relay key in Sim Hours, then run this again without copying anything else.");
  process.exit(1);
}
const lines = existsSync(".env") ? readFileSync(".env", "utf8").split("\n").filter((l) => !l.startsWith("SIMHOURS_RELAY_KEY=")) : [];
while (lines.length && lines[lines.length - 1] === "") lines.pop();
lines.push(`SIMHOURS_RELAY_KEY=${key}`, "");
writeFileSync(".env", lines.join("\n"));
console.log(`Relay key saved to .env (${key.length} characters). Restart the harness: Ctrl+C, then npm run dev.`);
