// The examiner's gate run: all refund-desk checks against one build.
// Usage: CHECK_TARGET=<build folder> tsx checks/refund-desk/run.ts
// Exit code 0 only if every suite passes. Each money-moving suite runs twice,
// as the rubric asks, so a flaky result can't slip through.
import { spawnSync } from "node:child_process";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const suites = [
  { file: "examples.test.ts", runs: 2 },
  { file: "reader.test.ts", runs: 1 },
  { file: "app.test.ts", runs: 2 },
];
let ok = true;
for (const s of suites) {
  for (let i = 1; i <= s.runs; i++) {
    const r = spawnSync(process.execPath, [...process.execArgv, path.join(here, s.file)], { encoding: "utf8", env: process.env });
    const last = (r.stdout.trim().split("\n").pop() ?? "").trim();
    console.log(`${r.status === 0 ? "PASS" : "FAIL"}  ${s.file} (run ${i}/${s.runs}): ${last}`);
    if (r.status !== 0) {
      ok = false;
      console.log(r.stdout + r.stderr);
    }
  }
}
console.log(ok ? "GATE: PASS" : "GATE: FAIL");
process.exit(ok ? 0 : 1);
