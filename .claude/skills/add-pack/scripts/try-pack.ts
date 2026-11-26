// Checks a pack and runs each of its samples through the real orchestrator with mock agents.
// Run from the project root:
//   HARNESS_MOCK=1 npx tsx .claude/skills/add-pack/scripts/try-pack.ts <pack-id>
// Importing packs.ts runs the same checks the server runs at startup, so a broken pack fails here first.
import { getPack, listPacks } from "../../../../src/packs.js";
import { processClaim } from "../../../../src/orchestrator.js";
import type { Claim } from "../../../../src/types.js";

if (process.env.HARNESS_MOCK !== "1") {
  console.error("Set HARNESS_MOCK=1 so no model is called.");
  process.exit(1);
}
const id = process.argv[2];
if (!id) {
  console.error(`Usage: try-pack.ts <pack-id>. Packs: ${listPacks().map((p) => p.id).join(", ")}`);
  process.exit(1);
}
const pack = getPack(id);
console.log(`OK: ${listPacks().length} packs load, including "${pack.id}" (${pack.name}, ${pack.industry}).`);
if (!pack.samples.length) console.log("No samples to run. Add at least two: one clean, one that needs a person.");

let i = 0;
for (const sample of pack.samples) {
  i++;
  const claim = { id: `TRY-${id}-${i}`, documents: [], ...sample, line: id, currency: pack.currency } as unknown as Claim;
  const s = await processClaim(claim, { queueDepth: 0 });
  console.log(`\nSample ${i}: ${claim.description}`);
  console.log(`  category:  ${s.intake?.peril ?? "intake failed"}`);
  console.log(`  coverage:  ${s.coverage ? (s.coverage.covered ? `covered, limit ${s.coverage.limit}, deductible ${s.coverage.deductible}` : `NOT covered: ${s.coverage.reason}`) : "failed"}`);
  console.log(`  documents: ${s.documents ? (s.documents.complete ? "complete" : `missing ${s.documents.missing.join(", ")}`) : "failed"}${s.documents?.inconsistencies.length ? `; inconsistencies: ${s.documents.inconsistencies.join("; ")}` : ""}`);
  console.log(`  fraud:     ${s.fraud ? s.fraud.riskScore.toFixed(2) : "failed"}${s.fraud?.signals.length ? ` (${s.fraud.signals.join("; ")})` : ""}`);
  console.log(`  status:    ${s.status}${s.route ? `, route ${s.route}` : ""}`);
  for (const r of s.routeReasons ?? []) console.log(`             - ${r}`);
  if (s.settlement) console.log(`  paid:      ${s.settlement.payout}`);
}
