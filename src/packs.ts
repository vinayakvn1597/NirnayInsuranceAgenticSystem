// Domain packs: everything that differs between lines of business and industries lives in
// packs/<id>/pack.json, not in code. A pack names its cases and documents, lists the causes
// (perils, dispute reasons, defect types...), sets thresholds, and holds its contracts
// (policies, card accounts, warranties...). The agents, rules, brain and front end read from it,
// so a new market is a new folder plus an evaluation set.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { config } from "./config.js";

const Terms = z.object({
  case: z.string(), // "claim", "dispute", "application"
  cases: z.string(),
  customer: z.string(), // "policyholder", "cardholder", "applicant"
  contract: z.string(), // "policy", "card account", "warranty", "scheme registration"
  contractNumber: z.string(), // form label, e.g. "Policy number"
  asset: z.string(), // form label for assetId, e.g. "Vehicle registration"
  category: z.string(), // what "peril" means here, e.g. "Cause of loss", "Dispute reason"
  eligibility: z.string(), // what the coverage check is called, e.g. "Coverage", "Eligibility"
  amount: z.string(), // form label for amountClaimed
  payout: z.string(), // "payment", "refund", "subsidy", "approval"
  handler: z.string(), // the person who decides: "adjuster", "disputes analyst"
});

const Contract = z.object({
  number: z.string(),
  customerId: z.string(),
  customerName: z.string().optional(),
  status: z.enum(["active", "lapsed", "closed"]),
  start: z.string(),
  end: z.string(),
  covers: z.array(z.string()), // categories this contract covers
  limit: z.number(),
  deductible: z.number(),
  region: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(), // anything else the agents should see
});

const Parametric = z.object({
  index: z.string(), // e.g. "rainfall_mm"
  windowDays: z.number(),
  triggers: z.array(
    z.object({
      category: z.string(),
      // The index summed over windowDays, compared with a threshold. Payout is a share of the limit.
      above: z.number().optional(),
      below: z.number().optional(),
      payoutShare: z.number().min(0).max(1),
      label: z.string(),
    }),
  ),
});

export const PackSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  industry: z.enum(["insurance", "banking", "retail", "logistics", "government"]),
  description: z.string(),
  org: z.string(), // "an insurer", "a bank": used in prompts
  context: z.string(), // a paragraph about this business for every agent
  terms: Terms,
  money: z.boolean(), // false: the outcome is approve or reject, nothing is paid
  currency: z.string(),
  categories: z.array(z.string()).min(1),
  categoryHints: z.record(z.string(), z.string()).default({}), // regex per category, for mock mode
  documents: z.object({
    types: z.array(z.object({ type: z.string(), label: z.string() })),
    required: z.array(z.string()),
    byCategory: z.record(z.string(), z.array(z.string())).default({}),
    // Documents whose total must equal the amount on the case (an estimate, a bill). Others may differ.
    totalMustMatch: z.array(z.string()).default([]),
    // True when every document should show the case's asset id (a plate, a serial number), so any other id is flagged.
    assetIdMustMatch: z.boolean().default(true),
  }),
  thresholds: z.object({ fastTrackLimit: z.number(), siuThreshold: z.number(), reviewThreshold: z.number() }),
  catEvent: z.object({ categories: z.array(z.string()) }).nullable().default(null),
  recovery: z.boolean().default(false), // look for a third party to recover the payout from
  parametric: Parametric.optional(),
  contracts: z.array(Contract),
  samples: z.array(z.record(z.string(), z.unknown())).default([]),
});

export type Pack = z.infer<typeof PackSchema>;
export type PackContract = z.infer<typeof Contract>;

const DIR = fileURLToPath(new URL("../packs/", import.meta.url));

function load(): Map<string, Pack> {
  const packs = new Map<string, Pack>();
  for (const id of readdirSync(DIR).sort()) {
    const file = `${DIR}${id}/pack.json`;
    if (!existsSync(file)) continue;
    const parsed = PackSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) throw new Error(`packs/${id}/pack.json is invalid: ${z.prettifyError(parsed.error)}`);
    const pack = parsed.data;
    if (pack.id !== id) throw new Error(`packs/${id}/pack.json has id "${pack.id}"; it must match the folder`);
    const known = new Set(pack.documents.types.map((t) => t.type));
    for (const t of [...pack.documents.required, ...Object.values(pack.documents.byCategory).flat()]) {
      if (!known.has(t)) throw new Error(`pack ${id}: document type "${t}" is required but not listed in documents.types`);
    }
    for (const c of [...Object.keys(pack.documents.byCategory), ...(pack.catEvent?.categories ?? []), ...pack.contracts.flatMap((k) => k.covers)]) {
      if (!pack.categories.includes(c)) throw new Error(`pack ${id}: category "${c}" is used but not listed in categories`);
    }
    packs.set(id, pack);
  }
  if (!packs.size) throw new Error("no packs found in packs/");
  return packs;
}

const PACKS = load();

export const listPacks = () => [...PACKS.values()];
export const hasPack = (id: string) => PACKS.has(id);

export function getPack(id: string): Pack {
  const pack = PACKS.get(id);
  if (!pack) throw new Error(`unknown pack "${id}"`);
  return pack;
}

/** The pack a claim belongs to. `line` holds the pack id (motor, home, health, chargeback...). */
export const packOf = (claim: { line: string }) => getPack(claim.line);

export function lookupContract(pack: Pack, number: string): PackContract | undefined {
  return pack.contracts.find((c) => c.number === number);
}

export function requiredDocuments(pack: Pack, category?: string): string[] {
  return [...pack.documents.required, ...(category ? pack.documents.byCategory[category] ?? [] : [])];
}

/** The pack's fast-track limit, raised in surge mode (P1). */
export function fastTrackLimit(pack: Pack, queueDepth: number): { limit: number; surge: boolean } {
  const surge = queueDepth >= config.surge.queueDepthTrigger;
  const base = pack.thresholds.fastTrackLimit;
  const limit = surge ? Math.min(base * config.surge.fastTrackMultiplier, Math.max(base, config.surge.maxFastTrackLimit)) : base;
  return { limit, surge };
}

/** Opening lines for every agent's system prompt, in the pack's own words. */
export function framing(pack: Pack, role: string) {
  const t = pack.terms;
  return `You are the ${role} for ${pack.org}'s ${t.case} team (${pack.name}).
${pack.context}
Words used here: a "${t.case}" is raised by a ${t.customer} under a ${t.contract}; the ${t.category.toLowerCase()}
is one of: ${pack.categories.join(", ")}. ${pack.money ? `A successful ${t.case} ends in a ${t.payout}.` : `Nothing is paid: a ${t.case} is approved or rejected.`}
Amounts are in ${pack.currency}${pack.currency === "INR" ? "; write them with the rupee sign and Indian digit grouping, e.g. ₹1,20,000 (one lakh twenty thousand)" : ""}.`;
}

/** What the front end needs to draw forms and labels for each pack. */
export function packSummary(pack: Pack) {
  const { contracts, samples, context, ...rest } = pack;
  return {
    ...rest,
    contractCount: contracts.length,
    sampleCount: samples.length,
    exampleContracts: contracts.slice(0, 6).map((c) => ({ number: c.number, customerId: c.customerId, customerName: c.customerName, covers: c.covers })),
  };
}
