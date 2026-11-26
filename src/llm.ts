import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { config } from "./config.js";

// HARNESS_MOCK=1 runs every agent with deterministic rules instead of Claude,
// so the workflow can be tested without credentials or cost.
export const MOCK = process.env.HARNESS_MOCK === "1";

// Which model service the agents call: "anthropic" (Claude, the default) or "openrouter"
// (open models such as Gemma 4, for testing). Only this file knows the difference.
export const PROVIDER = (process.env.HARNESS_PROVIDER ?? "anthropic") as "anthropic" | "openrouter";
export const MODEL = PROVIDER === "openrouter" ? (process.env.OPENROUTER_MODEL ?? config.openrouterModel) : config.model;

export class AgentRefusal extends Error {
  constructor(agent: string, explanation?: string | null) {
    super(`${agent} declined the request${explanation ? `: ${explanation}` : ""}`);
  }
}

let client: Anthropic | undefined;

export interface AgentImage {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  data: string; // base64
}

interface AgentCall<S extends z.ZodType> {
  agent: string;
  system: string;
  input: unknown;
  schema: S;
  effort?: "low" | "medium" | "high";
  images?: AgentImage[]; // shown to the model before the JSON input
}

/**
 * One agent turn: a stable system prompt (cached), the case data as JSON,
 * and an output validated against the agent's zod schema.
 */
export async function callAgent<S extends z.ZodType>(opts: AgentCall<S>): Promise<z.infer<S>> {
  if (PROVIDER === "openrouter") return callOpenRouter(opts);
  client ??= new Anthropic();
  const response = await client.beta.messages.parse({
    model: config.model,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // re-run on a fallback model if a safety classifier declines
    system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
    output_config: {
      effort: opts.effort ?? "low",
      format: betaZodOutputFormat(opts.schema),
    },
    messages: [
      {
        role: "user",
        content: [
          ...(opts.images ?? []).map((img) => ({
            type: "image" as const,
            source: { type: "base64" as const, media_type: img.mediaType, data: img.data },
          })),
          { type: "text" as const, text: JSON.stringify(opts.input, null, 2) },
        ],
      },
    ],
  });

  if (response.stop_reason === "refusal") {
    throw new AgentRefusal(opts.agent, response.stop_details?.explanation);
  }
  if (response.parsed_output == null) {
    throw new Error(`${opts.agent} returned no valid output (stop_reason: ${response.stop_reason})`);
  }
  return response.parsed_output as z.infer<S>;
}

// ---------- OpenRouter (open models, for testing) ----------
// Claude-only features (effort, prompt caching, fallback on decline) are not available here.
// The reply is still checked against the same zod schema, so a bad answer falls back to a person.

async function callOpenRouter<S extends z.ZodType>(opts: AgentCall<S>): Promise<z.infer<S>> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set (put it in .env)");

  const body = JSON.stringify({
    model: MODEL,
    temperature: 0,
    messages: [
      { role: "system", content: opts.system },
      {
        role: "user",
        content: [
          ...(opts.images ?? []).map((img) => ({
            type: "image_url",
            image_url: { url: `data:${img.mediaType};base64,${img.data}` },
          })),
          { type: "text", text: JSON.stringify(opts.input, null, 2) },
        ],
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: opts.agent, strict: true, schema: z.toJSONSchema(opts.schema) },
    },
    provider: { require_parameters: true }, // only route to hosts that enforce the schema
  });

  // A host that stalls is abandoned after 45 s and the call retried (OpenRouter often picks
  // another host), so one slow server can't hold up the claim or drop a customer message.
  const MAX_ATTEMPTS = 4;
  const backoff = (attempt: number) => new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  type Reply = {
    error?: { message?: string };
    choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
  };
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    let data: Reply;
    try {
      // The timeout covers reading the reply too, so both sit inside the retry.
      res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-Title": "claims-harness" },
        body,
        signal: AbortSignal.timeout(45_000),
      });
      data = (await res.json()) as Reply;
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) throw new Error(`${opts.agent}: no reply after ${MAX_ATTEMPTS} attempts: ${err}`);
      await backoff(attempt);
      continue;
    }
    // 402 "in-flight requests" means the credit balance can't cover this many parallel calls:
    // wait for the others to finish and try again. Any other 402 (no credit at all) is final.
    const retryable =
      res.status === 429 || res.status >= 500 || (res.status === 402 && /in-flight/i.test(data.error?.message ?? ""));
    if (retryable && attempt < MAX_ATTEMPTS) {
      await backoff(attempt + 1);
      continue;
    }
    if (!res.ok || data.error) throw new Error(`${opts.agent}: OpenRouter ${res.status}: ${data.error?.message ?? "request failed"}`);
    const choice = data.choices?.[0];
    if (choice?.message?.refusal) throw new AgentRefusal(opts.agent, choice.message.refusal);
    const text = (choice?.message?.content ?? "").replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
    if (!text) throw new Error(`${opts.agent} returned no content (finish_reason: ${choice?.finish_reason})`);
    return opts.schema.parse(JSON.parse(text)) as z.infer<S>;
  }
}
