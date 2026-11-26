// FR6 Communication (P2): proactive updates and one consolidated request for missing items,
// in the customer's own language and the pack's own words.
import { callAgent, MOCK } from "../llm.js";
import { framing, packOf, type Pack } from "../packs.js";
import { formatMoney, message } from "../i18n.js";
import { MessageSchema, type Claim, type Message } from "../types.js";

export type Notice =
  | { kind: "request_documents"; missing: string[] }
  | { kind: "under_review" }
  | { kind: "settled"; amount: number }
  | { kind: "declined"; reason: string }
  | { kind: "reminder"; missing: string[] }
  | { kind: "progress_update" };

const system = (pack: Pack) => `${framing(pack, "customer communication agent")}
Write one short message (subject + body) to the ${pack.terms.customer} about their ${pack.terms.case}, in plain, kind language.
Write in the language given in "language" (an ISO 639-1 code such as en, hi, mr, ta); keep ids and amounts as they are.
- request_documents: ask for every missing item in ONE message, as a short list, saying why each is needed.
- under_review: say it is being reviewed by a specialist. Never mention fraud, investigation or suspicion.
- settled: ${pack.money ? `confirm the amount and that the ${pack.terms.payout} is on its way` : `confirm the ${pack.terms.case} is approved (there is no amount)`}.
- reminder: a gentle reminder that we still need the listed items before we can continue.
- progress_update: it is still being worked on and has not been forgotten. Never mention fraud.
- declined: explain the ${pack.terms.handler}'s reason kindly and say how to ask for a review or complain.
Do not promise timelines or outcomes beyond what the notice states.`;

export async function communicationAgent(claim: Claim, notice: Notice, language = claim.language ?? "en"): Promise<Message> {
  const pack = packOf(claim);
  if (MOCK) return mock(claim, notice, pack, language);
  const labels = (types: string[]) => types.map((t) => pack.documents.types.find((d) => d.type === t)?.label ?? t);
  return callAgent({
    agent: "communication",
    system: system(pack),
    input: {
      customerName: claim.customerName,
      caseId: claim.id,
      language,
      currency: claim.currency,
      notice: "missing" in notice ? { ...notice, missing: labels(notice.missing) } : notice,
    },
    schema: MessageSchema,
  });
}

function mock(claim: Claim, notice: Notice, pack: Pack, language: string): Message {
  const vars = {
    name: claim.customerName,
    id: claim.id,
    case: pack.terms.case,
    payout: pack.terms.payout,
    currency: claim.currency,
    missing: "missing" in notice ? notice.missing.map((t) => pack.documents.types.find((d) => d.type === t)?.label ?? t).join(", ") : "",
    amount: "amount" in notice ? notice.amount : "",
    money: "amount" in notice ? formatMoney(notice.amount, claim.currency) : "",
    reason: "reason" in notice ? notice.reason : "",
  };
  if (notice.kind === "settled" && !pack.money) return message(language, "approved", vars);
  return message(language, notice.kind, vars);
}
