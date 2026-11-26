# Packs, tenants and the rest of the platform

The harness is one engine with many markets. Everything that differs between a motor claim, a hospital bill, a card dispute and a subsidy application lives in a **pack**: a folder in `packs/` with one `pack.json`. The agents, rules, brain and front end read from it, so a new market is a new folder plus an evaluation set, not new code.

## The packs

| Industry | Pack | A case is a… | Pays? | Surge events | Recovery |
|---|---|---|---|---|---|
| Insurance | `motor` | claim | yes | flood, storm, cyclone, hail | other driver's insurer |
| Insurance | `two-wheeler` | claim | yes | flood | other rider's insurer |
| Insurance | `home` | claim | yes | flood, storm, cyclone, hail | neighbour's insurer |
| Insurance | `health` | claim (TPA reimbursement) | yes | none | none |
| Insurance | `travel` | claim | yes | flight delay, trip cancellation | airline |
| Insurance | `gadget` | claim | yes | none | none |
| Insurance | `crop` | claim, **raised by weather triggers** | yes | excess rainfall | none |
| Insurance | `motor-proposal` | proposal (underwriting) | no: issue or not | none | none |
| Banking | `chargeback` | dispute | refund | unauthorised (a card-fraud wave) | merchant's bank |
| Banking | `loan-kyc` | application | no: approve or reject | none | none |
| Retail | `warranty` | warranty claim | replacement or refund | none | component supplier |
| Logistics | `logistics` | freight claim | compensation | damaged in transit, lost | subcontracted carrier |
| Government | `subsidy` | subsidy application | subsidy | none | none |

All contracts, customers and samples in the packs are made up, for testing.

## What a pack holds

```jsonc
{
  "id": "chargeback",                 // must match the folder name
  "name": "Card disputes (chargebacks)",
  "industry": "banking",              // insurance | banking | retail | logistics | government
  "description": "…",
  "org": "a bank",                    // "You are the … agent for a bank's dispute team"
  "context": "…",                     // a paragraph every agent reads: what matters in this business
  "terms": {                          // the pack's own words, used by the agents and the screens
    "case": "dispute", "cases": "disputes", "customer": "cardholder", "contract": "card account",
    "contractNumber": "Card account", "asset": "Transaction reference", "category": "Dispute reason",
    "eligibility": "Eligibility", "amount": "Amount disputed", "payout": "refund", "handler": "disputes analyst"
  },
  "money": true,                      // false: approve or reject, nothing is paid (underwriting, KYC)
  "currency": "INR",                  // all packs are in rupees; amounts display as ₹1,20,000
  "categories": ["unauthorised", "goods_not_received", …],   // intake must choose one of these
  "categoryHints": { "unauthorised": "did not make|unauthori" }, // regexes, for mock mode only
  "documents": {
    "types": [{ "type": "dispute_form", "label": "Dispute form" }, …],
    "required": ["dispute_form", "card_statement"],
    "byCategory": { "unauthorised": ["fraud_declaration"] },  // extra documents per category
    "totalMustMatch": [],             // documents whose total must equal the amount on the case
    "assetIdMustMatch": false         // true if every document should show the asset id
  },
  "thresholds": { "fastTrackLimit": 3000, "siuThreshold": 0.7, "reviewThreshold": 0.3 },
  "catEvent": { "categories": ["unauthorised"] },   // or null: which categories can become a surge event
  "recovery": true,                   // look for a third party to recover the payout from
  "parametric": { … },                // crop only: see below
  "contracts": [ … ],                 // policies, card accounts, warranties… (in production: an API call)
  "samples": [ … ]                    // cases for the front end's "Fill with a sample"
}
```

The server checks every pack when it starts, and refuses to start if a pack is inconsistent, for example a required document that isn't in `types`. **To add a market:** copy the closest pack, change it, restart, then build an evaluation set for it, as `src/evals/documents.ts` does for motor.

## White-label tenants

Each client organisation gets its own key, packs and branding, and sees only its own cases. Fraud checks and surge events never cross tenants.

```bash
npm run tenant -- add acme-insurance "Acme General Insurance" motor,home,health,crop "#0f766e"
```

The key is shown once and stored only as a hash in `data/tenants.json`, which is kept out of git. Give the key to the client, then restart the server. When they sign in, Nirnay shows their name, initials and colour, and only their packs. Your own `HARNESS_API_KEY` is the **operator** key: it sees every tenant's cases, with a Tenant column in the inbox. Use **Change key** in the header to switch.

Other commands: `npm run tenant -- list`, `-- rotate <id>` (new key) and `-- remove <id>`.

## Parametric crop cover

`packs/crop/weather.json` holds rainfall per district. It's synthetic now; in production it comes from a weather feed such as IMD. The pack's triggers, for example "over 300 mm in 7 days pays 50% of the sum insured", are checked in code. On **Operations → Run triggers now** (or `POST /parametric/run`), every active policy in a triggered district gets a case. That case then runs through the normal agents:
- **Coverage** still checks the policy.
- **Fraud** still catches a plot enrolled twice. The test data has one: `SRV-PUN-114/2` appears under two farmers.
- **Small payouts** go straight through.

Running the triggers again raises nothing new.

## Recovery

In packs with `"recovery": true`, the **recovery agent** runs after a payout and asks whether someone else is liable: the other driver's insurer, the merchant's bank, a carrier or a supplier. Code works out the amount (share × payout). The case page shows who to recover from, how much, and the first step. Nothing is sent automatically.

## Regional languages

Set **Reply in** on the form, or `language` (`hi`, `mr`, `ta`, `bn`, `te`, `kn`, `gu`, `en`) on the API. Without it, intake detects the customer's language and replies in it. With a real model every agent message is written in that language. Mock mode has Hindi and Marathi templates, so the path can be tested for free.

## Standalone services (API only)

For clients who keep their own case system and want one capability. Nothing is stored.

| Endpoint | Input | Returns |
|---|---|---|
| `POST /v1/read-document` | `line`, `statedType`, `contentBase64` | what the document reader saw: type, readable, dates, amounts, ids, issues |
| `POST /v1/check-documents` | `case` (same shape as `POST /claims`) | category, required documents, what's missing and inconsistent |
| `POST /v1/coverage` | `case`, `category` | covered, reason, limit, deductible |
| `POST /v1/fraud-score` | `case` | risk score, signals, recommendation (compared with the caller's own earlier cases) |

Every call is tenant-scoped and shows on the Agents page like any other run.

## Before production

- **Contracts:** these come from the pack file today. Replace `lookupContract` in `src/packs.ts` with a call to the client's policy, card or warranty system.
- **Evaluation sets:** each pack needs one built from real, anonymised cases before it handles real customers. Only motor has one today.
- **Regulation:** IRDAI for the insurance packs, RBI for banking, the DPDP Act for all of them. Agree the hosting, the retention period and which model the data goes to.
