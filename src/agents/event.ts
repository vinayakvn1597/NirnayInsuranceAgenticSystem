// FR9 Catastrophe event agent (P1): when many weather claims cluster in one region, the brain
// declares an event and this agent writes the operations brief and one broadcast to customers.
// Code does everything that has a right answer: the figures, the trend, the fraud watch, and
// guard rails that drop actions the figures don't support. The agent writes the words.
import { callAgent, MOCK } from "../llm.js";
import { formatMoney } from "../i18n.js";
import { CatEventDraftSchema, type CatEventBrief, type CatEventDraft } from "../types.js";

export interface CatEventStats {
  id: string;
  pack: string; // the pack's name, e.g. "Motor insurance", "Card disputes (chargebacks)"
  caseWord: string; // "claim", "dispute"
  region: string;
  peril: string;
  firstIncident: string;
  lastIncident: string;
  trend: CatEventBrief["trend"];
  claimCount: number;
  totalClaimed: number;
  averageClaim: number;
  largestClaim: number;
  currency: string;
  byLine: Record<string, number>;
  bySeverity: Record<string, number>;
  highSeverityClaims: number;
  claimsOverFastTrackLimit: number;
  claimsPerIncidentDay: Record<string, number>;
  queueDepth: number;
  surgeMode: boolean;
  fastTrackLimit: number;
}

/** Rising, falling or steady: the latest incident day against the day before it. */
export function trendOf(perDay: Record<string, number>): CatEventBrief["trend"] {
  const counts = Object.keys(perDay).sort().map((d) => perDay[d]);
  if (counts.length < 2) return "rising"; // a new event with one day of claims is still building
  const [prev, last] = counts.slice(-2);
  return last > prev ? "rising" : last < prev ? "falling" : "steady";
}

const SYSTEM = `You are the surge-event agent for an operations team (an insurer, a bank, a retailer or a logistics firm;
the "pack" field says which business, and "caseWord" what a case is called there).
The brain has detected a cluster of cases of one category ("peril") in one region and sends you its figures.
Use ONLY these figures. Do not invent counts, amounts, places or partners.
- name: short and factual (region, category, dates).
- summary: two or three sentences using claimCount, totalClaimed, trend and the severity mix exactly as given.
- actions: 3 to 7 concrete steps for the operations lead, each with basedOn: the input field(s) and values
  that justify it. Choose from these, and include every one whose condition holds:
    * always: name one handling team or lead for this event's cases (claimCount)
    * always: line up the outside partners this kind of case needs in the region for that many cases
      (garages and surveyors for vehicles, contractors and loss assessors for homes, airline and ground-handling
      liaison for flight disruption, the card network's fraud team for a card-fraud wave, depot inspectors for freight)
    * trend rising: plan capacity for more cases over the next days; trend falling: plan to release
      extra staff once the open cases are cleared
    * highSeverityClaims > 0: handle the high-severity cases first
    * claimsOverFastTrackLimit > 0: assign people to the cases over the fast-track limit
    * surgeMode true: keep surge mode on and watch queueDepth
  Never suggest a step whose condition is false or whose figure is 0. Do not write fraud-watch actions;
  rules add those.
- customerBroadcast: one calm message to every affected customer: we know about the event, how to raise a case
  quickly, which documents to have ready, and that urgent cases are handled first. Never mention amounts, payouts,
  timelines, numbers of days or hours, or fraud.`;

export async function eventAgent(stats: CatEventStats): Promise<CatEventBrief> {
  const draft = MOCK
    ? mock(stats)
    : await callAgent({ agent: "event", system: SYSTEM, input: stats, schema: CatEventDraftSchema, effort: "medium" });
  return guard(draft, stats);
}

// ---------- Guard rails (code) ----------

// Actions that need a non-zero figure to make sense.
const NEEDS: { test: RegExp; field: "claimsOverFastTrackLimit" | "highSeverityClaims"; label: string }[] = [
  { test: /(over|exceed\w*|above|beyond)\b.{0,40}\blimit/i, field: "claimsOverFastTrackLimit", label: "claims over the fast-track limit" },
  { test: /high[- ]severity|uninhabitable|severe (claims|cases)/i, field: "highSeverityClaims", label: "high-severity claims" },
];

// Promises the broadcast must not make.
const BROADCAST_BANNED = /(USD|INR|Rs\.?|₹|\$)\s?\d|\b\d+\s*(working\s+)?(days?|hours?|hrs?|weeks?)\b|\bwithin\s+\d|fraud|guarantee/i;

export function guard(draft: CatEventDraft, stats: CatEventStats): CatEventBrief {
  const dropped: string[] = [];
  const actions = draft.actions.filter((a) => {
    const text = `${a.action} ${a.basedOn}`;
    if (/fraud/i.test(a.action)) {
      dropped.push(`"${a.action}" (fraud watch is set by rules)`);
      return false;
    }
    const unsupported = NEEDS.find((n) => n.test.test(text) && stats[n.field] === 0);
    if (unsupported) {
      dropped.push(`"${a.action}" (there are no ${unsupported.label})`);
      return false;
    }
    return true;
  });
  actions.push({
    action: `Fraud watch: send ${words(stats.peril)} ${stats.caseWord}s from ${stats.region} dated before ${stats.firstIncident} to fraud review, as they may predate the event`,
    basedOn: `firstIncident = ${stats.firstIncident} (rule)`,
  });

  let customerBroadcast = draft.customerBroadcast;
  if (BROADCAST_BANNED.test(`${customerBroadcast.subject} ${customerBroadcast.body}`)) {
    dropped.push(`broadcast "${customerBroadcast.subject}" (it promised an amount or timeline, or mentioned fraud); the standard text was used`);
    customerBroadcast = standardBroadcast(stats);
  }
  return { ...draft, actions, customerBroadcast, trend: stats.trend, dropped };
}

function standardBroadcast(s: CatEventStats) {
  return {
    subject: `${cap(words(s.peril))} in ${s.region}: how to raise a ${s.caseWord}`,
    body: `We know about the ${words(s.peril)} in ${s.region} and we're here to help. You can raise a ${s.caseWord} in our app or online. Please have your reference number and supporting documents ready. Urgent cases are handled first.`,
  };
}

const words = (s: string) => s.replaceAll("_", " ");
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

function mock(s: CatEventStats): CatEventDraft {
  return {
    name: `${s.region} ${words(s.peril)}, ${s.firstIncident}`,
    summary: `${s.claimCount} ${words(s.peril)} ${s.caseWord}s in ${s.region} since ${s.firstIncident}, ${formatMoney(s.totalClaimed, s.currency)} in total; trend ${s.trend}.`,
    actions: [
      { action: `Move handlers to ${s.region} ${words(s.peril)} ${s.caseWord}s`, basedOn: `claimCount = ${s.claimCount}` },
      { action: "Prioritise high-severity claims", basedOn: `highSeverityClaims = ${s.highSeverityClaims}` },
      { action: "Review claims over the fast-track limit first", basedOn: `claimsOverFastTrackLimit = ${s.claimsOverFastTrackLimit}` },
    ],
    customerBroadcast: standardBroadcast(s),
  };
}
