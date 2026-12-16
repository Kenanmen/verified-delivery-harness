import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";

// The harness's own GitHub identity: a GitHub App installed on an organization.
// It signs a short JWT with the App's private key, swaps it for an installation
// token (valid ~1 hour), and uses that to create repos, issues and push commits.
// Configure with GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_PATH, GITHUB_ORG.

const API = "https://api.github.com";

export interface GitHubConfig {
  appId: string;
  privateKeyPath: string;
  org: string;
}

export function githubConfigFromEnv(): GitHubConfig | null {
  const { GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_PATH, GITHUB_ORG } = process.env;
  if (!GITHUB_APP_ID || !GITHUB_APP_PRIVATE_KEY_PATH || !GITHUB_ORG) return null;
  return { appId: GITHUB_APP_ID, privateKeyPath: GITHUB_APP_PRIVATE_KEY_PATH, org: GITHUB_ORG };
}

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

export class GitHubApp {
  private token: { value: string; expiresAt: number } | null = null;
  private botIdentity: { name: string; email: string } | null = null;

  constructor(private readonly cfg: GitHubConfig) {}

  get org() {
    return this.cfg.org;
  }

  private async jwt(): Promise<string> {
    const key = await readFile(this.cfg.privateKeyPath, "utf8");
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: this.cfg.appId }));
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    return `${header}.${payload}.${b64url(signer.sign(key))}`;
  }

  private async api(method: string, url: string, body?: unknown, auth?: string): Promise<any> {
    const res = await fetch(`${API}${url}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        Authorization: `Bearer ${auth ?? (await this.installationToken())}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`GitHub ${method} ${url}: ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  async installationToken(): Promise<string> {
    if (this.token && this.token.expiresAt - Date.now() > 5 * 60_000) return this.token.value;
    const jwt = await this.jwt();
    const installs: any[] = await this.api("GET", "/app/installations", undefined, jwt);
    const inst = installs.find((i) => i.account?.login?.toLowerCase() === this.cfg.org.toLowerCase());
    if (!inst) throw new Error(`GitHub App is not installed on ${this.cfg.org}`);
    const t = await this.api("POST", `/app/installations/${inst.id}/access_tokens`, {}, jwt);
    this.token = { value: t.token, expiresAt: new Date(t.expires_at).getTime() };
    return t.token;
  }

  // Commits made by the App show as "<slug>[bot]".
  async identity(): Promise<{ name: string; email: string }> {
    if (this.botIdentity) return this.botIdentity;
    const app = await this.api("GET", "/app", undefined, await this.jwt());
    const login = `${app.slug}[bot]`;
    const user = await fetch(`${API}/users/${encodeURIComponent(login)}`).then((r) => r.json()).catch(() => null);
    this.botIdentity = { name: login, email: `${user?.id ?? app.id}+${login}@users.noreply.github.com` };
    return this.botIdentity;
  }

  // Creates the product repo if it doesn't exist yet. Public, so graders can read it;
  // it holds code and the mold only, never tokens.
  async ensureRepo(name: string, description: string): Promise<{ htmlUrl: string; cloneUrl: string }> {
    try {
      const r = await this.api("GET", `/repos/${this.cfg.org}/${name}`);
      return { htmlUrl: r.html_url, cloneUrl: r.clone_url };
    } catch {
      const r = await this.api("POST", `/orgs/${this.cfg.org}/repos`, { name, description, private: false, has_issues: true, auto_init: false });
      return { htmlUrl: r.html_url, cloneUrl: r.clone_url };
    }
  }

  async createIssue(repo: string, title: string, body: string): Promise<number> {
    const r = await this.api("POST", `/repos/${this.cfg.org}/${repo}/issues`, { title, body });
    return r.number as number;
  }

  async closeIssue(repo: string, number: number, comment: string): Promise<void> {
    await this.api("POST", `/repos/${this.cfg.org}/${repo}/issues/${number}/comments`, { body: comment });
    await this.api("PATCH", `/repos/${this.cfg.org}/${repo}/issues/${number}`, { state: "closed" });
  }

  async pushUrl(repo: string): Promise<string> {
    return `https://x-access-token:${await this.installationToken()}@github.com/${this.cfg.org}/${repo}.git`;
  }
}
