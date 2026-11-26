// HTTP API for the brain, and the Nirnay front end (web/).
//   npm run server                      -> http://localhost:8787, cases kept in data/store/
//   HARNESS_MOCK=1 npm run server       -> same, with mock agents
// Settings (in .env): PORT, HARNESS_API_KEY (the platform operator's key), CORS_ORIGIN, STORE_DIR.
// Client organisations (white-label tenants) get their own keys: `npm run tenant`.
// The model keys (OPENROUTER_API_KEY / ANTHROPIC_API_KEY) never leave this server.
import { dashboard } from "./dashboard.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { Brain, Conflict, FileStore, NotFound, validateClaim } from "./brain/index.js";
import { MOCK, MODEL, PROVIDER } from "./llm.js";
import { activity, AGENTS, modelLabel, runsFromAudit, tracked, type AgentRun } from "./activity.js";
import { getPack, hasPack, listPacks, lookupContract, packSummary, requiredDocuments } from "./packs.js";
import { allowedPacks, canSee, identify, loadTenants, tenantIdOf, type Caller } from "./tenants.js";
import { checkTriggers, runParametric, weatherFor } from "./parametric.js";
import { LANGUAGES } from "./i18n.js";
import { readerAgent } from "./agents/reader.js";
import { documentAgent } from "./agents/documents.js";
import { fraudAgent } from "./agents/fraud.js";
import { coverageAgent } from "./agents/coverage.js";
import { intakeAgent } from "./agents/intake.js";
import type { Claim, ClaimDocument, ClaimState } from "./types.js";

const PORT = Number(process.env.PORT ?? 8787);
const API_KEY = process.env.HARNESS_API_KEY;
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? "*";
const MAX_BODY = 8 * 1024 * 1024; // 8 MB, enough for one photo as base64
const FILES = fileURLToPath(new URL("../data/files/", import.meta.url));
const UPLOADS = FILES + "uploads/";
const WEB = fileURLToPath(new URL("../web/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
};

/** Sends a file from inside dir, or returns false. Paths that try to leave dir are refused. */
function sendFile(res: ServerResponse, dir: string, rel: string) {
  const path = resolve(dir, rel);
  if (!path.startsWith(dir.endsWith(sep) ? dir : dir + sep) || !existsSync(path) || !TYPES[extname(path).toLowerCase()]) return false;
  res.writeHead(200, { "Content-Type": TYPES[extname(path).toLowerCase()], "Cache-Control": "no-cache" });
  res.end(readFileSync(path));
  return true;
}

const TENANTS = loadTenants();
const brain = await new Brain({ store: new FileStore(process.env.STORE_DIR ?? "data/store") }).init();
brain.setMaxListeners(200); // one set of listeners per open live stream

// Which tenant each case belongs to, so live events and activity can be filtered per caller.
const caseTenant = new Map<string, string>();
for (const s of await brain.list()) caseTenant.set(s.claim.id, s.claim.tenantId ?? "");

// Cases being worked on right now: the brain saves a case when its first pass finishes,
// so the API reports these as "processing" until then.
const processing = new Map<string, { claim: Claim; at: string }>();

// ---------- Agent activity ----------
// Runs in flight or just finished, per case (the audit log has them once the case is saved),
// counters per agent and tenant since the server started, and the latest runs for a live feed.
const liveRuns = new Map<string, Map<string, AgentRun>>();
const counters = new Map<string, { runs: number; failed: number; totalMs: number; lastAt?: string }>(); // tenant|agent
const running = new Map<string, AgentRun>();
const recent: AgentRun[] = [];

const runTenant = (run: AgentRun) =>
  run.claimId ? caseTenant.get(run.claimId) ?? "" : run.eventId?.startsWith("tenant:") ? run.eventId.split(":")[1] : "";

activity.on("agent", (run) => {
  const key = run.claimId ?? `event:${run.eventId}`;
  if (!liveRuns.has(key)) liveRuns.set(key, new Map());
  liveRuns.get(key)!.set(run.runId, run);
  if (run.status === "running") {
    running.set(run.runId, run);
    return;
  }
  running.delete(run.runId);
  for (const scope of new Set(["*", runTenant(run)])) {
    const k = `${scope}|${run.agent}`;
    const c = counters.get(k) ?? { runs: 0, failed: 0, totalMs: 0 };
    c.runs++;
    if (run.status === "failed") c.failed++;
    c.totalMs += run.ms ?? 0;
    c.lastAt = run.finishedAt;
    counters.set(k, c);
  }
  recent.unshift(run);
  recent.length = Math.min(recent.length, 300);
  // Once the case is saved its audit log has this run, so the live copy can go.
  setTimeout(() => {
    const m = liveRuns.get(key);
    m?.delete(run.runId);
    if (m && !m.size) liveRuns.delete(key);
  }, 10 * 60_000).unref();
});

/** Every agent run on a case, oldest first: finished ones from the audit log, plus any still live. */
function claimRuns(id: string, audit: ClaimState["audit"]): AgentRun[] {
  const runs = runsFromAudit(id, audit);
  const seen = new Set(runs.map((r) => r.runId));
  for (const r of liveRuns.get(id)?.values() ?? []) if (!seen.has(r.runId)) runs.push(r);
  return runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ---------- Helpers ----------

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "request body is over 8 MB");
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "body is not valid JSON");
  }
}

function summary(s: ClaimState) {
  return {
    id: s.claim.id,
    customerName: s.claim.customerName,
    line: s.claim.line,
    tenantId: s.claim.tenantId ?? "",
    region: s.claim.region,
    peril: s.intake?.peril ?? null,
    severity: s.intake?.severity ?? null,
    amountClaimed: s.claim.amountClaimed,
    currency: s.claim.currency,
    status: s.status,
    route: s.route ?? null,
    fraudRisk: s.fraud?.riskScore ?? null,
    missing: s.documents?.missing ?? [],
    eventId: s.eventId ?? null,
    recovery: s.recovery?.recoverable ? s.recovery.amount : null,
    language: s.claim.language ?? s.intake?.language ?? null,
    channel: s.claim.channel,
    receivedAt: s.audit[0]?.at ?? null,
    updatedAt: s.audit.at(-1)?.at ?? null,
  };
}

function processingSummary(id: string, p: { claim: Claim; at: string }) {
  const c = p.claim;
  return {
    id, customerName: c.customerName, line: c.line, tenantId: c.tenantId ?? "", region: c.region, peril: null, severity: null,
    amountClaimed: c.amountClaimed, currency: c.currency, status: "processing", route: null, fraudRisk: null,
    missing: [], eventId: null, recovery: null, language: c.language ?? null, channel: c.channel, receivedAt: p.at, updatedAt: p.at,
  };
}

/** A stored case the caller may see. Another tenant's case is reported as not found. */
async function getState(caller: Caller, id: string) {
  const state = await brain.get(id);
  if (!state || !canSee(caller, state.claim.tenantId)) throw new HttpError(404, `case ${id} not found`);
  return state;
}

const SIGNATURES: [string, (b: Buffer) => boolean][] = [
  [".png", (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  [".jpg", (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  [".webp", (b) => b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP"],
  [".gif", (b) => b.subarray(0, 4).toString() === "GIF8"],
];

/** Stores an uploaded image and returns its path under data/files/. */
function storeUpload(contentBase64: string) {
  const bytes = Buffer.from(contentBase64.replace(/^data:[^,]*,/, ""), "base64");
  const ext = SIGNATURES.find(([, test]) => test(bytes))?.[0];
  if (!ext) throw new HttpError(415, "only PNG, JPEG, WebP or GIF images are accepted");
  mkdirSync(UPLOADS, { recursive: true });
  const name = `${randomUUID()}${ext}`;
  writeFileSync(UPLOADS + name, bytes);
  return { file: `uploads/${name}`, bytes: bytes.length };
}

function requirePack(caller: Caller, id: unknown) {
  if (typeof id !== "string" || !hasPack(id)) throw new HttpError(400, `line must be a pack id: ${allowedPacks(caller).map((p) => p.id).join(", ")}`);
  if (!allowedPacks(caller).some((p) => p.id === id)) throw new HttpError(403, `pack ${id} is not enabled for ${caller.tenant?.name ?? "this caller"}`);
  return getPack(id);
}

/** A case for the standalone /v1 services: filled in and checked, but never stored. */
function adhocCase(caller: Caller, body: Partial<Claim>): Claim {
  requirePack(caller, body.line);
  const claim = {
    id: `API-${randomUUID().slice(0, 8).toUpperCase()}`, channel: "api", documents: [],
    customerId: "unknown", customerName: "unknown", policyNumber: "", region: "", assetId: "", description: "",
    ...body, currency: getPack(body.line!).currency, tenantId: tenantIdOf(caller) || undefined,
  } as Claim;
  if (!Array.isArray(claim.documents)) throw new HttpError(400, "documents must be a list");
  return claim;
}

// ---------- Routes ----------

type Handler = (req: IncomingMessage, res: ServerResponse, params: string[], url: URL, caller: Caller) => Promise<void>;
const routes: [string, RegExp, Handler][] = [
  ["GET", /^\/health$/, async (_q, res) => send(res, 200, { ok: true, mode: MOCK ? "mock" : `${PROVIDER}:${MODEL}` })],

  // Who the caller is, their branding, and the packs and languages they can use.
  ["GET", /^\/me$/, async (_q, res, _p, _u, caller) => {
    send(res, 200, {
      admin: caller.admin,
      tenant: caller.tenant ? { id: caller.tenant.id, name: caller.tenant.name, brand: caller.tenant.brand } : null,
      tenants: caller.admin ? TENANTS.map((t) => ({ id: t.id, name: t.name, packs: t.packs })) : undefined,
      packs: allowedPacks(caller).map(packSummary),
      languages: LANGUAGES,
      mode: MOCK ? "mock" : `${PROVIDER}:${MODEL}`,
    });
  }],

  ["GET", /^\/packs$/, async (_q, res, _p, _u, caller) => send(res, 200, allowedPacks(caller).map(packSummary))],

  // The pack's sample cases, so the front end can fill its form in one click.
  ["GET", /^\/samples$/, async (_q, res, _p, url, caller) => {
    const packs = url.searchParams.get("pack") ? [requirePack(caller, url.searchParams.get("pack"))] : allowedPacks(caller);
    send(res, 200, packs.flatMap((p) => p.samples.map((c, i) => ({ pack: p.id, label: `${p.name} · ${c.customerName} · ${c.description}`, index: i, claim: c }))));
  }],

  ["GET", /^\/stats$/, async (_q, res, _p, _u, caller) => {
    const tenantId = caller.admin ? undefined : tenantIdOf(caller);
    const mine = [...processing.values()].filter((p) => canSee(caller, p.claim.tenantId)).length;
    send(res, 200, { ...(await brain.stats(tenantId)), processing: mine });
  }],

  // One view over every department. Tenants see only their own cases; the operator can pick a tenant.
  ["GET", /^\/dashboard$/, async (_q, res, _p, url, caller) => {
    const days = Math.max(0, Math.min(365, Number(url.searchParams.get("days") ?? 30) || 0));
    const pick = url.searchParams.get("tenant");
    const tenantId = caller.admin ? (pick === null || pick === "*" ? undefined : pick) : tenantIdOf(caller);
    const allowed = new Set(allowedPacks(caller).map((p) => p.id));
    const states = (await brain.list({ tenantId })).filter((s) => allowed.has(s.claim.line));
    send(res, 200, { ...dashboard(states, { days }), queue: await brain.stats(tenantId), processing: [...processing.values()].filter((p) => canSee(caller, p.claim.tenantId)).length });
  }],

  ["GET", /^\/claims$/, async (_q, res, _p, url, caller) => {
    const status = url.searchParams.get("status");
    const pack = url.searchParams.get("pack");
    const stored = (await brain.list({ tenantId: caller.admin ? undefined : tenantIdOf(caller) })).map(summary);
    const live = [...processing].filter(([, p]) => canSee(caller, p.claim.tenantId)).map(([id, p]) => processingSummary(id, p));
    const all = [...live, ...stored].filter((c) => (!status || c.status === status) && (!pack || c.line === pack));
    all.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    send(res, 200, all);
  }],

  ["POST", /^\/claims$/, async (req, res, _p, _u, caller) => {
    const body = (await readJson(req)) as Partial<Claim>;
    const pack = requirePack(caller, body.line);
    const claim = {
      id: `C-${randomUUID().slice(0, 8).toUpperCase()}`, channel: "portal", documents: [], ...body,
      currency: pack.currency, // the pack's currency (INR), whatever the body says
      tenantId: tenantIdOf(caller) || undefined, // set by the key, never by the body
    } as Claim;
    if (!claim.language) delete claim.language;
    try {
      validateClaim(claim);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    if (processing.has(claim.id) || (await brain.get(claim.id))) throw new HttpError(409, `case ${claim.id} already exists`);
    const at = new Date().toISOString();
    caseTenant.set(claim.id, claim.tenantId ?? "");
    processing.set(claim.id, { claim, at });
    brain.emit("audit", { claimId: claim.id, entry: { at, actor: "api", action: "processing" } });
    // The agents take seconds; answer now and let the client follow the live stream or poll.
    brain.submit(claim)
      .catch((err) => console.error(`submit ${claim.id}: ${err}`))
      .finally(() => processing.delete(claim.id));
    send(res, 202, { id: claim.id, status: "processing" });
  }],

  ["GET", /^\/claims\/([\w.-]+)$/, async (_q, res, [id], _u, caller) => {
    const p = processing.get(id);
    if (p && canSee(caller, p.claim.tenantId)) return send(res, 200, { claim: p.claim, status: "processing", outbound: [], audit: [], runs: claimRuns(id, []) });
    const state = await getState(caller, id);
    send(res, 200, { ...state, runs: claimRuns(id, state.audit) });
  }],

  ["GET", /^\/claims\/([\w.-]+)\/agents$/, async (_q, res, [id], _u, caller) => {
    const p = processing.get(id);
    if (p && canSee(caller, p.claim.tenantId)) return send(res, 200, claimRuns(id, []));
    send(res, 200, claimRuns(id, (await getState(caller, id)).audit));
  }],

  ["GET", /^\/claims\/([\w.-]+)\/audit$/, async (_q, res, [id], _u, caller) => send(res, 200, (await getState(caller, id)).audit)],

  ["POST", /^\/claims\/([\w.-]+)\/documents$/, async (req, res, [id], _u, caller) => {
    await getState(caller, id);
    const { documents } = (await readJson(req)) as { documents?: ClaimDocument[] };
    if (!Array.isArray(documents) || !documents.length) throw new HttpError(400, "documents must be a non-empty list");
    send(res, 200, await brain.sendDocuments(id, documents));
  }],

  ["POST", /^\/claims\/([\w.-]+)\/approve$/, async (req, res, [id], _u, caller) => {
    await getState(caller, id);
    const { adjuster, amount } = await readJson(req);
    if (!adjuster) throw new HttpError(400, "adjuster is required");
    send(res, 200, await brain.approve(id, adjuster, amount == null ? undefined : Number(amount)));
  }],

  ["POST", /^\/claims\/([\w.-]+)\/decline$/, async (req, res, [id], _u, caller) => {
    await getState(caller, id);
    const { adjuster, reason } = await readJson(req);
    if (!adjuster || !reason) throw new HttpError(400, "adjuster and reason are required");
    send(res, 200, await brain.decline(id, adjuster, reason));
  }],

  ["POST", /^\/claims\/([\w.-]+)\/siu-outcome$/, async (req, res, [id], _u, caller) => {
    await getState(caller, id);
    const { investigator, cleared, note } = await readJson(req);
    if (!investigator || typeof cleared !== "boolean" || !note) throw new HttpError(400, "investigator, cleared (true/false) and note are required");
    send(res, 200, await brain.siuOutcome(id, investigator, { cleared, note }));
  }],

  ["GET", /^\/agents$/, async (_q, res, _p, _u, caller) => {
    const scope = caller.admin ? "*" : tenantIdOf(caller);
    const mine = (r: AgentRun) => caller.admin || runTenant(r) === scope;
    const agents = AGENTS.map((a) => {
      const c = counters.get(`${scope}|${a.agent}`) ?? { runs: 0, failed: 0, totalMs: 0 };
      const now = [...running.values()].filter((r) => r.agent === a.agent && mine(r));
      return {
        ...a,
        model: a.kind === "agent" ? modelLabel() : "code",
        runningNow: now.length,
        working: now.map((r) => ({ runId: r.runId, claimId: r.claimId, eventId: r.eventId, target: r.target, startedAt: r.startedAt })),
        runs: c.runs,
        failed: c.failed,
        avgMs: c.runs ? Math.round(c.totalMs / c.runs) : null,
        lastAt: c.lastAt ?? null,
      };
    });
    send(res, 200, { agents, recent: recent.filter(mine).slice(0, 50) });
  }],

  ["POST", /^\/files$/, async (req, res) => {
    const { contentBase64 } = (await readJson(req)) as { fileName?: string; contentBase64?: string };
    if (!contentBase64) throw new HttpError(400, "contentBase64 is required");
    send(res, 201, storeUpload(contentBase64));
  }],

  // A document image, for the case page (img tags can't send headers, so ?key= works here too).
  // Uploaded files have random names, so a caller can only reach those its own cases point to.
  ["GET", /^\/files\/(.+)$/, async (_q, res, [rel]) => {
    if (!sendFile(res, FILES, decodeURIComponent(rel))) throw new HttpError(404, "file not found");
  }],

  ["GET", /^\/cat-events$/, async (_q, res, _p, _u, caller) => {
    send(res, 200, brain.catEvents().filter((e) => canSee(caller, e.tenantId)).map(({ members, ...e }) => ({
      ...e, packName: getPack(e.pack).name, claimCount: members.length, claimIds: members.map((m) => m.id),
    })));
  }],

  ["POST", /^\/sweep$/, async (_q, res) => send(res, 200, await brain.sweep())],

  // ---------- Parametric cover ----------

  // The weather index per district and which triggers it crosses today (nothing is raised).
  ["GET", /^\/parametric$/, async (_q, res, _p, url, caller) => {
    const packs = allowedPacks(caller).filter((p) => p.parametric);
    const asOf = url.searchParams.get("asOf") ?? undefined;
    send(res, 200, {
      packs: packs.map((p) => ({ id: p.id, name: p.name, rule: p.parametric, weather: weatherFor(p) })),
      checks: checkTriggers(asOf).filter((c) => packs.some((p) => p.id === c.pack)),
    });
  }],

  // Runs the triggers and raises a case for every policy they pay. Safe to run again: nothing is raised twice.
  ["POST", /^\/parametric\/run$/, async (req, res, _p, _u, caller) => {
    if (!allowedPacks(caller).some((p) => p.parametric)) throw new HttpError(403, "no parametric pack is enabled for this caller");
    const { asOf } = await readJson(req);
    if (asOf !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new HttpError(400, "asOf must be YYYY-MM-DD");
    const tenantId = tenantIdOf(caller) || undefined;
    const result = await runParametric(
      (claim) => {
        const at = new Date().toISOString();
        caseTenant.set(claim.id, claim.tenantId ?? "");
        processing.set(claim.id, { claim, at });
        return brain.submit(claim).finally(() => processing.delete(claim.id));
      },
      async (id) => processing.has(id) || !!(await brain.get(id)),
      { asOf, tenantId },
    );
    send(res, 200, result);
  }],

  // ---------- Standalone services (/v1): one agent, nothing stored ----------
  // For clients who keep their own case system and only want the document reader, document check,
  // coverage check or fraud score. The input is a case in the same shape as POST /claims.

  ["POST", /^\/v1\/read-document$/, async (req, res, _p, _u, caller) => {
    const body = await readJson(req);
    const claim = adhocCase(caller, body.case ?? { line: body.line });
    const file = body.file ?? (body.contentBase64 ? storeUpload(body.contentBase64).file : undefined);
    if (!file || !body.statedType) throw new HttpError(400, "statedType and contentBase64 (or file) are required");
    const { result, ms } = await tracked({ claimId: claim.id }, `reader:${body.statedType}`, () => readerAgent(claim, { type: body.statedType, content: body.note ?? "", file }));
    send(res, 200, { ...result, file, ms });
  }],

  ["POST", /^\/v1\/check-documents$/, async (req, res, _p, _u, caller) => {
    const claim = adhocCase(caller, (await readJson(req)).case ?? {});
    const intake = (await tracked({ claimId: claim.id }, "intake", () => intakeAgent(claim))).result;
    const reads: NonNullable<ClaimState["reads"]> = [];
    for (const d of claim.documents.filter((x) => x.file)) {
      const read = await tracked({ claimId: claim.id }, `reader:${d.type}`, () => readerAgent(claim, d as ClaimDocument & { file: string })).catch(() => null);
      if (read) reads.push({ ...read.result, file: d.file!, statedType: d.type });
    }
    const check = (await tracked({ claimId: claim.id }, "documents", () => documentAgent(claim, intake.peril, reads))).result;
    send(res, 200, { category: intake.peril, required: requiredDocuments(getPack(claim.line), intake.peril), reads, ...check });
  }],

  ["POST", /^\/v1\/coverage$/, async (req, res, _p, _u, caller) => {
    const body = await readJson(req);
    const claim = adhocCase(caller, body.case ?? {});
    const pack = getPack(claim.line);
    if (!body.category || !pack.categories.includes(body.category)) throw new HttpError(400, `category must be one of: ${pack.categories.join(", ")}`);
    const intake = { peril: body.category, severity: "low" as const, language: "en", summary: "", acknowledgement: "" };
    const { result } = await tracked({ claimId: claim.id }, "coverage", () => coverageAgent(claim, intake));
    send(res, 200, { ...result, contractFound: !!lookupContract(pack, claim.policyNumber) });
  }],

  ["POST", /^\/v1\/fraud-score$/, async (req, res, _p, _u, caller) => {
    const claim = adhocCase(caller, (await readJson(req)).case ?? {});
    const { result } = await tracked({ claimId: claim.id }, "fraud", () => fraudAgent(claim));
    send(res, 200, result);
  }],

  // Live updates as Server-Sent Events: agent, status, audit, catEvent, escalation, rejected.
  // Each caller only receives events about its own cases.
  ["GET", /^\/stream$/, async (req, res, _p, _u, caller) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write(": connected\n\n");
    const visible = (claimId?: string) => caller.admin || (claimId !== undefined && caseTenant.get(claimId) === tenantIdOf(caller));
    const names = ["status", "audit", "catEvent", "escalation", "rejected"] as const;
    const handlers = names.map((name) => {
      const h = (data: any) => {
        const ok = name === "catEvent" ? canSee(caller, data.event?.tenantId) : visible(data.claimId);
        if (ok) res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      brain.on(name, h as never);
      return [name, h] as const;
    });
    // "agent": an agent started, finished or failed (see AgentRun in src/activity.ts).
    const onAgent = (run: AgentRun) => {
      if (caller.admin || runTenant(run) === tenantIdOf(caller)) res.write(`event: agent\ndata: ${JSON.stringify(run)}\n\n`);
    };
    activity.on("agent", onAgent);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(ping);
      for (const [name, h] of handlers) brain.off(name, h as never);
      activity.off("agent", onAgent);
    });
  }],
];

// ---------- Server ----------

const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-api-key");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return void res.writeHead(204).end();

  const url = new URL(req.url ?? "/", "http://localhost");
  // The web app itself (web/) is public; everything it loads from the API needs a key.
  if (req.method === "GET" && (url.pathname === "/" || /^\/app\.(js|css)$|^\/favicon\.svg$|^\/brand\/[\w-]+\.svg$/.test(url.pathname))) {
    if (sendFile(res, WEB, url.pathname === "/" ? "index.html" : url.pathname.slice(1))) return;
  }
  try {
    // EventSource and img tags can't send headers, so ?key= is accepted too.
    const key = (req.headers["x-api-key"] as string | undefined) ?? url.searchParams.get("key") ?? undefined;
    const caller = url.pathname === "/health" ? { admin: false, tenant: null } : identify(key, API_KEY, TENANTS);
    if (!caller) throw new HttpError(401, "missing or wrong x-api-key");

    for (const [method, pattern, handler] of routes) {
      const m = url.pathname.match(pattern);
      if (m && req.method === method) return await handler(req, res, m.slice(1), url, caller);
    }
    throw new HttpError(404, `no route for ${req.method} ${url.pathname}`);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : err instanceof NotFound ? 404 : err instanceof Conflict ? 409
      : /invalid claim|not awaiting|not with SIU|must give|negative|over the policy limit|unsafe claim id|unknown pack|bad path|not an allowed/i.test(String(err)) ? 400 : 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, () => {
  console.log(`claims-harness API on http://localhost:${PORT} · ${MOCK ? "mock agents" : `${PROVIDER} · ${MODEL}`}`);
  console.log(`${listPacks().length} packs: ${listPacks().map((p) => p.id).join(", ")}`);
  if (TENANTS.length) console.log(`${TENANTS.length} tenant${TENANTS.length > 1 ? "s" : ""}: ${TENANTS.map((t) => t.id).join(", ")}`);
  console.log(`Nirnay: open http://localhost:${PORT} in your browser`);
  if (!API_KEY && !TENANTS.length) console.log("HARNESS_API_KEY is not set: the API is open to anyone who can reach it.");
  if (!API_KEY && TENANTS.length) console.log("HARNESS_API_KEY is not set: only tenant keys work, and there is no operator view.");
});
