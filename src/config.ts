// Business thresholds. Agree these with Claims, SIU, Compliance and Finance in Phase 0.
export const config = {
  model: "claude-opus-5-5",
  // Used when HARNESS_PROVIDER=openrouter; override with OPENROUTER_MODEL.
  openrouterModel: "google/gemma-4-31b-it",

  // Fast-track limits and fraud thresholds are set per line of business in packs/<id>/pack.json.

  surge: {
    // Open claims in the queue that switch surge mode on (P1).
    queueDepthTrigger: 500,
    // In surge mode the fast-track limit rises by this factor, never above maxFastTrackLimit.
    fastTrackMultiplier: 2,
    maxFastTrackLimit: 100_000, // rupees
  },

  brain: {
    // Claims worked on at once. Keep it inside your Anthropic rate limits; each claim makes 4 to 6 calls.
    concurrency: Number(process.env.BRAIN_CONCURRENCY ?? 8),
  },

  // P1: a catastrophe event is declared when this many cases of one category cluster in one region.
  // Which categories can cluster is set per pack (catEvent.categories).
  catEvent: {
    minClaims: 25,
    windowDays: 3, // incident dates within this many days of the cluster join it
  },

  // P2: service levels. Hours since the claim entered the status.
  sla: {
    awaiting_documents: { remindEveryHours: 48, escalateAfterHours: 168 },
    awaiting_adjuster: { updateCustomerEveryHours: 24, escalateAfterHours: 48 },
    siu_review: { updateCustomerEveryHours: 72, escalateAfterHours: 240 },
  },

  // Reinsurance: losses above the retention are recoverable from the reinsurer.
  reinsuranceRetention: 2_500_000, // rupees (₹25 lakh)
};
