// Parametric cover (crop insurance): no claim form. When a weather index for a district crosses a
// trigger, a case is raised for every active policy there and runs through the normal pipeline:
// coverage and fraud still check it (a plot enrolled twice is caught), small payouts go straight
// through. All of this is plain code; there is no model call in the trigger itself.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tracked } from "./activity.js";
import { listPacks, type Pack } from "./packs.js";
import type { Claim } from "./types.js";

interface Weather {
  index: string;
  unit: string;
  source: string;
  districts: Record<string, Record<string, number>>; // district -> date -> value
}

const DAY = 86_400_000;

export function weatherFor(pack: Pack): Weather | undefined {
  const file = fileURLToPath(new URL(`../packs/${pack.id}/weather.json`, import.meta.url));
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Weather) : undefined;
}

/** The latest date with data, so a test run needs no date. */
function latest(w: Weather) {
  return Object.values(w.districts).flatMap((d) => Object.keys(d)).sort().at(-1)!;
}

/** The index summed over the window ending on asOf (inclusive), and the days it used. */
function windowSum(values: Record<string, number>, asOf: string, days: number) {
  const end = Date.parse(asOf);
  const used = Object.entries(values).filter(([d]) => Date.parse(d) <= end && Date.parse(d) > end - days * DAY);
  return { total: used.reduce((n, [, v]) => n + v, 0), days: used.length, values: Object.fromEntries(used) };
}

export interface TriggerCheck {
  pack: string;
  district: string;
  asOf: string;
  index: string;
  total: number;
  unit: string;
  triggered: { category: string; label: string; payoutShare: number }[];
}

/** Which triggers each district crosses on asOf. For each category the highest payout tier wins. */
export function checkTriggers(asOf?: string): TriggerCheck[] {
  const out: TriggerCheck[] = [];
  for (const pack of listPacks().filter((p) => p.parametric)) {
    const w = weatherFor(pack);
    if (!w) continue;
    const date = asOf ?? latest(w);
    const rule = pack.parametric!;
    for (const [district, values] of Object.entries(w.districts)) {
      const { total, days } = windowSum(values, date, rule.windowDays);
      if (days < rule.windowDays) continue; // not enough data to judge the window
      const hits = rule.triggers.filter((t) => (t.above != null && total > t.above) || (t.below != null && total < t.below));
      const best = new Map<string, (typeof hits)[number]>();
      for (const h of hits) if ((best.get(h.category)?.payoutShare ?? -1) < h.payoutShare) best.set(h.category, h);
      out.push({
        pack: pack.id, district, asOf: date, index: rule.index, total, unit: w.unit,
        triggered: [...best.values()].map(({ category, label, payoutShare }) => ({ category, label, payoutShare })),
      });
    }
  }
  return out;
}

/** The cases a trigger check should raise: one per active policy in a triggered district and category. */
export function parametricCases(checks: TriggerCheck[], tenantId?: string): Claim[] {
  const cases: Claim[] = [];
  for (const c of checks) {
    const pack = listPacks().find((p) => p.id === c.pack)!;
    for (const t of c.triggered) {
      for (const k of pack.contracts) {
        if (k.region !== c.district || k.status !== "active" || !k.covers.includes(t.category)) continue;
        if (c.asOf < k.start || c.asOf > k.end) continue;
        const plot = String(k.details?.plot ?? k.number);
        cases.push({
          // One case per policy, trigger and day, so running the check twice raises nothing new.
          id: `P-${k.number}-${t.category}-${c.asOf}`.toUpperCase().replace(/_/g, "-"),
          channel: "parametric",
          customerId: k.customerId,
          customerName: k.customerName ?? k.customerId,
          policyNumber: k.number,
          line: pack.id,
          region: c.district,
          incidentDate: c.asOf,
          assetId: plot,
          description: `${t.label}. ${c.district} recorded ${c.total} ${c.unit} in the ${pack.parametric!.windowDays} days to ${c.asOf} (${t.category.replaceAll("_", " ")}).`,
          amountClaimed: Math.round(k.limit * t.payoutShare),
          currency: pack.currency,
          tenantId,
          documents: [
            {
              type: "weather_index_certificate",
              content: `Weather index certificate: ${c.index} for ${c.district}, ${pack.parametric!.windowDays} days to ${c.asOf}: ${c.total} ${c.unit}. Trigger met: ${t.label}. Plot ${plot}.`,
            },
          ],
        });
      }
    }
  }
  return cases;
}

/** Runs the trigger check and submits the cases it raises. `submit` is the brain's; existing ids are skipped. */
export async function runParametric(
  submit: (c: Claim) => Promise<unknown>,
  exists: (id: string) => Promise<boolean>,
  opts: { asOf?: string; tenantId?: string } = {},
) {
  const { result } = await tracked({ eventId: "parametric" }, "parametric", async () => {
    const checks = checkTriggers(opts.asOf);
    const raised: string[] = [];
    const skipped: string[] = [];
    for (const c of parametricCases(checks, opts.tenantId)) {
      if (await exists(c.id)) {
        skipped.push(c.id);
        continue;
      }
      raised.push(c.id);
      void submit(c).catch(() => {}); // the brain reports failures on its own stream
    }
    return { checks, triggered: checks.reduce((n, c) => n + c.triggered.length, 0), created: raised.length, raised, skipped };
  });
  return result;
}
