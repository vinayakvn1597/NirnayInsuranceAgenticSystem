// Brain demo: claims arrive at once, wait in the queue, pause for people, get followed up,
// and cluster into a catastrophe event. Every change is announced as an event.
//   HARNESS_MOCK=1 npm run brain                        -> rule-based agents, no API calls
//   HARNESS_MOCK=1 STORE_DIR=data/store npm run brain   -> keep claim files on disk
//   npm run brain                                       -> live model (parts 1 to 3; the 650-claim surge is mock only)
import { readFileSync } from "node:fs";
import { Brain, FileStore, MemoryStore } from "./brain/index.js";
import { MOCK, MODEL, PROVIDER } from "./llm.js";
import type { Claim } from "./types.js";

const samples = JSON.parse(readFileSync(new URL("../data/sample-claims.json", import.meta.url), "utf8")) as Claim[];
const store = process.env.STORE_DIR ? new FileStore(process.env.STORE_DIR) : new MemoryStore();
// A small event threshold so the demo can show an event with a handful of claims (production: config.catEvent).
const brain = await new Brain({ store, catEventMinClaims: 5 }).init();
const hours = (h: number) => new Date(Date.now() + h * 3_600_000);

let quiet = false; // silence per-claim events during the surge
brain.on("status", ({ claimId, from, to }) => quiet || console.log(`  [status] ${claimId}: ${from} -> ${to}`));
brain.on("rejected", ({ claimId, action, error }) => quiet || console.log(`  [rejected] ${claimId} ${action}: ${error}`));
brain.on("escalation", (e) => quiet || console.log(`  [escalation] ${e.claimId} (${e.status}, ${e.hoursWaiting} h): ${e.reason}`));
brain.on("catEvent", ({ event, declared }) => {
  console.log(`  [cat event] ${declared ? "DECLARED" : "updated"} ${event.id}: brief written at ${event.briefedAtCount} claims, ${event.members.length} now`);
  if (event.brief && !quiet) {
    console.log(`    ${event.brief.name} · trend ${event.brief.trend}`);
    console.log(`    ${event.brief.summary}`);
    for (const a of event.brief.actions) console.log(`    - ${a.action}  [${a.basedOn}]`);
    for (const d of event.brief.dropped) console.log(`    dropped by guard rails: ${d}`);
    console.log(`    broadcast: "${event.brief.customerBroadcast.subject}" ${event.brief.customerBroadcast.body}`);
  }
});

console.log(`mode: ${MOCK ? "mock (no API calls)" : `live ${PROVIDER} · ${MODEL}`} · store: ${process.env.STORE_DIR ?? "memory"}`);

// ---------- Part 1: four claims arrive together ----------
console.log("\n--- Part 1: four claims arrive together ---");
const first = await Promise.all(samples.map((c) => brain.submit(c)));
for (const s of first) {
  console.log(`${s.claim.id}: ${s.status}${s.route ? ` (${s.route})` : ""}${s.routeReasons ? ` · ${s.routeReasons.join("; ")}` : ""}`);
  for (const r of s.reads ?? []) {
    console.log(`  read ${r.statedType}: total ${r.facts.totalAmount} · ids ${r.facts.assetIds.join(",") || "-"}${r.issues.length ? ` · ${r.issues.join("; ")}` : ""}`);
  }
  if (s.documents?.missing.length) console.log(`  missing: ${s.documents.missing.join(", ")}`);
  if (s.documents?.inconsistencies.length) console.log(`  inconsistencies: ${s.documents.inconsistencies.join(" | ")}`);
  if (s.fraud?.signals.length) console.log(`  fraud ${s.fraud.riskScore.toFixed(2)}: ${s.fraud.signals.join(" | ")}`);
}

// ---------- Part 2: follow-up sweep (P2) ----------
console.log("\n--- Part 2: two days pass with no reply from the C-1002 customer ---");
console.log(`sweep at +50 h: ${JSON.stringify(await brain.sweep(hours(50)))}`);
const c1002 = await brain.get("C-1002");
console.log(`C-1002 last message: "${c1002?.outbound.at(-1)?.subject}" ${c1002?.outbound.at(-1)?.body}`);
console.log(`sweep again at +50 h (nothing new is due): ${JSON.stringify(await brain.sweep(hours(50)))}`);

console.log("\nThe customer sends the estimate; the adjuster approves:");
await brain.sendDocuments("C-1002", [
  { type: "contractor_estimate", content: "Contractor estimate ₹1,80,000: flooring and kitchen units." },
]);
await brain.approve("C-1002", "adjuster.priya");

console.log("\nGuard rails: actions the lifecycle does not allow are refused, and nothing is saved:");
await brain.approve("C-1001", "adjuster.priya").catch(() => {});
await brain.submit(samples[0]).catch(() => {});

// ---------- Part 3: a catastrophe event forms (P1) ----------
console.log("\n--- Part 3: six flood claims from Pune over two days ---");
const floodClaim = (i: number, date: string, amount: number): Claim => ({
  ...samples[0],
  id: `F-${String(i).padStart(4, "0")}`,
  customerName: `Customer ${i}`,
  assetId: `MH14-FL-${String(i).padStart(4, "0")}`,
  phone: undefined,
  payeeAccount: undefined,
  incidentDate: date,
  description: "Car stood in flood water on a waterlogged street during monsoon rain; engine and interior damaged.",
  amountClaimed: amount,
  documents: [
    { type: "claim_form", content: `Claim form, flood damage on ${date}.` },
    { type: "photos", content: "6 photos: water line above the wheels, wet interior." },
    { type: "repair_estimate", content: `Garage estimate ₹${amount.toLocaleString("en-IN")}: engine flush, interior.` },
  ],
});
const floods = [1, 2, 3, 4, 5, 6].map((i) => floodClaim(i, i <= 2 ? "2026-11-23" : "2026-11-24", 25_000 + i * 3_000));
await Promise.all(floods.map((c) => brain.submit(c)));
await brain.idle(); // let the event agent finish its brief
console.log(`F-0001 arrived before the event was declared and is tagged: ${(await brain.get("F-0001"))?.eventId}`);

// ---------- Part 4: monsoon surge (mock only) ----------
if (!MOCK) {
  console.log("\nPart 4 (surge, 650 claims) runs in mock mode only, to avoid API cost.");
} else {
  console.log("\n--- Part 4: monsoon surge, 650 flood claims of ₹70,000 at once ---");
  const surgeClaims = Array.from({ length: 650 }, (_, i) => ({
    ...floodClaim(100 + i, "2026-11-25", 70_000),
    id: `S-${String(i + 1).padStart(4, "0")}`,
  }));
  // The same car claimed twice: the brain's own history catches it.
  surgeClaims.push({ ...surgeClaims[0], id: "S-DUP", amountClaimed: 65_000 });

  quiet = true;
  const started = Date.now();
  const results = await Promise.all(surgeClaims.map((c) => brain.submit(c)));
  await brain.idle();
  quiet = false;

  const routes = results.reduce<Record<string, number>>((n, s) => ((n[s.route ?? s.status] = (n[s.route ?? s.status] ?? 0) + 1), n), {});
  console.log(`processed ${results.length} claims in ${Date.now() - started} ms`);
  console.log(`routes: ${JSON.stringify(routes)}`);
  console.log("  fast_track = handled while the queue was over 500, so the surge limit of ₹1,00,000 applied");
  console.log("  adjuster   = handled after the queue fell under 500, so the normal ₹50,000 limit applied");
  const dup = results.find((s) => s.claim.id === "S-DUP");
  console.log(`S-DUP: ${dup?.route} · ${dup?.routeReasons?.join("; ")}`);
  console.log(`events: ${brain.catEvents().map((e) => `${e.id} (${e.members.length} claims, ${e.briefs} briefs)`).join(", ")}`);

  quiet = true;
  console.log(`sweep at +50 h: ${JSON.stringify(await brain.sweep(hours(50)))}`);
  quiet = false;
}
console.log(`\nstats: ${JSON.stringify(await brain.stats())}`);
