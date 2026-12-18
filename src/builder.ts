import { execFile } from "node:child_process";
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { GitHubApp } from "./github.js";
import type { Mold } from "./discovery.js";

const run = promisify(execFile);

// The builder (no model, the interim's template approach): copies the prepared
// refund-desk template into the product's repository and writes the mold the
// harness learned from the client's people. Each build is a commit that names
// its issue and the Sim Hours run, pushed by the harness's GitHub App.

export interface BuildResult {
  buildDir: string;
  commitSha: string;
  repoUrl: string; // "" when GitHub is not configured
  issue: number | null;
}

async function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  const { stdout } = await run("git", args, { cwd, env: { ...process.env, ...env } });
  return stdout.trim();
}

export async function build(args: {
  harnessRoot: string; // where templates/ lives
  workDir: string; // the product's working repo on disk
  mold: Mold;
  version: string;
  runId: string;
  orderId: string;
  changeSummary: string;
  github: GitHubApp | null;
  repoName: string;
}): Promise<BuildResult> {
  const { workDir, mold, version, runId, orderId, github, repoName } = args;
  await mkdir(workDir, { recursive: true });

  // The issue this build answers.
  let issue: number | null = null;
  let repoUrl = "";
  let pushUrl: string | null = null;
  let author = { name: "verified-delivery-harness", email: "harness@localhost" };
  if (github) {
    const repo = await github.ensureRepo(repoName, `${mold.client_name}: built by verified-delivery-harness`);
    repoUrl = repo.htmlUrl;
    pushUrl = await github.pushUrl(repoName);
    author = await github.identity();
    issue = await github.createIssue(
      repoName,
      `Build ${version}: ${args.changeSummary}`,
      `Order \`${orderId}\` in Sim Hours run \`${runId}\`.\n\n${args.changeSummary}\n\nMold version: \`${mold.mold_version}\`. Defaults to confirm: ${mold.defaults_to_confirm.join(", ") || "none"}.`,
    );
  }

  // Lay out the product: template code + this version's mold.
  const templateDir = path.join(args.harnessRoot, "templates", mold.template);
  await cp(path.join(templateDir, "src"), path.join(workDir, "src"), { recursive: true, force: true });
  await writeFile(path.join(workDir, "mold.json"), JSON.stringify(mold, null, 2) + "\n");
  await writeFile(
    path.join(workDir, "README.md"),
    `# ${mold.client_name} refund desk\n\nBuilt by **verified-delivery-harness** from its mold (\`mold.json\`), version ${version}.\n\n` +
      `- \`mold.json\`: what the client's people said, each rule value with its source; defaults are marked \`DEFAULT\`.\n` +
      `- \`src/\`: the refund desk (plain-code decisions: no model decides money).\n\n` +
      `The examiner's checks are kept outside this repository, where the builder cannot read them.\n`,
  );

  // Commit, naming the issue and the run.
  const env = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
  await git(workDir, ["init", "-q", "-b", "main"]).catch(() => git(workDir, ["init", "-q"]));
  await git(workDir, ["add", "-A"]);
  const msg = `Build ${version}: ${args.changeSummary}${issue ? ` (#${issue})` : ""}\n\nSim Hours run: ${runId}\nOrder: ${orderId}${issue ? `\nCloses #${issue}` : ""}`;
  await git(workDir, ["commit", "-q", "--allow-empty", "-m", msg], env);
  const commitSha = await git(workDir, ["rev-parse", "HEAD"]);
  await git(workDir, ["tag", "-f", `v${version}`]);

  if (pushUrl) {
    await git(workDir, ["push", "-q", "-f", pushUrl, "HEAD:main"]);
    await git(workDir, ["push", "-q", "-f", pushUrl, `v${version}`]);
  }
  return { buildDir: workDir, commitSha, repoUrl, issue };
}

// ---------- the generic path: the product's files are already in workDir ----------
// Opens the build's issue, writes the README, and commits mold + code, naming
// the issue and the Sim Hours run; pushed by the harness's GitHub App.
export async function commitProduct(args: {
  workDir: string;
  mold: { client_name: string; mold_version: string; summary: string; rules: { id: string; text: string }[]; defaults: { id: string; decision: string }[] };
  version: string;
  runId: string;
  orderId: string;
  changeSummary: string;
  gateSummary: string;
  github: GitHubApp | null;
  repoName: string;
}): Promise<BuildResult> {
  const { workDir, mold, version, runId, orderId, github, repoName } = args;
  let issue: number | null = null;
  let repoUrl = "";
  let pushUrl: string | null = null;
  let author = { name: "verified-delivery-harness", email: "harness@localhost" };
  if (github) {
    const repo = await github.ensureRepo(repoName, `${mold.client_name}: built by verified-delivery-harness`);
    repoUrl = repo.htmlUrl;
    pushUrl = await github.pushUrl(repoName);
    author = await github.identity();
    issue = await github.createIssue(
      repoName,
      `Build ${version}: ${args.changeSummary}`.slice(0, 250),
      `Order \`${orderId}\` in Sim Hours run \`${runId}\`.\n\n${args.changeSummary}\n\nMold version \`${mold.mold_version}\`: ${mold.rules.length} rules. ` +
        `Defaults to confirm with the client:\n${mold.defaults.map((d) => `- ${d.id}: ${d.decision}`).join("\n") || "- none"}\n\nGate: ${args.gateSummary}`,
    );
  }
  await writeFile(
    path.join(workDir, "README.md"),
    `# ${mold.client_name}\n\n${mold.summary}\n\nBuilt by **verified-delivery-harness**, version ${version}. Nobody wrote or reviewed this code by hand.\n\n` +
      `- \`mold.json\`: what the client's people said: every rule with its source, every default marked with its reason.\n` +
      `- \`src/logic.ts\`: this product's decisions, written by the builder model from the mold.\n` +
      `- \`src/frame.ts\`, \`src/app.ts\`: the harness's frame, the same for every product (exactly-once calls, approvals, webhooks, safe reading of customer text).\n\n` +
      `The examiner's checks are kept outside this repository, where the builder cannot read them. Gate for this version: ${args.gateSummary}\n`,
  );
  const env = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
  await git(workDir, ["init", "-q", "-b", "main"]).catch(() => git(workDir, ["init", "-q"]));
  await git(workDir, ["add", "-A"]);
  const msg = `Build ${version}: ${args.changeSummary}${issue ? ` (#${issue})` : ""}\n\nSim Hours run: ${runId}\nOrder: ${orderId}\nGate: ${args.gateSummary}${issue ? `\nCloses #${issue}` : ""}`;
  await git(workDir, ["commit", "-q", "--allow-empty", "-m", msg], env);
  const commitSha = await git(workDir, ["rev-parse", "HEAD"]);
  await git(workDir, ["tag", "-f", `v${version}`]);
  if (pushUrl) {
    await git(workDir, ["push", "-q", "-f", pushUrl, "HEAD:main"]);
    await git(workDir, ["push", "-q", "-f", pushUrl, `v${version}`]);
  }
  return { buildDir: workDir, commitSha, repoUrl, issue };
}
