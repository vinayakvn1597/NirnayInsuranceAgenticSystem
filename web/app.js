// Nirnay: the web front end for the claims harness.
// Plain JavaScript, no build step. It talks only to the harness API on the same server.

// ---------- Basics ----------

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const main = $("#main");

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// Rupees in Indian grouping (₹1,20,000); older dollar cases still show as $.
const money = (n, cur = "INR") =>
  n == null ? "—"
  : cur === "INR" ? `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`
  : cur === "USD" ? `$${Number(n).toLocaleString("en-US", { maximumFractionDigits: 0 })}`
  : `${cur} ${Number(n).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const words = (s) => String(s ?? "").replaceAll("_", " ");
const time = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");
const dateTime = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—");
const ago = (iso) => {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const secs = (ms) => (ms == null ? "" : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);

function toast(msg, err = false) {
  const t = document.createElement("div");
  t.className = "toast" + (err ? " err" : "");
  t.textContent = msg;
  $("#toasts").append(t);
  setTimeout(() => t.remove(), err ? 7000 : 3500);
}

const store = {
  get: (k, d) => {
    try { return localStorage.getItem(k) ?? d; } catch { return d; }
  },
  set: (k, v) => {
    try { localStorage.setItem(k, v); } catch {}
  },
};

// ---------- API ----------

let KEY = store.get("harnessKey", "");

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-api-key": KEY, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    showGate("That key wasn't accepted.");
    throw new ApiError(401, "missing or wrong API key");
  }
  if (!res.ok) throw new ApiError(res.status, data.error ?? `request failed (${res.status})`);
  return data;
}

const fileUrl = (file) => `/files/${file.split("/").map(encodeURIComponent).join("/")}?key=${encodeURIComponent(KEY)}`;

async function uploadFile(file) {
  const dataUrl = await new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = () => fail(r.error);
    r.readAsDataURL(file);
  });
  return (await api("/files", { fileName: file.name, contentBase64: dataUrl })).file;
}

// ---------- Session (role and name) ----------

const role = () => $("#role").value;
const person = () => $("#name").value.trim() || ({ Adjuster: "adjuster", SIU: "investigator", Operations: "ops" })[role()];
$("#role").value = store.get("role", "Adjuster");
$("#name").value = store.get("name", "");
$("#role").addEventListener("change", () => { store.set("role", role()); route(); });
$("#name").addEventListener("change", () => store.set("name", $("#name").value));

// ---------- Agents and their runs ----------

// The order the claim pipeline is drawn in. Column = position in the flow.
const STEPS = [
  { agent: "intake", title: "Intake", col: 0 },
  { agent: "reader", title: "Document reader", col: 0, multi: true },
  { agent: "fraud", title: "Fraud", col: 0 },
  { agent: "coverage", title: "Coverage", col: 1 },
  { agent: "documents", title: "Document check", col: 1 },
  { agent: "triage", title: "Triage", col: 2, rule: true },
  { agent: "copilot", title: "Adjuster copilot", col: 3 },
  { agent: "settlement", title: "Settlement", col: 4, rule: true },
  { agent: "recovery", title: "Recovery", col: 4 },
  { agent: "communication", title: "Communication", col: 5, multi: true },
];
const COL_LANES = ["Start together", "Then", "Rules decide", "If a person decides", "Pay", "Tell the customer"];
const PAIN = { P1: "Surges", P2: "Slow response", P3: "Fraud", P4: "Wrong files", Value: "Money back" };

/** Every agent run seen on the live stream (and seeded from /agents), by runId. */
const runs = new Map();
let modelName = "";
let ME = { packs: [], languages: {}, admin: true, tenant: null };
const packById = (id) => ME.packs.find((p) => p.id === id);
const term = (packId, key, fallback) => packById(packId)?.terms?.[key] ?? fallback;
const docLabel = (packId, type) => packById(packId)?.documents.types.find((t) => t.type === type)?.label ?? words(type);
const plural = (w) => (/[^aeiou]y$/i.test(w) ? w.slice(0, -1) + "ies" : /(s|x|ch|sh)$/i.test(w) ? w + "es" : w + "s");
const INDUSTRY = { insurance: "Insurance", banking: "Banking", retail: "Retail", logistics: "Logistics", government: "Government" };

function remember(run) {
  const old = runs.get(run.runId);
  // A late "running" must not overwrite a finished run.
  if (old && old.status !== "running" && run.status === "running") return;
  runs.set(run.runId, { ...old, ...run });
  if (runs.size > 3000) runs.delete(runs.keys().next().value);
}
const runningNow = () => [...runs.values()].filter((r) => r.status === "running");
const runsFor = (claimId) => [...runs.values()].filter((r) => r.claimId === claimId);

function updateWorkingBadge() {
  const n = runningNow().length;
  const b = $("#nav-working");
  b.hidden = n === 0;
  b.textContent = n;
  $$("[data-working-count]").forEach((el) => (el.textContent = n));
}

// ---------- Live stream ----------

let stream;
const listeners = new Set(); // views subscribe while they are on screen

function connect() {
  stream?.close();
  stream = new EventSource(`/stream?key=${encodeURIComponent(KEY)}`);
  const live = $("#live");
  stream.onopen = () => { live.className = "live on"; live.textContent = "live"; };
  stream.onerror = () => { live.className = "live off"; live.textContent = "reconnecting"; };
  for (const type of ["agent", "status", "audit", "catEvent", "escalation", "rejected"]) {
    stream.addEventListener(type, (e) => {
      const data = JSON.parse(e.data);
      if (type === "agent") { remember(data); updateWorkingBadge(); }
      if (type === "escalation") escalations.unshift({ ...data, at: new Date().toISOString() });
      if (type === "rejected") toast(`${data.claimId}: ${data.action} was refused — ${data.error}`, true);
      if (type === "catEvent" && data.declared) toast(`Catastrophe event declared: ${data.event.brief?.name ?? data.event.id}`);
      for (const fn of listeners) fn(type, data);
    });
  }
}
const escalations = [];

/** Calls fn at most once per wait ms (trailing), for refetching after bursts of events. */
function debounce(fn, wait = 350) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), wait); };
}

// Keeps any input the user is typing in when a section is redrawn.
function setHTML(el, html) {
  const kept = new Map($$("[data-keep]", el).map((i) => [i.dataset.keep, i.type === "checkbox" ? i.checked : i.value]));
  const focused = document.activeElement?.dataset?.keep;
  el.innerHTML = html;
  for (const i of $$("[data-keep]", el)) {
    if (!kept.has(i.dataset.keep)) continue;
    if (i.type === "checkbox") i.checked = kept.get(i.dataset.keep);
    else if (i.type !== "file") i.value = kept.get(i.dataset.keep);
  }
  if (focused) $(`[data-keep="${focused}"]`, el)?.focus();
}

// Live seconds counters on running agents.
setInterval(() => {
  for (const el of $$("[data-since]")) el.textContent = secs(Date.now() - Date.parse(el.dataset.since));
}, 200);

// ---------- Shared bits ----------

const badge = (cls, text) => `<span class="badge ${cls}">${esc(text)}</span>`;
const statusBadge = (s) => badge(`b-${s}`, words(s));
const routeBadge = (r) => (r ? badge(`b-${r}`, words(r)) : "");
function riskBar(v) {
  if (v == null) return `<span class="muted small">—</span>`;
  const color = v >= 0.7 ? "var(--red)" : v >= 0.3 ? "var(--amber)" : "var(--green)";
  return `<div class="risk"><div class="bar"><i style="width:${Math.max(4, v * 100)}%;background:${color}"></i></div><span>${v.toFixed(2)}</span></div>`;
}
function dots(claimId) {
  const mine = runsFor(claimId);
  return `<span class="dots" title="Agents on this claim">${STEPS.map((s) => {
    const r = mine.filter((x) => x.agent === s.agent);
    const st = r.some((x) => x.status === "running") ? "running" : r.length ? r.at(-1).status : "";
    return `<i class="dot ${st}" title="${esc(s.title)}${st ? ": " + st : ""}"></i>`;
  }).join("")}</span>`;
}

// ---------- Router ----------

let cleanup = () => {};
function route() {
  cleanup();
  cleanup = () => {};
  listeners.clear();
  const [, view = "dashboard", arg] = location.hash.split("/");
  for (const a of $$("#nav a")) a.classList.toggle("on", a.dataset.view === view || (view === "claim" && a.dataset.view === "inbox"));
  if (!KEY) return showGate();
  const views = { dashboard: dashboardPage, inbox, claim: () => claimPage(decodeURIComponent(arg ?? "")), new: () => newClaim(arg && decodeURIComponent(arg)), agents: agentsPage, ops, packs: packsPage };
  (views[view] ?? dashboardPage)().catch((err) => {
    if (err.status !== 401) main.innerHTML = `<div class="panel note red">${esc(err.message)}</div>`;
  });
}
window.addEventListener("hashchange", route);
$("#change-key").addEventListener("click", () => {
  KEY = "";
  store.set("harnessKey", "");
  ME = { packs: [], languages: {}, admin: true, tenant: null };
  runs.clear();
  brand();
  showGate();
});

// ---------- Key screen ----------

function showGate(problem) {
  stream?.close();
  $("#live").className = "live off";
  $("#live").textContent = "not connected";
  main.innerHTML = `
    <div class="gate"><form class="panel" id="gate">
      <h1>Connect to the harness</h1>
      <p class="muted" style="margin:0">Enter the <b>HARNESS_API_KEY</b> from <span class="mono">claims-harness/.env</span>.
        It stays in this browser. If the server has no key set, enter anything.</p>
      ${problem ? `<div class="note red">${esc(problem)}</div>` : ""}
      <label>API key<input id="key" type="password" autocomplete="off" required autofocus></label>
      <button class="primary">Connect</button>
    </form></div>`;
  $("#gate").addEventListener("submit", async (e) => {
    e.preventDefault();
    KEY = $("#key").value.trim();
    store.set("harnessKey", KEY);
    await start();
  });
}

async function start() {
  try {
    const [me, agents] = await Promise.all([api("/me"), api("/agents")]);
    ME = me;
    modelName = me.mode;
    $("#mode").textContent = me.mode;
    brand();
    for (const r of agents.recent.slice().reverse()) remember(r);
    for (const a of agents.agents) for (const w of a.working) remember({ ...w, agent: a.agent, kind: a.kind, status: "running" });
    updateWorkingBadge();
    connect();
    route();
  } catch (err) {
    if (err.status !== 401) showGate(`Can't reach the harness: ${err.message}`);
  }
}

/** White-label: the tenant's name, initials and colour replace the platform's. */
function brand() {
  const t = ME.tenant;
  $("#brand-name").textContent = t ? t.name : "Nirnay";
  document.title = t ? `${t.name} · Nirnay` : "Nirnay";
  const logo = $(".logo");
  logo.textContent = t ? t.brand.logoText : "";
  logo.classList.toggle("text", !!t);
  if (t) document.documentElement.style.setProperty("--accent", t.brand.accent);
  else document.documentElement.style.removeProperty("--accent");
  $("#who-tag").textContent = t ? "tenant" : ME.admin ? "operator" : "";
  $("#nav-param").hidden = !ME.packs.some((p) => p.parametric);
}

// ---------- Inbox ----------

const TABS = [
  ["", "All"], ["processing", "Processing"], ["awaiting_documents", "Awaiting documents"],
  ["awaiting_adjuster", "Awaiting adjuster"], ["siu_review", "SIU review"], ["closed", "Closed"],
];
let inboxTab = "";
let inboxPack = "";

async function inbox() {
  main.innerHTML = `
    <div class="head"><h1>Inbox</h1><span class="grow"></span>
      <select id="pack-filter" aria-label="Pack"><option value="">All packs</option>${ME.packs.map((p) => `<option value="${esc(p.id)}" ${p.id === inboxPack ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
      <a class="btn" href="#/new">+ New case</a></div>
    <div class="stats" id="stats"></div>
    <div class="tabs" id="tabs"></div>
    <div class="table-wrap" id="table"><div class="empty"><span class="spinner"></span></div></div>`;
  let claims = [];
  let stats;
  const seen = new Set();

  const drawStats = () => {
    if (!stats) return;
    $("#stats").innerHTML = `
      <div class="stat"><div class="v">${stats.open}</div><div class="k">Open claims</div></div>
      <div class="stat working"><div class="v" data-working-count>${runningNow().length}</div><div class="k">Agents working now</div></div>
      <div class="stat"><div class="v">${stats.queueDepth}</div><div class="k">Queue depth${stats.processing ? ` · ${stats.processing} processing` : ""}</div></div>
      <div class="stat ${stats.surge ? "surge" : ""}"><div class="v">${stats.surge ? "SURGE MODE" : Object.keys(stats.byPack ?? {}).length}</div>
        <div class="k">${stats.surge ? "Fast-track limits raised in every pack" : `Packs in use · ${ME.packs.length} enabled`}</div></div>`;
  };
  const drawTabs = () => {
    const count = (s) => (s ? claims.filter((c) => (s === "closed" ? ["closed", "settled"].includes(c.status) : c.status === s)).length : claims.length);
    $("#tabs").innerHTML = TABS.map(([s, label]) => `<button data-tab="${s}" class="${s === inboxTab ? "on" : ""}">${label}<span class="n">${count(s)}</span></button>`).join("");
  };
  const drawTable = () => {
    const rows = claims.filter((c) => (!inboxTab || c.status === inboxTab || (inboxTab === "closed" && c.status === "settled")) && (!inboxPack || c.line === inboxPack));
    if (!rows.length) {
      $("#table").innerHTML = `<div class="empty">${claims.length ? "No claims with this status." : `No claims yet. <a href="#/new">Submit one</a> to see the agents work.`}</div>`;
      return;
    }
    $("#table").innerHTML = `<table>
      <thead><tr><th>Case</th><th>Customer</th><th>Pack</th>${ME.admin && ME.tenants?.length ? "<th>Tenant</th>" : ""}<th>Category</th><th class="num">Amount</th><th>Status</th><th>Route</th><th>Fraud risk</th><th>Flags</th><th>Updated</th></tr></thead>
      <tbody>${rows.map((c) => `
        <tr data-id="${esc(c.id)}" class="${seen.has(c.id + c.status + c.updatedAt) ? "" : "flash"}">
          <td><b>${esc(c.id)}</b></td>
          <td>${esc(c.customerName)}</td>
          <td>${esc(packById(c.line)?.name ?? c.line)}</td>
          ${ME.admin && ME.tenants?.length ? `<td class="muted small">${esc(ME.tenants.find((t) => t.id === c.tenantId)?.name ?? "operator")}</td>` : ""}
          <td>${esc(words(c.peril ?? "—"))}</td>
          <td class="num">${money(c.amountClaimed, c.currency)}</td>
          <td>${statusBadge(c.status)} ${c.status === "processing" ? dots(c.id) : ""}</td>
          <td>${routeBadge(c.route)}</td>
          <td>${riskBar(c.fraudRisk)}</td>
          <td>${c.eventId ? badge("b-event", "event") : ""}${c.channel === "parametric" ? badge("b-awaiting_adjuster", "auto") : ""}${c.recovery ? badge("b-closed", "recovery") : ""}${c.language && c.language !== "en" ? badge("", c.language) : ""}</td>
          <td class="muted small" title="${esc(dateTime(c.updatedAt))}">${ago(c.updatedAt)}</td>
        </tr>`).join("")}</tbody></table>`;
    for (const c of rows) seen.add(c.id + c.status + c.updatedAt);
  };
  const load = async () => {
    [claims, stats] = await Promise.all([api("/claims"), api("/stats")]);
    if (!seen.size) for (const c of claims) seen.add(c.id + c.status + c.updatedAt);
    drawStats(); drawTabs(); drawTable();
  };

  $("#pack-filter").addEventListener("change", (e) => { inboxPack = e.target.value; drawTable(); });
  $("#tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    inboxTab = b.dataset.tab;
    drawTabs(); drawTable();
  });
  $("#table").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (tr) location.hash = `#/claim/${encodeURIComponent(tr.dataset.id)}`;
  });

  await load();
  const reload = debounce(() => load().catch(() => {}));
  listeners.add((type, data) => {
    if (type === "agent") {
      // Just repaint the dots on the row; no refetch needed.
      const cell = $(`tr[data-id="${CSS.escape(data.claimId ?? "")}"] .dots`);
      if (cell) cell.outerHTML = dots(data.claimId);
      $$("[data-working-count]").forEach((el) => (el.textContent = runningNow().length));
    } else reload();
  });
  const t = setInterval(() => drawTable(), 30_000); // keeps "updated" times fresh
  cleanup = () => clearInterval(t);
}

// ---------- Claim page ----------

async function claimPage(id) {
  main.innerHTML = `<div class="empty"><span class="spinner"></span></div>`;
  let state = await api(`/claims/${encodeURIComponent(id)}`);
  for (const r of state.runs ?? []) remember(r);

  main.innerHTML = `
    <div class="head" id="claim-head"></div>
    <section class="panel pipeline-panel" id="pipeline"></section>
    <div class="grid cols-main">
      <div class="stack" id="left"></div>
      <div class="stack" id="right"></div>
    </div>`;

  const draw = () => {
    $("#claim-head").innerHTML = header(state);
    setHTML($("#pipeline"), pipeline(state));
    setHTML($("#left"), [decision(state), recoverySection(state), summarySection(state), whySection(state), documentsSection(state)].join(""));
    setHTML($("#right"), [fraudSection(state), messagesSection(state), timelineSection(state)].join(""));
  };
  draw();

  const reload = debounce(async () => {
    try {
      state = await api(`/claims/${encodeURIComponent(id)}`);
      for (const r of state.runs ?? []) remember(r);
      draw();
    } catch {}
  });
  listeners.add((type, data) => {
    if (type === "agent" && data.claimId === id) setHTML($("#pipeline"), pipeline(state));
    if ((type === "status" || type === "audit") && data.claimId === id) reload();
  });
  // A claim still processing has no saved record yet; check until it does.
  const t = setInterval(() => { if (state.status === "processing") reload(); }, 2000);
  cleanup = () => clearInterval(t);

  main.addEventListener("click", onClaimClick);
  const prev = cleanup;
  cleanup = () => { prev(); main.removeEventListener("click", onClaimClick); };

  async function onClaimClick(e) {
    const img = e.target.closest("img[data-zoom]");
    if (img) {
      const box = document.createElement("div");
      box.className = "lightbox";
      box.innerHTML = `<img src="${img.src}" alt="">`;
      box.onclick = () => box.remove();
      document.body.append(box);
      return;
    }
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    const val = (k) => $(`[data-keep="${k}"]`)?.value?.trim() ?? "";
    try {
      b.disabled = true;
      if (act === "approve") {
        const amount = val("amount");
        state = await api(`/claims/${encodeURIComponent(id)}/approve`, { adjuster: person(), amount: amount === "" ? undefined : Number(amount) });
        toast(`Approved ${money(state.settlement?.payout, state.claim.currency)} — closed`);
      } else if (act === "decline") {
        const reason = val("reason");
        if (!reason) return toast("Give the customer a reason for the decline", true);
        state = await api(`/claims/${encodeURIComponent(id)}/decline`, { adjuster: person(), reason });
        toast("Declined — the customer has been sent a letter");
      } else if (act === "cleared" || act === "concern") {
        const note = val("siu-note");
        if (!note) return toast("Add a note for the file", true);
        state = await api(`/claims/${encodeURIComponent(id)}/siu-outcome`, { investigator: person(), cleared: act === "cleared", note });
        toast(act === "cleared" ? "Cleared — sent to an adjuster with a fresh draft" : "Concern confirmed — claim closed");
      } else if (act === "send-docs") {
        const documents = [];
        for (const row of $$("[data-missing]")) {
          const type = row.dataset.missing;
          const file = $("input[type=file]", row).files[0];
          const text = $("textarea", row).value.trim();
          if (!file && !text) continue;
          documents.push({ type, content: text, ...(file ? { file: await uploadFile(file) } : {}) });
        }
        if (!documents.length) return toast("Add at least one document", true);
        toast("Documents sent — the agents are checking them again");
        state = await api(`/claims/${encodeURIComponent(id)}/documents`, { documents });
      }
      for (const r of state.runs ?? []) remember(r);
      draw();
    } catch (err) {
      toast(err.message, true);
    } finally {
      b.disabled = false;
    }
  }
}

function header(s) {
  const c = s.claim;
  return `
    <div><a class="small" href="#/inbox">← Inbox</a>
      <h1>${esc(c.id)} · ${esc(c.customerName)}</h1>
      <div class="muted small">${esc(packById(c.line)?.name ?? c.line)} · ${esc(c.region)} · ${esc(term(c.line, "contract", "policy"))} ${esc(c.policyNumber)} · ${esc(c.incidentDate)} · via ${esc(c.channel ?? "portal")}${c.language ? ` · replies in ${esc(ME.languages[c.language] ?? c.language)}` : ""}</div>
    </div>
    <span class="grow"></span>
    ${s.eventId ? badge("b-event", s.eventId) : ""}
    ${routeBadge(s.route)}
    ${statusBadge(s.status)}`;
}

/** Splits a claim's runs into passes: each time the claim is (re)submitted, intake starts a new pass. */
function passes(all) {
  const starts = all.filter((r) => r.agent === "intake").map((r) => Date.parse(r.startedAt) - 1500);
  if (!starts.length) return [all];
  const out = starts.map(() => []);
  for (const r of all) {
    const t = Date.parse(r.startedAt);
    let i = 0;
    while (i + 1 < starts.length && t >= starts[i + 1]) i++;
    out[i].push(r);
  }
  return out;
}

// Steps a pack switches off, and the settlement step's name when nothing is paid.
const stepTitle = (s, step) => (step.agent === "settlement" && packById(s.claim.line)?.money === false ? "Approval" : step.agent === "copilot" ? `${cap(term(s.claim.line, "handler", "adjuster"))} copilot` : step.title);
const cap = (t) => String(t).charAt(0).toUpperCase() + String(t).slice(1);
const HELD = {
  awaiting_documents: { triage: "waits for documents", copilot: "waits for documents", settlement: "waits for documents" },
  siu_review: { copilot: "waits for SIU", settlement: "waits for SIU" },
  awaiting_adjuster: { settlement: "waits for the adjuster", communication: "writes after the decision" },
};

function pipeline(s) {
  const all = [...new Map([...(s.runs ?? []), ...runsFor(s.claim.id)].map((r) => [r.runId, runs.get(r.runId) ?? r])).values()]
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const ps = passes(all);
  const cur = ps.at(-1);
  const busy = s.status === "processing" || cur.some((r) => r.status === "running");
  const files = s.claim.documents.filter((d) => d.file);
  const working = cur.filter((r) => r.status === "running").length;

  const card = (step) => {
    const mine = cur.filter((r) => r.agent === step.agent);
    const last = mine.at(-1);
    const run = mine.find((r) => r.status === "running") ?? last;
    let st, text;
    if (run) {
      st = run.status;
      text = run.status === "running" ? "working…" : run.status === "failed" ? `failed: ${run.error ?? ""}` : run.summary;
    } else if (busy) {
      st = "waiting"; text = "waiting";
    } else if (step.agent === "recovery" && !packById(s.claim.line)?.recovery) {
      st = "skipped"; text = "off for this pack";
    } else if (step.agent === "recovery" && ["awaiting_adjuster", "siu_review", "awaiting_documents"].includes(s.status)) {
      st = "held"; text = "runs after payment";
    } else if (HELD[s.status]?.[step.agent]) {
      st = "held"; text = HELD[s.status][step.agent];
    } else {
      st = "skipped"; text = step.agent === "reader" && !files.length ? "no images attached" : "not needed";
    }
    const ico = { completed: "✓", failed: "!", running: "", held: "…" }[st] ?? "";
    const ms = run?.status === "running" ? `<span class="ms" data-since="${esc(run.startedAt)}"></span>` : run?.ms != null ? `<span class="ms">${secs(run.ms)}</span>` : "";
    let chips = "";
    if (step.agent === "reader") {
      const targets = files.map((d) => d.type);
      for (const r of mine) if (!targets.includes(r.target)) targets.push(r.target);
      chips = targets.length ? `<div class="chips">${[...new Set(targets)].map((t) => {
        const r = mine.filter((x) => x.target === t);
        const cs = r.some((x) => x.status === "running") ? "running" : r.at(-1)?.status ?? "";
        return `<span class="chip ${cs}" title="${esc(r.at(-1)?.summary ?? r.at(-1)?.error ?? "")}">${esc(docLabel(s.claim.line, t))}</span>`;
      }).join("")}</div>` : "";
      if (mine.length) {
        const done = mine.filter((x) => x.status !== "running").length;
        text = mine.some((x) => x.status === "running") ? `reading ${mine.length - done} of ${mine.length}…` : `${done} read · ${last.summary ?? ""}`;
      }
    }
    if (step.agent === "communication" && mine.length > 1) text = `${mine.length} messages · latest ${last.summary ?? ""}`;
    const tag = step.rule ? ` ${badge("b-rule", "rule")}` : "";
    return `<div class="step ${st}" title="${esc(run?.error ?? run?.summary ?? "")}">
      <div class="t"><span class="ico">${ico}</span>${esc(stepTitle(s, step))}${tag}${ms}</div>
      <div class="s">${esc(text)}</div>${chips}</div>`;
  };

  const cols = COL_LANES.map((lane, i) => `<div class="pcol"><div class="lane">${lane}</div>${STEPS.filter((x) => x.col === i).map(card).join("")}</div>`);
  const earlier = ps.slice(0, -1);
  return `
    <div class="pipeline-head">
      <h2>Agents at work</h2>
      <span class="muted small">${working ? `${working} working now` : busy ? "starting…" : `${cur.length} steps in this pass`}${ps.length > 1 ? ` · pass ${ps.length}` : ""} · model ${esc(modelName)}</span>
    </div>
    <div class="pipeline">${cols.join("")}</div>
    ${earlier.length ? `<details class="passes"><summary>${earlier.length} earlier pass${earlier.length > 1 ? "es" : ""}</summary>
      ${earlier.map((p, i) => `<div class="pass-list"><b class="small" style="margin-top:6px">Pass ${i + 1}</b>${p.map((r) => `
        <div><span>${esc(r.agent)}${r.target ? ":" + esc(r.target) : ""}</span><span>${secs(r.ms)}</span><span>${esc(r.summary ?? r.error ?? "")}</span></div>`).join("")}</div>`).join("")}
    </details>` : ""}`;
}

function decision(s) {
  if (s.status === "awaiting_adjuster") {
    const d = s.draft;
    const pk = packById(s.claim.line);
    const handler = term(s.claim.line, "handler", "adjuster");
    if (role() !== "Adjuster") return `<section class="panel note blue">Waiting for the ${esc(handler)}'s decision. Switch the role to <b>Adjuster</b> to decide.</section>`;
    return `<section class="panel decision">
      <h2>Decision</h2>
      ${d ? `<div class="note blue"><b>Copilot suggests: ${esc(pk?.money === false ? (d.recommendation === "decline" ? "reject" : d.recommendation === "pay" ? "approve" : words(d.recommendation)) : words(d.recommendation))}${d.amount != null && pk?.money !== false ? ` · ${money(d.amount, s.claim.currency)}` : ""}</b><div style="margin-top:4px">${esc(d.rationale)}</div></div>
        ${d.letter ? `<div><h3>Draft letter</h3><div class="letter">${esc(d.letter)}</div></div>` : ""}`
        : `<div class="note amber">The copilot didn't produce a draft. Decide from the file below.</div>`}
      <div class="row">
        ${pk?.money === false
          ? `<button class="primary" data-act="approve">Approve</button>`
          : `<label>Amount (${esc(term(s.claim.line, "payout", "payment"))})<input data-keep="amount" type="number" min="0" step="1" value="${esc(d?.amount ?? "")}" style="width:150px"></label>
        <button class="primary" data-act="approve">Approve and pay</button>`}
        <span class="muted small">Limit ${money(s.coverage?.limit, s.claim.currency)}${pk?.money === false ? "" : ` · deductible ${money(s.coverage?.deductible, s.claim.currency)}`}</span>
      </div>
      <div class="row">
        <label style="flex:1">Reason for declining<input data-keep="reason" placeholder="Shown to the ${esc(term(s.claim.line, "customer", "customer"))} in the decision letter"></label>
        <button class="danger" data-act="decline">Decline</button>
      </div>
    </section>`;
  }
  if (s.status === "siu_review") {
    if (role() !== "SIU") return `<section class="panel note red">With the special investigations unit (SIU). Switch the role to <b>SIU</b> to record the finding.</section>`;
    return `<section class="panel decision">
      <h2>SIU finding</h2>
      <label>Note for the file<textarea data-keep="siu-note" rows="3" placeholder="What you checked and found"></textarea></label>
      <div class="row">
        <button class="good" data-act="cleared">Cleared — send to an adjuster</button>
        <button class="danger" data-act="concern">Concern confirmed — close</button>
      </div>
    </section>`;
  }
  if (s.status === "awaiting_documents") {
    const missing = s.documents?.missing ?? [];
    return `<section class="panel decision">
      <h2>Waiting for documents</h2>
      <p class="muted small" style="margin:0">The customer has been asked for these. Add them here on the customer's behalf to re-run the agents.</p>
      ${missing.map((t) => `<div class="grid cols-2" data-missing="${esc(t)}">
        <label>${esc(docLabel(s.claim.line, t))} — text<textarea data-keep="doc-text-${esc(t)}" rows="2"></textarea></label>
        <label>or an image<input type="file" accept="image/png,image/jpeg,image/webp,image/gif"></label>
      </div>`).join("")}
      <div class="row"><button class="primary" data-act="send-docs">Send documents</button></div>
    </section>`;
  }
  if (s.status === "processing") return "";
  if (s.settlement) {
    if (packById(s.claim.line)?.money === false) return `<section class="panel note green"><b>Approved</b> · nothing is paid in this pack</section>`;
    return `<section class="panel note green"><b>Paid ${money(s.settlement.payout, s.claim.currency)}</b> (${esc(term(s.claim.line, "payout", "payment"))}) · reserve ${money(s.settlement.reserve, s.claim.currency)} · reinsurance recovery ${money(s.settlement.reinsuranceRecovery, s.claim.currency)}</section>`;
  }
  return "";
}

function summarySection(s) {
  const c = s.claim;
  const cov = s.coverage;
  return `<section class="panel"><h2>Summary</h2>
    ${s.intake?.summary ? `<p style="margin:0 0 10px">${esc(s.intake.summary)}</p>` : `<p class="muted" style="margin:0 0 10px">${esc(c.description)}</p>`}
    <dl class="kv">
      <dt>${esc(term(c.line, "category", "Category"))}</dt><dd>${esc(words(s.intake?.peril ?? "—"))}${s.intake?.severity ? ` · ${esc(s.intake.severity)} severity` : ""}</dd>
      <dt>${esc(term(c.line, "amount", "Amount"))}</dt><dd>${money(c.amountClaimed, c.currency)}</dd>
      <dt>${esc(term(c.line, "asset", "Asset"))}</dt><dd class="mono">${esc(c.assetId)}</dd>
      <dt>${esc(term(c.line, "contractNumber", "Policy"))}</dt><dd>${esc(c.policyNumber)}</dd>
      <dt>${esc(term(c.line, "eligibility", "Coverage"))}</dt><dd>${cov ? `${cov.covered ? badge("b-closed", "covered") : badge("b-siu_review", "not covered")} ${esc(cov.reason)}` : "—"}</dd>
    </dl></section>`;
}

function recoverySection(s) {
  const r = s.recovery;
  if (!r) return "";
  if (!r.recoverable) return `<section class="panel"><h2>Recovery</h2><p class="muted small" style="margin:0">${esc(r.basis)}</p></section>`;
  return `<section class="panel"><h2>Recovery</h2>
    <div class="note green"><b>${money(r.amount, s.claim.currency)} may be recoverable</b> from ${esc(r.party)} (${Math.round(r.share * 100)}% of the payout)</div>
    <p class="small" style="margin:8px 0 4px">${esc(r.basis)}</p>
    ${r.nextStep ? `<p class="small muted" style="margin:0"><b>Next step:</b> ${esc(r.nextStep)}</p>` : ""}
  </section>`;
}

function whySection(s) {
  if (!s.routeReasons?.length) return "";
  return `<section class="panel"><h2>Why it went this way</h2>
    <p class="small muted" style="margin:0 0 6px">Routed to ${routeBadge(s.route)} by the triage rules:</p>
    <ul class="plain">${s.routeReasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></section>`;
}

function documentsSection(s) {
  const reads = s.reads ?? [];
  const docs = s.claim.documents.map((d) => {
    const r = reads.find((x) => x.file === d.file && x.statedType === d.type);
    if (!d.file) {
      return `<div class="doc text"><div><b>${esc(docLabel(s.claim.line, d.type))}</b> <span class="muted small">text</span>
        <div class="small muted" style="margin-top:3px">${esc(d.content || "(empty)")}</div></div></div>`;
    }
    const f = r?.facts;
    return `<div class="doc"><img data-zoom src="${fileUrl(d.file)}" alt="${esc(d.type)}" loading="lazy">
      <div><b>${esc(docLabel(s.claim.line, d.type))}</b>
        ${r ? `${r.readable ? badge("b-closed", "readable") : badge("b-siu_review", "not readable")}
          ${r.matchesStatedType ? "" : badge("b-awaiting_documents", `looks like ${words(r.actualType)}`)}` : `<span class="muted small">not read yet</span>`}
        ${f ? `<div class="facts">
          ${f.assetIds?.length ? `<span>Plate/asset <b class="mono">${esc(f.assetIds.join(", "))}</b></span>` : ""}
          ${f.totalAmount != null ? `<span>Total <b>${money(f.totalAmount, s.claim.currency)}</b></span>` : ""}
          ${f.dates?.length ? `<span>Dates <b>${esc(f.dates.join(", "))}</b></span>` : ""}
          ${f.names?.length ? `<span>Names <b>${esc(f.names.join(", "))}</b></span>` : ""}
        </div>` : ""}
        ${r?.issues?.length ? `<ul class="plain small" style="margin-top:4px">${r.issues.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}
      </div></div>`;
  });
  const d = s.documents;
  const problems = d && (d.missing.length || d.inconsistencies.length)
    ? `<div class="note amber">
        ${d.missing.length ? `<b>Missing:</b> ${d.missing.map((t) => esc(docLabel(s.claim.line, t))).join(", ")}` : ""}
        ${d.inconsistencies.length ? `<div style="margin-top:${d.missing.length ? 6 : 0}px"><b>Needs checking:</b><ul>${d.inconsistencies.map((i) => `<li>${esc(i)}</li>`).join("")}</ul></div>` : ""}
      </div>`
    : d ? `<div class="note green">File complete and consistent.</div>` : "";
  return `<section class="panel"><h2>Documents</h2><div class="docs">${problems}${docs.join("")}</div></section>`;
}

function fraudSection(s) {
  if (role() === "Operations") return "";
  const f = s.fraud;
  if (!f) return s.status === "processing" ? "" : `<section class="panel"><h2>Fraud</h2><p class="muted">No fraud check on file.</p></section>`;
  const tone = f.riskScore >= 0.7 ? "red" : f.riskScore >= 0.3 ? "amber" : "green";
  return `<section class="panel"><h2>Fraud</h2>
    <div class="note ${tone}" style="display:flex;align-items:center;gap:12px">
      ${riskBar(f.riskScore)}<b>${esc(words(f.recommendation))}</b></div>
    ${f.signals.length ? `<ul class="plain small" style="margin-top:8px">${f.signals.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="muted small">No signals.</p>`}
  </section>`;
}

function messagesSection(s) {
  if (!s.outbound?.length) return "";
  return `<section class="panel"><h2>Messages to the customer</h2><div class="thread">
    ${s.outbound.map((m) => `<div class="mail"><div class="subj">${esc(m.subject)}</div><div class="body">${esc(m.body)}</div></div>`).join("")}
  </div></section>`;
}

function timelineSection(s) {
  if (!s.audit?.length) return "";
  return `<section class="panel"><h2>Timeline</h2><div class="timeline">
    ${s.audit.slice().reverse().map((e) => `<div class="tl">
      <span class="time" title="${esc(dateTime(e.at))}">${time(e.at)}</span>
      <span class="actor">${esc(e.actor)}</span>
      ${e.detail !== undefined ? `<details><summary>${esc(e.action)}</summary><pre>${esc(JSON.stringify(e.detail, null, 2))}</pre></details>` : `<span>${esc(e.action)}</span>`}
    </div>`).join("")}
  </div></section>`;
}

// ---------- New case ----------

let formPack = "";

async function newClaim(preset) {
  if (preset && packById(preset)) formPack = preset;
  if (!packById(formPack)) formPack = (packById("motor") ?? ME.packs.find((p) => !p.parametric) ?? ME.packs[0])?.id ?? "";
  const pack = packById(formPack);
  if (!pack) {
    main.innerHTML = `<div class="panel empty">No packs are enabled for this account.</div>`;
    return;
  }
  const samples = await api(`/samples?pack=${encodeURIComponent(pack.id)}`).catch(() => []);
  const t = pack.terms;
  const groups = Object.entries(INDUSTRY).map(([k, label]) => [label, ME.packs.filter((p) => p.industry === k)]).filter(([, l]) => l.length);
  const extras = Object.entries(pack.documents.byCategory).filter(([, l]) => l.length);
  main.innerHTML = `
    <div class="head"><h1>New ${esc(t.case)}</h1><span class="grow"></span>
      <label style="min-width:250px">Pack<select id="pack">${groups.map(([label, list]) => `<optgroup label="${esc(label)}">${list.map((p) => `<option value="${esc(p.id)}" ${p.id === pack.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</optgroup>`).join("")}</select></label>
      <label style="min-width:300px">Fill with a sample<select id="sample"><option value="">${samples.length ? "—" : "no samples in this pack"}</option>
        ${samples.map((x, i) => `<option value="${i}">${esc(x.label.slice(0, 90))}</option>`).join("")}</select></label>
    </div>
    ${pack.parametric ? `<div class="note blue" style="margin-bottom:14px">${esc(pack.name)} cases are raised automatically by the weather triggers. Use <a href="#/ops">Operations → Weather triggers</a>; you can still enter one by hand here.</div>` : ""}
    <div class="panel note" style="margin-bottom:14px;background:var(--panel-2)">
      <b>${esc(pack.name)}</b> · ${esc(pack.description)}<br>
      <span class="small muted">Always needed: ${pack.documents.required.map((d) => esc(docLabel(pack.id, d))).join(", ") || "nothing"}${extras.length ? ` · plus ${extras.map(([c, l]) => `${esc(words(c))}: ${l.map((d) => esc(docLabel(pack.id, d))).join(", ")}`).join(" · ")}` : ""}.
      ${pack.exampleContracts.length ? `Test ${esc(plural(t.contract))}: ${pack.exampleContracts.map((k) => `<span class="mono">${esc(k.number)}</span> (${esc(k.customerName ?? k.customerId)}, ${esc(k.customerId)})`).join(", ")}.` : ""}</span>
    </div>
    <form class="panel form" id="form">
      <div class="fields">
        <label>${esc(cap(t.customer))} name<input name="customerName" required></label>
        <label>${esc(cap(t.customer))} id<input name="customerId" required placeholder="${esc(pack.exampleContracts[0]?.customerId ?? "")}"></label>
        <label>${esc(t.contractNumber)}<input name="policyNumber" required placeholder="${esc(pack.exampleContracts[0]?.number ?? "")}"></label>
        <label>Region<input name="region" required placeholder="Pune"></label>
        <label>Date<input name="incidentDate" type="date" required></label>
        <label>${esc(t.asset)}<input name="assetId" required></label>
        <label>${esc(t.amount)} (${esc(pack.currency)})<input name="amountClaimed" type="number" min="${pack.money ? 1 : 0}" step="1" required></label>
        <label>Phone<input name="phone"></label>
        <label>Channel<select name="channel"><option>portal</option><option>app</option><option>email</option><option>adviser</option><option>phone</option></select></label>
        <label>Reply in<select name="language"><option value="">the language they write in</option>${Object.entries(ME.languages).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select></label>
        <label class="wide">What happened<textarea name="description" rows="2" required></textarea></label>
      </div>
      <div><h2>Documents</h2><div id="docs" class="stack" style="gap:8px"></div>
        <button type="button" id="add-doc" style="margin-top:8px">+ Add document</button></div>
      <div><button class="primary" id="submit">Submit ${esc(t.case)}</button></div>
    </form>`;

  $("#pack").onchange = (e) => { location.hash = `#/new/${encodeURIComponent(e.target.value)}`; };
  const docs = $("#docs");
  const addDoc = (d = { type: pack.documents.types[0]?.type, content: "" }) => {
    const row = document.createElement("div");
    row.className = "docrow";
    row.innerHTML = `
      <select>${pack.documents.types.map((x) => `<option value="${esc(x.type)}" ${x.type === d.type ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select>
      <textarea rows="1" placeholder="Text of the document (optional if you attach an image)">${esc(d.content)}</textarea>
      ${d.file ? `<div class="file-note">image <span class="mono">${esc(d.file)}</span></div>` : `<input type="file" accept="image/png,image/jpeg,image/webp,image/gif">`}
      <button type="button" title="Remove">×</button>`;
    row.dataset.file = d.file ?? "";
    $("button", row).onclick = () => row.remove();
    docs.append(row);
  };
  for (const type of pack.documents.required) addDoc({ type, content: "" });
  if (!pack.documents.required.length) addDoc();
  $("#add-doc").onclick = () => addDoc();

  $("#sample").onchange = () => {
    const x = samples[$("#sample").value];
    if (!x) return;
    const f = $("#form");
    for (const [k, v] of Object.entries(x.claim)) if (f.elements[k] && typeof v !== "object") f.elements[k].value = v;
    docs.innerHTML = "";
    for (const d of x.claim.documents) addDoc(d);
    toast("Sample loaded. Submitting the same sample twice is flagged as a repeat by the fraud agent.");
  };

  $("#form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = $("#submit");
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Submitting`;
    try {
      const documents = [];
      for (const row of $$(".docrow", docs)) {
        const type = $("select", row).value;
        const content = $("textarea", row).value.trim();
        const upload = $("input[type=file]", row)?.files[0];
        const file = upload ? await uploadFile(upload) : row.dataset.file || undefined;
        if (!content && !file) continue;
        documents.push({ type, content, ...(file ? { file } : {}) });
      }
      const v = (k) => f.elements[k].value.trim();
      const body = {
        line: pack.id, customerName: v("customerName"), customerId: v("customerId"), policyNumber: v("policyNumber"),
        region: v("region"), incidentDate: v("incidentDate"), assetId: v("assetId"), amountClaimed: Number(v("amountClaimed")),
        description: v("description"), channel: v("channel"), currency: pack.currency, documents,
        ...(v("phone") ? { phone: v("phone") } : {}),
        ...(v("language") ? { language: v("language") } : {}),
      };
      const { id } = await api("/claims", body);
      toast(`${id} submitted — watch the agents pick it up`);
      location.hash = `#/claim/${encodeURIComponent(id)}`;
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
      btn.textContent = `Submit ${t.case}`;
    }
  };
}

// ---------- Packs ----------

async function packsPage() {
  const groups = Object.entries(INDUSTRY).map(([k, label]) => [label, ME.packs.filter((p) => p.industry === k)]).filter(([, l]) => l.length);
  main.innerHTML = `
    <div class="head"><h1>Packs</h1><span class="muted small">Each line of business is a folder in <span class="mono">packs/</span>: its words, documents, rules and thresholds. The agents read them; no code changes per market.</span></div>
    ${groups.map(([label, list]) => `<h2 style="margin:18px 0 10px">${esc(label)}</h2><div class="agents">${list.map((p) => `
      <div class="agent">
        <div class="top-line"><b>${esc(p.name)}</b>${p.parametric ? badge("b-awaiting_adjuster", "parametric") : ""}${p.money ? "" : badge("", "no payout")}</div>
        <div class="does">${esc(p.description)}</div>
        <div class="small"><b>${esc(p.terms.category)}:</b> <span class="muted">${p.categories.map(words).map(esc).join(", ")}</span></div>
        <div class="small"><b>Documents:</b> <span class="muted">${p.documents.required.map((d) => esc(docLabel(p.id, d))).join(", ") || "none (raised by triggers)"}</span></div>
        <div class="nums">
          <div><b>${money(p.thresholds.fastTrackLimit, p.currency)}</b>fast track</div>
          <div><b>${p.thresholds.siuThreshold}</b>SIU at</div>
          <div><b>${p.contractCount}</b>${esc(plural(p.terms.contract))}</div>
        </div>
        <div class="small muted">${p.catEvent ? `Surge events on: ${p.catEvent.categories.map(words).map(esc).join(", ")}` : "No surge events"} · ${p.recovery ? "recovery on" : "no recovery"}</div>
        <div><a class="btn" href="#/new/${encodeURIComponent(p.id)}">New ${esc(p.terms.case)}</a></div>
      </div>`).join("")}</div>`).join("")}`;
}

// ---------- Agents page ----------

async function agentsPage() {
  main.innerHTML = `
    <div class="head"><h1>Agents</h1><span class="muted small">Counters since the server started · model ${esc(modelName)}</span></div>
    <div class="agents" id="cards"><div class="empty"><span class="spinner"></span></div></div>
    <section class="panel"><h2>Live activity</h2><div class="feed" id="feed"></div></section>`;
  let info = await api("/agents");
  const shown = new Set();

  const drawCards = () => {
    $("#cards").innerHTML = info.agents.map((a) => {
      const now = runningNow().filter((r) => r.agent === a.agent);
      return `<div class="agent ${now.length ? "busy" : ""}">
        <div class="top-line"><b>${esc(a.title)}</b>${a.kind === "rule" ? badge("b-rule", "rule") : ""}
          ${badge(`pp pp-${a.painPoint}`, `${a.painPoint} · ${PAIN[a.painPoint]}`)}</div>
        <div class="does">${esc(a.does)}</div>
        <div class="nums">
          <div><b>${a.runs}</b>runs</div>
          <div><b>${a.runs ? Math.round((a.failed / a.runs) * 100) + "%" : "—"}</b>failed</div>
          <div><b>${a.avgMs == null ? "—" : secs(a.avgMs)}</b>average</div>
        </div>
        ${now.length
          ? `<div class="now"><b class="small" style="color:var(--accent)">Working on ${now.length}</b>${now.slice(0, 4).map((r) => r.claimId
              ? `<a href="#/claim/${encodeURIComponent(r.claimId)}"><span class="spinner"></span>${esc(r.claimId)}${r.target ? " · " + esc(words(r.target)) : ""} <span class="muted" data-since="${esc(r.startedAt)}"></span></a>`
              : `<span><span class="spinner"></span> ${esc(r.eventId)}</span>`).join("")}</div>`
          : `<div class="idle">${a.kind === "rule" ? "code · " : `${esc(a.model)} · `}idle · last ran ${ago(a.lastAt)}</div>`}
      </div>`;
    }).join("");
  };
  const drawFeed = () => {
    const list = [...runs.values()].sort((a, b) => (b.finishedAt ?? b.startedAt).localeCompare(a.finishedAt ?? a.startedAt)).slice(0, 60);
    if (!list.length) {
      $("#feed").innerHTML = `<div class="empty">Nothing yet. <a href="#/new">Submit a claim</a> and the agents' work appears here as it happens.</div>`;
      return;
    }
    $("#feed").innerHTML = list.map((r) => {
      const k = r.runId + r.status;
      const html = `<div class="f ${shown.size && !shown.has(k) ? "new" : ""}">
        <span class="muted">${time(r.finishedAt ?? r.startedAt)}</span>
        <span><b>${esc(r.agent)}</b>${r.target ? ` <span class="muted small">${esc(words(r.target))}</span>` : ""}</span>
        <span class="c">${r.claimId ? `<a href="#/claim/${encodeURIComponent(r.claimId)}">${esc(r.claimId)}</a>` : esc(r.eventId ?? "")}</span>
        <span>${r.status === "running" ? `<span class="badge b-processing"><span class="spinner"></span> working</span>` : r.status === "failed" ? badge("b-siu_review", "failed") : `${badge("b-closed", "done")} <span class="muted small">${secs(r.ms)}</span>`}</span>
        <span class="s" title="${esc(r.summary ?? r.error ?? "")}">${esc(r.summary ?? r.error ?? "")}</span>
      </div>`;
      return html;
    }).join("");
    for (const r of list) shown.add(r.runId + r.status);
  };
  drawCards();
  drawFeed();

  const refresh = debounce(async () => { try { info = await api("/agents"); drawCards(); } catch {} }, 600);
  listeners.add((type) => {
    if (type !== "agent") return;
    drawCards();
    drawFeed();
    refresh(); // counters
  });
  const t = setInterval(refresh, 30_000);
  cleanup = () => clearInterval(t);
}

// ---------- Operations ----------

async function ops() {
  main.innerHTML = `
    <div class="head"><h1>Operations</h1><span class="grow"></span>
      <button id="sweep">Run follow-up sweep</button></div>
    <div id="sweep-result"></div>
    <section class="panel" id="params" hidden style="margin-bottom:14px"></section>
    <div class="grid cols-main">
      <div class="stack"><h2 style="margin:0">Surge events</h2><div class="stack" id="events"></div></div>
      <div class="stack"><section class="panel"><h2>Escalations</h2><div id="esc"></div></section></div>
    </div>`;

  const drawEvents = async () => {
    const events = await api("/cat-events");
    $("#events").innerHTML = events.length ? events.map((e) => {
      const b = e.brief;
      const arrow = { rising: "↑", falling: "↓", steady: "→" }[b?.trend] ?? "";
      return `<section class="panel event">
        <div class="head" style="margin:0"><div><h2 style="margin:0">${esc(b?.name ?? e.id)}</h2>
          <div class="meta"><span>${esc(e.packName ?? "")}</span><span>${esc(e.region)} · ${esc(words(e.peril))}</span><span>${e.claimCount} cases</span>
          <span>${esc(e.firstIncident)} → ${esc(e.lastIncident)}</span>${b ? `<span class="trend ${esc(b.trend)}">${arrow} ${esc(b.trend)}</span>` : ""}</div></div></div>
        ${b ? `<p style="margin:0">${esc(b.summary)}</p>
          <div><h3>Actions</h3><ol>${b.actions.map((a) => `<li>${esc(a.action)}<span class="basis">Based on: ${esc(a.basedOn)}</span></li>`).join("")}</ol></div>
          <div class="mail"><div class="muted small">Message to affected customers</div><div class="subj">${esc(b.customerBroadcast.subject)}</div><div class="body">${esc(b.customerBroadcast.body)}</div></div>`
          : `<p class="muted"><span class="spinner"></span> The event agent is writing the brief…</p>`}
      </section>`;
    }).join("") : `<section class="panel empty">No surge events. One is declared when many cases of one kind (floods, flight disruption, a card-fraud wave) arrive from one region within a few days.</section>`;
  };
  const drawEsc = () => {
    $("#esc").innerHTML = escalations.length
      ? `<div class="timeline">${escalations.slice(0, 50).map((x) => `<div class="tl" style="grid-template-columns:70px 100px 1fr">
          <span class="time">${time(x.at)}</span><a href="#/claim/${encodeURIComponent(x.claimId)}">${esc(x.claimId)}</a>
          <span>${esc(x.reason ?? x.message ?? words(x.status ?? ""))}${x.hoursWaiting ? ` <span class="muted">· ${Math.round(x.hoursWaiting)}h waiting</span>` : ""}</span></div>`).join("")}</div>`
      : `<p class="muted small" style="margin:0">None since you opened the app. Claims that wait too long at a stage appear here when the follow-up sweep runs.</p>`;
  };
  const drawParams = async () => {
    if (!ME.packs.some((p) => p.parametric)) return;
    const data = await api("/parametric");
    const box = $("#params");
    box.hidden = false;
    box.innerHTML = data.packs.map((p) => {
      const checks = data.checks.filter((c) => c.pack === p.id);
      const days = Object.keys(Object.values(p.weather?.districts ?? {})[0] ?? {}).sort().slice(-p.rule.windowDays);
      return `<div class="head" style="margin-bottom:8px"><h2 style="margin:0">Weather triggers · ${esc(p.name)}</h2><span class="grow"></span>
          <span class="muted small">${esc(p.weather?.source ?? "")}</span>
          <button class="primary" id="run-params">Run triggers now</button></div>
        <p class="small muted" style="margin:0 0 10px">${p.rule.triggers.map((t) => `${esc(t.label)} → ${Math.round(t.payoutShare * 100)}% of the sum insured`).join(" · ")}</p>
        <div class="table-wrap"><table><thead><tr><th>District</th>${days.map((d) => `<th class="num">${esc(d.slice(5))}</th>`).join("")}<th class="num">${p.rule.windowDays}-day total</th><th>Triggered</th></tr></thead><tbody>
        ${checks.map((c) => `<tr style="cursor:default"><td><b>${esc(c.district)}</b></td>${days.map((d) => `<td class="num">${p.weather.districts[c.district]?.[d] ?? "—"}</td>`).join("")}
          <td class="num"><b>${c.total} ${esc(c.unit)}</b></td>
          <td>${c.triggered.length ? c.triggered.map((t) => badge("b-siu_review", t.label)).join(" ") : `<span class="muted small">no trigger</span>`}</td></tr>`).join("")}
        </tbody></table></div><div id="param-result" style="margin-top:10px"></div>`;
    }).join("");
    $("#run-params").onclick = async (e) => {
      e.target.disabled = true;
      try {
        const r = await api("/parametric/run", {});
        $("#param-result").innerHTML = `<div class="note ${r.created ? "green" : "blue"}">${r.created
          ? `Raised ${r.created} case${r.created > 1 ? "s" : ""}: ${r.raised.map((id) => `<a href="#/claim/${encodeURIComponent(id)}">${esc(id)}</a>`).join(", ")}. They run through the agents now.`
          : `Nothing new to raise${r.skipped.length ? ` (${r.skipped.length} already raised for these triggers)` : ""}.`}</div>`;
      } catch (err) {
        toast(err.message, true);
      } finally {
        e.target.disabled = false;
      }
    };
  };
  await Promise.all([drawEvents(), drawParams()]);
  drawEsc();

  $("#sweep").onclick = async () => {
    const b = $("#sweep");
    b.disabled = true;
    try {
      const r = await api("/sweep", {});
      $("#sweep-result").innerHTML = `<div class="note blue" style="margin-bottom:14px">Checked ${r.checked} open claims · ${r.reminders} reminders · ${r.updates} progress updates · ${r.escalations} escalations</div>`;
    } catch (err) {
      toast(err.message, true);
    } finally {
      b.disabled = false;
    }
  };
  const reload = debounce(() => drawEvents().catch(() => {}), 500);
  listeners.add((type) => {
    if (type === "catEvent") reload();
    if (type === "escalation") drawEsc();
  });
}

// ---------- Dashboard ----------
// One view over every department. Departments are the packs' industries; each keeps its colour
// on every chart. Figures come from GET /dashboard, which counts the stored cases.

const DEPTS = ["insurance", "banking", "retail", "logistics", "government"];
const deptColor = (d) => `var(--dept-${DEPTS.indexOf(d) + 1})`;
const pct = (v) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const dur = (ms) => {
  if (ms == null) return "—";
  const s = ms / 1000;
  if (s < 90) return `${Math.round(s)}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  if (s < 172800) return `${(s / 3600).toFixed(1)}h`;
  return `${Math.round(s / 86400)}d`;
};
// ₹ in lakh and crore for the headline tiles; full figures stay in the tables.
const inrShort = (n) =>
  n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} Cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(1)} L` : money(n);
const ROUTE_PARTS = [
  ["fastTrack", "Fast track", "var(--green)"],
  ["adjuster", "Person decides", "var(--blue)"],
  ["siu", "Fraud review", "var(--red)"],
  ["awaitingDocs", "Waiting for documents", "var(--amber)"],
];
let dashDays = Number(store.get("dashDays", 30));
let dashTenant = "*";

function tip(e, html) {
  const t = $("#viz-tip");
  if (!html) { t.hidden = true; return; }
  t.innerHTML = html;
  t.hidden = false;
  const x = Math.min(e.clientX + 14, innerWidth - t.offsetWidth - 8);
  const y = e.clientY + 14 + t.offsetHeight > innerHeight ? e.clientY - t.offsetHeight - 10 : e.clientY + 14;
  t.style.left = `${x}px`;
  t.style.top = `${y}px`;
}
const legend = (items) =>
  `<div class="legend">${items.map(([label, color]) => `<span><i style="background:${color}"></i>${esc(label)}</span>`).join("")}</div>`;

async function dashboardPage() {
  const tenantPicker = ME.admin && ME.tenants?.length
    ? `<select id="dash-tenant" aria-label="Tenant"><option value="*">All tenants</option><option value="">Operator's own</option>${ME.tenants.map((t) => `<option value="${esc(t.id)}" ${t.id === dashTenant ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>`
    : "";
  main.innerHTML = `
    <div class="head"><div><h1>Dashboard</h1><div class="muted small" id="dash-sub">Every department in one place</div></div><span class="grow"></span>
      ${tenantPicker}
      <div class="seg" id="dash-range">${[[7, "7 days"], [30, "30 days"], [90, "90 days"], [0, "All time"]].map(([d, l]) => `<button data-days="${d}" class="${d === dashDays ? "on" : ""}">${l}</button>`).join("")}</div></div>
    <div id="dash"><div class="empty"><span class="spinner"></span></div></div>
    <div id="viz-tip" class="viz-tip" hidden></div>`;

  let data, agents;
  const draw = () => {
    const T = data.totals;
    const q = data.queue;
    $("#dash-sub").textContent = `Every department in one place · ${dashDays ? `last ${dashDays} days` : "all time"} · updated ${time(data.generatedAt)}`;
    if (!T.cases) {
      $("#dash").innerHTML = `<section class="panel empty">No cases in this period. Submit one from <a href="#/new">New case</a>, or load a month of demo data with <span class="mono">npm run demo:seed</span>.</section>`;
      return;
    }
    const activeDepts = data.departments.filter((d) => d.cases);
    $("#dash").innerHTML = `
      <div class="kpis">
        ${kpi("Cases received", T.cases.toLocaleString("en-IN"), `${activeDepts.length} departments · ${data.packs.length} packs`)}
        ${kpi("Open now", T.open.toLocaleString("en-IN"), q.surge ? `<b class="warn">⚠ Surge mode</b> · queue ${q.queueDepth}` : `${T.awaitingDocs} waiting for documents`, q.surge ? "surge" : "")}
        ${kpi("Paid out", inrShort(T.paid), `of ${inrShort(T.claimed)} asked for`)}
        ${kpi("Straight-through", pct(T.straightThrough), `${T.fastTrack} paid or approved with no person`)}
        ${kpi("Time to decision", dur(T.medianDecisionMs), "median, from arrival to the agents' route")}
        ${kpi("Fraud review", pct(T.fraudFlagRate), `${T.siu} sent to SIU · average risk ${T.avgRisk == null ? "—" : T.avgRisk.toFixed(2)}`)}
        ${kpi("To recover", inrShort(T.recovery), "from liable third parties")}
      </div>

      <div class="depts">${data.departments.filter((d) => d.cases || ME.packs.some((p) => p.industry === d.id)).map(deptCard).join("")}</div>

      <div class="grid cols-main">
        <section class="panel"><div class="ph"><h2>Cases received per day</h2><button class="link" data-table="daily">Table</button></div>
          ${legend(activeDepts.map((d) => [INDUSTRY[d.id], deptColor(d.id)]))}
          <div id="chart-daily"></div><div id="table-daily" hidden></div></section>
        <section class="panel"><div class="ph"><h2>Where cases go</h2><span class="muted small">share of each department's cases</span></div>
          ${legend(ROUTE_PARTS.map(([, l, c]) => [l, c]))}
          <div id="chart-routes"></div></section>
      </div>

      <section class="panel"><div class="ph"><h2>Every pack</h2><span class="muted small">click a row to open its cases in the inbox</span></div>
        <div class="table-wrap flat">${packTable(data.packs)}</div></section>

      <div class="grid cols-3">
        <section class="panel"><div class="ph"><h2>Fraud risk</h2><span class="muted small">cases by score</span></div><div id="chart-risk"></div>
          <p class="small muted" style="margin:6px 0 0">Scores of 0.3 and over go to a person; 0.7 and over go to SIU.</p></section>
        <section class="panel"><h2>Missing documents</h2>${barList(data.missingDocuments.map((m) => ({ label: `${docLabel(m.pack, m.type)}`, sub: packById(m.pack)?.name ?? m.pack, count: m.count, color: deptColor(packById(m.pack)?.industry) })), "Nothing missing right now.")}</section>
        <section class="panel"><h2>Top regions</h2>${barList(data.regions.map((r) => ({ label: r.key, count: r.count })))}</section>
      </div>

      <section class="panel"><div class="ph"><h2>Needs attention</h2><span class="muted small">open the longest</span></div>${attention(data.attention)}</section>
      <div class="grid cols-2 dash-pair">
          <section class="panel"><h2>Agents</h2>${agentHealth()}</section>
          <section class="panel"><h2>Channels and languages</h2>
            <div class="chips">${data.channels.map((c) => `<span class="chip">${esc(words(c.key))} <b>${c.count}</b></span>`).join("")}</div>
            <div class="chips" style="margin-top:8px">${data.languages.map((c) => `<span class="chip">${esc(ME.languages?.[c.key] ?? c.key)} <b>${c.count}</b></span>`).join("")}</div></section>
      </div>
      ${ME.admin && data.tenants.length > 1 ? `<section class="panel"><h2>Tenants</h2><div class="table-wrap flat">${tenantTable(data.tenants)}</div></section>` : ""}`;

    dailyChart($("#chart-daily"), data.daily, activeDepts.map((d) => d.id));
    routeChart($("#chart-routes"), activeDepts);
    riskChart($("#chart-risk"), data.riskHistogram);
    $("#table-daily").innerHTML = dailyTable(data.daily, activeDepts.map((d) => d.id));
  };

  const load = async () => {
    const qs = `days=${dashDays}${ME.admin ? `&tenant=${encodeURIComponent(dashTenant)}` : ""}`;
    [data, agents] = await Promise.all([api(`/dashboard?${qs}`), api("/agents")]);
    draw();
  };
  const agentHealth = () => {
    const rows = agents.agents.filter((a) => a.runs);
    if (!rows.length) return `<p class="muted small" style="margin:0">No agent runs since the server started.</p>`;
    return `<div class="mini-wrap"><table class="mini"><thead><tr><th>Agent</th><th class="num">Runs</th><th class="num">Failed</th><th class="num">Average</th></tr></thead><tbody>
      ${rows.map((a) => `<tr><td>${esc(a.title)}${runningNow().some((r) => r.agent === a.agent) ? ` <span class="spinner"></span>` : ""}</td><td class="num">${a.runs}</td>
        <td class="num ${a.failed ? "bad" : ""}">${a.failed ? `${Math.round((a.failed / a.runs) * 100)}%` : "0"}</td><td class="num">${secs(a.avgMs)}</td></tr>`).join("")}
      </tbody></table></div><p class="small muted" style="margin:6px 0 0">Since the server started · <a href="#/agents">details</a></p>`;
  };

  $("#dash-range").onclick = (e) => {
    const b = e.target.closest("[data-days]");
    if (!b) return;
    dashDays = Number(b.dataset.days);
    store.set("dashDays", dashDays);
    $$("#dash-range button").forEach((x) => x.classList.toggle("on", x === b));
    load().catch((err) => toast(err.message, true));
  };
  $("#dash-tenant")?.addEventListener("change", (e) => { dashTenant = e.target.value; load().catch((err) => toast(err.message, true)); });
  $("#dash").addEventListener("click", (e) => {
    const t = e.target.closest("[data-table]");
    if (t) {
      const box = $(`#table-${t.dataset.table}`);
      box.hidden = !box.hidden;
      $(`#chart-${t.dataset.table}`).hidden = !box.hidden;
      t.textContent = box.hidden ? "Table" : "Chart";
      return;
    }
    const row = e.target.closest("[data-pack]");
    if (row) { inboxPack = row.dataset.pack; inboxTab = ""; location.hash = "#/inbox"; return; }
    const c = e.target.closest("[data-case]");
    if (c) location.hash = `#/claim/${encodeURIComponent(c.dataset.case)}`;
  });

  await load();
  const reload = debounce(() => load().catch(() => {}), 1500);
  listeners.add((type) => { if (type !== "agent") reload(); });
  const t = setInterval(reload, 60_000);
  cleanup = () => { clearInterval(t); $("#viz-tip")?.remove(); };
}

const kpi = (k, v, sub, cls = "") => `<div class="kpi ${cls}"><div class="k">${esc(k)}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;

function deptCard(d) {
  const name = INDUSTRY[d.id];
  if (!d.cases) return `<div class="dept off"><div class="dn"><i style="background:${deptColor(d.id)}"></i>${esc(name)}</div><div class="muted small">No cases in this period</div></div>`;
  const parts = ["closed", "settled", "awaiting_adjuster", "siu_review", "awaiting_documents", "received"].filter((s) => d.status[s]);
  return `<div class="dept">
    <div class="dn"><i style="background:${deptColor(d.id)}"></i>${esc(name)}<span class="grow"></span><span class="muted small">${d.cases} ${d.cases === 1 ? "case" : "cases"}</span></div>
    <div class="dnums">
      <div><b>${d.open}</b>open</div>
      <div><b>${inrShort(d.paid)}</b>paid</div>
      <div><b>${pct(d.straightThrough)}</b>straight-through</div>
      <div><b>${dur(d.medianDecisionMs)}</b>to decide</div>
    </div>
    <div class="sbar" title="${esc(parts.map((s) => `${words(s)}: ${d.status[s]}`).join(" · "))}">${parts.map((s) => `<i class="s-${s}" style="flex:${d.status[s]}"></i>`).join("")}</div>
    <div class="small muted">${parts.map((s) => `${words(s)} ${d.status[s]}`).join(" · ")}</div>
  </div>`;
}

function packTable(packs) {
  return `<table><thead><tr><th>Dept</th><th>Pack</th><th class="num">Cases</th><th class="num">Open</th><th class="num">Asked for</th><th class="num">Paid</th>
    <th class="num" title="Decided with no person">No person</th><th class="num" title="Sent to fraud review (SIU)">SIU</th><th class="num" title="Waiting for documents">Docs due</th><th title="Average fraud risk">Risk</th><th class="num" title="Median time to decision">Decide</th></tr></thead><tbody>
    ${packs.map((p) => `<tr data-pack="${esc(p.id)}">
      <td><span class="sw" style="background:${deptColor(p.industry)}"></span>${esc(INDUSTRY[p.industry])}</td><td><b>${esc(p.name)}</b></td>
      <td class="num">${p.cases}</td><td class="num">${p.open}</td>
      <td class="num">${p.money ? money(p.claimed) : `<span class="muted small">no payout</span>`}</td><td class="num">${p.money ? money(p.paid) : "—"}</td>
      <td class="num">${pct(p.straightThrough)}</td><td class="num">${p.siu || "—"}</td><td class="num">${p.awaitingDocs || "—"}</td>
      <td>${riskBar(p.avgRisk)}</td><td class="num">${dur(p.medianDecisionMs)}</td></tr>`).join("")}
  </tbody></table>`;
}

function tenantTable(tenants) {
  const name = (id) => (id ? ME.tenants?.find((t) => t.id === id)?.name ?? id : "Operator's own");
  return `<table><thead><tr><th>Tenant</th><th class="num">Cases</th><th class="num">Open</th><th class="num">Paid</th><th class="num">Straight-through</th><th class="num">Fraud review</th></tr></thead><tbody>
    ${tenants.map((t) => `<tr style="cursor:default"><td><b>${esc(name(t.id))}</b></td><td class="num">${t.cases}</td><td class="num">${t.open}</td><td class="num">${money(t.paid)}</td><td class="num">${pct(t.straightThrough)}</td><td class="num">${t.siu || "—"}</td></tr>`).join("")}
  </tbody></table>`;
}

function barList(items, empty = "Nothing yet.") {
  if (!items.length) return `<p class="muted small" style="margin:0">${empty}</p>`;
  const max = Math.max(...items.map((i) => i.count));
  return `<div class="barlist">${items.map((i) => `<div class="bl"><div class="bl-l"><span>${esc(i.label)}${i.sub ? ` <span class="muted small">· ${esc(i.sub)}</span>` : ""}</span><b>${i.count}</b></div>
    <div class="bl-t"><i style="width:${(i.count / max) * 100}%;background:${i.color ?? "var(--dept-1)"}"></i></div></div>`).join("")}</div>`;
}

function attention(list) {
  if (!list.length) return `<p class="muted small" style="margin:0">Nothing open. Every case has been decided.</p>`;
  return `<div class="mini-wrap"><table class="mini click"><thead><tr><th>Case</th><th>Pack</th><th>Status</th><th class="num">Amount</th><th>Risk</th><th class="num">Waiting</th></tr></thead><tbody>
    ${list.map((c) => `<tr data-case="${esc(c.id)}"><td class="cid-cell"><b class="cid" title="${esc(c.id)}">${esc(c.id)}</b><div class="muted small cid">${esc(c.customerName)}</div></td>
      <td><span class="sw" style="background:${deptColor(packById(c.pack)?.industry)}"></span>${esc(packById(c.pack)?.name ?? c.pack)}</td>
      <td>${statusBadge(c.status)}</td><td class="num">${packById(c.pack)?.money === false ? "—" : money(c.amount, c.currency)}</td>
      <td>${riskBar(c.fraudRisk)}</td><td class="num">${dur(c.waitingMs)}</td></tr>`).join("")}
  </tbody></table></div>`;
}

// ---------- Charts (plain SVG) ----------

/** Stacked bars, one per day, one segment per department, with a 2px gap between segments. */
function dailyChart(el, daily, depts) {
  const W = 640, H = 220, L = 34, B = 22, T = 8;
  const totals = daily.map((d) => depts.reduce((n, k) => n + d[k], 0));
  const max = Math.max(4, ...totals);
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const y = (v) => T + (H - T - B) * (1 - v / top);
  const bw = (W - L) / daily.length;
  const w = Math.max(2, bw - Math.min(6, bw * 0.3));
  const grid = [0, 1, 2, 3, 4].map((i) => `<line x1="${L}" x2="${W}" y1="${y(i * step)}" y2="${y(i * step)}" class="${i ? "grid" : "axis"}"/><text x="${L - 6}" y="${y(i * step) + 4}" class="tick" text-anchor="end">${i * step}</text>`).join("");
  const every = Math.ceil(daily.length / 8);
  const bars = daily.map((d, i) => {
    let acc = 0;
    const x = L + i * bw + (bw - w) / 2;
    const segs = depts.filter((k) => d[k]).map((k, j, arr) => {
      const y0 = y(acc), y1 = y(acc + d[k]);
      acc += d[k];
      const gap = j ? 1 : 0, last = j === arr.length - 1;
      const h = Math.max(1, y0 - y1 - gap - (last ? 0 : 1));
      return last
        ? `<path d="M${x},${y0 - gap} V${y1 + 2} q0,-2 2,-2 H${x + w - 2} q2,0 2,2 V${y0 - gap} Z" fill="${deptColor(k)}"/>`
        : `<rect x="${x}" y="${y1 + 1}" width="${w}" height="${h}" fill="${deptColor(k)}"/>`;
    }).join("");
    const label = i % every === 0 ? `<text x="${x + w / 2}" y="${H - 6}" class="tick" text-anchor="middle">${d.date.slice(8)}/${d.date.slice(5, 7)}</text>` : "";
    return `<g>${segs}${label}<rect class="hit" data-i="${i}" x="${L + i * bw}" y="${T}" width="${bw}" height="${H - T - B}"/></g>`;
  }).join("");
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="viz" role="img" aria-label="Cases received per day by department">${grid}${bars}</svg>`;
  const svg = el.firstChild;
  svg.addEventListener("mousemove", (e) => {
    const r = e.target.closest(".hit");
    $$(".hit.on", svg).forEach((x) => x !== r && x.classList.remove("on"));
    if (!r) return tip(e, null);
    r.classList.add("on");
    const d = daily[r.dataset.i];
    tip(e, `<b>${new Date(d.date).toLocaleDateString([], { day: "numeric", month: "short", weekday: "short" })}</b> · ${totals[r.dataset.i]} cases
      ${depts.filter((k) => d[k]).map((k) => `<div class="tr"><i style="background:${deptColor(k)}"></i>${INDUSTRY[k]}<b>${d[k]}</b></div>`).join("")}`);
  });
  svg.addEventListener("mouseleave", (e) => { tip(e, null); $$(".hit.on", svg).forEach((x) => x.classList.remove("on")); });
}

function dailyTable(daily, depts) {
  return `<div class="table-wrap flat" style="max-height:260px;overflow:auto"><table class="mini"><thead><tr><th>Day</th>${depts.map((k) => `<th class="num">${INDUSTRY[k]}</th>`).join("")}<th class="num">Total</th></tr></thead><tbody>
    ${daily.slice().reverse().map((d) => `<tr style="cursor:default"><td>${esc(d.date)}</td>${depts.map((k) => `<td class="num">${d[k] || ""}</td>`).join("")}<td class="num"><b>${depts.reduce((n, k) => n + d[k], 0)}</b></td></tr>`).join("")}
  </tbody></table></div>`;
}

/** One 100% bar per department: fast track, a person, SIU, waiting for documents. */
function routeChart(el, depts) {
  el.innerHTML = `<div class="routes">${depts.map((d) => {
    const total = ROUTE_PARTS.reduce((n, [k]) => n + d[k], 0) || 1;
    return `<div class="rt"><div class="rt-l"><span><span class="sw" style="background:${deptColor(d.id)}"></span>${esc(INDUSTRY[d.id])}</span><span class="muted small">${total} routed</span></div>
      <div class="rt-b">${ROUTE_PARTS.filter(([k]) => d[k]).map(([k, l, c]) => `<i style="flex:${d[k]};background:${c}" data-tip="${esc(`${INDUSTRY[d.id]} · ${l}: ${d[k]} (${Math.round((d[k] / total) * 100)}%)`)}">${d[k] / total >= 0.12 ? `${Math.round((d[k] / total) * 100)}%` : ""}</i>`).join("")}</div></div>`;
  }).join("")}</div>`;
  el.onmousemove = (e) => tip(e, e.target.dataset?.tip ? esc(e.target.dataset.tip) : null);
  el.onmouseleave = (e) => tip(e, null);
}

/** Cases per tenth of fraud score, single hue, with the two thresholds marked. */
function riskChart(el, hist) {
  const W = 300, H = 140, B = 20, T = 14;
  const max = Math.max(1, ...hist);
  const bw = W / 10;
  const bars = hist.map((n, i) => {
    const h = n ? Math.max(3, ((H - B - T) * n) / max) : 0;
    const x = i * bw + 3, w = bw - 6, y0 = H - B;
    const fill = i >= 7 ? "var(--red)" : i >= 3 ? "var(--amber)" : "var(--dept-1)";
    return `${h ? `<path d="M${x},${y0} V${y0 - h + 3} q0,-3 3,-3 H${x + w - 3} q3,0 3,3 V${y0} Z" fill="${fill}"/>` : ""}
      ${n ? `<text x="${x + w / 2}" y="${y0 - h - 3}" class="tick" text-anchor="middle">${n}</text>` : ""}
      <rect class="hit" x="${i * bw}" y="0" width="${bw}" height="${H - B}" data-tip="Risk ${(i / 10).toFixed(1)}–${((i + 1) / 10).toFixed(1)}: ${n} case${n === 1 ? "" : "s"}"/>`;
  }).join("");
  const mark = (v, l) => `<line x1="${v * W}" x2="${v * W}" y1="${T - 6}" y2="${H - B}" class="thr"/><text x="${v * W + 3}" y="${T - 2}" class="tick">${l}</text>`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="viz" role="img" aria-label="Cases by fraud risk score">
    <line x1="0" x2="${W}" y1="${H - B}" y2="${H - B}" class="axis"/>${bars}${mark(0.3, "review")}${mark(0.7, "SIU")}
    ${[0, 0.5, 1].map((v) => `<text x="${Math.min(W - 8, Math.max(8, v * W))}" y="${H - 5}" class="tick" text-anchor="middle">${v}</text>`).join("")}</svg>`;
  el.onmousemove = (e) => tip(e, e.target.dataset?.tip ? esc(e.target.dataset.tip) : null);
  el.onmouseleave = (e) => tip(e, null);
}

// ---------- Go ----------

if (KEY) start();
else route();
