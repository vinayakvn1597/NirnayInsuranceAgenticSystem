// The consolidated dashboard: one read over every department's cases.
// A department is a pack's industry (insurance, banking, retail, logistics, government).
// Everything here is plain counting over stored claim state; no model is involved.
import { getPack, hasPack } from "./packs.js";
import { OPEN_STATUSES } from "./lifecycle.js";
import type { ClaimState, Status } from "./types.js";

const DEPARTMENTS = ["insurance", "banking", "retail", "logistics", "government"] as const;
const DECIDED = new Set<Status>(["settled", "awaiting_adjuster", "siu_review", "closed"]);
const DAY = 86_400_000;

interface Bucket {
  cases: number;
  open: number;
  claimed: number; // money packs only
  paid: number;
  recovery: number;
  reinsurance: number;
  fastTrack: number;
  adjuster: number;
  siu: number;
  awaitingDocs: number;
  routed: number;
  riskSum: number;
  riskN: number;
  decisionMs: number[]; // received -> the agents' route or first human step
  handleMs: number[]; // received -> closed
}

const bucket = (): Bucket => ({
  cases: 0, open: 0, claimed: 0, paid: 0, recovery: 0, reinsurance: 0,
  fastTrack: 0, adjuster: 0, siu: 0, awaitingDocs: 0, routed: 0, riskSum: 0, riskN: 0, decisionMs: [], handleMs: [],
});

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function add(b: Bucket, s: ClaimState) {
  const pack = getPack(s.claim.line);
  b.cases++;
  if (OPEN_STATUSES.includes(s.status)) b.open++;
  if (s.status === "awaiting_documents") b.awaitingDocs++;
  if (pack.money) b.claimed += s.claim.amountClaimed;
  b.paid += s.settlement?.payout ?? 0;
  b.reinsurance += s.settlement?.reinsuranceRecovery ?? 0;
  if (s.recovery?.recoverable) b.recovery += s.recovery.amount ?? 0;
  if (s.route) {
    b.routed++;
    if (s.route === "fast_track") b.fastTrack++;
    if (s.route === "adjuster") b.adjuster++;
    if (s.route === "siu") b.siu++;
  }
  if (s.fraud) { b.riskSum += s.fraud.riskScore; b.riskN++; }
  const start = Date.parse(s.audit[0]?.at ?? "");
  const decided = s.audit.find((a) => a.actor === "orchestrator" && DECIDED.has(a.action.replace("status -> ", "") as Status));
  if (decided && start) b.decisionMs.push(Date.parse(decided.at) - start);
  if (s.status === "closed" && start) b.handleMs.push(Date.parse(s.audit.at(-1)!.at) - start);
}

function finish(b: Bucket) {
  const { decisionMs, handleMs, riskSum, riskN, ...rest } = b;
  return {
    ...rest,
    straightThrough: b.routed ? b.fastTrack / b.routed : null,
    fraudFlagRate: b.routed ? b.siu / b.routed : null,
    avgRisk: riskN ? riskSum / riskN : null,
    medianDecisionMs: median(decisionMs),
    medianHandleMs: median(handleMs),
  };
}

export function dashboard(states: ClaimState[], opts: { days: number; now?: number }) {
  const now = opts.now ?? Date.now();
  const since = opts.days > 0 ? now - opts.days * DAY : 0;
  const inRange = states.filter((s) => hasPack(s.claim.line) && Date.parse(s.audit[0]?.at ?? "") >= since);

  const total = bucket();
  const byDept = new Map<string, Bucket>(DEPARTMENTS.map((d) => [d, bucket()]));
  const byPack = new Map<string, Bucket>();
  const byTenant = new Map<string, Bucket>();
  const statusByDept: Record<string, Partial<Record<Status, number>>> = {};
  const regions = new Map<string, number>();
  const missing = new Map<string, { pack: string; type: string; count: number }>();
  const channels = new Map<string, number>();
  const languages = new Map<string, number>();
  const risk = Array.from({ length: 10 }, () => 0);

  // Daily counts per department across the range (at most 90 days drawn).
  const spanDays = Math.min(opts.days > 0 ? opts.days : 90, 90);
  const firstDay = Math.floor((now - (spanDays - 1) * DAY) / DAY) * DAY;
  const daily = Array.from({ length: spanDays }, (_, i) => ({
    date: new Date(firstDay + i * DAY).toISOString().slice(0, 10),
    ...Object.fromEntries(DEPARTMENTS.map((d) => [d, 0])),
  })) as ({ date: string } & Record<string, number>)[];

  for (const s of inRange) {
    const pack = getPack(s.claim.line);
    const dept = pack.industry;
    add(total, s);
    add(byDept.get(dept)!, s);
    if (!byPack.has(pack.id)) byPack.set(pack.id, bucket());
    add(byPack.get(pack.id)!, s);
    const tenant = s.claim.tenantId ?? "";
    if (!byTenant.has(tenant)) byTenant.set(tenant, bucket());
    add(byTenant.get(tenant)!, s);

    (statusByDept[dept] ??= {})[s.status] = (statusByDept[dept][s.status] ?? 0) + 1;
    if (s.claim.region) regions.set(s.claim.region, (regions.get(s.claim.region) ?? 0) + 1);
    channels.set(s.claim.channel, (channels.get(s.claim.channel) ?? 0) + 1);
    const lang = s.claim.language ?? s.intake?.language ?? "en";
    languages.set(lang, (languages.get(lang) ?? 0) + 1);
    if (s.fraud) risk[Math.min(9, Math.floor(s.fraud.riskScore * 10))]++;
    if (s.status === "awaiting_documents") {
      for (const type of s.documents?.missing ?? []) {
        const key = `${pack.id}|${type}`;
        const m = missing.get(key) ?? { pack: pack.id, type, count: 0 };
        m.count++;
        missing.set(key, m);
      }
    }
    const day = Math.floor((Date.parse(s.audit[0].at) - firstDay) / DAY);
    if (day >= 0 && day < daily.length) daily[day][dept]++;
  }

  // Oldest open cases first: these are the ones a manager chases.
  const attention = inRange
    .filter((s) => OPEN_STATUSES.includes(s.status))
    .map((s) => ({
      id: s.claim.id, pack: s.claim.line, customerName: s.claim.customerName, status: s.status,
      amount: s.claim.amountClaimed, currency: s.claim.currency, fraudRisk: s.fraud?.riskScore ?? null,
      waitingMs: now - Date.parse(s.audit.at(-1)?.at ?? s.audit[0].at),
    }))
    .sort((a, b) => b.waitingMs - a.waitingMs)
    .slice(0, 8);

  const top = (m: Map<string, number>, n: number) =>
    [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, count]) => ({ key, count }));

  return {
    days: opts.days,
    generatedAt: new Date(now).toISOString(),
    currency: "INR",
    totals: finish(total),
    departments: DEPARTMENTS.map((d) => ({ id: d, ...finish(byDept.get(d)!), status: statusByDept[d] ?? {} })),
    packs: [...byPack].map(([id, b]) => {
      const p = getPack(id);
      return { id, name: p.name, industry: p.industry, money: p.money, caseTerm: p.terms.cases, ...finish(b) };
    }).sort((a, b) => b.cases - a.cases),
    tenants: [...byTenant].map(([id, b]) => ({ id, ...finish(b) })).sort((a, b) => b.cases - a.cases),
    daily,
    riskHistogram: risk,
    regions: top(regions, 8),
    channels: top(channels, 8),
    languages: top(languages, 8),
    missingDocuments: [...missing.values()].sort((a, b) => b.count - a.count).slice(0, 6),
    attention,
  };
}
