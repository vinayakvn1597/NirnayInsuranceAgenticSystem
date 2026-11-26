// Evaluation for the document pipeline (P4): the reader on each image, then the document check.
// Cases and correct answers live in data/evals/document-cases.json; add real, anonymised claims there.
//   npm run eval:documents             -> live model, RUNS=2 by default
//   HARNESS_MOCK=1 npm run eval:documents
//   CASE=unreadable-estimate npm run eval:documents   -> one case
import { readFileSync } from "node:fs";
import { documentAgent } from "../agents/documents.js";
import { readerAgent } from "../agents/reader.js";
import { MOCK, MODEL, PROVIDER } from "../llm.js";
import type { Claim, ClaimState } from "../types.js";

type Category = "asset" | "amount" | "date" | "unreadable" | "wrong_type";
interface Case {
  id: string;
  about: string;
  peril: string;
  claim: Partial<Claim>;
  expect: { complete: boolean; missing: string[]; issues: Category[] };
  reader?: Record<string, { assetId?: string; total?: number }>;
}

const gold = JSON.parse(readFileSync(new URL("../../data/evals/document-cases.json", import.meta.url), "utf8")) as {
  base: Claim;
  cases: Case[];
};

// How a finding is matched to a category. A finding may fit several; it is a false alarm only if it fits none expected.
const CATEGORIES: Record<Category, RegExp> = {
  unreadable: /unread|can't be read|cannot be read|blur|illegible|legib|clearer copy|not clear/i,
  wrong_type: /looks like an? |not an? (photo|picture|image)|instead of|wrong (document|file)|appears to be an?|is (a|an) (repair_)?estimate|rather than|mislabel/i,
  date: /\bdate|\d{4}-\d{2}-\d{2}/i,
  asset: /MH\d{2}|registration|plate|different vehicle|vehicle (id|number)|asset/i,
  amount: /total|amount|₹|INR|Rs\.?|\d,\d{2,3}|\b\d{4,}\b/i,
};
const UNCHECKED = /could not be checked automatically/i;

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const RUNS = Number(process.env.RUNS ?? 2);
const cases = gold.cases.filter((c) => !process.env.CASE || c.id === process.env.CASE);

const totals = { runs: 0, pass: 0, completeOk: 0, missingOk: 0, issuesExpected: 0, issuesFound: 0, falseAlarms: 0, unchecked: 0, readerFacts: 0, readerFactsOk: 0 };
const failures: string[] = [];

console.log(`document eval · ${MOCK ? "mock" : `${PROVIDER} · ${MODEL}`} · ${cases.length} cases x ${RUNS} runs\n`);

for (const c of cases) {
  const claim: Claim = { ...gold.base, ...c.claim, id: `EV-${c.id}` };
  for (let run = 1; run <= RUNS; run++) {
    totals.runs++;
    const problems: string[] = [];

    // 1. The reader, on every attached image.
    const reads: NonNullable<ClaimState["reads"]> = [];
    for (const doc of claim.documents) {
      if (!doc.file) continue;
      try {
        reads.push({ ...(await readerAgent(claim, { ...doc, file: doc.file })), file: doc.file, statedType: doc.type });
      } catch (err) {
        problems.push(`reader failed on ${doc.file}: ${err}`);
      }
    }
    for (const [file, want] of Object.entries(c.reader ?? {})) {
      const read = reads.find((r) => r.file === file && r.matchesStatedType !== false) ?? reads.find((r) => r.file === file);
      if (want.assetId) {
        totals.readerFacts++;
        if (read?.facts.assetIds.some((a) => norm(a) === norm(want.assetId!))) totals.readerFactsOk++;
        else problems.push(`reader: ${file} plate ${read?.facts.assetIds.join(",") || "none"}, expected ${want.assetId}`);
      }
      if (want.total != null) {
        totals.readerFacts++;
        if (read?.facts.totalAmount === want.total) totals.readerFactsOk++;
        else problems.push(`reader: ${file} total ${read?.facts.totalAmount}, expected ${want.total}`);
      }
    }

    // 2. The document check.
    let check;
    try {
      check = await documentAgent(claim, c.peril, reads);
    } catch (err) {
      problems.push(`document check failed: ${err}`);
      failures.push(`${c.id} run ${run}:\n    - ${problems.join("\n    - ")}`);
      console.log(`${c.id.padEnd(30)} run ${run}: ERROR`);
      continue;
    }

    const completeOk = check.complete === c.expect.complete;
    const missingOk = [...check.missing].sort().join() === [...c.expect.missing].sort().join();
    if (!completeOk) problems.push(`complete ${check.complete}, expected ${c.expect.complete}`);
    if (!missingOk) problems.push(`missing [${check.missing.join(", ")}], expected [${c.expect.missing.join(", ")}]`);

    const found = new Set<Category>();
    for (const finding of check.inconsistencies) {
      if (UNCHECKED.test(finding)) {
        totals.unchecked++;
        problems.push(`not checked: ${finding}`);
        continue;
      }
      const fits = c.expect.issues.filter((cat) => CATEGORIES[cat].test(finding));
      fits.forEach((f) => found.add(f));
      if (!fits.length) {
        totals.falseAlarms++;
        problems.push(`false alarm: ${finding}`);
      }
    }
    const missed = c.expect.issues.filter((cat) => !found.has(cat));
    for (const m of missed) problems.push(`missed ${m} problem`);

    totals.completeOk += +completeOk;
    totals.missingOk += +missingOk;
    totals.issuesExpected += c.expect.issues.length;
    totals.issuesFound += c.expect.issues.length - missed.length;
    const pass = !problems.length;
    if (!pass) {
      for (const r of reads) {
        problems.push(`(reader saw ${r.file} as ${r.actualType}, readable ${r.readable}, ids ${r.facts.assetIds.join(",") || "-"}, total ${r.facts.totalAmount}, dates ${r.facts.dates.join(",") || "-"}${r.issues.length ? `, issues: ${r.issues.join("; ")}` : ""})`);
      }
    }
    totals.pass += +pass;
    console.log(`${c.id.padEnd(30)} run ${run}: ${pass ? "pass" : "FAIL"}`);
    if (!pass) failures.push(`${c.id} run ${run} (${c.about}):\n    - ${problems.join("\n    - ")}`);
  }
}

const pct = (a: number, b: number) => (b ? `${a}/${b} (${Math.round((100 * a) / b)}%)` : "n/a");
console.log(`
cases passed          ${pct(totals.pass, totals.runs)}
complete correct      ${pct(totals.completeOk, totals.runs)}
missing list exact    ${pct(totals.missingOk, totals.runs)}
problems found        ${pct(totals.issuesFound, totals.issuesExpected)}
false alarms          ${totals.falseAlarms}
not checked (errors)  ${totals.unchecked}
reader facts correct  ${pct(totals.readerFactsOk, totals.readerFacts)}`);
if (failures.length) console.log(`\nFailures:\n${failures.join("\n")}`);
