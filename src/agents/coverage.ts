// FR3 Coverage / eligibility: does the contract (policy, card account, warranty, scheme...) cover this case?
import { callAgent, MOCK } from "../llm.js";
import { framing, lookupContract, packOf, type Pack, type PackContract } from "../packs.js";
import { CoverageSchema, type Claim, type Coverage, type Intake } from "../types.js";

const system = (pack: Pack) => `${framing(pack, `${pack.terms.eligibility.toLowerCase()} agent`)}
You receive a ${pack.terms.case}, its ${pack.terms.category.toLowerCase()}, and the ${pack.terms.contract} record (or null if
none was found). Decide whether it is covered: the ${pack.terms.contract} must exist, be active, belong to this
${pack.terms.customer}, cover the date of the ${pack.terms.case}, and list the ${pack.terms.category.toLowerCase()} in "covers".
Check any extra conditions in the record's details (caps, windows, regions). Give the reason in one sentence the
${pack.terms.customer} could understand. Copy limit and deductible from the record; use 0 for both if there is none.
You recommend only. A person makes any decision to decline or reject.`;

export async function coverageAgent(claim: Claim, intake: Intake): Promise<Coverage> {
  const pack = packOf(claim);
  const contract = lookupContract(pack, claim.policyNumber) ?? null;
  if (MOCK) return mock(claim, intake, pack, contract);
  return callAgent({
    agent: "coverage",
    system: system(pack),
    input: { case: claim, category: intake.peril, contract },
    schema: CoverageSchema,
  });
}

function mock(claim: Claim, intake: Intake, pack: Pack, contract: PackContract | null): Coverage {
  const { contract: word, category } = pack.terms;
  if (!contract) return { covered: false, reason: `No ${word} found with this number.`, limit: 0, deductible: 0 };
  const label = intake.peril.replaceAll("_", " ");
  const problems: string[] = [];
  if (contract.status !== "active") problems.push(`the ${word} is ${contract.status}`);
  if (contract.customerId !== claim.customerId) problems.push(`the ${word} belongs to someone else`);
  if (claim.incidentDate < contract.start || claim.incidentDate > contract.end) problems.push(`the date is outside the ${word} period`);
  if (!contract.covers.includes(intake.peril)) problems.push(`${label} is not a covered ${category.toLowerCase()}`);
  return {
    covered: problems.length === 0,
    reason: problems.length ? `Not covered: ${problems.join("; ")}.` : `${label} is covered under ${contract.number}.`,
    limit: contract.limit,
    deductible: contract.deductible,
  };
}
