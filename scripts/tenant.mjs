// Manage white-label tenants (client organisations). Keys are shown once and stored only as hashes.
//   npm run tenant -- list
//   npm run tenant -- add <id> "<Name>" <pack,pack,...> [accent-colour] [logo-text]
//   npm run tenant -- rotate <id>        new key; the old one stops working
//   npm run tenant -- remove <id>
// Restart the server after a change.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const FILE = process.env.TENANTS_FILE ?? new URL("../data/tenants.json", import.meta.url);
const PACKS = readdirSync(new URL("../packs/", import.meta.url)).filter((d) => existsSync(new URL(`../packs/${d}/pack.json`, import.meta.url)));
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : []);
const save = (t) => writeFileSync(FILE, JSON.stringify(t, null, 2) + "\n");
const newKey = () => `tk_${randomBytes(24).toString("hex")}`;
const hash = (k) => createHash("sha256").update(k).digest("hex");
const fail = (m) => { console.error(m); process.exit(1); };

const [cmd, id, name, packs, accent = "#4f46e5", logoText] = process.argv.slice(2);
const tenants = load();

if (cmd === "list" || !cmd) {
  if (!tenants.length) console.log("No tenants yet. Add one: npm run tenant -- add acme \"Acme Insurance\" motor,home,health");
  for (const t of tenants) console.log(`${t.id.padEnd(18)} ${t.name.padEnd(30)} ${t.packs.join(", ")}`);
  console.log(`\nPacks: ${PACKS.join(", ")}`);
} else if (cmd === "add") {
  if (!id || !/^[a-z0-9-]+$/.test(id)) fail("Give an id of lowercase letters, numbers and dashes, e.g. acme-insurance");
  if (!name) fail("Give a display name in quotes");
  if (tenants.some((t) => t.id === id)) fail(`Tenant ${id} already exists`);
  const list = (packs ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  const bad = list.filter((p) => !PACKS.includes(p));
  if (!list.length || bad.length) fail(`Packs must be a comma-separated list from: ${PACKS.join(", ")}${bad.length ? ` (unknown: ${bad.join(", ")})` : ""}`);
  if (!/^#[0-9a-fA-F]{6}$/.test(accent)) fail("Accent colour must look like #0f766e");
  const key = newKey();
  const initials = logoText ?? name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  tenants.push({ id, name, brand: { accent, logoText: initials }, packs: list, keyHash: hash(key) });
  save(tenants);
  console.log(`Added ${name} (${id}) with packs: ${list.join(", ")}`);
  console.log(`\nAPI key (shown once; store it safely and give it to ${name}):\n${key}\n`);
  console.log("Restart the server to load it.");
} else if (cmd === "rotate") {
  const t = tenants.find((x) => x.id === id) ?? fail(`No tenant ${id}`);
  const key = newKey();
  t.keyHash = hash(key);
  save(tenants);
  console.log(`New API key for ${t.name} (the old one stops working after a restart):\n${key}`);
} else if (cmd === "remove") {
  if (!tenants.some((t) => t.id === id)) fail(`No tenant ${id}`);
  save(tenants.filter((t) => t.id !== id));
  console.log(`Removed ${id}. Their cases stay in data/store/. Restart the server.`);
} else {
  fail("Commands: list, add, rotate, remove");
}
