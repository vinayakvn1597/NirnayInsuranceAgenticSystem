// FR4 Fraud and duplicates (P3): an explained risk score. It never denies a claim.
import { callAgent, MOCK } from "../llm.js";
import { findDuplicates, findLinkedClaims, findReusedFiles } from "../tools.js";
import { framing, packOf, type Pack } from "../packs.js";
import { FraudSchema, type Claim, type Fraud } from "../types.js";

const system = (pack: Pack) => `${framing(pack, "fraud-screening agent")}
You receive a ${pack.terms.case}, its documents, and evidence from the fraud tools:
- earlierClaimsOnSameAsset: earlier cases on the same ${pack.terms.asset.toLowerCase()} within 30 days.
- linkedClaims: earlier cases by OTHER ${pack.terms.customer}s that share this one's phone or payout account.
- reusedFiles: attached files that are byte-for-byte identical to files sent with an earlier case.
Score the risk that the ${pack.terms.case} is not genuine from 0 (no concern) to 1 (strong evidence).
Strong signals: the same ${pack.terms.asset.toLowerCase()} claimed recently, especially under another name; a document
reused from another case; a payout account or phone shared with another ${pack.terms.customer}; documents that look
edited; dates or amounts that do not match. A new ${pack.terms.customer} or a large amount alone is not a signal.
Name every signal in plain words so an investigator can check it.
Recommend "refer_to_siu" only on strong evidence. You never reject a ${pack.terms.case}; people do.`;

export async function fraudAgent(claim: Claim): Promise<Fraud> {
  const evidence = {
    earlierClaimsOnSameAsset: findDuplicates(claim),
    linkedClaims: findLinkedClaims(claim),
    reusedFiles: findReusedFiles(claim),
  };
  if (MOCK) return mock(claim, evidence);
  return callAgent({
    agent: "fraud",
    system: system(packOf(claim)),
    input: { claim, ...evidence },
    schema: FraudSchema,
    effort: "medium",
  });
}

type Evidence = {
  earlierClaimsOnSameAsset: ReturnType<typeof findDuplicates>;
  linkedClaims: ReturnType<typeof findLinkedClaims>;
  reusedFiles: ReturnType<typeof findReusedFiles>;
};

function mock(claim: Claim, evidence: Evidence): Fraud {
  const signals: string[] = [];
  let score = 0.05;
  for (const r of evidence.reusedFiles) {
    score += 0.4;
    signals.push(`The ${r.type} file is identical to one sent with ${r.earlierClaimId} (${r.earlierCustomer}).`);
  }
  for (const l of evidence.linkedClaims) {
    score += 0.25;
    signals.push(`Shares ${l.shared.join(" and ")} with ${l.claimId} filed by ${l.customerName}.`);
  }
  for (const d of evidence.earlierClaimsOnSameAsset) {
    score += 0.5;
    const other = d.customerId !== claim.customerId ? ` under another name (${d.customerName})` : "";
    signals.push(`Asset ${d.assetId} was claimed on ${d.incidentDate} in ${d.id}${other}.`);
  }
  if (claim.documents.some((doc) => /edited|metadata mismatch/i.test(doc.content))) {
    score += 0.3;
    signals.push("A document shows signs of editing.");
  }
  const riskScore = Math.min(1, score);
  const recommendation = riskScore >= 0.7 ? "refer_to_siu" : riskScore >= 0.3 ? "review" : "proceed";
  return { riskScore, signals, recommendation };
}
