// P1 monsoon surge test: submits many flood claims from one region in a few days, so the brain
// declares a catastrophe event and the event agent writes an operations brief.
//   npm run test:surge              -> 30 claims to http://localhost:8787
//   COUNT=40 npm run test:surge
// Each claim runs about 6 model calls. Against a server using Gemma that is ~180 calls for 30
// claims, so for a free check run the server with HARNESS_MOCK=1 first.
const API = process.env.API_URL ?? "http://localhost:8787";
const KEY = process.env.HARNESS_API_KEY ?? "";
const COUNT = Number(process.env.COUNT ?? 30);

const POLICIES = [
  { policyNumber: "PM-1001", customerId: "CU-01", customerName: "Anita Rao", line: "motor" },
  { policyNumber: "PM-4004", customerId: "CU-04", customerName: "Sameer Kulkarni", line: "motor" },
  { policyNumber: "PH-2002", customerId: "CU-02", customerName: "David Fernandes", line: "home" },
];
const DAYS = ["2026-11-24", "2026-11-25", "2026-11-26"];

const health = await fetch(`${API}/health`).then((r) => r.json()).catch(() => null);
if (!health) {
  console.error(`No harness at ${API}. Start it with: npm run server`);
  process.exit(1);
}
console.log(`Sending ${COUNT} flood claims to ${API} (${health.mode})`);

let sent = 0;
for (let i = 0; i < COUNT; i++) {
  const p = POLICIES[i % POLICIES.length];
  const day = DAYS[Math.min(DAYS.length - 1, Math.floor((i / COUNT) * DAYS.length))];
  const motor = p.line === "motor";
  const asset = motor ? `MH14-FL-${String(3000 + i)}` : `PROP-PUN-${String(5000 + i)}`;
  const amount = motor ? 15_000 + ((i * 3_970) % 40_000) : 60_000 + ((i * 13_110) % 2_00_000);
  const claim = {
    ...p,
    region: "Pune",
    incidentDate: day,
    assetId: asset,
    amountClaimed: amount,
    currency: "INR",
    channel: "app",
    phone: `+91-90000-${String(10000 + i)}`,
    description: motor
      ? `Monsoon flooding on ${day}: water entered the car up to the seats; engine will not start.`
      : `Monsoon flood water entered the ground floor on ${day}; flooring and furniture damaged.`,
    documents: [
      { type: "claim_form", content: `Claim form signed ${day}, ${motor ? "vehicle" : "property"} ${asset}, flood.` },
      { type: "photos", content: `Photos show flood water damage to ${asset}, dated ${day}.` },
      motor
        ? { type: "repair_estimate", content: `Repair estimate for ${asset}: total ₹${amount.toLocaleString("en-IN")}.` }
        : { type: "contractor_estimate", content: `Contractor estimate for ${asset}: total ₹${amount.toLocaleString("en-IN")}.` },
    ],
  };
  const res = await fetch(`${API}/claims`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": KEY },
    body: JSON.stringify(claim),
  });
  const body = await res.json();
  if (!res.ok) {
    console.error(`claim ${i + 1}: ${res.status} ${body.error}`);
    if (res.status === 401) process.exit(1);
    continue;
  }
  sent++;
  process.stdout.write(`\r${sent} sent (${body.id})   `);
}
console.log(`\nDone. Open the Operations page: a "Pune flood" event appears once 25 claims are in.`);
