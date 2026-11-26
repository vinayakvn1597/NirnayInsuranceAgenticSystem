# Nirnay: 10-minute demo script

Mock agents give the same result every time, so these steps are safe to rehearse and repeat.
Before starting: header role **Adjuster**, your name typed in, the Dashboard open.

| # | Minutes | Show | Say |
|---|---|---|---|
| 1 | 1 | Nothing on screen, or the guide's first page | An insurer's profit falls as costs rise. Four pain points: monsoon surges, slow response, fraud, wrong files. |
| 2 | 1 | The architecture diagram in the portal guide (docs/export) | Agents recommend; code and people decide. No AI can pay or decline on its own, and every step is audited. |
| 3 | 1 | **Dashboard**, 30 days | One view across five departments: straight-through rate, time to decision, fraud review, money to recover. |
| 4 | 2 | **New case** → pack Motor → **Fill with a sample** (the first motor sample) → Submit | Watch the agents start together on the case page, then triage fast-tracks it and settlement pays, with no person involved. |
| 5 | 1 | Submit the **same sample again** | The fraud agent spots the repeat. High risk goes to the SIU before the customer is contacted, so they're not tipped off. |
| 6 | 1 | **New case** → pack Two-wheeler → **Fill with a sample** (the motorcycle collision, ₹42,000) → Submit; then on the case page **Approve and pay** | Over the ₹25,000 fast-track limit, so a person decides. The copilot drafted ₹40,500 and the letter; the adjuster approves; the timeline shows who did what. |
| 7 | 1 | **Packs** | One engine, every market on this page (count them aloud), from two-wheelers to card disputes and subsidies. A new market is a config file, not new code. |
| 8 | 1 | **Operations** → weather triggers; a case page's Hindi message | Parametric crop cover raises cases from rainfall; customers are answered in their own language. |
| 9 | 1 | Back to the Dashboard | What's next: real policy systems instead of config contracts, a database, evaluation sets for every pack, Claude in production. |

## If something goes wrong

- **Port in use:** another server is running. Use the start script with another port, e.g. 8788.
- **The page shows "Connect to the harness":** enter the `HARNESS_API_KEY` from `.env`; if `.env` has none, type anything.
- **The repeat in step 5 isn't flagged:** it was submitted with different details; resubmit the exact same sample.
- **Don't use the second motor sample for a clean case:** it's the built-in fraud example (shared payout account, edited document) and always goes to the SIU. It's good for showing fraud on purpose.
- **Step 4 already went to the SIU:** the demo store is from an older seeder that reused sample photos. Delete `data/demo-store` and start the script again.
- **Anything else:** switch to the recorded video or the PDF guide, and keep talking through the architecture.

## Likely questions

- **Why not let the AI decide?** Regulation (IRDAI), auditability, and the same facts must give the same outcome.
- **How do you know the agents are right?** Evaluation sets with gold answers (`npm run eval:documents`); motor has one, other packs need theirs.
- **Hallucinations?** Every answer is checked against a fixed schema; a failed agent sends the case to a person; money is computed in code.
- **Privacy?** DPDP Act, tenant isolation, keys stored as hashes, choice of hosting and model.
- **Not production-ready yet?** Contracts from config not the client's systems; JSON files not a database; no user login.
