import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { DeliveryInput, LiveVersion } from "./traffic.js";

// Runs each released version of each product and knows which one is live.
// Blue-green: a new version is started and health-checked BESIDE the live one,
// then the live pointer is switched in one step. Deliveries already being
// handled by the old version finish there; new ones go to the new version,
// so nothing is dropped during the switch.

export interface AppInstance {
  version: string;
  health(): Promise<boolean>;
  handle(d: { request_id: string; kind: string; virtual_now: string | number; payload: unknown }): Promise<{ status: "handled" | "deferred" | "rejected"; summary: string }>;
  handleWebhook(ev: { webhookId: string; envelope: { type: string; data: Record<string, unknown> } }): Promise<unknown>;
  pollPendingApprovals?(): Promise<void>;
}

interface Pointer {
  product_id: string;
  live: string | null;
  versions: Record<string, { releaseDir: string; started_at: string }>;
  switched_at: string | null;
}

export class Deployments {
  private readonly instances = new Map<string, Map<string, AppInstance>>(); // product -> version -> app
  private readonly live = new Map<string, string>(); // product -> live version
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "deploy");
  }

  private pointerFile(productId: string) {
    return path.join(this.dir, `${productId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
  }

  private async readPointer(productId: string): Promise<Pointer> {
    try {
      return JSON.parse(await readFile(this.pointerFile(productId), "utf8"));
    } catch {
      return { product_id: productId, live: null, versions: {}, switched_at: null };
    }
  }

  private async writePointer(p: Pointer) {
    await mkdir(this.dir, { recursive: true });
    const file = this.pointerFile(p.product_id);
    await writeFile(`${file}.tmp`, JSON.stringify(p, null, 2));
    await rename(`${file}.tmp`, file);
  }

  // Starts a version from its release folder and checks it is healthy. Not live yet.
  async start(productId: string, version: string, releaseDir: string, create: (mod: any) => AppInstance): Promise<AppInstance> {
    const mod = await import(pathToFileURL(path.join(releaseDir, "src", "app.ts")).href);
    const app = create(mod);
    if (!(await app.health())) throw new Error(`${productId} ${version} failed its health check`);
    if (!this.instances.has(productId)) this.instances.set(productId, new Map());
    this.instances.get(productId)!.set(version, app);
    const p = await this.readPointer(productId);
    p.versions[version] = { releaseDir, started_at: new Date().toISOString() };
    await this.writePointer(p);
    return app;
  }

  // The switch: one assignment, so every delivery sees either the old or the new version.
  async switchTo(productId: string, version: string): Promise<void> {
    if (!this.instances.get(productId)?.has(version)) throw new Error(`${productId} ${version} is not running`);
    this.live.set(productId, version);
    const p = await this.readPointer(productId);
    p.live = version;
    p.switched_at = new Date().toISOString();
    await this.writePointer(p);
  }

  liveApp(productId: string): AppInstance | null {
    const v = this.live.get(productId);
    return v ? this.instances.get(productId)?.get(v) ?? null : null;
  }

  liveVersion(productId: string): LiveVersion | null {
    const app = this.liveApp(productId);
    if (!app) return null;
    return {
      version: app.version,
      handle: (d: DeliveryInput) => app.handle(d),
    };
  }

  allLive(): AppInstance[] {
    return [...this.live.keys()].map((p) => this.liveApp(p)).filter((a): a is AppInstance => !!a);
  }

  // After a harness restart: start the live version of every product again.
  async restore(create: (productId: string, version: string, mod: any) => AppInstance): Promise<string[]> {
    const restored: string[] = [];
    let files: string[] = [];
    try {
      files = (await readdir(this.dir)).filter((f) => f.endsWith(".json"));
    } catch {
      return restored;
    }
    for (const f of files) {
      const p: Pointer = JSON.parse(await readFile(path.join(this.dir, f), "utf8"));
      if (!p.live || !p.versions[p.live]) continue;
      try {
        await this.start(p.product_id, p.live, p.versions[p.live].releaseDir, (mod) => create(p.product_id, p.live!, mod));
        await this.switchTo(p.product_id, p.live);
        restored.push(`${p.product_id}@${p.live}`);
      } catch (err) {
        if (!String(err).includes("not restored")) console.error(`Could not restore ${p.product_id}@${p.live}:`, err);
      }
    }
    return restored;
  }
}
