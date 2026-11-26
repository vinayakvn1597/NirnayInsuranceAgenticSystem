// FR2a Document reader (P4): looks at one document image and says what it really is,
// whether it can be relied on, and which facts it shows. One call per file, run in parallel.
import { callAgent, MOCK } from "../llm.js";
import { loadDocumentFile } from "../tools.js";
import { framing, packOf, type Pack } from "../packs.js";
import { DocumentReadSchema, type Claim, type ClaimDocument, type DocumentRead } from "../types.js";

const system = (pack: Pack) => `${framing(pack, "document reader")}
You see one document image the ${pack.terms.customer} sent, the type they said it was, and the ${pack.terms.case} it belongs to.
- actualType: what the document really is, one of: ${pack.documents.types.map((t) => t.type).join(", ")}, invoice, other.
  matchesStatedType is false if it is a different kind of document.
- readable: false if it is too blurred, dark, cropped or partial to rely on.
- facts: copy exactly what is shown. Dates as YYYY-MM-DD. Amounts as plain numbers.
  totalAmount is the document's total, or null. assetIds are identifiers like the ${pack.terms.asset.toLowerCase()}.
- issues: quality or authenticity concerns the ${pack.terms.handler} should know (unsigned, missing date,
  cropped, signs of editing, text that does not fit the rest). Leave it empty if there are none.
Report only what the image shows. Do not judge whether the ${pack.terms.case} is genuine or covered.`;

export async function readerAgent(claim: Claim, doc: ClaimDocument & { file: string }): Promise<DocumentRead> {
  const { sha256: _hash, ...image } = loadDocumentFile(doc.file); // throws on a bad path or file type
  if (MOCK) return mock(claim, doc);
  return callAgent({
    agent: "reader",
    system: system(packOf(claim)),
    images: [image],
    input: {
      statedType: doc.type,
      note: doc.content || undefined,
      claim: { id: claim.id, line: claim.line, assetId: claim.assetId, incidentDate: claim.incidentDate, amountClaimed: claim.amountClaimed },
    },
    schema: DocumentReadSchema,
  });
}

// Mock mode can't look at images: it trusts the stated type and assumes the document matches the claim.
function mock(claim: Claim, doc: ClaimDocument): DocumentRead {
  const paper = !/photo/.test(doc.type);
  return {
    actualType: doc.type,
    matchesStatedType: true,
    readable: true,
    facts: {
      dates: [claim.incidentDate],
      amounts: paper ? [claim.amountClaimed] : [],
      totalAmount: paper ? claim.amountClaimed : null,
      assetIds: [claim.assetId],
      names: [],
    },
    issues: [],
  };
}
