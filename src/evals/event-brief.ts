// Evaluation for the catastrophe event agent. Runs fixed scenarios several times and checks
// the agent's own output (before guard rails) and the final brief (after them).
//   npm run eval:event            -> live model, RUNS=3 by default
//   HARNESS_MOCK=1 npm run eval:event
import { eventAgent } from "../agents/event.js";
import { eventStats, type CatEvent } from "../brain/events.js";
import { MOCK, MODEL, PROVIDER } from "../llm.js";

type Spec = { date: string; amount: number; severity: string; line?: string };

function event(id: string, region: string, peril: string, specs: Spec[]): CatEvent {
  const dates = specs.map((s) => s.date).sort();
  return {
    id,
    pack: "motor",
    region,
    peril,
    currency: "INR",
    firstIncident: dates[0],
    lastIncident: dates.at(-1)!,
    members: specs.map((s, i) => ({ id: `${id}-${i}`, date: s.date, amount: s.amount, line: s.line ?? "motor", severity: s.severity })),
    briefedAtCount: 0,
    briefs: 0,
  };
}

const repeat = (n: number, spec: Spec) => Array.from({ length: n }, () => spec);

const SCENARIOS = [
  {
    name: "small, all medium, none over the limit (the demo case)",
    stats: eventStats(
      event("CAT-A", "Pune", "flood", [
        ...repeat(2, { date: "2026-11-23", amount: 28000, severity: "medium" }),
        ...repeat(4, { date: "2026-11-24", amount: 36000, severity: "medium" }),
      ]),
      12,
    ),
  },
  {
    name: "large and rising, high severity, many over the limit, surge on",
    stats: eventStats(
      event("CAT-B", "Mumbai", "flood", [
        ...repeat(30, { date: "2026-07-14", amount: 40000, severity: "medium", line: "home" }),
        ...repeat(12, { date: "2026-07-15", amount: 220000, severity: "high", line: "home" }),
        ...repeat(60, { date: "2026-07-15", amount: 35000, severity: "low" }),
      ]),
      640,
    ),
  },
  {
    name: "falling, low severity storm",
    stats: eventStats(
      event("CAT-C", "Chennai", "storm", [
        ...repeat(20, { date: "2026-10-02", amount: 15000, severity: "low", line: "home" }),
        ...repeat(6, { date: "2026-10-03", amount: 18000, severity: "low", line: "home" }),
      ]),
      40,
    ),
  },
];

const RUNS = Number(process.env.RUNS ?? 3);
const fields = Object.keys(SCENARIOS[0].stats);

console.log(`event brief eval · ${MOCK ? "mock" : `${PROVIDER} · ${MODEL}`} · ${RUNS} runs per scenario\n`);
let agentPass = 0;
let finalPass = 0;
let total = 0;

for (const sc of SCENARIOS) {
  const s = sc.stats;
  console.log(`## ${sc.name}`);
  console.log(`   claims ${s.claimCount}, trend ${s.trend}, high ${s.highSeverityClaims}, over limit ${s.claimsOverFastTrackLimit}, surge ${s.surgeMode}`);
  for (let run = 1; run <= RUNS; run++) {
    total++;
    let brief;
    try {
      brief = await eventAgent(s);
    } catch (err) {
      console.log(`   run ${run}: ERROR ${err}`);
      continue;
    }
    const agentActions = brief.actions.filter((a) => !a.basedOn.endsWith("(rule)"));
    // Checks on what the agent wrote itself.
    const agentIssues = [
      ...brief.dropped.map((d) => `guard dropped ${d}`),
      ...agentActions
        .filter((a) => !fields.some((f) => a.basedOn.includes(f)) && !/\d/.test(a.basedOn))
        .map((a) => `action without a cited figure: "${a.action}"`),
      ...(brief.summary.includes(String(s.claimCount)) ? [] : [`summary doesn't state claimCount ${s.claimCount}`]),
      ...(agentActions.length >= 2 ? [] : [`only ${agentActions.length} action(s)`]),
    ];
    // Checks on the final brief, which the guard rails must always satisfy.
    const text = brief.actions.map((a) => a.action).join(" | ");
    const finalIssues = [
      ...(s.claimsOverFastTrackLimit === 0 && /(over|exceed\w*|above)\b.{0,40}\blimit/i.test(text) ? ["over-limit action with none over"] : []),
      ...(s.highSeverityClaims === 0 && /high[- ]severity/i.test(text) ? ["high-severity action with none high"] : []),
      ...(brief.actions.some((a) => a.basedOn.endsWith("(rule)") && a.action.startsWith("Fraud watch")) ? [] : ["no fraud watch"]),
      ...(brief.trend === s.trend ? [] : [`trend ${brief.trend} != ${s.trend}`]),
    ];
    if (!agentIssues.length) agentPass++;
    if (!finalIssues.length) finalPass++;
    console.log(`   run ${run}: agent ${agentIssues.length ? "FAIL" : "pass"} · final ${finalIssues.length ? "FAIL" : "pass"}`);
    for (const i of [...agentIssues, ...finalIssues]) console.log(`      - ${i}`);
    if (run === 1) {
      console.log(`      "${brief.name}": ${brief.summary}`);
      for (const a of agentActions) console.log(`      * ${a.action}  [${a.basedOn}]`);
    }
  }
  console.log();
}
console.log(`agent output clean: ${agentPass}/${total} · final brief correct: ${finalPass}/${total}`);
