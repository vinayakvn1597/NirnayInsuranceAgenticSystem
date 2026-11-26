# Test pack

Seven claims to enter in Nirnay (http://localhost:8787 → **New case**, pack **Motor insurance** unless the table says otherwise), plus a surge test. Each one checks a different part of the harness against the four pain points. All the people, policies, plates and documents are made up; the policies exist in `data/reference.json`.

**How to enter a claim:** pick the pack at the top of the form, then fill the fields from the table. In **Documents**, the form already has one row per required document (claim form, photos, repair estimate for motor); use **+ Add document** for anything extra. For a text document, type the text in the row. For an image, leave the text empty and use **Choose file** to pick it from this `test-inputs` folder. Region is Pune and channel is anything, unless the table says otherwise.

**Do them in order.** T4 reuses T1's photo on purpose, so it only gets flagged if T1 is already in.

What you'll see comes from Gemma, which reads the images itself, so the wording varies from run to run. The routes below are what the rules should decide. If a claim goes somewhere else, open its timeline, see which agent read something differently, and tell me.

---

## T1 · Clean claim, paid automatically (P2 slow response)

| Field | Value |
|---|---|
| Customer name / id | Anita Rao / CU-01 |
| Policy | PM-1001 (motor) |
| Incident date | 2026-11-24 |
| Vehicle | MH14-JK-2208 |
| Amount (₹) | 14500 |
| Phone | +91-98765-11001 |
| What happened | Reversing out of a parking spot I hit a pillar; rear bumper cracked and left tail light broken. |

Documents: **claim_form** text `Claim form signed 2026-11-24 by Anita Rao, vehicle MH14-JK-2208, collision with a pillar.` · **photos** `t1-photo.png` · **repair_estimate** `t1-estimate.png`

**Expect:** every agent green. The reader shows plate MH14-JK-2208 on both images and a total of ₹14,500. Triage routes it to fast track, and it's paid **₹12,000** (₹14,500 minus the ₹2,500 deductible), with no person involved. The customer gets "received" and "payment confirmed" messages.

## T2 · Wrong files: someone else's car, wrong total (P4)

| Field | Value |
|---|---|
| Customer name / id | Rohan Mehta / CU-03 |
| Policy | PM-3003 (motor) |
| Incident date | 2026-11-22 |
| Vehicle | MH12-PQ-6612 |
| Amount (₹) | 21000 |
| Phone | +91-98765-22002 |
| What happened | Front-end collision with a scooter at a junction; bumper and right headlamp damaged. |

Documents: **claim_form** text `Claim form signed 2026-11-22 by Rohan Mehta, vehicle MH12-PQ-6612, collision.` · **photos** `t2-photo.png` · **repair_estimate** `t2-estimate.png`

**Expect:** the reader sees plate **MH12-XY-9034** in the photo, not the claimed car, and an estimate total of **₹26,000** against a claim of ₹21,000. Both show in the amber "Needs checking" panel. Triage sends it to an **adjuster** with those reasons. As the Adjuster, try **Decline** with a reason, and the customer gets a decline letter.

## T3 · Missing police report, sent later (P4 + P2)

| Field | Value |
|---|---|
| Customer name / id | Sameer Kulkarni / CU-04 |
| Policy | PM-4004 (motor) |
| Incident date | 2026-11-23 |
| Vehicle | MH14-LM-5120 |
| Amount (₹) | 18000 |
| Phone | +91-98765-33003 |
| What happened | Car broken into overnight while parked outside my building; front left window smashed and the stereo stolen. |

Documents: **claim_form** text `Claim form signed 2026-11-23 by Sameer Kulkarni, vehicle MH14-LM-5120, theft from vehicle.` · **photos** `t3-photo.png` · **repair_estimate** `t3-estimate.png`

**Expect:** intake classifies it as **theft**, which needs a police report. The claim stops at **Awaiting documents**, and the customer is asked for the police report. Triage, copilot and settlement show amber "waits for documents".

**Then:** on the claim page, in **Waiting for documents**, attach `t3-police-report.png` as the police report and click **Send documents**. A second pass runs; the first pass folds into "earlier passes". It should be paid **₹13,000** (₹18,000 minus the ₹5,000 deductible).

## T4 · Fraud: reused photo, car with an earlier claim, shared phone (P3)

| Field | Value |
|---|---|
| Customer name / id | Rohan Mehta / CU-03 |
| Policy | PM-3003 (motor) |
| Incident date | 2026-11-20 |
| Vehicle | MH12-AB-4455 |
| Amount (₹) | 36000 |
| Phone | +91-98220-55110 |
| What happened | Hit a divider at night; front bumper, grille and bonnet damaged. |

Documents: **claim_form** text `Claim form signed 2026-11-20 by Rohan Mehta, vehicle MH12-AB-4455, collision.` · **photos** `t1-photo.png` (yes, T1's photo) · **repair_estimate** `t4-estimate.png`

**Expect:** the fraud agent finds three things:
- the photo is byte-for-byte the one sent with T1
- this car had a claim (C-0907) 18 days earlier by a different customer
- the phone number belongs to that other customer

The reader also sees the photo shows MH14-JK-2208. Risk goes to 0.7 or above, so the claim goes to **SIU review**. The customer is only told it's under review, not why.

**Then:** switch the role (top right) to **SIU** and record a finding. **Concern confirmed** closes the claim. **Cleared** sends it to an adjuster, and the copilot writes a fresh draft.

## T5 · Blurred estimate, then a clear copy (P4)

| Field | Value |
|---|---|
| Customer name / id | Anita Rao / CU-01 |
| Policy | PM-1001 (motor) |
| Incident date | 2026-11-20 |
| Vehicle | MH14-GH-7788 |
| Amount (₹) | 20000 |
| Phone | +91-98765-11001 |
| What happened | Another car scraped the driver's door in a narrow lane; door panel dented. |

Documents: **claim_form** text `Claim form signed 2026-11-20 by Anita Rao, vehicle MH14-GH-7788, collision.` · **photos** `t5-photo.png` · **repair_estimate** `t5-estimate-blurry.png`

**Expect:** the reader marks the estimate **not readable**, so it counts as missing. The claim waits for documents, and the customer is asked for a clearer copy.

**Then:** attach `t5-estimate-clear.png` as the repair estimate and send it. It should be paid **₹17,500**.

## T6 · Big home flood claim, adjuster with a copilot draft (P2)

| Field | Value |
|---|---|
| Customer name / id | David Fernandes / CU-02 |
| Pack / policy | **Home insurance** / PH-2002 |
| Region | **Mumbai** |
| Incident date | 2026-11-25 |
| Property id | PROP-MUM-9102 |
| Amount (₹) | 220000 |
| Phone | +91-98765-66006 |
| What happened | Monsoon flood water entered the ground floor overnight; flooring and kitchen units ruined. |

Documents: **Claim form** text `Claim form signed 2026-11-25 by David Fernandes, property PROP-MUM-9102, flood.` · **Photos of the damage** `t6-photo.png` · **Contractor's estimate** `t6-contractor-estimate.png`

**Expect:** covered (flood is on the policy), but ₹2,20,000 is over the ₹50,000 fast-track limit, so it goes to an **adjuster**. The copilot suggests paying about **₹2,10,000** (the ₹10,000 deductible off) and drafts the letter. As the Adjuster, change the amount if you like and click **Approve and pay**. Settlement and communication then run, live.

## T7 · Peril not covered (P2)

| Field | Value |
|---|---|
| Customer name / id | Rohan Mehta / CU-03 |
| Policy | PM-3003 (motor) |
| Incident date | 2026-11-25 |
| Vehicle | MH12-RS-3390 |
| Amount (₹) | 13000 |
| Phone | +91-98765-77007 |
| What happened | A tree branch fell on the car during a storm; roof dented and windscreen cracked. |

Documents, all text, no images:
- **claim_form** `Claim form signed 2026-11-25 by Rohan Mehta, vehicle MH12-RS-3390, storm damage.`
- **photos** `Photos show a dented roof and cracked windscreen on MH12-RS-3390.`
- **repair_estimate** `Repair estimate for MH12-RS-3390: roof panel ₹8,000, windscreen ₹5,000, total ₹13,000.`

**Expect:** PM-3003 covers only collision and theft, so the coverage agent marks it **not covered**, and it goes to an adjuster with that reason. The harness never declines on its own; a person must. As the Adjuster, **Decline** with a reason such as "Storm damage is not covered under this policy".

---

## T8 · Monsoon surge: catastrophe event (P1)

Submitting 25 or more flood claims from one region within 3 days makes the harness declare a catastrophe event. The event agent then writes an operations brief: trend, actions with the figures behind them, and a message to affected customers. Typing that many claims by hand isn't practical, so a script sends them:

```bash
npm run test:surge
```

It sends 30 text-only flood claims from Pune. Each claim runs about 6 model calls, so on Gemma that's **about 180 calls**. To test for free, restart the server with mock agents first:

```bash
HARNESS_MOCK=1 HARNESS_MOCK_DELAY_MS=300 npm run server
```

Then run `npm run test:surge` in another tab. Watch the **Inbox** fill up, the **Agents** page light up, and a "Pune flood" event appear on **Operations**. Restart without `HARNESS_MOCK=1` afterwards to go back to Gemma.

Mock agents don't read images, so T2 and T5 can't be caught in mock mode. Run those on Gemma.

## Beyond motor and home

Each pack also has sample cases. Pick a pack on **New case** and use **Fill with a sample**: health, travel, gadget, card disputes, loan and KYC, warranty, freight, subsidies and motor underwriting. For parametric crop cover, go to **Operations → Run triggers now**. Four payouts are raised, and one of them is a plot enrolled twice, which the fraud agent flags. Set **Reply in** to Hindi or Marathi to see messages in that language.

## Good to know

- **Resubmitting a scenario counts as fraud:** the same car within 30 days is flagged as a duplicate. That's the fraud agent doing its job. Change the vehicle id to run a scenario again.
- **Every claim is kept** in `data/store/`. To start with an empty inbox, stop the server, rename that folder (for example to `data/store-old`), and start the server again.
- **To recreate the images:** `npm run test:inputs`.
