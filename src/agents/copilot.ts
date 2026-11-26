// FR7 Adjuster copilot: drafts the decision for a person to approve or change.
import { callAgent, MOCK } from "../llm.js";
import { framing, packOf, type Pack } from "../packs.js";
import { formatMoney } from "../i18n.js";
import { DecisionDraftSchema, type ClaimState, type DecisionDraft } from "../types.js";

const system = (pack: Pack) => `${framing(pack, `${pack.terms.handler} copilot`)}
You receive everything the other agents found about one ${pack.terms.case}. Draft a decision for the ${pack.terms.handler}:
a recommendation, ${pack.money
  ? `the amount (the amount on the ${pack.terms.case} capped at the limit, minus the deductible, or 0 to decline)`
  : `the amount (the amount on the ${pack.terms.case} if you recommend approval, capped at the limit, or 0 to reject); "pay" means approve`},
a rationale citing the findings, and a decision letter to the ${pack.terms.customer}.
The ${pack.terms.handler} will edit and sign it; write it so they can approve it as-is when they agree.
Never recommend declining on fraud suspicion alone; say what must be verified instead.`;

export async function copilotAgent(state: ClaimState): Promise<DecisionDraft> {
  const findings = {
    claim: state.claim,
    intake: state.intake,
    documents: state.documents,
    coverage: state.coverage,
    fraud: state.fraud,
    routeReasons: state.routeReasons,
  };
  if (MOCK) return mock(state);
  return callAgent({
    agent: "copilot",
    system: system(packOf(state.claim)),
    input: findings,
    schema: DecisionDraftSchema,
    effort: "medium",
  });
}

function mock(state: ClaimState): DecisionDraft {
  const { claim, coverage } = state;
  const pack = packOf(claim);
  if (!coverage?.covered) {
    return {
      recommendation: "need_more_info",
      amount: 0,
      rationale: `Coverage not confirmed: ${coverage?.reason ?? "unknown"}. Verify before any decline.`,
      letter: `Dear ${claim.customerName}, we need a little more information about ${pack.terms.case} ${claim.id}.`,
    };
  }
  const amount = Math.max(0, Math.min(claim.amountClaimed, coverage.limit) - (pack.money ? coverage.deductible : 0));
  return {
    recommendation: "pay",
    amount,
    rationale: `${pack.terms.eligibility} confirmed (${coverage.reason}); file complete; routed for review because: ${state.routeReasons?.join("; ")}.`,
    letter: pack.money
      ? `Dear ${claim.customerName}, we are pleased to confirm a ${pack.terms.payout} of ${formatMoney(amount, claim.currency)} for ${pack.terms.case} ${claim.id}.`
      : `Dear ${claim.customerName}, we are pleased to confirm that your ${pack.terms.case} ${claim.id} has been approved.`,
  };
}
