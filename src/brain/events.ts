// P1 Surge events: cases of one category that cluster in one region and a few days become an event
// (a flood, an airport shutdown, a wave of card fraud). Which categories can cluster is set per pack.
// Detection is plain code. The event agent then writes the operations brief.
import { fastTrackLimit, getPack, packOf } from "../packs.js";
import { trendOf, type CatEventStats } from "../agents/event.js";
import type { CatEventBrief, ClaimState } from "../types.js";

interface Member {
  id: string;
  date: string;
  amount: number;
  line: string;
  severity: string;
}

export interface CatEvent {
  id: string;
  pack: string;
  tenantId?: string;
  region: string;
  peril: string;
  currency: string;
  firstIncident: string;
  lastIncident: string;
  members: Member[];
  briefedAtCount: number; // a new brief is written each time the event doubles in size
  brief?: CatEventBrief;
  briefs: number;
}

const DAY = 86_400_000;

export class CatEventTracker {
  private events: CatEvent[] = [];
  private pending = new Map<string, Member[]>(); // region|peril -> weather claims not yet in an event

  constructor(private opts: { minClaims: number; windowDays: number }) {}

  list() {
    return this.events;
  }

  /**
   * Adds a processed claim. Returns the event it belongs to, the claim ids to tag, and whether
   * the event needs a (new) brief; or undefined if it is not part of an event.
   */
  add(state: ClaimState): { event: CatEvent; declared: boolean; rebrief: boolean; tagIds: string[] } | undefined {
    const peril = state.intake?.peril;
    const { claim } = state;
    const pack = packOf(claim);
    if (!peril || !pack.catEvent?.categories.includes(peril)) return;
    const tenant = claim.tenantId ?? "";
    const member: Member = {
      id: claim.id,
      date: claim.incidentDate,
      amount: claim.amountClaimed,
      line: claim.line,
      severity: state.intake?.severity ?? "unknown",
    };
    const t = Date.parse(member.date);
    const w = this.opts.windowDays * DAY;

    const event = this.events.find(
      (e) => e.pack === pack.id && (e.tenantId ?? "") === tenant && e.region === claim.region && e.peril === peril &&
        t >= Date.parse(e.firstIncident) - w && t <= Date.parse(e.lastIncident) + w,
    );
    if (event) {
      if (event.members.some((m) => m.id === member.id)) return { event, declared: false, rebrief: false, tagIds: [] };
      event.members.push(member);
      if (member.date < event.firstIncident) event.firstIncident = member.date;
      if (member.date > event.lastIncident) event.lastIncident = member.date;
      return { event, declared: false, rebrief: event.members.length >= event.briefedAtCount * 2, tagIds: [member.id] };
    }

    const key = `${tenant}|${pack.id}|${claim.region}|${peril}`;
    const nearby = (this.pending.get(key) ?? []).filter((m) => m.id !== member.id && Math.abs(Date.parse(m.date) - t) <= w);
    nearby.push(member);
    this.pending.set(key, nearby);
    if (nearby.length < this.opts.minClaims) return;

    this.pending.delete(key);
    const dates = nearby.map((m) => m.date).sort();
    const declared: CatEvent = {
      id: `CAT-${pack.id === "motor" || pack.id === "home" ? "" : pack.id + "-"}${claim.region}-${peril}-${dates[0]}`.toUpperCase().replace(/[^A-Z0-9-]/g, ""),
      pack: pack.id,
      tenantId: claim.tenantId,
      region: claim.region,
      peril,
      currency: claim.currency,
      firstIncident: dates[0],
      lastIncident: dates.at(-1)!,
      members: nearby,
      briefedAtCount: 0,
      briefs: 0,
    };
    this.events.push(declared);
    return { event: declared, declared: true, rebrief: true, tagIds: nearby.map((m) => m.id) };
  }
}

/** The figures the event agent is given. All counting happens here, never in the model. */
export function eventStats(event: CatEvent, queueDepth: number): CatEventStats {
  const pack = getPack(event.pack);
  const { limit, surge } = fastTrackLimit(pack, queueDepth);
  const count = (values: string[]) => values.reduce<Record<string, number>>((n, v) => ((n[v] = (n[v] ?? 0) + 1), n), {});
  const amounts = event.members.map((m) => m.amount);
  const total = amounts.reduce((n, a) => n + a, 0);
  const perDay = Object.fromEntries(Object.entries(count(event.members.map((m) => m.date))).sort());
  const bySeverity = count(event.members.map((m) => m.severity));
  return {
    id: event.id,
    pack: pack.name,
    caseWord: pack.terms.case,
    region: event.region,
    peril: event.peril,
    firstIncident: event.firstIncident,
    lastIncident: event.lastIncident,
    trend: trendOf(perDay),
    claimCount: event.members.length,
    totalClaimed: total,
    averageClaim: Math.round(total / event.members.length),
    largestClaim: Math.max(...amounts),
    currency: event.currency,
    byLine: count(event.members.map((m) => m.line)),
    bySeverity,
    highSeverityClaims: bySeverity.high ?? 0,
    claimsOverFastTrackLimit: amounts.filter((a) => a > limit).length,
    claimsPerIncidentDay: perDay,
    queueDepth,
    surgeMode: surge,
    fastTrackLimit: limit,
  };
}
