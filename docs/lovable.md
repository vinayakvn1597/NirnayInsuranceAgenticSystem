# Building the front end with Lovable

Lovable builds and hosts the screens. The claims harness runs the agents and holds the model key. The screens only call the harness API (`openapi.yaml`).

```
Lovable app (browser) ──HTTPS──▶ claims-harness API (src/server.ts) ──▶ agents ──▶ Gemma / Claude
                       ◀── live events (/stream) ──
```

## 1. Run the API

In `claims-harness/.env`, add an API key that the front end will send. It's a password you make up, not your model key:

```bash
echo "HARNESS_API_KEY=$(openssl rand -hex 24)" >> .env
```

Then start the API:

```bash
npm run server
```

It listens on `http://localhost:8787` and stores claims in `data/store/`. Use `HARNESS_MOCK=1 npm run server` to build the screens without spending model credit. Mock agents finish instantly; add `HARNESS_MOCK_DELAY_MS=800` so you can watch each agent working:

```bash
HARNESS_MOCK=1 HARNESS_MOCK_DELAY_MS=800 npm run server
```

## 2. Make it reachable from Lovable

Lovable runs in the cloud, so it can't reach `localhost` on your Mac. For development, open a temporary public HTTPS tunnel:

```bash
brew install cloudflared
```

```bash
cloudflared tunnel --url http://localhost:8787
```

It prints a URL like `https://something.trycloudflare.com`. That's your **API URL**. The URL changes every time you restart the tunnel. To get a fixed address, deploy the API to a host such as Render, Railway or Fly.io, set the same `.env` values there, and use a persistent disk for `data/store/`.

## 3. Create the Lovable project

1. Open lovable.dev and start a new project.
2. Paste the prompt below. Replace `API_URL` and `API_KEY` with your values.
3. Build it in steps. If Lovable builds too much at once, give it one screen at a time.

### Prompt to paste

```text
Build "Claims Command Centre", an internal web app for an insurer's claims team. It is a front end
only: every piece of data comes from an existing REST API. Do not create a database or Supabase tables.

API
- Base URL: API_URL   (keep it in one config constant, src/config.ts)
- Every request sends the header  x-api-key: API_KEY
- Live updates: new EventSource(`${API_URL}/stream?key=${API_KEY}`). Events: "agent", "status", "audit",
  "catEvent", "escalation", "rejected"; each event's data is JSON. Use "agent" events directly to update
  agent cards (no refetch needed; match on runId). On any other event, refetch what's on screen.
- Errors come back as { "error": "message" } with status 400, 404, 409 or 415. Show the message in a toast.

Endpoints
- GET  /stats  -> { queueDepth, surge, fastTrackLimit, open, byStatus, processing }
- Agent run (used below as AgentRun): { runId, agent, kind: "agent"|"rule", claimId?, eventId?, target?,
       status: "running"|"completed"|"failed", startedAt, finishedAt?, ms?, summary?, error? }.
       "agent" stream events carry one AgentRun: first with status "running", then again with the same
       runId when it completes or fails. kind "rule" means plain code (triage, settlement), not a model.
- GET  /agents  -> { agents: [{ agent, kind, title, does, painPoint, model, runningNow,
       working: [{ runId, claimId, eventId, target, startedAt }], runs, failed, avgMs, lastAt }],
       recent: AgentRun[] (latest 50, newest first) }
- GET  /claims/:id/agents  -> AgentRun[] for that claim, oldest first
- GET  /claims?status=  -> list of { id, customerName, line, region, peril, severity, amountClaimed,
       currency, status, route, fraudRisk, missing[], eventId, receivedAt, updatedAt }
- GET  /claims/:id  -> full record: claim, status, intake {peril, severity, summary}, reads[] (what the
       document reader saw in each image: file, statedType, actualType, readable, facts {dates, amounts,
       totalAmount, assetIds, names}, issues[]), documents {complete, missing[], inconsistencies[]},
       coverage {covered, reason, limit, deductible}, fraud {riskScore, signals[], recommendation},
       route, routeReasons[], draft {recommendation, amount, rationale, letter},
       settlement {payout, reserve, reinsuranceRecovery}, eventId, outbound[] {subject, body}, audit[],
       runs: AgentRun[]
- POST /claims  body: { customerId, customerName, policyNumber, line: "motor"|"home", region,
       incidentDate: "YYYY-MM-DD", assetId, description, amountClaimed: number, currency: "INR",
       phone?, documents: [{ type, content, file? }] }  -> 202 { id, status: "processing" }
- POST /files  body: { fileName, contentBase64 }  -> 201 { file }  (PNG/JPEG/WebP/GIF images only)
- POST /claims/:id/documents   body: { documents: [{ type, content, file? }] }
- POST /claims/:id/approve     body: { adjuster, amount? }
- POST /claims/:id/decline     body: { adjuster, reason }
- POST /claims/:id/siu-outcome body: { investigator, cleared: boolean, note }
- GET  /cat-events  -> [{ id, region, peril, firstIncident, lastIncident, claimCount,
       brief: { name, summary, trend, actions: [{ action, basedOn }], customerBroadcast {subject, body} } }]
- POST /sweep  -> { checked, reminders, updates, escalations }

Screens
1. Inbox (home). Stat cards from /stats: open claims, queue depth, agents working now (count of
   running AgentRuns from the stream), a red "SURGE MODE" badge when
   surge is true, and the fast-track limit. A table of /claims with a status filter (tabs: All,
   Processing, Awaiting documents, Awaiting adjuster, SIU review, Closed). Columns: id, customer,
   line, peril, amount, status badge, route badge, fraud risk as a coloured bar (green < 0.3,
   amber < 0.7, red >= 0.7), event tag, and for claims still processing a small row of agent dots that
   light up as each agent runs. Rows update live. Click a row to open the claim.
2. Claim detail. Header with id, customer, status and route badges. Sections:
   - Agents at work (top of the page, always visible): the claim's pipeline as connected steps in this
     order: Intake, Document reader (one chip per document, from target), Fraud, Coverage, Document
     check, Triage, Adjuster copilot, Settlement, Communication. Fraud and Document reader start at the
     same time as Intake, so draw them as a parallel lane. Each step shows its state: waiting (grey),
     running (accent colour, pulsing dot and a live seconds counter from startedAt), completed (green tick,
     duration, and the summary line), failed (red, with the error on hover). Steps that never ran for this
     claim (e.g. copilot on a fast-track claim) show "skipped" once the claim has left "processing".
     A claim can run more than once (after new documents); group runs into passes by gaps in startedAt
     and show the latest pass, with earlier passes collapsed below. Load from runs, then update live
     from "agent" stream events for this claimId. Rules (kind "rule") get a small "rule" label, not a model name.
   - Summary: intake summary, peril, severity, amount, policy, coverage verdict and reason.
   - Why it went this way: routeReasons as a list.
   - Documents: each document; for images show what the reader saw (type, readable, plate, total,
     issues). Missing items and inconsistencies in an amber panel.
   - Fraud: risk score and every signal. Show this section only to the "SIU" and "Adjuster" roles.
   - Decision: when status is awaiting_adjuster, show the copilot draft (recommendation, amount,
     rationale, editable letter) with Approve (amount editable, prefilled) and Decline (reason
     required) buttons. When status is siu_review, show Cleared / Not cleared with a note.
     When status is awaiting_documents, an upload area that sends files via /files then
     /claims/:id/documents with the right document type.
   - Messages to the customer: outbound, oldest first, like an email thread.
   - Timeline: audit entries (time, actor, action), newest first, collapsible details.
3. New claim. A form for the POST /claims fields with document rows (type select: claim_form,
   photos, repair_estimate, contractor_estimate, police_report, fire_brigade_report; text or an
   image upload). After submitting, go to the claim page, where the "Agents at work" pipeline shows
   each agent picking the claim up.
4. Agents. A grid of cards from GET /agents, one per agent: title, what it does, the pain point it
   serves (P1 Monsoon surge, P2 Slow response, P3 Fraud, P4 Wrong files), model, runs, failure rate,
   average time. When runningNow > 0 the card glows in the accent colour and lists what it is working on
   ("C-1042 · repair_estimate"), each linking to the claim. Below the grid, a live activity feed of
   AgentRun events, newest first: time, agent, claim, status and summary. Update from "agent" events;
   refetch /agents every 30 seconds for the counters.
5. Operations. Catastrophe events from /cat-events as cards: name, trend arrow, claim count, dates,
   summary, actions each with its "based on" figure, and the customer broadcast. A live feed of
   "escalation" events. A "Run follow-up sweep" button that calls POST /sweep and shows the counts.

Roles
- A role switcher in the header (Adjuster, SIU, Operations) stored in local state, and a name field
  used as "adjuster" / "investigator" in requests. This is a demo; there is no real login yet.

Style
- Clean, dense, professional dashboard. Neutral colours, one accent colour, clear status badges.
  Works on a laptop screen first, and still usable on a tablet.
- Never show raw JSON to users, except inside the collapsible timeline details.
```

### Already built the app? Paste this to add agent tracking

```text
The API now reports each agent's work. Add it to the app:
- New stream event "agent": an AgentRun { runId, agent, kind: "agent"|"rule", claimId?, eventId?, target?,
  status: "running"|"completed"|"failed", startedAt, finishedAt?, ms?, summary?, error? }. It arrives
  first as "running", then again with the same runId when it completes or fails.
- GET /claims/:id now includes runs: AgentRun[]; GET /claims/:id/agents returns the same list.
- GET /agents -> { agents: [{ agent, kind, title, does, painPoint, model, runningNow, working[], runs,
  failed, avgMs, lastAt }], recent: AgentRun[] }.
Then add the "Agents at work" pipeline to the top of the claim page, the agent dots on processing
rows in the Inbox, the "agents working now" stat card, and a new Agents page, as described here:
[paste the "Agents at work", Inbox and "4. Agents" paragraphs from the full prompt]
```

## 4. Before real customers use it

- **The API key is visible in the browser.** Anyone who opens the app can read it. That's fine for an internal demo through a tunnel, but not for production. For production, add Supabase Auth in Lovable (real logins and roles) and put a small proxy, such as a Supabase Edge Function, between the app and the harness. The proxy holds the harness key and checks each user's role, so only SIU sees fraud details and only adjusters approve.
- **Personal data:** claims contain names, phone numbers and photos. Agree on hosting, retention and model routing (OpenRouter or Anthropic) with the client's compliance team before you load real claims.
- **Storage:** `data/store/` is a folder of JSON files, fine for a pilot. For production, swap in Postgres or Supabase behind the `ClaimStore` interface (`src/brain/store.ts`).
- **The follow-up sweep** needs a schedule, for example an hourly cron that calls `POST /sweep`.
