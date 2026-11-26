<img src="web/brand/nirnay-logo.svg" alt="Nirnay: every case, decided right" width="300">

# Nirnay

**Nirnay** is the portal and engine of this claims harness: a multi-agent AI harness for insurance claims. It targets four pain points: monsoon surges (P1), slow response (P2), fraud (P3) and wrong or incomplete files (P4).

**Portal guide:** every tab, how a case flows, and architecture diagrams: [PDF](docs/export/Nirnay-portal-guide.pdf) · [Word](docs/export/Nirnay-portal-guide.docx). Markets, tenants and packs: [docs/packs.md](docs/packs.md).

## How it works

`src/orchestrator.ts` is a code-driven state machine. Each **agent** is one Claude call with a validated structured output: it gives a judgement. **Rules in code** handle routing, money and human gates, so every decision can be audited and repeated.

| Piece | File | Model or code |
| --- | --- | --- |
| Intake (FR1) | `src/agents/intake.ts` | Model. The peril comes from a fixed list |
| Document reader (FR2a, P4) | `src/agents/reader.ts` | Model, looking at each attached image: what the document really is, whether it's readable, and the facts on it |
| Document check (FR2, P4) | `src/agents/documents.ts` | Model, plus hard checks in code (wrong vehicle, total doesn't match, unreadable or wrong document) |
| Coverage (FR3) | `src/agents/coverage.ts` | Model, using the policy lookup tool |
| Fraud (FR4, P3) | `src/agents/fraud.ts` | Model, using three tools: same asset claimed, shared phone or payout account with another customer, files reused from an earlier claim |
| Triage and surge (FR5, P1) | `triage()` in `src/orchestrator.ts`, `src/config.ts` | Code |
| Communication (FR6, P2) | `src/agents/communication.ts` | Model |
| Adjuster copilot (FR7) | `src/agents/copilot.ts` | Model; a person approves through `approve()` |
| Settlement and reinsurance (FR8) | `settle()` in `src/orchestrator.ts` | Code |
| Catastrophe events (FR9, P1) | `src/brain/events.ts` detects; `src/agents/event.ts` writes the brief | Code, then model |
| Service levels (FR10, P2) | `src/sla.ts`, `brain.sweep()` | Code; the communication agent writes reminders and updates |
| Tools | `src/tools.ts`, `data/reference.json`, `data/files/` | Code; replace with real system APIs |

### How each pain point is handled

- **P1 Monsoon surge:** a work queue, surge mode (the automatic-payment limit doubles while 500 or more claims wait), and catastrophe events. When enough weather claims cluster in one region within a few days (`config.catEvent`), the brain declares an event and tags its claims. The event agent then writes an operations brief and a customer broadcast, and writes a new one each time the event doubles in size.
- **P2 Slow response:** an instant acknowledgement, agents running in parallel, and one combined request for missing items. `brain.sweep()` reminds customers about missing documents every 48 hours. It updates customers waiting on an adjuster or on SIU, and escalates to a team lead when a limit in `config.sla` is passed.
- **P3 Fraud:** the fraud agent weighs the duplicate, link and reused-file evidence. Only claims that arrived earlier count, so the first person to send a photo isn't flagged when someone else reuses it. Suspect claims are never asked for documents, so they aren't tipped off.
- **P4 Wrong or incomplete files:** each attached image is read in parallel. The checklist depends on the peril (theft needs a police report, fire a fire brigade report). A wrong vehicle, a total that doesn't match the claim, or an unreadable or wrong document is always caught in code.

The event brief is split between model and code. Code counts the figures, sets the trend and adds the fraud-watch rule. It also removes any action the figures don't support (for example, reviewing claims over the limit when there are none) and replaces a broadcast that mentions an amount, timeline or fraud. Each action the agent writes cites the figure behind it. `npm run eval:event` checks this on fixed scenarios. On 2026-11-26, Gemma 4 passed 9 of 9 runs.

### Evaluations

Run an evaluation before trusting a prompt or model change, and after making one. Mock mode only checks the plumbing, because the mock agents can't read images or judge text.

| Eval | Cases | Result on Gemma 4 (2026-11-26) |
| --- | --- | --- |
| `eval:event` | 3 event scenarios | 9/9 runs clean |
| `eval:documents` | 10 gold cases in `data/evals/document-cases.json`: clean files, missing items, wrong vehicle, total mismatch, wrong document, theft without a police report, blurred estimate, false-alarm traps, date mismatch | 29/30 runs passed. Missing lists, completeness and problems found were all 100%, with 0 false alarms. Reader facts were 23/24: one plate was misread as `MH14-CD-1020y` |

The document cases are synthetic. Replace them over time with real, anonymised claims, labelled by the claims team. That gold set is the real test.

Document images go in `data/files/`. Only PNG, JPEG, WebP and GIF are accepted, and only from that folder. PDFs need OCR or conversion to images first. `scripts/make-sample-images.sh` recreates the synthetic sample images.

The flow:

1. Fraud and the document reader start at once. Coverage and the document check start as soon as intake has named the peril.
2. If the file is incomplete, the customer gets one consolidated request, and the claim waits in `awaiting_documents`. A claim with a high fraud score skips this step, so the customer is not tipped off.
3. Triage sends the claim to one of three places:
   - `siu`: fraud risk at or above 0.7.
   - `adjuster`: anything uncertain or over the limit. The copilot drafts a decision for a person to approve.
   - `fast_track`: low risk, covered, and at or under the limit. It settles automatically.
4. In surge mode (queue depth of 500 or more), the fast-track limit doubles, up to a cap of ₹1,00,000.
5. If any agent fails or is declined, the failure is logged and the claim falls back to a person.
6. Every step writes to `state.audit`.

## The brain

`src/brain/` wraps the orchestrator in a service: the single entry point for everything that happens to a claim. It's what an API server or the Lovable front end will call.

| Piece | File | What it does |
| --- | --- | --- |
| Lifecycle | `src/lifecycle.ts` | The allowed status moves. Any other move is refused, for example paying a claim that's with SIU. |
| Brain | `src/brain/brain.ts` | Commands: `submit`, `sendDocuments`, `approve`, `decline`, `siuOutcome`. Queries: `get`, `list`, `stats`. It checks each action against the claim's status and saves only if the action succeeds. |
| Work queue | `src/brain/queue.ts` | Runs a few claims at once (`config.brain.concurrency`). Work where a person is waiting goes first, then documents, then new claims. One claim is never worked on twice at once. Queue depth drives surge mode. |
| Store | `src/brain/store.ts` | `MemoryStore` or `FileStore` (one JSON file per claim). Swap in Postgres or Supabase by implementing the `ClaimStore` interface. |
| Events | `brain.on("status" \| "audit" \| "rejected" \| "catEvent" \| "escalation")` | Announces every change, for live dashboards and alerts. |

Only people can decline a claim or decide SIU outcomes. An approved amount can't go above the policy limit. The duplicate check also searches claims the brain has already seen, so a repeat filed during a surge is caught.

```ts
const brain = await new Brain({ store: new FileStore("data/store") }).init();
brain.on("status", (e) => console.log(e));
await brain.submit(claim);
await brain.sendDocuments("C-1002", [{ type: "contractor_estimate", content: "..." }]);
await brain.approve("C-1002", "adjuster.priya");
```

## API and front end

### Dashboard

Nirnay opens on a **consolidated dashboard** across every department (insurance, banking, retail, logistics, government):
- **Headline figures:** cases, open cases, rupees paid, the straight-through rate, the median time to decision, the fraud-review rate, and the money to recover.
- **A card for each department.**
- **Charts:** daily volume by department, and where each department's cases go.
- **Every pack** in one table.
- **Fraud risk and missing documents.**
- **Top regions.**
- **The oldest open cases.**
- **Agent health.**

Pick 7, 30 or 90 days, or all time; the operator can also pick a tenant. It refreshes as cases change. To see it full, load a month of synthetic demo cases (run through the mock agents, no API cost): `npm run demo:seed`. Remove them again with `npm run demo:seed -- clear`. The data comes from `GET /dashboard`.

## One engine, many markets

The harness is no longer motor and home only. Each line of business is a **domain pack** in `packs/`: its words, documents, categories, thresholds, contracts and samples. There are 12:
- **Insurance:** motor, home, health (TPA), travel, gadget, parametric crop, motor underwriting.
- **Banking:** card disputes, loan and KYC.
- **Retail:** warranty.
- **Logistics:** freight claims.
- **Government:** subsidies.

On top of the packs:
- **White-label tenants:** `npm run tenant`. Each client gets its own key, packs and branding, and sees only its own cases.
- **Parametric crop cover:** weather triggers raise payouts with no claim form.
- **Recovery:** after payment, an agent finds a liable third party.
- **Replies in regional languages.**
- **Standalone `/v1` services:** the reader, the document check, coverage and fraud, for clients who keep their own case system.

See `docs/packs.md`.

`npm run server` serves the brain and its web front end on port 8787: open `http://localhost:8787` and enter the `HARNESS_API_KEY` from `.env`. The front end (`web/`, plain JavaScript, no build step) has an inbox, a claim page that shows each agent working live, a new-claim form, an Agents page and an Operations page. The API itself (`src/server.ts`, spec in `openapi.yaml`). It accepts claims, file uploads, adjuster and SIU actions, and has a live event stream. Every agent run is announced as it starts and finishes (`src/activity.ts`), so the front end can show each agent working: `GET /agents`, `GET /claims/:id/agents` and the `agent` stream event. `HARNESS_MOCK_DELAY_MS=800` slows mock agents down for demos. Set `HARNESS_API_KEY` in `.env` to require an `x-api-key` header. `docs/lovable.md` explains how to build the front end in Lovable and includes a ready-to-paste prompt.

## Run

```bash
npm install
HARNESS_MOCK=1 npm run demo     # rule-based agents, no API calls or cost
npm run demo                    # live Claude agents (claude-opus-5-5)
QUEUE_DEPTH=600 HARNESS_MOCK=1 npm run demo   # surge mode
HARNESS_MOCK=1 npm run brain    # brain demo: 4 claims, follow-up sweep, catastrophe event, 650-claim surge
npm run brain                   # the same live (without the surge); BRAIN_CONCURRENCY=2 if OpenRouter credit is low
HARNESS_MOCK=1 STORE_DIR=data/store npm run brain   # keep claim files on disk
npm run eval:event              # event agent eval: 3 scenarios x RUNS (default 3), live or HARNESS_MOCK=1
npm run eval:documents          # document reader + check eval: 10 gold cases x RUNS (default 2); CASE=<id> for one
npm run server                  # REST API and the Nirnay portal on :8787 (HARNESS_MOCK=1 for mock agents)
npm run demo:seed               # 160 synthetic DEMO- cases for the dashboard (-- clear removes them)
npm run tenant -- list          # white-label tenants: add, rotate, remove (see docs/packs.md)
npm run typecheck
```

### Model provider

Every agent call goes through `src/llm.ts`, so the model can change without touching the agents:

- `HARNESS_PROVIDER=anthropic` (the default): Claude (`claude-opus-5-5`), with structured output, prompt caching, an effort setting and fallback on decline.
- `HARNESS_PROVIDER=openrouter`: an open model through OpenRouter (default `google/gemma-4-31b-it`, override with `OPENROUTER_MODEL`), for testing. The same zod schemas check every reply. The Claude-only features above aren't available. Approve the data route with compliance before you send real claims.

Put the settings in `.env` (see `.env.example`). `npm run demo` and `npm run brain` load it automatically.

Live Claude mode needs `ANTHROPIC_API_KEY`, or a profile created with `ant auth login`. Each agent call is sent with `fallbacks: "default"`, so a safety-classifier decline is retried on a fallback model.

## Next steps (from the roadmap)

- Replace `src/tools.ts` with connectors to the policy admin, document store and fraud graph systems.
- Build a gold set of labelled historical claims and run regression evaluations before each release.
- Run in shadow mode next to the claims team before you enable fast-track.
