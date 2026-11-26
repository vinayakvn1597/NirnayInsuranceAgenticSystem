---
name: add-pack
description: Add a new market (domain pack) to Nirnay, the multi-agent claims harness — a new line of business such as two-wheeler, pet, crop, marine, a new banking or retail case type, or a new client's variant of an existing one. Use this whenever the user wants Nirnay to handle a new kind of case, says "add a pack", "new line of business", "new market", "support X insurance", "onboard a client who does Y", or asks to copy or change an existing pack's categories, documents, limits or contracts — even if they never say the word "pack".
---

# Add a pack to Nirnay

In Nirnay, everything that differs between markets lives in one file: `packs/<id>/pack.json`. The agents, the rules, the dashboard and the forms all read from it. So a new market is a new folder, not new code. That only works if the pack is internally consistent, so this skill builds one carefully and then proves it routes cases sensibly before anyone sees it.

The schema and the startup checks are in `src/packs.ts` (`PackSchema` and `load()`). Read them if anything below is unclear; they are the source of truth.

## 1. Pin down the market

Before writing anything, get clear on these. Take what the conversation already says; ask only for what's missing and matters.

- **What is a case here?** A claim, dispute, application, warranty claim… This becomes `terms`.
- **Does it pay money?** If the outcome is only approve or reject (underwriting, KYC), set `"money": false`.
- **Department:** `industry` must be one of insurance, banking, retail, logistics, government. A sixth department needs code changes (the `INDUSTRY` map and `DEPTS` list in `web/app.js`, the `DEPARTMENTS` list in `src/dashboard.ts`); say so rather than forcing a bad fit.
- **Categories:** the causes the intake agent chooses from (perils, dispute reasons, defect types). Keep them few, distinct, lowercase with underscores, and always include `other`.
- **Documents:** what every case needs, and what only some categories need.
- **Limits:** the fast-track limit in rupees, and fraud thresholds (0.3 review, 0.7 SIU unless there's a reason to differ).
- **Surge and recovery:** which categories can cluster into a surge event (weather, outages, fraud waves), and whether a third party is ever liable (`recovery`).

## 2. Start from the closest pack

Copy the most similar existing pack rather than starting blank: `ls packs/` and pick by what a case looks like, not by industry name. For example, two-wheeler starts from `motor`, pet from `health`, a new card product from `chargeback`. Then change every field. Leftover words from the source pack (a "vehicle registration" label in a pet pack) are the most common mistake, so reread the whole file at the end.

## 3. Fill it in, field by field

- **`id`**: lowercase letters, digits and hyphens. It must equal the folder name.
- **`org`, `context`**: `context` is a short paragraph every agent reads. Say what documents normally arrive and what must agree across them. It shapes every judgement, so make it specific.
- **`terms`**: all eleven labels, in the market's own words. They appear on the forms, the inbox and in customer messages.
- **`currency`**: `"INR"`. All amounts are in rupees: write whole rupees (50000, not 500.00), and keep limits realistic for India.
- **`categoryHints`**: a regex per category, matched against the description. Only mock mode uses them, but without them every mock case lands in `other` and the test in step 4 tells you nothing.
- **`documents.types`**: every document type, with a human label. Anything in `required` or `byCategory` must be listed here.
- **`documents.totalMustMatch`**: the documents whose total must equal the amount claimed (an estimate, a bill). Leave others out, or honest cases get flagged.
- **`documents.assetIdMustMatch`**: `true` only when every document should show the asset id (a plate, an IMEI). For packs where documents won't carry it, set `false`.
- **`catEvent`**: `{ "categories": [...] }` or `null`.
- **`contracts`**: at least two made-up contracts, `status: "active"`, dates covering today, `covers` listing categories, `limit` and `deductible` in rupees. Mark them as made up; in production these come from the client's system.
- **`samples`**: at least two cases that exercise the routes. One clean case under the fast-track limit that should pay automatically, and one that should go to a person (over the limit, or a category the contract doesn't cover). Each sample's `customerId` and `policyNumber` must match a contract, its `incidentDate` must fall inside that contract's dates, and each sample needs its own `assetId`, or the fraud agent flags it as a repeat. Give documents text `content` that includes the asset id and, for `totalMustMatch` documents, the total.

## 4. Prove it works

Run the checker from the project root. It loads every pack with the server's own checks, then runs each sample through the real orchestrator with mock agents (free, instant):

```bash
HARNESS_MOCK=1 npx tsx .claude/skills/add-pack/scripts/try-pack.ts <pack-id>
```

Read the result for each sample and fix the pack until the routes are the ones you intended:

| What you see | Usual cause |
|---|---|
| `packs/<id>/pack.json is invalid` | A field has the wrong type or is missing; the message names it |
| `document type "x" is required but not listed` | Add `x` to `documents.types` |
| `category "x" is used but not listed` | A contract, `byCategory` or `catEvent` names a category that isn't in `categories` |
| category is `other` | No `categoryHints` regex matches the sample's description |
| NOT covered: belongs to someone else | Sample `customerId` doesn't match the contract |
| NOT covered: date outside | `incidentDate` falls outside the contract dates |
| inconsistencies about totals or ids | Document `content` lacks the amount or asset id, or `totalMustMatch` / `assetIdMustMatch` is too strict |
| fraud risk raised on a clean sample | Two samples share an `assetId`, phone or payee account |

Then run `npm run typecheck` (the pack shouldn't affect it, but it proves nothing else broke).

## 5. Make it visible

- Restart the server so it loads the new pack. Tell the user; don't kill a server they started without asking.
- Add a row to the pack table in `docs/packs.md`, and update any pack count written in `README.md`, `docs/packs.md` or the demo script (`grep -rn "packs\|markets" README.md docs .claude/skills`).
- If tenants should get it, they need it added to their pack list: `npm run tenant -- list` shows who has what.

## 6. Report back

Tell the user, briefly:
- the pack's id and name, and which pack it was copied from;
- each sample's route (for example "clean case: fast-tracked and paid ₹8,500; second case: to an adjuster, over the ₹25,000 limit");
- anything still made up that the client must supply: real contracts, real document types, limits signed off by underwriting;
- that, like every pack except motor, it has no evaluation set yet, which it needs before handling real customers.
