// Agent activity: every agent run (and the two code rules, triage and settlement) is announced
// as it starts and as it finishes, so a dashboard can show each agent working live.
// The orchestrator and the brain report here; the API turns it into /agents and the "agent" stream event.
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { MOCK, MODEL, PROVIDER } from "./llm.js";
import type { AuditEntry } from "./types.js";

export interface AgentRun {
  runId: string;
  agent: string; // intake, reader, documents, coverage, fraud, copilot, communication, recovery, event, triage, settlement, parametric
  kind: "agent" | "rule"; // a model call, or plain code
  claimId?: string;
  eventId?: string;
  target?: string; // what it worked on, e.g. the document type for the reader
  status: "running" | "completed" | "failed";
  startedAt: string;
  finishedAt?: string;
  ms?: number;
  summary?: string; // one line a person can read
  error?: string;
}

/** What each agent is for, and which pain point it serves (P1 surge, P2 slow response, P3 fraud, P4 wrong files, Value: money back). */
export const AGENTS = [
  { agent: "intake", kind: "agent", painPoint: "P2", title: "Intake", does: "Reads the claim, sets peril and severity, writes the acknowledgement" },
  { agent: "reader", kind: "agent", painPoint: "P4", title: "Document reader", does: "Looks at each photo or scanned document and pulls out plates, dates and totals" },
  { agent: "documents", kind: "agent", painPoint: "P4", title: "Document check", does: "Finds missing documents and facts that don't agree" },
  { agent: "coverage", kind: "agent", painPoint: "P2", title: "Coverage", does: "Checks the policy covers this peril, with limit and deductible" },
  { agent: "fraud", kind: "agent", painPoint: "P3", title: "Fraud", does: "Scores risk from earlier claims, shared contacts and reused files" },
  { agent: "triage", kind: "rule", painPoint: "P1", title: "Triage (rules)", does: "Routes to fast track, adjuster or SIU; tightens limits in a surge" },
  { agent: "copilot", kind: "agent", painPoint: "P2", title: "Adjuster copilot", does: "Drafts the decision, amount and letter for the adjuster" },
  { agent: "settlement", kind: "rule", painPoint: "P2", title: "Settlement (rules)", does: "Calculates payout, reserve and reinsurance recovery" },
  { agent: "communication", kind: "agent", painPoint: "P2", title: "Communication", does: "Writes every message to the customer, in their language" },
  { agent: "recovery", kind: "agent", painPoint: "Value", title: "Recovery", does: "After payment, finds a liable third party to recover the money from" },
  { agent: "event", kind: "agent", painPoint: "P1", title: "Surge event", does: "Writes the operations brief when cases cluster: a flood, an airport shutdown, a card-fraud wave" },
  { agent: "parametric", kind: "rule", painPoint: "P1", title: "Parametric triggers (rules)", does: "Raises crop payouts automatically when the weather index crosses a trigger" },
] as const;

export const activity = new EventEmitter<{ agent: [AgentRun] }>();
activity.setMaxListeners(200);

export const modelLabel = () => (MOCK ? "mock" : `${PROVIDER}:${MODEL}`);

// HARNESS_MOCK_DELAY_MS makes mock agents take about that long, so a demo shows them working.
const MOCK_DELAY = Number(process.env.HARNESS_MOCK_DELAY_MS ?? 0);
const pause = () =>
  MOCK && MOCK_DELAY > 0 ? new Promise((r) => setTimeout(r, MOCK_DELAY * (0.5 + Math.random()))) : Promise.resolve();

/** Splits "reader:photos" into the agent and what it worked on. */
export function parseActor(actor: string) {
  const [agent, target] = actor.split(":");
  return { agent, target };
}

/** Runs one agent and announces it. Throws what the agent throws, after announcing the failure. */
export async function tracked<T>(
  where: { claimId?: string; eventId?: string },
  actor: string,
  run: () => Promise<T>,
): Promise<{ result: T; runId: string; ms: number }> {
  const { agent, target } = parseActor(actor);
  const kind = AGENTS.find((a) => a.agent === agent)?.kind ?? "agent";
  const base = { runId: randomUUID(), agent, kind, target, ...where } as const;
  const startedAt = new Date().toISOString();
  const started = Date.now();
  activity.emit("agent", { ...base, status: "running", startedAt });
  try {
    if (kind === "agent") await pause();
    const result = await run();
    const ms = Date.now() - started;
    activity.emit("agent", { ...base, status: "completed", startedAt, finishedAt: new Date().toISOString(), ms, summary: summarize(agent, result) });
    return { result, runId: base.runId, ms };
  } catch (err) {
    const ms = Date.now() - started;
    activity.emit("agent", { ...base, status: "failed", startedAt, finishedAt: new Date().toISOString(), ms, error: String(err) });
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), { runId: base.runId, ms });
  }
}

/** Rebuilds a claim's finished runs from its audit log (each run's entry carries runId and ms). */
export function runsFromAudit(claimId: string, audit: AuditEntry[]): AgentRun[] {
  const runs: AgentRun[] = [];
  for (const e of audit) {
    if (e.action !== "completed" && e.action !== "failed") continue;
    const d = (e.detail ?? {}) as { runId?: string; ms?: number; result?: unknown; error?: string };
    const { agent, target } = parseActor(e.actor);
    const ms = d.ms ?? 0;
    runs.push({
      runId: d.runId ?? `${claimId}:${runs.length}`,
      agent,
      kind: AGENTS.find((a) => a.agent === agent)?.kind ?? "agent",
      claimId,
      target,
      status: e.action,
      startedAt: new Date(Date.parse(e.at) - ms).toISOString(),
      finishedAt: e.at,
      ms,
      summary: e.action === "completed" ? summarize(agent, d.result) : undefined,
      error: d.error,
    });
  }
  return runs;
}

const money = (n: unknown) => (typeof n === "number" ? `₹${n.toLocaleString("en-IN")}` : "?");

/** One readable line about what an agent decided. */
export function summarize(agent: string, r: any): string {
  if (r == null) return "";
  switch (agent) {
    case "intake":
      return `${String(r.peril).replaceAll("_", " ")}, ${r.severity} severity`;
    case "reader": {
      const bits = [`looks like ${r.actualType}`, r.readable ? "readable" : "not readable"];
      if (r.facts?.assetIds?.length) bits.push(`shows ${r.facts.assetIds.join(", ")}`);
      if (r.facts?.totalAmount != null) bits.push(`total ${money(r.facts.totalAmount)}`);
      if (r.issues?.length) bits.push(`${r.issues.length} issue${r.issues.length > 1 ? "s" : ""}`);
      return bits.join(" · ");
    }
    case "documents":
      return r.complete && !r.inconsistencies?.length
        ? "complete and consistent"
        : [r.missing?.length ? `missing ${r.missing.join(", ")}` : "", r.inconsistencies?.length ? `${r.inconsistencies.length} inconsistencies` : ""]
            .filter(Boolean)
            .join(" · ");
    case "coverage":
      return r.covered ? `covered · limit ${money(r.limit)}, deductible ${money(r.deductible)}` : `not covered: ${r.reason}`;
    case "fraud":
      return `risk ${Number(r.riskScore).toFixed(2)} · ${String(r.recommendation).replaceAll("_", " ")}${r.signals?.length ? ` · ${r.signals.length} signal${r.signals.length > 1 ? "s" : ""}` : ""}`;
    case "triage":
      return `route: ${String(r.route).replace("_", " ")}`;
    case "copilot":
      return `recommends ${String(r.recommendation).replace("_", " ")}${r.amount != null ? ` ${money(r.amount)}` : ""}`;
    case "settlement":
      return `payout ${money(r.payout)}`;
    case "communication":
      return `"${r.subject}"`;
    case "recovery":
      return r.recoverable ? `recoverable from ${r.party} (${Math.round(r.share * 100)}%)` : "no third party liable";
    case "parametric":
      return `${r.triggered} triggered · ${r.created} cases raised`;
    case "event":
      return `${r.name} · ${r.actions?.length ?? 0} actions · trend ${r.trend}`;
    default:
      return "";
  }
}
