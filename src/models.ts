// One model client for every role in the harness. All four providers speak the
// OpenAI-style chat API, so a provider is just a base URL and a key.
//
// Each role (discovery, builder, examiner) has a chain of models: the first is
// the main one, the rest are fallbacks used when a model is rate-limited, down
// or times out. A quota hit slows a build down instead of stopping it.
//
// Rule from the brief: the examiner must be a different model from the builder,
// so no model may appear in both chains. loadRouting() refuses such a setup.

export type Role = "discovery" | "builder" | "examiner";
export const ROLES: Role[] = ["discovery", "builder", "examiner"];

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
  discovery: "groq:openai/gpt-oss-120b,openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
  builder: "gemini:gemini-3.5-flash-lite,groq:openai/gpt-oss-20b",
  examiner: "nvidia:nvidia/nemotron-3.5-lightning-30b-a3b,openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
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
  return routing;
}

export class ModelError extends Error {
  constructor(message: string, readonly status: number | null, readonly retryable: boolean, readonly retryAfterMs: number | null = null) {
    super(message);
  }
}

export interface ChatOptions {
  role: Role;
  messages: ChatMessage[];
  json?: boolean; // ask for a JSON object back
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

type Fetch = typeof fetch;

export class Models {
  calls = 0;
  tokens = 0;

  constructor(
    readonly providers: Record<string, Provider>,
    readonly routing: Routing,
    private readonly opts: { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; maxCalls?: number } = {},
  ) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env) {
    const providers = loadProviders(env);
    return new Models(providers, loadRouting(env, providers), { maxCalls: Number(env.MODEL_MAX_CALLS || 0) || undefined });
  }

  // Tries each model in the role's chain. A retryable failure (rate limit, 5xx,
  // timeout, network) gets one short wait and one more try on the same model,
  // then moves to the next model. Other failures (bad key, bad request) move on at once.
  async chat(o: ChatOptions): Promise<ChatResult> {
    const chain = this.routing[o.role];
    const attempts: ChatResult["attempts"] = [];
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    let last: unknown = null;
    for (const ref of chain) {
      for (let tryNo = 0; tryNo < 2; tryNo++) {
        if (this.opts.maxCalls && this.calls >= this.opts.maxCalls) {
          throw new ModelError(`Model call budget reached (${this.opts.maxCalls} calls)`, null, false);
        }
        const started = Date.now();
        try {
          const r = await this.once(ref, o);
          attempts.push({ ...ref, outcome: "ok", ms: Date.now() - started });
          return { ...r, ...ref, ms: Date.now() - started, attempts };
        } catch (err) {
          last = err;
          const me = err instanceof ModelError ? err : new ModelError(String(err), null, true);
          attempts.push({ ...ref, outcome: `${me.status ?? "error"}: ${me.message.slice(0, 120)}`, ms: Date.now() - started });
          if (!me.retryable) break;
          if (tryNo === 0) await sleep(Math.min(me.retryAfterMs ?? 2000, 20000));
        }
      }
    }
    const summary = attempts.map((a) => `${a.provider}:${a.model} → ${a.outcome}`).join("; ");
    throw new ModelError(`All models for ${o.role} failed: ${summary}`, null, false, null);
  }

  private async once(ref: ModelRef, o: ChatOptions): Promise<{ text: string; tokens_in: number; tokens_out: number }> {
    const p = this.providers[ref.provider];
    if (!p) throw new ModelError(`No key for provider ${ref.provider}`, null, false);
    this.calls++;
    const body: Record<string, unknown> = {
      model: ref.model,
      messages: o.messages,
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
      if (res.status === 400 && o.json && /response_format|json/i.test(raw)) {
        return this.once(ref, { ...o, json: false });
      }
      const ra = Number(res.headers.get("retry-after"));
      const retryable = res.status === 429 || res.status === 408 || res.status >= 500;
      throw new ModelError(`HTTP ${res.status}: ${raw.slice(0, 200)}`, res.status, retryable, Number.isFinite(ra) && ra > 0 ? ra * 1000 : null);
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
    return { text, tokens_in, tokens_out };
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
