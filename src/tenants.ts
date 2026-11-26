// White-label tenants: each client organisation (an insurer, a TPA, a bank) gets its own API key,
// its own set of packs, its own branding in the front end, and sees only its own cases. Fraud checks
// and surge events stay inside a tenant. Keys are stored only as SHA-256 hashes in data/tenants.json;
// manage them with `npm run tenant`.
// The HARNESS_API_KEY in .env is the platform operator's key: it sees every tenant's cases.
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hasPack, listPacks } from "./packs.js";

export interface Tenant {
  id: string;
  name: string;
  brand: { accent: string; logoText: string };
  packs: string[];
  keyHash: string;
}

export interface Caller {
  admin: boolean; // the platform operator
  tenant: Tenant | null; // null for the operator
}

export const TENANTS_FILE = process.env.TENANTS_FILE ?? fileURLToPath(new URL("../data/tenants.json", import.meta.url));

export function loadTenants(): Tenant[] {
  if (!existsSync(TENANTS_FILE)) return [];
  const tenants = JSON.parse(readFileSync(TENANTS_FILE, "utf8")) as Tenant[];
  for (const t of tenants) {
    const unknown = t.packs.filter((p) => !hasPack(p));
    if (unknown.length) throw new Error(`tenant ${t.id} lists unknown packs: ${unknown.join(", ")}`);
  }
  return tenants;
}

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

function same(a: string, b: string) {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Who is calling. The operator's key (or no key at all when HARNESS_API_KEY is unset) is admin;
 * a tenant key is that tenant; anything else is refused (null).
 */
export function identify(key: string | undefined, adminKey: string | undefined, tenants: Tenant[]): Caller | null {
  if (key) {
    const h = hashKey(key);
    if (adminKey && same(h, hashKey(adminKey))) return { admin: true, tenant: null };
    const tenant = tenants.find((t) => same(h, t.keyHash));
    if (tenant) return { admin: false, tenant };
  }
  // Open only for local development: no operator key and no tenants whose cases could leak.
  if (!adminKey && !tenants.length) return { admin: true, tenant: null };
  return null;
}

/** The packs a caller may use. */
export const allowedPacks = (c: Caller) => (c.tenant ? listPacks().filter((p) => c.tenant!.packs.includes(p.id)) : listPacks());

/** The tenant id stored on a caller's cases ("" for the operator's own). */
export const tenantIdOf = (c: Caller) => c.tenant?.id ?? "";

/** Whether a caller may see a case with this tenant id. The operator sees everything. */
export const canSee = (c: Caller, caseTenant: string | undefined) => c.admin || (caseTenant ?? "") === tenantIdOf(c);
