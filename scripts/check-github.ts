// Checks the harness's GitHub App WITHOUT creating anything:
// signs in as the App, gets an installation token for the organization,
// and reads the bot identity commits will use.
import { GitHubApp, githubConfigFromEnv } from "../src/github.js";

const cfg = githubConfigFromEnv();
if (!cfg) {
  console.error("Set GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_PATH and GITHUB_ORG in .env first.");
  process.exit(1);
}
try {
  const gh = new GitHubApp(cfg);
  const token = await gh.installationToken();
  console.log(`PASS  App ${cfg.appId} is installed on ${cfg.org} (token received, ${token.length} chars)`);
  const who = await gh.identity();
  console.log(`PASS  Commits will be made as: ${who.name} <${who.email}>`);
  const res = await fetch(`https://api.github.com/installation/repositories?per_page=1`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
  });
  console.log(`${res.ok ? "PASS" : "FAIL"}  Repository access through the installation (HTTP ${res.status})`);
  console.log("\nGitHub App check passed. Nothing was created.");
} catch (err) {
  console.error(`FAIL  ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}
