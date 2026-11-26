// Recovery (subrogation): once a case is paid, is someone else liable for the money?
// The other driver's insurer, the merchant's bank (a chargeback), a subcontracted carrier,
// a component supplier. The agent judges; code works out the amount and records it.
import { callAgent, MOCK } from "../llm.js";
import { framing, lookupContract, packOf, type Pack } from "../packs.js";
import { RecoverySchema, type ClaimState, type RecoveryCheck } from "../types.js";

const system = (pack: Pack) => `${framing(pack, "recovery agent")}
A ${pack.terms.case} has just been paid. Decide whether some or all of the money can be recovered from a third party:
for example another driver or their insurer, a neighbour whose pipe leaked, an airline that caused a delay, the
merchant's bank through a card chargeback, a subcontracted carrier that damaged goods, or a component supplier.
Base it only on the facts given (description, documents, ${pack.terms.contract} details). If nothing points to a
liable third party, say so: recoverable false, share 0. share is the part of the payout that looks recoverable.
nextStep is the first concrete step (e.g. "send a recovery demand to the other driver's insurer").`;

export async function recoveryAgent(state: ClaimState): Promise<RecoveryCheck> {
  const pack = packOf(state.claim);
  const input = {
    case: state.claim,
    category: state.intake?.peril,
    contract: lookupContract(pack, state.claim.policyNumber) ?? null,
    documents: state.reads,
    payout: state.settlement?.payout,
  };
  if (MOCK) return mock(state, pack);
  return callAgent({ agent: "recovery", system: system(pack), input, schema: RecoverySchema });
}

// Mock: recognises the common recovery situations from the words used.
const RULES: { test: RegExp; party: string; share: number; step: string }[] = [
  { test: /hit from behind|rear-ended|other (driver|car|vehicle)|scooter|their fault|hit (me|my)/i, party: "the other driver's insurer", share: 1, step: "Send a recovery demand to the other driver's insurer with the police report and repair invoice." },
  { test: /neighbou?r|upstairs|flat above/i, party: "the neighbour's insurer", share: 1, step: "Write to the neighbour's insurer with the cause of the leak and the repair invoice." },
  { test: /technical fault|airline|cancelled by/i, party: "the airline", share: 0.5, step: "Claim the delay compensation owed by the airline under its passenger rights rules." },
  { test: /did not make|unauthori|never arrived|not received|duplicate|charged twice/i, party: "the merchant's bank (card chargeback)", share: 1, step: "Raise a chargeback through the card network with the dispute evidence." },
  { test: /subcontract|carrier|crushed|damaged in transit/i, party: "the subcontracted carrier", share: 1, step: "Send the carrier a liability claim with the proof of delivery remarks and photos." },
  { test: /defect|pump|motor failed|component/i, party: "the component supplier", share: 0.6, step: "Return the failed part to the supplier and claim under the supply agreement." },
];

function mock(state: ClaimState, pack: Pack): RecoveryCheck {
  const text = `${state.claim.description} ${state.claim.documents.map((d) => d.content).join(" ")} ${JSON.stringify(lookupContract(pack, state.claim.policyNumber)?.details ?? {})}`;
  const rule = RULES.find((r) => r.test.test(text));
  if (!rule) return { recoverable: false, party: "", basis: "Nothing in the file points to a liable third party.", share: 0, nextStep: "" };
  return { recoverable: true, party: rule.party, basis: `The file suggests ${rule.party} may be liable.`, share: rule.share, nextStep: rule.step };
}
