// Demo: runs the three sample claims through the harness and prints what happened.
//   HARNESS_MOCK=1 npm run demo   -> rule-based agents, no API calls
//   npm run demo                  -> live Claude agents (needs ANTHROPIC_API_KEY or `ant auth login`)
import { readFileSync } from "node:fs";
import { MOCK, MODEL, PROVIDER } from "./llm.js";
import { approve, processClaim, resubmit, type RunContext } from "./orchestrator.js";
import type { Claim, ClaimState } from "./types.js";

const claims = JSON.parse(readFileSync(new URL("../data/sample-claims.json", import.meta.url), "utf8")) as Claim[];
const ctx: RunContext = { queueDepth: Number(process.env.QUEUE_DEPTH ?? 120) };

function report(state: ClaimState, label: string) {
  console.log(`\n=== ${state.claim.id} · ${label} ===`);
  console.log(`status: ${state.status}${state.route ? ` · route: ${state.route}` : ""}`);
  if (state.routeReasons) console.log(`why: ${state.routeReasons.join("; ")}`);
  if (state.documents && !state.documents.complete) console.log(`missing: ${state.documents.missing.join(", ")}`);
  for (const r of state.reads ?? []) {
    console.log(`read ${r.statedType}: ${r.actualType}${r.readable ? "" : " (unreadable)"} · total ${r.facts.totalAmount} · ids ${r.facts.assetIds.join(",") || "-"}${r.issues.length ? ` · issues: ${r.issues.join("; ")}` : ""}`);
  }
  if (state.documents?.inconsistencies.length) console.log(`inconsistencies: ${state.documents.inconsistencies.join(" | ")}`);
  if (state.fraud?.signals.length) console.log(`fraud signals (${state.fraud.riskScore.toFixed(2)}): ${state.fraud.signals.join(" | ")}`);
  if (state.draft) console.log(`copilot draft: ${state.draft.recommendation} ${state.draft.amount} · ${state.draft.rationale}`);
  if (state.settlement) console.log(`settlement: ${JSON.stringify(state.settlement)}`);
  const last = state.outbound.at(-1);
  if (last) console.log(`last message to customer: "${last.subject}" ${last.body}`);
  const failed = state.audit.filter((a) => a.action === "failed");
  for (const f of failed) console.log(`agent failure -> manual fallback: ${f.actor}: ${JSON.stringify(f.detail)}`);
  console.log(`audit entries: ${state.audit.length}`);
}

console.log(`mode: ${MOCK ? "mock (no API calls)" : `live ${PROVIDER} · ${MODEL}`} · queue depth ${ctx.queueDepth}`);

const [motor, flood, suspect, reused] = claims;

report(await processClaim(motor, ctx), "small clean motor claim");

let floodState = await processClaim(flood, ctx);
report(floodState, "monsoon flood, file incomplete");
floodState = await resubmit(floodState, [{ type: "contractor_estimate", content: "Contractor estimate ₹1,80,000: flooring and kitchen units." }], ctx);
report(floodState, "after the customer sends the estimate");
floodState = await approve(floodState, "adjuster.priya");
report(floodState, "after the adjuster approves");

report(await processClaim(suspect, ctx), "same vehicle claimed last week by someone else");

report(await processClaim(reused, ctx), "reused photo, estimate for another car, phone shared with C-1003");
