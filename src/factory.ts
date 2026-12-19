import { spawn } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { appLlm } from "./app-llm.js";
import { build, commitProduct } from "./builder.js";
import { buildWithGate, type GateScore } from "./build-logic.js";
import { readChange } from "./change.js";
import { examine, fixChecks } from "./examiner.js";
import { judgeDispute, reviewChecks } from "./arbiter.js";
import type { Check } from "../checks/gate/runner.js";
import { interview } from "./interview.js";
import type { Models } from "./models.js";
import type { Mold as Mold2 } from "./mold.js";
import { probe, samplesText, shapeProblems, shapes, topFields, type Sample } from "./probe.js";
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
  models: Models | null; // null: the interim's template path (no model)
  gateReleaseBest?: boolean; // release the best build even if the gate did not pass (recorded)
}

export class Factory {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly d: FactoryDeps) {}

  private productDir(productId: string) {
    return path.join(this.d.dataDir, "products", productId.replace(/[^A-Za-z0-9._-]/g, "_"));
  }

  // Called by submit_order for a new order: runs it in the background, in order per product.
  start(key: string): void {
    void (async () => {
      const order = await this.d.orders.get(key);
      if (!order) return;
      const prev = this.queues.get(order.product_id) ?? Promise.resolve();
      const next = prev
        .catch(() => {})
        .then(() =>
          this.d.models
            ? order.kind === "new_product" ? this.newProductGeneric(order) : this.changeGeneric(order)
            : order.kind === "new_product" ? this.newProduct(order) : this.change(order),
        )
        .catch(async (err) => {
          console.error(`Order ${order.order_id} failed:`, err);
          await this.d.orders.update(order.key, { state: "failed", note: String(err instanceof Error ? err.message : err).slice(0, 300) });
          await this.d.records.event({ type: "order_failed", order_id: order.order_id, run_id: order.run_id, error: String(err) });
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
      // Products of runs that ended long ago are not brought back: their worlds are gone,
      // and contacting them slows the start (when the first health check arrives).
      if (!latest || Date.now() - Date.parse(latest.received_at) > 12 * 3600 * 1000) throw new Error("run ended long ago; not restored");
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

  private set(order: OrderRecord, state: OrderRecord["state"], stageName: string | null, note: string) {
    console.log(`[${order.order_id}] ${state}${stageName ? ` / ${stageName}` : ""}: ${note}`);
    return this.d.orders.update(order.key, { state, stage: stageName, note });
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
    if ((mold as any).format === "mold/2") {
      return mod.createApp({
        version,
        mold,
        world,
        tools: tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema })),
        stateDir: path.join(this.productDir(order.product_id), "state"),
        llm: this.d.models ? appLlm(this.d.models) : null,
        deadlineMs: 50000,
      }) as AppInstance;
    }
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
      await this.set(order, "live", null, "Synthetic world (contract check): nothing built.");
      return;
    }
    const version = "1.0.0";
    const dir = this.productDir(order.product_id);

    const factoryTools = await world.listTools().catch(() => []);
    await this.d.records.event({ type: "world_tools", token: "factory", product_id: order.product_id, tools: factoryTools.map((t) => ({ name: t.name, input: t.inputSchema })) });

    await this.set(order, "discovering", "analyse", "Asking the client's people.");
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

    await this.set(order, "building", "implement", "Building version 1.0.0 from the mold.");
    const workDir = path.join(dir, "repo");
    const b = await stage(this.d.records, base, "implement", "template-builder", async () => {
      const r = await build({
        harnessRoot: this.d.harnessRoot, workDir, mold, version, runId: order.run_id, orderId: order.order_id,
        changeSummary: "first build from the client's returns policy", github: this.d.github, repoName: order.product_id,
      });
      return { value: r, commit: r.commitSha, note: r.repoUrl || "no GitHub configured: local repo only" };
    });
    const releaseDir = await this.snapshot(order, version, workDir);

    await this.set(order, "testing", "evaluate", "Running the examiner's checks.");
    await stage(this.d.records, base, "evaluate", "fixed-checks", async () => {
      await this.gate(order, releaseDir, version);
      return { value: null, commit: b.commitSha, outcome: "passed" };
    });

    await this.set(order, "deploying", "deploy", "Starting version 1.0.0.");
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
    await this.d.orders.update(order.key, { state: "live", stage: null, note: `Version ${version} is live.`, release: version });
  }

  private async change(order: OrderRecord): Promise<void> {
    const base = { product_id: order.product_id, order_id: order.order_id, run_id: order.run_id };
    const world = this.factoryWorld(order);
    if (!world.isReal) {
      await this.set(order, "live", null, "Synthetic world (contract check): change accepted, nothing built.");
      return;
    }
    const dir = this.productDir(order.product_id);
    const previous: Mold = JSON.parse(await readFile(path.join(dir, "mold.json"), "utf8"));
    const pointerVersion = (this.d.deployments.liveApp(order.product_id)?.version ?? "1.0.0").split(".").map(Number);
    const version = `${pointerVersion[0]}.${(pointerVersion[1] ?? 0) + 1}.0`;

    await this.set(order, "discovering", "analyse", "Reading the change order.");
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

    await this.set(order, "building", "implement", `Building version ${version}.`);
    const workDir = path.join(dir, "repo");
    const b = await stage(this.d.records, base, "implement", "template-builder", async () => {
      const r = await build({
        harnessRoot: this.d.harnessRoot, workDir, mold, version, runId: order.run_id, orderId: order.order_id,
        changeSummary: `change order: ${(mold.decisions.change_order?.value as string[]).join("; ")}`, github: this.d.github, repoName: order.product_id,
      });
      return { value: r, commit: r.commitSha };
    });
    const releaseDir = await this.snapshot(order, version, workDir);

    await this.set(order, "testing", "evaluate", "Running the examiner's checks on the change.");
    await stage(this.d.records, base, "evaluate", "fixed-checks", async () => {
      await this.gate(order, releaseDir, version);
      return { value: null, commit: b.commitSha, outcome: "passed" };
    });

    await this.set(order, "deploying", "deploy", `Starting ${version} beside the live version.`);
    await stage(this.d.records, base, "deploy", "blue-green", async () => {
      const mod = await import(new URL(`file://${path.join(releaseDir, "src", "app.ts")}`).href);
      const app = await this.appFor(order, mold, version, mod);
      await this.d.deployments.start(order.product_id, version, releaseDir, () => app);
      await this.d.deployments.switchTo(order.product_id, version);
      return { value: null, commit: b.commitSha, note: `switched live to ${version}` };
    });

    const done = await world.call("report_change_live", { order_id: order.order_id, version, commit_sha: b.commitSha });
    await this.d.records.event({ type: "report_change_live", ...base, version, commit: b.commitSha, result: done });
    await this.d.orders.update(order.key, { state: "live", stage: null, note: `Change live as ${version}.`, release: version });
  }

  // ================= the generic path: any client, models write the app =================

  // The arbiter reviews the examiner's checks before any code exists; the
  // examiner fixes the ones found wrong. Recorded; nothing is dropped quietly.
  private async reviewStage(base: { product_id: string; order_id: string; run_id: string }, mold: Mold2, checks: Check[], tools: any[], samples: string, record: (e: Record<string, unknown>) => Promise<void>, sampleList: Sample[] = []) {
    const models = this.d.models!;
    // A failure here never stops the build: the checks go forward as they are, recorded.
    return stage(this.d.records, base, "review", "arbiter", async () => {
      try {
        const rv = await reviewChecks({ mold, checks, models, record });
        // A mechanical check too: test data must use the field names of the real records.
        const known = shapes(sampleList);
        const top = topFields(sampleList);
        for (const c of checks) {
          const sp = shapeProblems(c, known, top);
          if (!sp.length) continue;
          const w = rv.wrong.find((x) => x.id === c.id);
          if (w) w.problem += ` ${sp.join(" ")}`;
          else rv.wrong.push({ id: c.id, problem: sp.join(" ") });
        }
        let out = checks, tokens = rv.tokens, model = rv.model, failed: string[] = [];
        if (rv.wrong.length) {
          const fx = await fixChecks({ mold, tools, samples, models, wrong: rv.wrong.map((w) => ({ check: checks.find((c) => c.id === w.id)!, problem: w.problem })).filter((w) => w.check) });
          out = checks.map((c) => fx.fixed.find((f) => f.id === c.id) ?? c);
          tokens += fx.tokens;
          failed = fx.failed;
          model = `${model} + examiner ${fx.model}`;
          await record({ type: "checks_fixed_after_review", wrong: rv.wrong, fixed: fx.fixed.map((f) => f.id), not_fixed: fx.failed });
        }
        return { value: out, note: `${checks.length} checks reviewed; ${rv.wrong.length} found wrong${rv.wrong.length ? ` (${rv.wrong.map((w) => w.id).join(", ")}); fixed by the examiner: ${rv.wrong.length - failed.length}${failed.length ? `; not fixed, kept as written: ${failed.join(", ")}` : ""}` : ""}`, model, tokens };
      } catch (err) {
        await record({ type: "arbiter_review_failed", error: String(err).slice(0, 500) });
        return { value: checks, note: `review could not run (${String(err).slice(0, 120)}); checks kept as written`, outcome: "review-not-done" };
      }
    });
  }

  private disputeFn(mold: Mold2, tools: any[], samples: string, record: (e: Record<string, unknown>) => Promise<void>) {
    const models = this.d.models!;
    return async (check: Check, failures: string[], trace?: string) => {
      const v = await judgeDispute({ mold, check, failures, trace, models });
      await record({ type: "dispute", check: check.id, rules: check.rules, verdict: v.verdict, reason: v.reason, failures: failures.slice(0, 4) });
      if (v.verdict !== "check_wrong") return null;
      const fx = await fixChecks({ mold, tools, samples, models, wrong: [{ check, problem: v.reason }] });
      await record({ type: "dispute_fixed", check: check.id, fixed: fx.fixed.length > 0 });
      return fx.fixed[0] ?? null;
    };
  }

  private gateText(s: GateScore) {
    return s.compile_error ? `did not load (${s.compile_error.split("\n")[0].slice(0, 120)})` : `${s.passed}/${s.total} checks passed, ${s.critical_failed} critical failed: ${s.gate_passed ? "PASSED" : "NOT PASSED"}`;
  }

  private async conversation(order: OrderRecord) {
    return async (e: Record<string, unknown>) => this.d.records.conversation(order.product_id, { at: new Date().toISOString(), order_id: order.order_id, ...e });
  }

  private async newProductGeneric(order: OrderRecord): Promise<void> {
    const base = { product_id: order.product_id, order_id: order.order_id, run_id: order.run_id };
    const world = this.factoryWorld(order);
    if (!world.isReal) {
      await this.set(order, "live", null, "Synthetic world (contract check): nothing built.");
      return;
    }
    const models = this.d.models!;
    const version = "1.0.0";
    const dir = this.productDir(order.product_id);
    const workDir = path.join(dir, "repo");
    await mkdir(workDir, { recursive: true });
    const record = await this.conversation(order);
    const tools = await world.listTools().catch(() => []);
    await this.d.records.event({ type: "world_tools", token: "factory", product_id: order.product_id, tools: tools.map((t) => ({ name: t.name, input: t.inputSchema })) });

    await this.set(order, "discovering", "analyse", "Asking the client's people.");
    const found = await stage(this.d.records, base, "discover", "interview", async () => {
      const r = await interview({ world, models, request: order.request_text, clientName: order.client_name, productId: order.product_id, version, record, log: (m) => console.log(`[${order.order_id}] ${m}`) });
      return { value: r, note: `${r.answers.length} answers from ${r.people.length} people; ${r.mold.rules.length} rules, ${r.mold.defaults.length} defaults. ${r.notes.join(" | ").slice(0, 500)}`, model: r.use.models.join(" + "), tokens: r.use.tokens };
    });
    const mold = found.mold;
    await writeFile(path.join(dir, "mold.json"), JSON.stringify(mold, null, 2));
    await writeFile(path.join(workDir, "mold.json"), JSON.stringify(mold, null, 2) + "\n");

    await this.set(order, "building", "plan", "Reading sample data from the practice systems.");
    const hints = [order.request_text, ...found.answers.map((a) => a.answer)].join("\n");
    const p = await stage(this.d.records, base, "probe", "read-only-probe", async () => {
      const r = await probe({ world, tools, mold, hints, models, record });
      return { value: r, note: `${r.samples.filter((x) => x.ok).length} samples read`, model: r.model, tokens: r.tokens };
    });
    const samples = samplesText(p.samples);
    await writeFile(path.join(dir, "samples.txt"), samples);

    await this.set(order, "building", "plan", "The examiner is writing checks from the rules.");
    const ex = await stage(this.d.records, base, "examine", "examiner", async () => {
      const r = await examine({ mold, tools, samples, models, record });
      return { value: r, note: `${r.checks.length} checks; rules without a check: ${r.uncovered.join(", ") || "none"}; dropped: ${r.dropped.length}`, model: r.model, tokens: r.tokens };
    });
    await this.set(order, "building", "plan", "The arbiter is reviewing the checks.");
    const reviewed = await this.reviewStage(base, mold, ex.checks, tools, samples, record, p.samples);
    await writeFile(path.join(dir, "samples.json"), JSON.stringify(p.samples));

    await this.set(order, "building", "implement", "The builder is writing the app.");
    const b = await stage(this.d.records, base, "implement", "builder+gate", async () => {
      const r = await buildWithGate({ harnessRoot: this.d.harnessRoot, workDir, gateDir: path.join(dir, "gate", version), checks: reviewed, mold, tools, samples, models, record, dispute: this.disputeFn(mold, tools, samples, record) });
      return { value: r, note: `${r.rounds} fix rounds; gate: ${this.gateText(r.score)}`, model: r.model, tokens: r.tokens, outcome: r.score.gate_passed ? "ok" : "gate-not-passed" };
    });
    await mkdir(path.join(dir, "checks"), { recursive: true });
    await writeFile(path.join(dir, "checks", `${version}.json`), JSON.stringify(b.checks, null, 2));
    await this.d.records.event({ type: "gate", product_id: order.product_id, order_id: order.order_id, version, passed: b.score.gate_passed, summary: this.gateText(b.score), failed: b.score.results.filter((r) => !r.passed).map((r) => ({ id: r.id, rules: r.rules, failures: r.failures.slice(0, 3) })) });
    if (!b.score.gate_passed && !this.d.gateReleaseBest) throw new Error(`Gate not passed for ${version}, not released: ${this.gateText(b.score)}`);

    const c = await stage(this.d.records, base, "commit", "github-app", async () => {
      const r = await commitProduct({ workDir, mold, version, runId: order.run_id, orderId: order.order_id, changeSummary: `first build for ${order.client_name}`, gateSummary: this.gateText(b.score), github: this.d.github, repoName: order.product_id });
      return { value: r, commit: r.commitSha, note: r.repoUrl || "no GitHub configured: local repo only" };
    });
    const releaseDir = await this.snapshot(order, version, workDir);

    await this.set(order, "deploying", "deploy", `Starting version ${version}.`);
    await stage(this.d.records, base, "deploy", "local-deploy", async () => {
      await this.d.deployments.start(order.product_id, version, releaseDir, (mod) => this.appForSync(order, mold, version, mod, tools));
      await this.d.deployments.switchTo(order.product_id, version);
      return { value: null, commit: c.commitSha, note: `${version} live` };
    });

    const rel = this.release(order, version, c, `Mold ${mold.mold_version}: ${mold.rules.length} rules from ${found.answers.length} answers, ${mold.defaults.length} defaults marked. Gate: ${this.gateText(b.score)}.`);
    const done = await world.call("mark_build_complete", { order_id: order.order_id, release: rel });
    await this.d.records.event({ type: "mark_build_complete", ...base, version, commit: c.commitSha, result: done });
    await this.d.orders.update(order.key, { state: "live", stage: null, note: `Version ${version} is live.`, release: version });
  }

  private async changeGeneric(order: OrderRecord): Promise<void> {
    const base = { product_id: order.product_id, order_id: order.order_id, run_id: order.run_id };
    const world = this.factoryWorld(order);
    if (!world.isReal) {
      await this.set(order, "live", null, "Synthetic world (contract check): change accepted, nothing built.");
      return;
    }
    const models = this.d.models!;
    const dir = this.productDir(order.product_id);
    const workDir = path.join(dir, "repo");
    const record = await this.conversation(order);
    const previous: Mold2 = JSON.parse(await readFile(path.join(dir, "mold.json"), "utf8"));
    const live = (this.d.deployments.liveApp(order.product_id)?.version ?? "1.0.0").split(".").map(Number);
    const version = `${live[0]}.${(live[1] ?? 0) + 1}.0`;
    const tools = await world.listTools().catch(() => []);
    const samples = await readFile(path.join(dir, "samples.txt"), "utf8").catch(() => "(no samples)");
    const prevChecks = JSON.parse(await readFile(path.join(dir, "checks", `${previous.mold_version}.json`), "utf8").catch(() => "[]"));

    await this.set(order, "discovering", "analyse", "Reading the change order.");
    const ch = await stage(this.d.records, base, "plan", "change-reader", async () => {
      const r = await readChange({ mold: previous, orderId: order.order_id, text: order.request_text, version, models });
      await record({ type: "change_order", text: order.request_text, summary: r.summary, changed: r.changed, removed: r.removed });
      return { value: r, note: `${r.summary} (changed ${r.changed.join(", ") || "none"}; removed ${r.removed.join(", ") || "none"})`, model: r.model, tokens: r.tokens };
    });
    const mold = ch.mold;

    await this.set(order, "building", "plan", "The examiner is updating the checks.");
    const ex = await stage(this.d.records, base, "examine", "examiner", async () => {
      const r = await examine({ mold, tools, samples, models, previous: prevChecks, changedRules: [...ch.changed, ...ch.removed], record });
      return { value: r, note: `${r.checks.length} checks (${r.checks.length - prevChecks.length >= 0 ? "+" : ""}${r.checks.length - prevChecks.length}); uncovered: ${r.uncovered.join(", ") || "none"}`, model: r.model, tokens: r.tokens };
    });
    const changedIds = new Set([...ch.changed, ...ch.removed]);
    const newOnes = ex.checks.filter((c) => c.rules.some((id) => changedIds.has(id)));
    const sampleList: Sample[] = JSON.parse(await readFile(path.join(dir, "samples.json"), "utf8").catch(() => "[]"));
    const reviewedNew = await this.reviewStage(base, mold, newOnes, tools, samples, record, sampleList);
    const allChecks = ex.checks.map((c) => reviewedNew.find((x) => x.id === c.id) ?? c);

    await this.set(order, "building", "implement", `Building version ${version}.`);
    const previousCode = await readFile(path.join(workDir, "src", "logic.ts"), "utf8");
    const b = await stage(this.d.records, base, "implement", "builder+gate", async () => {
      const r = await buildWithGate({ harnessRoot: this.d.harnessRoot, workDir, gateDir: path.join(dir, "gate", version), checks: allChecks, mold, tools, samples, models, previousCode, changeNote: `${order.request_text}\n(Read as: ${ch.summary})`, record, dispute: this.disputeFn(mold, tools, samples, record) });
      return { value: r, note: `${r.rounds} fix rounds; gate: ${this.gateText(r.score)}`, model: r.model, tokens: r.tokens, outcome: r.score.gate_passed ? "ok" : "gate-not-passed" };
    });
    await this.d.records.event({ type: "gate", product_id: order.product_id, order_id: order.order_id, version, passed: b.score.gate_passed, summary: this.gateText(b.score), failed: b.score.results.filter((r) => !r.passed).map((r) => ({ id: r.id, rules: r.rules, failures: r.failures.slice(0, 3) })) });
    if (!b.score.gate_passed && !this.d.gateReleaseBest) {
      // Not released: the live version keeps serving under the old rules; the working copy goes back to it.
      await writeFile(path.join(workDir, "src", "logic.ts"), previousCode);
      throw new Error(`Gate not passed for ${version}, not released; ${this.d.deployments.liveApp(order.product_id)?.version ?? "the previous version"} stays live: ${this.gateText(b.score)}`);
    }
    await mkdir(path.join(dir, "checks"), { recursive: true });
    await writeFile(path.join(dir, "checks", `${version}.json`), JSON.stringify(b.checks, null, 2));
    await writeFile(path.join(dir, "mold.json"), JSON.stringify(mold, null, 2));
    await writeFile(path.join(workDir, "mold.json"), JSON.stringify(mold, null, 2) + "\n");

    const c = await stage(this.d.records, base, "commit", "github-app", async () => {
      const r = await commitProduct({ workDir, mold, version, runId: order.run_id, orderId: order.order_id, changeSummary: `change order: ${ch.summary}`, gateSummary: this.gateText(b.score), github: this.d.github, repoName: order.product_id });
      return { value: r, commit: r.commitSha };
    });
    const releaseDir = await this.snapshot(order, version, workDir);

    await this.set(order, "deploying", "deploy", `Starting ${version} beside the live version.`);
    await stage(this.d.records, base, "deploy", "blue-green", async () => {
      await this.d.deployments.start(order.product_id, version, releaseDir, (mod) => this.appForSync(order, mold, version, mod, tools));
      await this.d.deployments.switchTo(order.product_id, version);
      return { value: null, commit: c.commitSha, note: `switched live to ${version}` };
    });
    const done = await world.call("report_change_live", { order_id: order.order_id, version, commit_sha: c.commitSha });
    await this.d.records.event({ type: "report_change_live", ...base, version, commit: c.commitSha, result: done });
    await this.d.orders.update(order.key, { state: "live", stage: null, note: `Change live as ${version}.`, release: version });
  }

  // A running app for one version of a generic product (frame + logic).
  private appForSync(order: OrderRecord, mold: Mold2, version: string, mod: any, tools: { name: string; inputSchema?: unknown }[]): AppInstance {
    const world = new WorldClient(order.world.mcp_url, order.world.app_token, path.join(this.d.records.dir, "world-calls.jsonl"), `app:${order.product_id}@${version}`);
    return mod.createApp({
      version,
      mold,
      world,
      tools: tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema })),
      stateDir: path.join(this.productDir(order.product_id), "state"),
      llm: this.d.models ? appLlm(this.d.models) : null,
      deadlineMs: 50000,
    }) as AppInstance;
  }
}
