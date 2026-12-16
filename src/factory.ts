import { spawn } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "./builder.js";
import type { AppInstance, Deployments } from "./deploy.js";
import { applyChange, buildMold, discover, type Mold } from "./discovery.js";
import type { GitHubApp } from "./github.js";
import type { OrderRecord, OrderStore } from "./orders.js";
import { stage, type Records } from "./records.js";
import { WorldClient } from "./world.js";

// The factory: turns an order into a released, checked, running product.
//   new_product: discover -> mold -> build -> examine (gate) -> deploy -> mark_build_complete
//   change:      read change -> new mold -> build -> examine -> start beside -> switch -> report_change_live
// Work on one product is done in order (a change waits for the first build).

export interface FactoryDeps {
  harnessRoot: string;
  dataDir: string;
  orders: OrderStore;
  records: Records;
  deployments: Deployments;
  github: GitHubApp | null;
  transport: "relay" | "https";
  publicUrl: string | null; // https transport only: where webhooks reach us
}

export class Factory {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly d: FactoryDeps) {}

  private productDir(productId: string) {
    return path.join(this.d.dataDir, "products", productId.replace(/[^A-Za-z0-9._-]/g, "_"));
  }

  // Called by submit_order for a new order: runs it in the background, in order per product.
  start(orderId: string): void {
    void (async () => {
      const order = await this.d.orders.get(orderId);
      if (!order) return;
      const prev = this.queues.get(order.product_id) ?? Promise.resolve();
      const next = prev
        .catch(() => {})
        .then(() => (order.kind === "new_product" ? this.newProduct(order) : this.change(order)))
        .catch(async (err) => {
          console.error(`Order ${orderId} failed:`, err);
          await this.d.orders.update(orderId, { state: "failed", note: String(err instanceof Error ? err.message : err).slice(0, 300) });
          await this.d.records.event({ type: "order_failed", order_id: orderId, error: String(err) });
        });
      this.queues.set(order.product_id, next);
    })();
  }

  // After a restart: bring every product's live version back, with its latest tokens.
  async restore(): Promise<string[]> {
    const all = await this.d.orders.all();
    return this.d.deployments.restore((productId, version, mod) => {
      const orders = all.filter((o) => o.product_id === productId).sort((a, b) => a.received_at.localeCompare(b.received_at));
      const latest = orders[orders.length - 1];
      const releaseDir = path.join(this.productDir(productId), "releases", version);
      let app: AppInstance | null = null;
      const pending = (async () => {
        const mold: Mold = JSON.parse(await readFile(path.join(releaseDir, "mold.json"), "utf8"));
        app = await this.appFor(latest, mold, version, mod);
      })();
      // Deployments.start needs a ready instance: wrap the async creation.
      return {
        version,
        health: async () => (await pending, app !== null),
        handle: async (d) => (await pending, app!.handle(d)),
        handleWebhook: async (ev) => (await pending, app!.handleWebhook(ev)),
        pollPendingApprovals: async () => (await pending, app!.pollPendingApprovals?.()),
      };
    });
  }

  private set(orderId: string, state: OrderRecord["state"], stageName: string | null, note: string) {
    console.log(`[${orderId}] ${state}${stageName ? ` / ${stageName}` : ""}: ${note}`);
    return this.d.orders.update(orderId, { state, stage: stageName, note });
  }

  private factoryWorld(order: OrderRecord) {
    return new WorldClient(order.world.mcp_url, order.world.factory_token, path.join(this.d.records.dir, "world-calls.jsonl"), `factory:${order.order_id}`);
  }

  // A running app for one version, talking to the live services with the app token.
  private async appFor(order: OrderRecord, mold: Mold, version: string, mod: any): Promise<AppInstance> {
    const world = new WorldClient(order.world.mcp_url, order.world.app_token, path.join(this.d.records.dir, "world-calls.jsonl"), `app:${order.product_id}@${version}`);
    const tools = await world.listTools().catch(() => [] as { name: string; inputSchema?: unknown }[]);
    const names = tools.length ? new Set(tools.map((t) => t.name)) : undefined;
    await this.d.records.event({ type: "world_tools", token: "app", product_id: order.product_id, version, tools: tools.map((t) => ({ name: t.name, input: t.inputSchema })) });
    const app = mod.createApp({
      version,
      policy: mold.policy,
      world: Object.assign(world, { toolNames: names }),
      stateDir: path.join(this.productDir(order.product_id), "state"),
    }) as AppInstance;
    return app;
  }

  private async gate(order: OrderRecord, releaseDir: string, version: string): Promise<void> {
    const out = await new Promise<{ code: number; text: string }>((resolve) => {
      const child = spawn(process.execPath, [...process.execArgv, path.join(this.d.harnessRoot, "checks", "refund-desk", "run.ts")], {
        env: { ...process.env, CHECK_TARGET: releaseDir },
      });
      let text = "";
      child.stdout.on("data", (b) => (text += b));
      child.stderr.on("data", (b) => (text += b));
      child.on("close", (code) => resolve({ code: code ?? 1, text }));
    });
    await this.d.records.event({ type: "gate", product_id: order.product_id, order_id: order.order_id, version, passed: out.code === 0, output: out.text.slice(-4000) });
    if (out.code !== 0) throw new Error(`Gate failed for ${version}:\n${out.text.slice(-1500)}`);
  }

  // A frozen copy of one version, so the live version keeps running while the next is built.
  private async snapshot(order: OrderRecord, version: string, workDir: string): Promise<string> {
    const releaseDir = path.join(this.productDir(order.product_id), "releases", version);
    await rm(releaseDir, { recursive: true, force: true });
    await mkdir(releaseDir, { recursive: true });
    await cp(path.join(workDir, "src"), path.join(releaseDir, "src"), { recursive: true });
    await cp(path.join(workDir, "mold.json"), path.join(releaseDir, "mold.json"));
    return releaseDir;
  }

  private release(order: OrderRecord, version: string, b: { commitSha: string; repoUrl: string }, notes: string) {
    const release: Record<string, unknown> = { product_id: order.product_id, version, commit_sha: b.commitSha, notes };
    if (b.repoUrl) release.repo_url = b.repoUrl;
    if (this.d.transport === "https" && this.d.publicUrl) {
      release.webhook_url = `${this.d.publicUrl}/webhooks/${encodeURIComponent(order.product_id)}`;
      release.endpoints = { health: `${this.d.publicUrl}/health` };
    }
    return release;
  }

  private async newProduct(order: OrderRecord): Promise<void> {
    const base = { product_id: order.product_id, order_id: order.order_id, run_id: order.run_id };
    const world = this.factoryWorld(order);
    if (!world.isReal) {
      // Sim Hours' "Check contract" uses a synthetic world: nothing to discover or build.
      await this.set(order.order_id, "live", null, "Synthetic world (contract check): nothing built.");
      return;
    }
    const version = "1.0.0";
    const dir = this.productDir(order.product_id);

    const factoryTools = await world.listTools().catch(() => []);
    await this.d.records.event({ type: "world_tools", token: "factory", product_id: order.product_id, tools: factoryTools.map((t) => ({ name: t.name, input: t.inputSchema })) });

    await this.set(order.order_id, "discovering", "analyse", "Asking the client's people.");
    const found = await stage(this.d.records, base, "discover", "fixed-questions", async () => {
      const r = await discover({ world, records: this.d.records, productId: order.product_id, orderId: order.order_id, log: console.log });
      return { value: r, note: `${r.answers.length} answers from ${r.people.length} people` };
    });
    const mold = await stage(this.d.records, base, "plan", "mold-from-answers", async () => {
      const m = buildMold({ productId: order.product_id, clientName: order.client_name, requestText: order.request_text, answers: found.answers, policyPages: found.policyPages });
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "mold.json"), JSON.stringify(m, null, 2));
      return { value: m, note: `defaults to confirm: ${m.defaults_to_confirm.join(", ")}` };
    });

    await this.set(order.order_id, "building", "implement", "Building version 1.0.0 from the mold.");
    const workDir = path.join(dir, "repo");
    const b = await stage(this.d.records, base, "implement", "template-builder", async () => {
      const r = await build({
        harnessRoot: this.d.harnessRoot, workDir, mold, version, runId: order.run_id, orderId: order.order_id,
        changeSummary: "first build from the client's returns policy", github: this.d.github, repoName: order.product_id,
      });
      return { value: r, commit: r.commitSha, note: r.repoUrl || "no GitHub configured: local repo only" };
    });
    const releaseDir = await this.snapshot(order, version, workDir);

    await this.set(order.order_id, "testing", "evaluate", "Running the examiner's checks.");
    await stage(this.d.records, base, "evaluate", "fixed-checks", async () => {
      await this.gate(order, releaseDir, version);
      return { value: null, commit: b.commitSha, outcome: "passed" };
    });

    await this.set(order.order_id, "deploying", "deploy", "Starting version 1.0.0.");
    await stage(this.d.records, base, "deploy", "local-deploy", async () => {
      const mod = await import(new URL(`file://${path.join(releaseDir, "src", "app.ts")}`).href);
      const app = await this.appFor(order, mold, version, mod);
      await this.d.deployments.start(order.product_id, version, releaseDir, () => app);
      await this.d.deployments.switchTo(order.product_id, version);
      return { value: null, commit: b.commitSha, note: `${version} live` };
    });

    const rel = this.release(order, version, b, `Built from mold ${mold.mold_version}; ${found.answers.length} answers; defaults marked in mold.json.`);
    const done = await world.call("mark_build_complete", { order_id: order.order_id, release: rel });
    await this.d.records.event({ type: "mark_build_complete", ...base, version, commit: b.commitSha, result: done });
    await this.d.orders.update(order.order_id, { state: "live", stage: null, note: `Version ${version} is live.`, release: version });
  }

  private async change(order: OrderRecord): Promise<void> {
    const base = { product_id: order.product_id, order_id: order.order_id, run_id: order.run_id };
    const world = this.factoryWorld(order);
    if (!world.isReal) {
      await this.set(order.order_id, "live", null, "Synthetic world (contract check): change accepted, nothing built.");
      return;
    }
    const dir = this.productDir(order.product_id);
    const previous: Mold = JSON.parse(await readFile(path.join(dir, "mold.json"), "utf8"));
    const pointerVersion = (this.d.deployments.liveApp(order.product_id)?.version ?? "1.0.0").split(".").map(Number);
    const version = `${pointerVersion[0]}.${(pointerVersion[1] ?? 0) + 1}.0`;

    await this.set(order.order_id, "discovering", "analyse", "Reading the change order.");
    const mold = await stage(this.d.records, base, "plan", "change-reader", async () => {
      const ch = applyChange(previous.policy, order.request_text, `policy-${version}`);
      const m: Mold = {
        ...previous,
        mold_version: ch.policy.version,
        policy: ch.policy,
        decisions: {
          ...previous.decisions,
          change_order: { value: ch.understood, source: `change order ${order.order_id} from the client` },
          ...(ch.notUnderstood.length ? { change_not_understood: { value: ch.notUnderstood, source: "DEFAULT: kept the previous rules for these sentences" } } : {}),
        },
      };
      await writeFile(path.join(dir, "mold.json"), JSON.stringify(m, null, 2));
      await this.d.records.conversation(order.product_id, { at: new Date().toISOString(), order_id: order.order_id, type: "change_order", text: order.request_text, understood: ch.understood, not_understood: ch.notUnderstood });
      return { value: m, note: ch.understood.join("; ") };
    });

    await this.set(order.order_id, "building", "implement", `Building version ${version}.`);
    const workDir = path.join(dir, "repo");
    const b = await stage(this.d.records, base, "implement", "template-builder", async () => {
      const r = await build({
        harnessRoot: this.d.harnessRoot, workDir, mold, version, runId: order.run_id, orderId: order.order_id,
        changeSummary: `change order: ${(mold.decisions.change_order?.value as string[]).join("; ")}`, github: this.d.github, repoName: order.product_id,
      });
      return { value: r, commit: r.commitSha };
    });
    const releaseDir = await this.snapshot(order, version, workDir);

    await this.set(order.order_id, "testing", "evaluate", "Running the examiner's checks on the change.");
    await stage(this.d.records, base, "evaluate", "fixed-checks", async () => {
      await this.gate(order, releaseDir, version);
      return { value: null, commit: b.commitSha, outcome: "passed" };
    });

    await this.set(order.order_id, "deploying", "deploy", `Starting ${version} beside the live version.`);
    await stage(this.d.records, base, "deploy", "blue-green", async () => {
      const mod = await import(new URL(`file://${path.join(releaseDir, "src", "app.ts")}`).href);
      const app = await this.appFor(order, mold, version, mod);
      await this.d.deployments.start(order.product_id, version, releaseDir, () => app);
      await this.d.deployments.switchTo(order.product_id, version);
      return { value: null, commit: b.commitSha, note: `switched live to ${version}` };
    });

    const done = await world.call("report_change_live", { order_id: order.order_id, version, commit_sha: b.commitSha });
    await this.d.records.event({ type: "report_change_live", ...base, version, commit: b.commitSha, result: done });
    await this.d.orders.update(order.order_id, { state: "live", stage: null, note: `Change live as ${version}.`, release: version });
  }
}
