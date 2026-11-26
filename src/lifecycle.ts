// The claim lifecycle: which status may follow which. The orchestrator refuses any
// other move, so a bug or a bad request can never, say, pay a claim that is with SIU.
import type { Status } from "./types.js";

export const TRANSITIONS: Record<Status, readonly Status[]> = {
  received: ["awaiting_documents", "siu_review", "awaiting_adjuster", "settled"],
  // Re-run after the customer sends documents; may still be missing items.
  awaiting_documents: ["awaiting_documents", "siu_review", "awaiting_adjuster", "settled"],
  // SIU clears the claim (back to an adjuster) or confirms the concern (closed).
  siu_review: ["awaiting_adjuster", "closed"],
  // An adjuster approves (settled) or declines (closed).
  awaiting_adjuster: ["settled", "closed"],
  settled: ["closed"],
  closed: [],
};

/** Statuses where the claim is still open work for someone. */
export const OPEN_STATUSES: readonly Status[] = ["received", "awaiting_documents", "siu_review", "awaiting_adjuster", "settled"];

export class IllegalTransition extends Error {
  constructor(claimId: string, from: Status, to: Status) {
    super(`claim ${claimId}: cannot move from ${from} to ${to}`);
  }
}

export function assertTransition(claimId: string, from: Status, to: Status) {
  if (!TRANSITIONS[from].includes(to)) throw new IllegalTransition(claimId, from, to);
}
