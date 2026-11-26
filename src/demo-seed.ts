// Fills data/store with a month of synthetic demo cases across every department, so the
// dashboard has something to show. Each case runs through the real orchestrator with mock
// agents (no API calls); only the timestamps are spread back over the past weeks.
//   npm run demo:seed            -> adds 160 DEMO- cases (or: npm run demo:seed -- 300)
//   npm run demo:seed -- clear   -> removes every DEMO- case, leaving real ones alone
import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { FileStore } from "./brain/store.js";
import { listPacks, type Pack } from "./packs.js";
import { approve, decline, processClaim } from "./orchestrator.js";
import type { Claim, ClaimState } from "./types.js";

const DIR = process.env.STORE_DIR ?? "data/store";
const DAY = 86_400_000;
const HOUR = 3_600_000;

if (process.env.HARNESS_MOCK !== "1") {
  console.error("Run this with mock agents: npm run demo:seed (it sets HARNESS_MOCK=1).");
  process.exit(1);
}

if (process.argv[2] === "clear") {
  const files = (await readdir(DIR).catch(() => [])).filter((f) => f.startsWith("DEMO-"));
  await Promise.all(files.map((f) => unlink(join(DIR, f))));
  console.log(`Removed ${files.length} demo cases from ${DIR}.`);
  process.exit(0);
}

const COUNT = Math.max(1, Math.min(1000, Number(process.argv[2]) || 160));
const store = new FileStore(DIR);

// A seeded random, so two runs give the same picture.
let seed = 20261126;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];

// How much of the volume each pack gets: insurance is the big department.
const WEIGHT: Record<string, number> = {
  motor: 26, home: 12, health: 18, travel: 8, gadget: 6, "motor-proposal": 5,
  chargeback: 14, "loan-kyc": 6, warranty: 7, logistics: 5, subsidy: 4,
};
const packs = listPacks().filter((p) => p.samples.length && WEIGHT[p.id]);
const weighted = packs.flatMap((p) => Array(WEIGHT[p.id]).fill(p) as Pack[]);
const REGIONS = ["Pune", "Mumbai", "Delhi", "Bengaluru", "Chennai", "Hyderabad", "Kolkata", "Ahmedabad", "Jaipur", "Nagpur"];
const NAMES = ["Rohan", "Priya", "Aarav", "Meera", "Kabir", "Sneha", "Vikram", "Ananya", "Farhan", "Lakshmi", "Nikhil", "Pooja", "Siddharth", "Ritu", "Manoj"];
const SURNAMES = ["Patil", "Iyer", "Sharma", "Desai", "Reddy", "Nair", "Banerjee", "Kulkarni", "Singh", "Menon", "Joshi", "Qureshi"];
const LANGS = ["en", "en", "en", "en", "hi", "hi", "mr", "ta", "bn"];

/** Moves a case's history back in time: the agents' part takes seconds, a person's part hours. */
function backdate(state: ClaimState, start: number) {
  let t = start;
  for (const [i, a] of state.audit.entries()) {
    // Mock agents finish in milliseconds; give each step the 1-6 seconds a real model takes,
    // and the first person's step the hours a queue of work takes.
    if (i) t += a.actor.startsWith("human:") && !state.audit.slice(0, i).some((x) => x.actor.startsWith("human:"))
      ? (2 + rand() * 40) * HOUR
      : 1000 + rand() * 5000;
    a.at = new Date(t).toISOString();
  }
}

let made = 0;
const now = Date.now();
for (let i = 0; i < COUNT; i++) {
  const pack = pick(weighted);
  const sample = pick(pack.samples) as unknown as Claim;
  const n = String(i + 1).padStart(4, "0");
  // Volume grows towards today, with a mid-month monsoon spike for motor and home.
  const daysAgo = Math.floor(30 * (1 - Math.sqrt(rand())));
  const spike = ["motor", "home"].includes(pack.id) && rand() < 0.35;
  const start = now - (spike ? 12 + Math.floor(rand() * 3) : daysAgo) * DAY - rand() * 10 * HOUR;
  const scale = pack.money ? pick([0.5, 0.7, 0.9, 1, 1, 1.2, 1.5, 2.5, 5]) : 1;
  const amount = Math.round((sample.amountClaimed * scale) / 100) * 100;
  const assetId = `${sample.assetId}-D${n}`;
  const ring = pack.money && rand() < 0.065;
  const claim: Claim = {
    ...sample,
    id: `DEMO-${n}`,
    customerName: `${pick(NAMES)} ${pick(SURNAMES)}`,
    region: pick(REGIONS),
    assetId,
    // A small ring (about one case in sixteen) shares one phone and bank account, for the fraud screen.
    ...(ring ? { phone: "+91-9000099999", payeeAccount: "****9999" } : { phone: `+91-90000${n.padStart(5, "0")}`, payeeAccount: `****${n}` }),
    amountClaimed: amount,
    language: pick(LANGS),
    // About one case in seven arrives with a document missing. Images are shared between
    // samples, so most demo cases drop the file (the fraud check rightly flags reused photos)
    // and about one in twelve keeps it, to give the fraud screen something to catch.
    documents: (rand() < 0.15 ? sample.documents.slice(1) : sample.documents)
      .map((d) => (d.file && !ring && rand() > 0.08 ? { type: d.type, content: `${d.type.replaceAll("_", " ")} for ${assetId}, total ₹${amount}` } : d)),
  };

  let state = await processClaim(claim, { queueDepth: spike ? 60 : 5 });
  // Older cases that went to a person have usually been decided.
  if (state.status === "awaiting_adjuster" && daysAgo > 3 && rand() < 0.75) {
    state = rand() < 0.85
      ? await approve(state, "demo-adjuster", state.draft?.amount ?? undefined).catch(() => state)
      : await decline(state, "demo-adjuster", "not covered under the policy terms");
  }
  backdate(state, start);
  await store.put(state);
  made++;
}
console.log(`Added ${made} demo cases (DEMO-0001…) to ${DIR}. Remove them with: npm run demo:seed -- clear`);
