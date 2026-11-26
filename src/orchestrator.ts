// The orchestrator: a code-driven state machine. Agents give judgements; rules here
// decide routing, money and human gates, so every decision is auditable.
import { config } from "./config.js";
import { fastTrackLimit, packOf } from "./packs.js";
import { recoveryAgent } from "./agents/recovery.js";
import { formatMoney, message } from "./i18n.js";
import { intakeAgent } from "./agents/intake.js";
import { documentAgent } from "./agents/documents.js";
import { coverageAgent } from "./agents/coverage.js";
import { fraudAgent } from "./agents/fraud.js";
import { copilotAgent } from "./agents/copilot.js";
import { communicationAgent, type Notice } from "./agents/communication.js";
import { readerAgent } from "./agents/reader.js";
import { recordClaim } from "./tools.js";
import { assertTransition } from "./lifecycle.js";
import { tracked } from "./activity.js";
import type { Claim, ClaimDocument, ClaimState, Route, Settlement, Status } from "./types.js";

export interface RunContext {
  queueDepth: number; // open claims right now; drives surge mode (P1)
}

export function log(state: ClaimState, actor: string, action: string, detail?: unknown) {
  state.audit.push({ at: new Date().toISOString(), actor, action, detail });
}

function setStatus(state: ClaimState, status: Status) {
  assertTransition(state.claim.id, state.status, status);
  log(state, "orchestrator", `status -> ${status}`);
  state.status = status;
}

/** Runs one agent; a failure or refusal is logged and returned as null so the claim falls back to a person. */
async function step<T>(state: ClaimState, agent: string, run: () => Promise<T>): Promise<T | null> {
  try {
    const { result, runId, ms } = await tracked({ claimId: state.claim.id }, agent, run);
    log(state, agent, "completed", { runId, ms, result });
    return result;
  } catch (err) {
    const { runId, ms } = err as { runId?: string; ms?: number };
    log(state, agent, "failed", { runId, ms, error: String(err) });
    return null;
  }
}

export async function notify(state: ClaimState, notice: Notice) {
  // Reply in the language the customer asked for, else the one intake detected.
  const language = state.claim.language ?? state.intake?.language ?? "en";
  const message = await step(state, "communication", () => communicationAgent(state.claim, notice, language));
  if (message) state.outbound.push(message);
}

// FR5 Triage: deterministic routing on the agents' findings.
export function triage(state: ClaimState, ctx: RunContext): { route: Route; reasons: string[] } {
  const { claim, coverage, fraud, documents } = state;
  const pack = packOf(claim);
  const { siuThreshold, reviewThreshold } = pack.thresholds;
  const { limit, surge } = fastTrackLimit(pack, ctx.queueDepth);
  const reasons: string[] = [];

  if (!coverage || !fraud || !documents) reasons.push("an agent did not finish; manual handling");
  if (fraud && fraud.riskScore >= siuThreshold) {
    return { route: "siu", reasons: [`fraud risk ${fraud.riskScore.toFixed(2)} >= ${siuThreshold}`] };
  }
  if (fraud && fraud.riskScore >= reviewThreshold) reasons.push(`fraud risk ${fraud.riskScore.toFixed(2)} needs review`);
  if (coverage && !coverage.covered) reasons.push(`${pack.terms.eligibility.toLowerCase()} not confirmed: ${coverage.reason}`);
  if (documents && documents.inconsistencies.length) reasons.push(`inconsistencies: ${documents.inconsistencies.join("; ")}`);
  const fmt = (n: number) => formatMoney(n, claim.currency);
  if (claim.amountClaimed > limit) reasons.push(`amount ${fmt(claim.amountClaimed)} over fast-track limit ${fmt(limit)}${surge ? " (surge)" : ""}`);

  if (reasons.length) return { route: "adjuster", reasons };
  return { route: "fast_track", reasons: [`low risk, covered, under ${fmt(limit)}${surge ? " (surge limit)" : ""}`] };
}

// FR8 Settlement and reinsurance: plain arithmetic, never a model.
export function settle(state: ClaimState, approvedAmount?: number): Settlement {
  const { claim, coverage } = state;
  // Packs that pay nothing (underwriting, KYC) settle as an approval with no money.
  if (!packOf(claim).money) return { payout: 0, reserve: 0, reinsuranceRecovery: 0 };
  const computed = Math.max(0, Math.min(claim.amountClaimed, coverage?.limit ?? 0) - (coverage?.deductible ?? 0));
  const payout = approvedAmount ?? computed;
  return {
    payout,
    reserve: payout,
    reinsuranceRecovery: Math.max(0, payout - config.reinsuranceRetention),
  };
}

async function closeWithPayment(state: ClaimState, approvedAmount?: number) {
  state.settlement = (await step(state, "settlement", async () => settle(state, approvedAmount)))!;
  setStatus(state, "settled");
  await notify(state, { kind: "settled", amount: state.settlement.payout });
  // Recovery: can the payout be won back from a liable third party? Recorded for the recovery team.
  if (packOf(state.claim).recovery && state.settlement.payout > 0) {
    const check = await step(state, "recovery", () => recoveryAgent(state));
    if (check) state.recovery = { ...check, amount: Math.round(check.share * state.settlement.payout) };
  }
  setStatus(state, "closed");
}

/** Every attached image is read in parallel. A file that can't be read is logged and left to the document check. */
async function readDocuments(state: ClaimState, claim: Claim) {
  const withFiles = claim.documents.filter((d): d is ClaimDocument & { file: string } => !!d.file);
  const reads = await Promise.all(
    withFiles.map(async (doc) => {
      const read = await step(state, `reader:${doc.type}`, () => readerAgent(claim, doc));
      return read && { ...read, file: doc.file, statedType: doc.type };
    }),
  );
  return reads.filter((r) => r !== null);
}

/** Runs a claim as far as it can go without a person. */
export async function processClaim(claim: Claim, ctx: RunContext, prior?: ClaimState): Promise<ClaimState> {
  const state: ClaimState = prior ?? { claim, status: "received", outbound: [], audit: [] };
  state.claim = claim;
  log(state, "orchestrator", prior ? "resubmitted" : "received", { channel: claim.channel });

  recordClaim(claim); // the fraud tools compare later claims against this one

  // Fraud and the document reader need only the claim, so they start at once.
  // Intake comes next; the document check and coverage both need its peril.
  const fraudP = step(state, "fraud", () => fraudAgent(claim));
  const readsP = readDocuments(state, claim);
  const intake = await step(state, "intake", () => intakeAgent(claim));
  if (intake) {
    state.intake = intake;
    if (!prior) {
      const pack = packOf(claim);
      const subject = message(claim.language ?? intake.language, "ack", { id: claim.id, case: pack.terms.case }).subject;
      state.outbound.push({ subject, body: intake.acknowledgement });
    }
  }
  const coverageP = intake ? step(state, "coverage", () => coverageAgent(claim, intake)) : Promise.resolve(null);
  state.reads = await readsP;
  const documentsP = step(state, "documents", () => documentAgent(claim, intake?.peril, state.reads ?? []));
  const [documents, fraud, coverage] = await Promise.all([documentsP, fraudP, coverageP]);
  state.documents = documents ?? undefined;
  state.fraud = fraud ?? undefined;
  state.coverage = coverage ?? undefined;

  // Fraud is checked before asking the customer for more, so a suspect claim is not tipped off.
  const fraudHigh = !!fraud && fraud.riskScore >= packOf(claim).thresholds.siuThreshold;
  if (documents && !documents.complete && !fraudHigh) {
    setStatus(state, "awaiting_documents");
    await notify(state, { kind: "request_documents", missing: documents.missing });
    return state;
  }

  const { route, reasons } = (await step(state, "triage", async () => triage(state, ctx)))!;
  state.route = route;
  state.routeReasons = reasons;
  log(state, "triage", `route -> ${route}`, reasons);

  if (route === "siu") {
    setStatus(state, "siu_review");
    await notify(state, { kind: "under_review" });
    return state;
  }
  if (route === "adjuster") {
    state.draft = (await step(state, "copilot", () => copilotAgent(state))) ?? undefined;
    setStatus(state, "awaiting_adjuster");
    return state;
  }
  await closeWithPayment(state);
  return state;
}

/** The customer sends the missing items; the claim runs again with its history kept. */
export function resubmit(state: ClaimState, documents: ClaimDocument[], ctx: RunContext) {
  const claim = { ...state.claim, documents: [...state.claim.documents, ...documents] };
  return processClaim(claim, ctx, state);
}

/** Human gate: an adjuster approves the copilot's draft, optionally with a different amount. */
export async function approve(state: ClaimState, adjuster: string, amount?: number): Promise<ClaimState> {
  if (state.status !== "awaiting_adjuster") throw new Error(`claim ${state.claim.id} is not awaiting an adjuster`);
  const approved = amount ?? state.draft?.amount;
  if (approved == null) throw new Error(`claim ${state.claim.id}: no draft amount, so the adjuster must give one`);
  if (approved < 0) throw new Error(`claim ${state.claim.id}: amount cannot be negative`);
  if (state.coverage && approved > state.coverage.limit) {
    throw new Error(`claim ${state.claim.id}: ${approved} is over the policy limit ${state.coverage.limit}`);
  }
  log(state, `human:${adjuster}`, "approved", { amount: approved });
  await closeWithPayment(state, approved);
  return state;
}

/** Human gate: an adjuster declines the claim. Only a person can decline. */
export async function decline(state: ClaimState, adjuster: string, reason: string): Promise<ClaimState> {
  if (state.status !== "awaiting_adjuster") throw new Error(`claim ${state.claim.id} is not awaiting an adjuster`);
  log(state, `human:${adjuster}`, "declined", { reason });
  setStatus(state, "closed");
  await notify(state, { kind: "declined", reason });
  return state;
}

/**
 * Human gate: the SIU investigator's finding. Cleared claims go to an adjuster with a
 * fresh copilot draft; confirmed concerns are closed, and SIU contacts the customer itself.
 */
export async function siuOutcome(
  state: ClaimState,
  investigator: string,
  outcome: { cleared: boolean; note: string },
): Promise<ClaimState> {
  if (state.status !== "siu_review") throw new Error(`claim ${state.claim.id} is not with SIU`);
  log(state, `human:${investigator}`, outcome.cleared ? "siu cleared" : "siu confirmed concern", { note: outcome.note });
  if (!outcome.cleared) {
    setStatus(state, "closed");
    return state;
  }
  state.route = "adjuster";
  state.routeReasons = [`cleared by SIU: ${outcome.note}`];
  state.draft = (await step(state, "copilot", () => copilotAgent(state))) ?? undefined;
  setStatus(state, "awaiting_adjuster");
  return state;
}
