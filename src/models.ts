// One model client for every role in the harness. All four providers speak the
// OpenAI-style chat API, so a provider is just a base URL and a key.
//
// Each role (discovery, builder, examiner) has a chain of models: the first is
// the main one, the rest are fallbacks used when a model is rate-limited, down
// or times out. A quota hit slows a build down instead of stopping it.
//
// Rule from the brief: the examiner must be a different model from the builder,
// so no model may appear in both chains. loadRouting() refuses such a setup.

// "writer" writes long documents from discovery (the mold): it needs a big context,
// so it goes to a model with large free limits first.
// "app" reads customer text inside a running app: small, fast, cached per input.
// "arbiter" reviews the examiner's checks and settles disputes: it must be
// neither the builder's model nor the examiner's.
export type Role = "discovery" | "writer" | "builder" | "examiner" | "app" | "arbiter";
export const ROLES: Role[] = ["discovery", "writer", "builder", "examiner", "app", "arbiter"];

export interface Provider {
  name: string;
  baseUrl: string;
  apiKey: string;
}

export interface ModelRef {
  provider: string;
  model: string;
}

export type Routing = Record<Role, ModelRef[]>;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  text: string;
  provider: string;
  model: string;
  tokens_in: number;
  tokens_out: number;
  ms: number;
  attempts: { provider: string; model: string; outcome: string; ms: number }[];
}

// Main model first, then fallbacks. Overridable per role in .env, e.g.
// MODEL_BUILDER=gemini:gemini-3.5-flash-lite,groq:openai/gpt-oss-120b
export const DEFAULT_ROUTING: Record<Role, string> = {
  discovery: "groq:openai/gpt-oss-120b,gemini:gemini-3.5-flash-lite,gemini:gemini-3.5-flash,openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
  // Big documents: Gemini first; a second Gemini model (its own quota) and Kimi when Flash-Lite is overloaded.
  writer: "gemini:gemini-3.5-flash-lite,gemini:gemini-3.5-flash,nvidia:moonshotai/kimi-k3.1-pro,nvidia:nvidia/nemotron-3.5-lightning-30b-a3b,groq:openai/gpt-oss-120b",
  // Builders from three companies, so one busy provider cannot stop a build.
  builder: "gemini:gemini-3.5-flash-lite,gemini:gemini-3.5-flash,nvidia:moonshotai/kimi-k3.1-pro,groq:openai/gpt-oss-20b",
  // Super writes complete checks in ~110 s; Lightning timed out on every examiner batch, so it is last.
  examiner: "nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b,openrouter:nvidia/nemotron-3-ultra-550b-a55b:free,nvidia:nvidia/nemotron-3.5-lightning-30b-a3b",
  app: "groq:openai/gpt-oss-20b,gemini:gemini-3.5-flash-lite,nvidia:nvidia/nemotron-3.5-lightning-30b-a3b",
  arbiter: "groq:openai/gpt-oss-120b,openrouter:z-ai/glm-5.3:free,openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
};

export function loadProviders(env: NodeJS.ProcessEnv = process.env): Record<string, Provider> {
  const all: Provider[] = [
    { name: "gemini", baseUrl: env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: env.GEMINI_API_KEY || "" },
    { name: "nvidia", baseUrl: env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1", apiKey: env.NVIDIA_API_KEY || "" },
    { name: "groq", baseUrl: env.GROQ_BASE_URL || "https://api.groq.com/openai/v1", apiKey: env.GROQ_API_KEY || "" },
    { name: "openrouter", baseUrl: env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY || "" },
  ];
  const out: Record<string, Provider> = {};
  for (const p of all) if (p.apiKey) out[p.name] = { ...p, baseUrl: p.baseUrl.replace(/\/+$/, "") };
  return out;
}

// "provider:model" — the model id itself may contain ":" (e.g. ":free"), so split on the first one only.
export function parseChain(spec: string): ModelRef[] {
  return spec.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
    const i = s.indexOf(":");
    if (i <= 0) throw new Error(`Bad model "${s}": write it as provider:model`);
    return { provider: s.slice(0, i), model: s.slice(i + 1) };
  });
}

const key = (m: ModelRef) => `${m.provider}:${m.model}`;

export function loadRouting(env: NodeJS.ProcessEnv = process.env, providers = loadProviders(env)): Routing {
  const routing = {} as Routing;
  for (const role of ROLES) {
    const spec = env[`MODEL_${role.toUpperCase()}`] || DEFAULT_ROUTING[role];
    // Models whose provider has no key are dropped, so a missing key only removes a fallback.
    routing[role] = parseChain(spec).filter((m) => providers[m.provider]);
    if (routing[role].length === 0) throw new Error(`No usable model for ${role}: set a key for one of ${spec}`);
  }
  const builder = new Set(routing.builder.map(key));
  // Compare model names too, so the same model reached through another provider also counts as the builder's.
  const builderNames = new Set(routing.builder.map((m) => m.model.replace(/:free$/, "").split("/").pop()));
  const clash = routing.examiner.filter((m) => builder.has(key(m)) || builderNames.has(m.model.replace(/:free$/, "").split("/").pop()));
  if (clash.length) throw new Error(`The examiner must not use the builder's models: ${clash.map(key).join(", ")}`);
  // The arbiter judges between builder and examiner: it may use neither's main model.
  const parties = new Set([routing.builder[0], routing.examiner[0]].map((m) => m.model.replace(/:free$/, "").split("/").pop()));
  const conflicted = routing.arbiter.filter((m) => parties.has(m.model.replace(/:free$/, "").split("/").pop()));
  if (conflicted.length) throw new Error(`The arbiter must not use the builder's or the examiner's model: ${conflicted.map(key).join(", ")}`);
  return routing;
}

export class ModelError extends Error {
  constructor(message: string, readonly status: number | null, readonly retryable: boolean, readonly retryAfterMs: number | null = null) {
    super(message);
  }
}

export interface ChatOptions {
  role: Role;
  label?: string; // what the call is for, in the call log
  // Pauses before trying the whole chain again when every model fails for a passing
  // reason. Build work can wait out a spike; live traffic (short deadlines) cannot.
  pauses?: number[];
  briefThinking?: boolean; // set after a model spent all its room thinking
  messages: ChatMessage[];
  json?: boolean; // ask for a JSON object back
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

type Fetch = typeof fetch;

// The most tokens one request may use, per model, where a provider counts the
// prompt AND the requested max_tokens against a per-minute limit. A request
// bigger than this can never succeed on that model, so it is sent elsewhere.
// Groq's free tier: 8,000 tokens per minute for gpt-oss. More are learned from
// errors such as "Limit 8000, Requested 9500".
export const DEFAULT_REQUEST_LIMITS: Record<string, number> = {
  "groq:openai/gpt-oss-120b": 8000,
  "groq:openai/gpt-oss-20b": 8000,
};

// About 3.5 characters per token for English and JSON; rounded up to be safe.
export function estimateTokens(messages: ChatMessage[], maxTokens: number): number {
  const chars = messages.reduce((n, m) => n + m.content.length, 0);
  return Math.ceil(chars / 3.5) + 20 * messages.length + maxTokens;
}

export interface CallLogEntry {
  at: string;
  role: Role;
  label?: string;
  provider: string;
  model: string;
  est_tokens: number;
  tokens_in: number;
  tokens_out: number;
  ms: number;
  outcome: string;
  remaining_requests?: string | null; // Groq: requests left today
}

export class Models {
  calls = 0;
  tokens = 0;
  // A model that said "rate limited, wait N s" is skipped until then, so later
  // calls go straight to the next model instead of waiting on it again.
  private readonly coolUntil = new Map<string, number>();
  readonly requestLimits = new Map<string, number>(Object.entries(DEFAULT_REQUEST_LIMITS));
  // Tokens sent to each limited model in the last minute, so we pace ourselves
  // under its per-minute limit instead of hitting it and being told to wait.
  private readonly sent = new Map<string, { t: number; tokens: number }[]>();

  // How long to wait before `est` more tokens fit in this model's minute (0 = now).
  private paceWait(ref: ModelRef, est: number): number {
    const limit = this.requestLimits.get(key(ref));
    if (!limit) return 0;
    const now = Date.now();
    const win = (this.sent.get(key(ref)) ?? []).filter((x) => now - x.t < 60000);
    this.sent.set(key(ref), win);
    let used = win.reduce((n, x) => n + x.tokens, 0);
    if (used + est <= limit) return 0;
    for (const x of win) {
      used -= x.tokens;
      if (used + est <= limit) return x.t + 60000 - now + 250;
    }
    return 60000;
  }

  constructor(
    readonly providers: Record<string, Provider>,
    readonly routing: Routing,
    private readonly opts: { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; maxCalls?: number; onCall?: (e: CallLogEntry) => void | Promise<void> } = {},
  ) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env, onCall?: (e: CallLogEntry) => void | Promise<void>) {
    const providers = loadProviders(env);
    return new Models(providers, loadRouting(env, providers), { maxCalls: Number(env.MODEL_MAX_CALLS || 0) || undefined, onCall });
  }

  // Tries each model in the role's chain. A retryable failure (rate limit, 5xx,
  // timeout, network) gets one short wait and one more try on the same model,
  // then moves to the next model. Other failures (bad key, bad request) move on at once.
  // When every model fails for a passing reason (rate limit, overload, timeout),
  // the whole chain is tried again after a pause: such errors clear in seconds.
  async chat(o: ChatOptions): Promise<ChatResult> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const pauses = o.pauses ?? [10000, 30000, 60000];
    for (let pass = 0; ; pass++) {
      try {
        return await this.chatOnce(o);
      } catch (err) {
        if (!(err instanceof ModelError) || !err.retryable || pass >= pauses.length) throw err;
        await sleep(pauses[pass]);
      }
    }
  }

  private async chatOnce(o: ChatOptions): Promise<ChatResult> {
    const chain = this.routing[o.role];
    const attempts: ChatResult["attempts"] = [];
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    let allPassing = true;
    let last: unknown = null;
    const now = Date.now();
    const est = estimateTokens(o.messages, o.maxTokens ?? 8192);
    // Models that could never take a request this big are skipped (unless none can).
    const fits = chain.filter((m) => (this.requestLimits.get(key(m)) ?? Infinity) >= est);
    const sized = fits.length ? fits : chain;
    if (sized.length < chain.length) attempts.push(...chain.filter((m) => !sized.includes(m)).map((m) => ({ ...m, outcome: `skipped: request ~${est} tokens > limit ${this.requestLimits.get(key(m))}`, ms: 0 })));
    const ready = sized.filter((m) => (this.coolUntil.get(key(m)) ?? 0) <= now);
    // If every model is cooling down, wait for the first one to be ready.
    if (ready.length === 0) {
      const first = [...sized].sort((a, b) => (this.coolUntil.get(key(a)) ?? 0) - (this.coolUntil.get(key(b)) ?? 0))[0];
      await sleep(Math.min((this.coolUntil.get(key(first)) ?? now) - now, 60000));
      ready.push(first);
    }
    for (const ref of ready) {
      // "Overloaded" (503/529) clears in seconds: a model gets up to 5 tries for it,
      // because falling back to a slower model can cost minutes. Other errors: 2 tries.
      let overloads = 0;
      for (let tryNo = 0; tryNo < 2; tryNo++) {
        if (this.opts.maxCalls && this.calls >= this.opts.maxCalls) {
          throw new ModelError(`Model call budget reached (${this.opts.maxCalls} calls)`, null, false);
        }
        // Pace: wait briefly for room in this model's minute, or move on if the wait is long.
        const wait = this.paceWait(ref, est);
        if (wait > 25000 && ref !== ready[ready.length - 1]) {
          attempts.push({ ...ref, outcome: `skipped: would exceed its per-minute limit for ${Math.round(wait / 1000)} s`, ms: 0 });
          break;
        }
        if (wait > 0) await sleep(Math.min(wait, 60000));
        const started = Date.now();
        try {
          if (this.requestLimits.has(key(ref))) this.sent.set(key(ref), [...(this.sent.get(key(ref)) ?? []), { t: Date.now(), tokens: est }]);
          const r = await this.once(ref, o);
          attempts.push({ ...ref, outcome: "ok", ms: Date.now() - started });
          await this.opts.onCall?.({ at: new Date().toISOString(), role: o.role, label: o.label, ...ref, est_tokens: est, tokens_in: r.tokens_in, tokens_out: r.tokens_out, ms: Date.now() - started, outcome: "ok", remaining_requests: r.remaining });
          return { text: r.text, tokens_in: r.tokens_in, tokens_out: r.tokens_out, ...ref, ms: Date.now() - started, attempts };
        } catch (err) {
          last = err;
          const me = err instanceof ModelError ? err : new ModelError(String(err), null, true);
          attempts.push({ ...ref, outcome: `${me.status ?? "error"}: ${me.message.slice(0, 160)}`, ms: Date.now() - started });
          await this.opts.onCall?.({ at: new Date().toISOString(), role: o.role, label: o.label, ...ref, est_tokens: est, tokens_in: 0, tokens_out: 0, ms: Date.now() - started, outcome: `${me.status ?? "error"}: ${me.message.slice(0, 300)}` });
          // "Limit 8000, Requested 9500": this model can never take a request this size.
          const lim = me.message.match(/Limit:?\s*(\d+)[^\d]{1,40}Requested:?\s*(\d+)/i);
          if (lim && Number(lim[2]) > Number(lim[1])) {
            this.requestLimits.set(key(ref), Number(lim[1]) - 200);
            break;
          }
          if (!me.retryable) {
            allPassing = false;
            break;
          }
          // A thinking model that used all its room on reasoning: once more with double
          // the room and an instruction to think briefly; the same request would fail the same way.
          if (/Empty answer \(finish_reason length/.test(me.message)) {
            if (tryNo === 0 && !o.briefThinking) {
              o = { ...o, briefThinking: true, maxTokens: Math.min((o.maxTokens ?? 8192) * 2, 32000) };
              continue;
            }
            break;
          }
          // A request that timed out will time out again on the same model: move on.
          if (/network or timeout/.test(me.message) && /timeout|aborted/i.test(me.message)) break;
          if (me.status === 429 && (me.retryAfterMs ?? 0) > 8000) {
            // A long wait: cool this model down and move on now.
            this.coolUntil.set(key(ref), Date.now() + (me.retryAfterMs ?? 60000));
            break;
          }
          if ((me.status === 503 || me.status === 529) && overloads < 4) {
            overloads++;
            tryNo--; // does not use up one of the 2 ordinary tries
            await sleep(Math.min(me.retryAfterMs ?? 4000 * overloads, 16000));
            continue;
          }
          if (tryNo === 0) await sleep(Math.min(me.retryAfterMs ?? 2000, 8000));
        }
      }
    }
    const summary = attempts.map((a) => `${a.provider}:${a.model} → ${a.outcome}`).join("; ");
    // Retryable as a whole only if every failure was a passing one (not a bad key or bad request).
    throw new ModelError(`All models for ${o.role} failed: ${summary}`, null, allPassing && attempts.some((a) => a.outcome !== "ok"), null);
  }

  private async once(ref: ModelRef, o: ChatOptions): Promise<{ text: string; tokens_in: number; tokens_out: number; remaining: string | null }> {
    const p = this.providers[ref.provider];
    if (!p) throw new ModelError(`No key for provider ${ref.provider}`, null, false);
    this.calls++;
    const messages = o.briefThinking
      ? [{ role: "system" as const, content: "Think briefly and keep your reasoning short. Most of your room must go to the answer itself." }, ...o.messages]
      : o.messages;
    const body: Record<string, unknown> = {
      model: ref.model,
      messages,
      temperature: o.temperature ?? 0.2,
      max_tokens: o.maxTokens ?? 8192,
    };
    // Groq's gpt-oss models think before answering; keep that short so the answer fits.
    if (ref.provider === "groq" && /gpt-oss/.test(ref.model)) body.reasoning_effort = "low";
    if (o.json) body.response_format = { type: "json_object" };
    const f = this.opts.fetch ?? fetch;
    let res: Response;
    try {
      res = await f(`${p.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${p.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(o.timeoutMs ?? 120_000),
      });
    } catch (err) {
      throw new ModelError(`network or timeout: ${err instanceof Error ? err.message : err}`, null, true);
    }
    const raw = await res.text();
    if (!res.ok) {
      // Some providers refuse response_format; retry the same model once without it.
      if (res.status === 400 && o.json && /response_format|json_object|json mode/i.test(raw)) {
        return this.once(ref, { ...o, json: false });
      }
      let ra = Number(res.headers.get("retry-after"));
      // Groq says "Please try again in 7.5s" / "in 1m2.3s" in the body.
      const m = raw.match(/try again in (?:(\d+)m)?(\d+(?:\.\d+)?)s/i);
      if (!(ra > 0) && m) ra = Number(m[1] ?? 0) * 60 + Number(m[2]);
      if (!(ra > 0) && res.status === 429) ra = 30;
      const tooBig = res.status === 413 || /Requested:?\s*\d+/i.test(raw) && /Limit:?\s*\d+/i.test(raw) && Number(raw.match(/Requested:?\s*(\d+)/i)?.[1]) > Number(raw.match(/Limit:?\s*(\d+)/i)?.[1]);
      const retryable = !tooBig && (res.status === 429 || res.status === 408 || res.status >= 500);
      throw new ModelError(`HTTP ${res.status}: ${raw.slice(0, 300)}`, res.status, retryable, Number.isFinite(ra) && ra > 0 ? ra * 1000 : null);
    }
    let data: any;
    try { data = JSON.parse(raw); } catch { throw new ModelError(`Not JSON: ${raw.slice(0, 200)}`, res.status, true); }
    const choice = data?.choices?.[0];
    const text: string = choice?.message?.content ?? "";
    if (!text.trim()) {
      // Usually a thinking model that used its whole token allowance before answering.
      const thought = String(choice?.message?.reasoning ?? choice?.message?.reasoning_content ?? "").length;
      throw new ModelError(`Empty answer (finish_reason ${choice?.finish_reason ?? "?"}, ${thought} chars of reasoning, ${data?.usage?.completion_tokens ?? "?"} tokens used)`, res.status, true);
    }
    const tokens_in = Number(data?.usage?.prompt_tokens ?? 0);
    const tokens_out = Number(data?.usage?.completion_tokens ?? 0);
    this.tokens += tokens_in + tokens_out;
    return { text, tokens_in, tokens_out, remaining: res.headers.get("x-ratelimit-remaining-requests") };
  }
}

// Pulls the first JSON object or array out of a model's answer, which may wrap
// it in ```json fences or add words around it.
export function extractJson<T = unknown>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1], text];
  for (const c of candidates) {
    if (!c) continue;
    const start = c.search(/[{[]/);
    if (start < 0) continue;
    const open = c[start];
    const close = open === "{" ? "}" : "]";
    for (let end = c.lastIndexOf(close); end > start; end = c.lastIndexOf(close, end - 1)) {
      try { return JSON.parse(c.slice(start, end + 1)) as T; } catch { /* try a shorter slice */ }
    }
  }
  throw new Error(`No JSON found in model answer: ${text.slice(0, 200)}`);
}
