// P2 Service levels: nobody's claim is forgotten. A sweep checks how long each open claim has
// waited in its status, reminds or updates the customer on a schedule, and escalates to a team
// lead once a limit is passed. Rules in code; the communication agent writes the messages.
import { config } from "./config.js";
import { log, notify } from "./orchestrator.js";
import type { ClaimState, Status } from "./types.js";

export interface Escalation {
  claimId: string;
  status: Status;
  hoursWaiting: number;
  reason: string;
}

type Rule = { remindEveryHours?: number; updateCustomerEveryHours?: number; escalateAfterHours: number };
const RULES = config.sla as Partial<Record<Status, Rule>>;

const HOUR = 3_600_000;

/** When the claim entered its current status. */
function enteredAt(state: ClaimState): number {
  const entry = state.audit.findLast((a) => a.action === `status -> ${state.status}`) ?? state.audit[0];
  return Date.parse(entry.at);
}

/** Last time this follow-up was done in the current status. Uses the sweep's clock, stored in the entry. */
function lastDone(state: ClaimState, action: string, since: number): number | undefined {
  const entry = state.audit.findLast((a) => a.action === action && Date.parse((a.detail as { at: string }).at) >= since);
  return entry && Date.parse((entry.detail as { at: string }).at);
}

export function slaApplies(status: Status) {
  return status in RULES;
}

export async function followUp(state: ClaimState, now: Date) {
  const rule = RULES[state.status];
  const result: { reminded?: boolean; updated?: boolean; escalation?: Escalation } = {};
  if (!rule) return result;

  const t = now.getTime();
  const since = enteredAt(state);
  const hoursWaiting = Math.round((t - since) / HOUR);
  const due = (action: string, everyHours: number) => (t - (lastDone(state, action, since) ?? since)) / HOUR >= everyHours;
  const at = now.toISOString();

  const missing = state.documents?.missing ?? [];
  if (rule.remindEveryHours && missing.length && due("sla reminder", rule.remindEveryHours)) {
    log(state, "sla", "sla reminder", { at, hoursWaiting });
    await notify(state, { kind: "reminder", missing });
    result.reminded = true;
  }
  if (rule.updateCustomerEveryHours && due("sla update", rule.updateCustomerEveryHours)) {
    log(state, "sla", "sla update", { at, hoursWaiting });
    await notify(state, { kind: "progress_update" });
    result.updated = true;
  }
  if (hoursWaiting >= rule.escalateAfterHours && lastDone(state, "sla escalated", since) === undefined) {
    const reason = {
      awaiting_documents: "customer has not sent the missing items: call them, or close the claim as incomplete",
      awaiting_adjuster: "no adjuster decision yet: reassign or prioritise",
      siu_review: "SIU review is overdue: check the investigation's status",
    }[state.status as "awaiting_documents" | "awaiting_adjuster" | "siu_review"];
    result.escalation = { claimId: state.claim.id, status: state.status, hoursWaiting, reason };
    log(state, "sla", "sla escalated", { at, ...result.escalation });
  }
  return result;
}
