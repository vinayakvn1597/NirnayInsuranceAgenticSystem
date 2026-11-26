// The brain: the one entry point for everything that happens to a claim.
// It queues work, loads and saves state, enforces who may act when, and announces
// every change as an event (for dashboards, the Lovable front end, or alerts).
import { EventEmitter } from "node:events";
import { config } from "../config.js";
import { fastTrackLimit, getPack, hasPack, listPacks } from "../packs.js";
import { OPEN_STATUSES } from "../lifecycle.js";
import { eventAgent } from "../agents/event.js";
import { tracked } from "../activity.js";
import { approve, decline, log, processClaim, resubmit, siuOutcome, type RunContext } from "../orchestrator.js";
import { followUp, slaApplies, type Escalation } from "../sla.js";
import { recordClaim } from "../tools.js";
import type { AuditEntry, Claim, ClaimDocument, ClaimState, Status } from "../types.js";
import { CatEventTracker, eventStats, type CatEvent } from "./events.js";
import { MemoryStore, type ClaimStore } from "./store.js";
import { WorkQueue } from "./queue.js";

const ALL_STATUSES: Status[] = ["received", "awaiting_documents", "siu_review", "awaiting_adjuster", "settled", "closed"];

// People waiting on a claim come first, then customers who sent documents, then new claims.
const PRIORITY = { human: 0, documents: 1, new: 2 } as const;

export interface BrainEvents {
  status: [{ claimId: string; from: Status; to: Status }];
  audit: [{ claimId: string; entry: AuditEntry }];
  rejected: [{ claimId: string; action: string; error: string }];
  catEvent: [{ event: CatEvent; declared: boolean }];
  escalation: [Escalation];
}

export class NotFound extends Error {}
export class Conflict extends Error {}

export class Brain extends EventEmitter<BrainEvents> {
  readonly store: ClaimStore;
  private queue: WorkQueue;
  private cat: CatEventTracker;

  constructor(opts: { store?: ClaimStore; concurrency?: number; catEventMinClaims?: number } = {}) {
    super();
    this.store = opts.store ?? new MemoryStore();
    this.queue = new WorkQueue(opts.concurrency ?? config.brain.concurrency);
    this.cat = new CatEventTracker({ windowDays: config.catEvent.windowDays, minClaims: opts.catEventMinClaims ?? config.catEvent.minClaims });
  }

  /** Call once at start-up so fraud checks and catastrophe events know about claims already on file. */
  async init() {
    const stored = (await this.store.list()).sort((a, b) => a.audit[0].at.localeCompare(b.audit[0].at));
    for (const state of stored) {
      recordClaim(state.claim);
      this.cat.add(state);
    }
    return this;
  }

  // ---------- Commands ----------

  /** A new claim from any channel. Resolves when the claim has gone as far as it can without a person. */
  submit(claim: Claim): Promise<ClaimState> {
    try {
      validateClaim(claim);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.track(claim.id, "submit", this.queue.push(claim.id, PRIORITY.new, async () => {
      if (await this.store.get(claim.id)) throw new Conflict(`claim ${claim.id} already exists`);
      const state = await processClaim(claim, this.context());
      const hit = this.cat.add(state);
      if (hit) {
        state.eventId = hit.event.id;
        log(state, "events", hit.declared ? "declared catastrophe event" : "joined catastrophe event", { eventId: hit.event.id });
        // Claims that arrived before the event was declared are tagged too.
        for (const id of hit.tagIds.filter((i) => i !== claim.id)) this.tagEvent(id, hit.event.id);
        if (hit.rebrief) this.briefEvent(hit.event, hit.declared);
      }
      await this.save(state, 0, "received");
      return state;
    }));
  }

  /** The customer sends the items the document check asked for. */
  sendDocuments(claimId: string, documents: ClaimDocument[]) {
    return this.act(claimId, "sendDocuments", PRIORITY.documents, ["awaiting_documents"], (s) =>
      resubmit(s, documents, this.context()),
    );
  }

  approve(claimId: string, adjuster: string, amount?: number) {
    return this.act(claimId, "approve", PRIORITY.human, ["awaiting_adjuster"], (s) => approve(s, adjuster, amount));
  }

  decline(claimId: string, adjuster: string, reason: string) {
    return this.act(claimId, "decline", PRIORITY.human, ["awaiting_adjuster"], (s) => decline(s, adjuster, reason));
  }

  siuOutcome(claimId: string, investigator: string, outcome: { cleared: boolean; note: string }) {
    return this.act(claimId, "siuOutcome", PRIORITY.human, ["siu_review"], (s) => siuOutcome(s, investigator, outcome));
  }

  /**
   * P2 follow-up sweep: reminds, updates and escalates claims that have waited too long.
   * Run it on a schedule (for example hourly). `now` can be moved forward to test it.
   */
  async sweep(now = new Date()) {
    const summary = { checked: 0, reminders: 0, updates: 0, escalations: 0 };
    const open = (await this.store.list()).filter((s) => slaApplies(s.status));
    await Promise.all(
      open.map((s) =>
        this.act(s.claim.id, "sweep", PRIORITY.documents, [s.status], async (state) => {
          const r = await followUp(state, now);
          summary.checked++;
          if (r.reminded) summary.reminders++;
          if (r.updated) summary.updates++;
          if (r.escalation) {
            summary.escalations++;
            this.emit("escalation", r.escalation);
          }
          return state;
        }).catch(() => {}), // the claim moved on meanwhile; nothing to follow up
      ),
    );
    return summary;
  }

  // ---------- Queries ----------

  get(claimId: string) {
    return this.store.get(claimId);
  }

  async list(filter: { status?: Status; tenantId?: string } = {}) {
    let all = await this.store.list();
    if (filter.tenantId !== undefined) all = all.filter((s) => (s.claim.tenantId ?? "") === filter.tenantId);
    return filter.status ? all.filter((s) => s.status === filter.status) : all;
  }

  /** Load and surge state, plus how many claims sit in each status. */
  async stats(tenantId?: string) {
    const fastTrackLimits = Object.fromEntries(listPacks().map((p) => [p.id, fastTrackLimit(p, this.queue.depth).limit]));
    const { limit, surge } = fastTrackLimit(getPack(listPacks()[0].id), this.queue.depth);
    const byStatus: Partial<Record<Status, number>> = {};
    const byPack: Record<string, number> = {};
    for (const s of await this.list({ tenantId })) {
      byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
      byPack[s.claim.line] = (byPack[s.claim.line] ?? 0) + 1;
    }
    const open = OPEN_STATUSES.reduce((n, st) => n + (byStatus[st] ?? 0), 0);
    return { queueDepth: this.queue.depth, surge, fastTrackLimit: limit, fastTrackLimits, open, byStatus, byPack };
  }

  /** Catastrophe events declared so far, with their latest brief. */
  catEvents() {
    return this.cat.list();
  }

  /** Resolves when every queued job has finished. */
  idle() {
    return this.queue.idle();
  }

  // ---------- Internals ----------

  private tagEvent(claimId: string, eventId: string) {
    void this.act(claimId, "tagEvent", PRIORITY.documents, ALL_STATUSES, async (state) => {
      state.eventId = eventId;
      log(state, "events", "joined catastrophe event", { eventId });
      return state;
    }).catch(() => {});
  }

  /** Asks the event agent for a brief. Runs in the queue at high priority; the claims don't wait for it. */
  private briefEvent(event: CatEvent, declared: boolean) {
    event.briefedAtCount = event.members.length;
    const stats = eventStats(event, this.queue.depth);
    void this.queue
      .push(`event:${event.id}`, PRIORITY.human, async () => {
        event.brief = (await tracked({ eventId: event.id }, "event", () => eventAgent(stats))).result;
        event.briefs++;
        this.emit("catEvent", { event, declared });
      })
      .catch((err) => this.emit("rejected", { claimId: event.id, action: "briefEvent", error: String(err) }));
  }

  private context(): RunContext {
    return { queueDepth: this.queue.depth };
  }

  /** Runs one action on a stored claim: queued per claim, checked against its status, saved only if it succeeds. */
  private act(
    claimId: string,
    action: string,
    priority: number,
    allowed: Status[],
    run: (state: ClaimState) => Promise<ClaimState>,
  ): Promise<ClaimState> {
    return this.track(claimId, action, this.queue.push(claimId, priority, async () => {
      const state = await this.store.get(claimId);
      if (!state) throw new NotFound(`claim ${claimId} not found`);
      if (!allowed.includes(state.status)) {
        throw new Conflict(`claim ${claimId} is ${state.status}; ${action} needs ${allowed.join(" or ")}`);
      }
      const auditFrom = state.audit.length;
      const statusFrom = state.status;
      const next = await run(state);
      await this.save(next, auditFrom, statusFrom);
      return next;
    }));
  }

  private async save(state: ClaimState, auditFrom: number, statusFrom: Status) {
    await this.store.put(state);
    const claimId = state.claim.id;
    let from = statusFrom;
    for (const entry of state.audit.slice(auditFrom)) {
      this.emit("audit", { claimId, entry });
      const to = entry.action.match(/^status -> (\w+)$/)?.[1] as Status | undefined;
      if (to) {
        this.emit("status", { claimId, from, to });
        from = to;
      }
    }
  }

  private track<T>(claimId: string, action: string, job: Promise<T>): Promise<T> {
    job.catch((err) => this.emit("rejected", { claimId, action, error: String(err) }));
    return job;
  }
}

/** Checks a new claim has what the agents need. Exported so the API can answer 400 straight away. */
export function validateClaim(claim: Claim) {
  const problems: string[] = [];
  const text = (k: keyof Claim) => typeof claim?.[k] === "string" && (claim[k] as string).trim() !== "";
  for (const k of ["id", "customerId", "customerName", "policyNumber", "region", "assetId", "description", "currency"] as const) {
    if (!text(k)) problems.push(`${k} is required`);
  }
  const known = typeof claim?.line === "string" && hasPack(claim.line);
  if (!known) problems.push(`line must be a pack id: ${listPacks().map((p) => p.id).join(", ")}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(claim?.incidentDate ?? "")) problems.push("incidentDate must be YYYY-MM-DD");
  // Packs that pay nothing (underwriting, KYC) may have a zero amount; others need a positive one.
  const money = known ? getPack(claim.line).money : true;
  if (typeof claim?.amountClaimed !== "number" || !(money ? claim.amountClaimed > 0 : claim.amountClaimed >= 0)) {
    problems.push(`amountClaimed must be a number ${money ? "above" : "of at least"} 0`);
  }
  if (claim?.language !== undefined && !/^[a-z]{2}$/.test(String(claim.language))) problems.push("language must be a two-letter code such as en, hi or mr");
  if (!Array.isArray(claim?.documents)) problems.push("documents must be a list");
  else claim.documents.forEach((d, i) => {
    if (!d || typeof d.type !== "string" || !d.type) problems.push(`documents[${i}].type is required`);
    if (d && typeof d.content !== "string") problems.push(`documents[${i}].content must be text ("" if a file is attached)`);
  });
  if (problems.length) throw new Error(`invalid claim ${claim?.id ?? "(no id)"}: ${problems.join("; ")}`);
}
