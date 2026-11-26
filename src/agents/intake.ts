// FR1 Intake (P2, P4): classify the case and acknowledge it at once, in any time zone and language.
import { callAgent, MOCK } from "../llm.js";
import { framing, packOf, type Pack } from "../packs.js";
import { intakeSchema, type Claim, type Intake } from "../types.js";
import { formatMoney, say } from "../i18n.js";

const system = (pack: Pack) => `${framing(pack, "intake agent")}
You receive a new ${pack.terms.case} as JSON. Choose the ${pack.terms.category.toLowerCase()} from the list
(use "other" only if nothing fits), rate severity (low: minor, medium: significant, high: total loss,
injury, a home that can't be lived in, or a large sum for this ${pack.terms.customer}), detect the
${pack.terms.customer}'s language, and write a one- or two-sentence summary for the ${pack.terms.handler}.
Write a short, warm acknowledgement to the ${pack.terms.customer}. If the case has a "language" field, write
the acknowledgement in that language; otherwise in the language they wrote in. Promise no outcome or timeline.`;

export async function intakeAgent(claim: Claim): Promise<Intake> {
  const pack = packOf(claim);
  if (MOCK) return mock(claim, pack);
  return callAgent({ agent: "intake", system: system(pack), input: claim, schema: intakeSchema(pack.categories) });
}

function mock(claim: Claim, pack: Pack): Intake {
  const text = claim.description.toLowerCase();
  // Hints are tried in the order the pack lists them, so a flood claim that mentions a storm stays a flood.
  const hit = Object.entries(pack.categoryHints).find(([, re]) => new RegExp(re, "i").test(text))?.[0];
  const peril = hit ?? (pack.categories.includes("other") ? "other" : pack.categories[0]);
  const limit = pack.thresholds.fastTrackLimit;
  const severity = claim.amountClaimed > limit * 3 ? "high" : claim.amountClaimed > limit * 0.6 ? "medium" : "low";
  const language = claim.language ?? "en";
  return {
    peril,
    severity,
    language,
    summary: `${pack.name}: ${peril.replaceAll("_", " ")}, ${formatMoney(claim.amountClaimed, claim.currency)} in ${claim.region}.`,
    acknowledgement: say(language, "ack", { name: claim.customerName, id: claim.id, case: pack.terms.case }),
  };
}
