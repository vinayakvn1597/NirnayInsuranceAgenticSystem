// FR2 Document check (P4): is the file complete and consistent?
// The agent judges the whole file; hard checks on what the reader extracted run in code,
// so a wrong vehicle or a total that doesn't match is always caught.
import { callAgent, MOCK } from "../llm.js";
import { framing, packOf, requiredDocuments, type Pack } from "../packs.js";
import { DocumentCheckSchema, type Claim, type ClaimState, type DocumentCheck } from "../types.js";

type Reads = NonNullable<ClaimState["reads"]>;

const system = (pack: Pack) => `${framing(pack, "document-check agent")}
You receive a ${pack.terms.case}, the documents supplied (stated type + any text), what the document reader saw in
each attached image, and the list of required document types for this ${pack.terms.case}'s ${pack.terms.category.toLowerCase()}.
A required document is missing if it is absent, empty, unreadable or clearly the wrong document.
List facts that disagree across documents or with the ${pack.terms.case} (dates, amounts, ${pack.terms.asset.toLowerCase()}, names),
and any reader issue the ${pack.terms.handler} must resolve first. Only report what the documents show; do not guess.
- missing: use the exact type names from the required list, nothing else.
- Write each inconsistency so the ${pack.terms.customer} or ${pack.terms.handler} knows exactly what to fix.
- Amounts: only these documents' totals must equal the amount on the ${pack.terms.case}: ${pack.documents.totalMustMatch.join(", ") || "none"}.
  Other documents (a purchase invoice for a repair, a statement) can show different amounts.
- Not inconsistencies: the currency (it is set by the ${pack.terms.contract}, whatever the region), file names
  (they are storage names), or an empty text field on a document whose image was read.`;

export async function documentAgent(claim: Claim, peril: string | undefined, reads: Reads): Promise<DocumentCheck> {
  const pack = packOf(claim);
  const required = requiredDocuments(pack, peril);
  const checked = MOCK
    ? mock(claim, required)
    : await callAgent({
        agent: "documents",
        system: system(pack),
        input: { claim, peril, required, documentReads: reads },
        schema: DocumentCheckSchema,
      });
  return mergeHardChecks(checked, claim, required, reads, pack);
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Rules on the reader's facts. They add to the agent's findings and never remove any. */
export function hardChecks(claim: Claim, required: string[], reads: Reads, pack: Pack = packOf(claim)) {
  const missing: string[] = [];
  const inconsistencies: string[] = [];
  for (const r of reads) {
    const label = `${r.statedType} (${r.file})`;
    // A paper document "read" without a single date, amount or id wasn't really read.
    const f = r.facts;
    if (r.readable && !/photo/.test(r.statedType) && !f.dates.length && !f.amounts.length && f.totalAmount == null && !f.assetIds.length) {
      r.readable = false;
    }
    if (!r.readable) inconsistencies.push(`${label} can't be read clearly; please send a clearer copy`);
    if (!r.matchesStatedType) inconsistencies.push(`${label} looks like a ${r.actualType}, not a ${r.statedType}`);
    const ids = r.facts.assetIds.map(norm);
    if (pack.documents.assetIdMustMatch && ids.length && !ids.includes(norm(claim.assetId))) {
      inconsistencies.push(`${label} shows ${r.facts.assetIds.join(", ")}, but the ${pack.terms.case} is for ${claim.assetId}`);
    }
    const total = r.facts.totalAmount;
    if (pack.documents.totalMustMatch.includes(r.statedType) && total != null && Math.abs(total - claim.amountClaimed) > claim.amountClaimed * 0.01) {
      inconsistencies.push(`${label} totals ${total}, but the ${pack.terms.case} is for ${claim.amountClaimed}`);
    }
  }
  // A file the reader couldn't process (bad file or agent failure) needs a person's eyes.
  for (const d of claim.documents) {
    if (d.file && !reads.some((r) => r.file === d.file && r.statedType === d.type)) {
      inconsistencies.push(`${d.type} (${d.file}) could not be checked automatically; a handler should review it`);
    }
  }
  // A required type whose only copies are unreadable or the wrong document still counts as missing.
  for (const type of required) {
    const docs = claim.documents.filter((d) => d.type === type && (d.content.trim() || d.file));
    const usable = docs.filter((d) => {
      const read = reads.find((r) => r.file === d.file && r.statedType === d.type);
      return !read || (read.readable && read.matchesStatedType);
    });
    if (!usable.length) missing.push(type);
  }
  return { missing, inconsistencies };
}

function mergeHardChecks(checked: DocumentCheck, claim: Claim, required: string[], reads: Reads, pack: Pack): DocumentCheck {
  const hard = hardChecks(claim, required, reads, pack);
  // Keep the agent's "missing" to real required types, even if it wrote a sentence ("photos: unreadable").
  const fromAgent = checked.missing.flatMap((m) => required.filter((r) => m.toLowerCase().startsWith(r)));
  const missing = [...new Set([...fromAgent, ...hard.missing])];
  const inconsistencies = [...checked.inconsistencies, ...hard.inconsistencies.filter((h) => !checked.inconsistencies.includes(h))];
  return { complete: missing.length === 0, missing, inconsistencies };
}

function mock(claim: Claim, required: string[]): DocumentCheck {
  const supplied = new Set(claim.documents.filter((d) => d.content.trim() || d.file).map((d) => d.type));
  const missing = required.filter((r) => !supplied.has(r));
  return { complete: missing.length === 0, missing, inconsistencies: [] };
}
