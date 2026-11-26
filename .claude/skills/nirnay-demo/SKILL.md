---
name: nirnay-demo
description: Get Nirnay, the multi-agent claims portal, ready to show to someone — an interview, a client meeting, a stakeholder walkthrough or a rehearsal. Starts a safe demo server (mock agents slowed down so people can watch them work, a separate demo case store full of data), hands over the 10-minute demo script and likely questions, and cleans up after. Use this whenever the user says they're presenting, demoing, showcasing, rehearsing, recording a video of, or "showing someone" Nirnay or the claims harness, or asks how to run it for an audience.
---

# Demo Nirnay

A live demo fails in front of people for boring reasons: no internet, model credit runs out, a port is taken, the dashboard is empty, or the agents finish too fast for anyone to see them. This skill removes those risks. It runs mock agents (no network, no cost, the same result every time), slows them so each step is visible, and uses its own case store so the user's real cases are never touched.

## 1. Start the demo server

From the project root, start the script in a terminal the user can see and stop (in the desktop app, the Terminal panel; otherwise tell the user to run it), because it keeps running:

```bash
sh .claude/skills/nirnay-demo/scripts/start-demo.sh
```

Options: a port (`start-demo.sh 8788`) and the delay per agent step in milliseconds (`start-demo.sh 8787 2500`). About 1500 ms reads well on a projector; use less for a quick run-through.

The script checks Node.js 22+, installs packages if needed, refuses a busy port rather than killing anything, loads demo data into `data/demo-store` on first run, and starts the server. If the port is busy, it's usually the user's own Nirnay server: ask before stopping it, or use another port.

Then open the portal (`http://localhost:<port>`) and confirm the Dashboard shows cases. It asks for a key: the `HARNESS_API_KEY` from `.env`, or anything if `.env` has none. Say which.

## 2. Hand over the script

Read `references/demo-script.md` and give the user the table and the fallback list. Adapt the timing to what they said about their slot (a 5-minute slot keeps steps 3, 4, 5 and 7). If they're rehearsing, offer to walk the steps with them in the browser and check each one behaves as the script says.

Suggest, once, that they record a 3–4 minute screen video of a clean run as a backup.

## 3. Afterwards

When the user is done, stop the server (Ctrl-C in its terminal). The demo data stays in `data/demo-store` for next time; delete that folder to start fresh. It is in `.gitignore`, so it never reaches GitHub.

## Things to keep in mind

- Don't run the demo against the real store (`data/store`) or seed demo cases into it: they would mix with real cases on the user's dashboard.
- Live mode (a real model) is for a deliberate "and here it is with real AI" moment at the end, never the main path: it needs internet and credit, and a free OpenRouter account fails under parallel calls.
- If they mention an interview, remind them the interviewer will ask "why" and "how": they should be able to open `src/orchestrator.ts`, one agent, and a `pack.json` and explain them.
