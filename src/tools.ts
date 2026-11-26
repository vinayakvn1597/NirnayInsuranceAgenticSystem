// Deterministic tools the agents rely on. In production these call the policy admin
// system, the document store and the fraud graph; here they read sample data.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentImage } from "./llm.js";
import type { Claim } from "./types.js";

interface PriorClaim {
  id: string;
  tenantId?: string;
  customerId: string;
  customerName: string;
  assetId: string;
  incidentDate: string;
  amount: number;
  phone?: string;
  payeeAccount?: string;
  fileHashes?: { hash: string; type: string }[];
}

// Policies, card accounts and other contracts live in each pack (src/packs.ts).
// This file holds the history the fraud tools compare against.
const data = JSON.parse(readFileSync(new URL("../data/reference.json", import.meta.url), "utf8")) as {
  priorClaims: PriorClaim[];
};

// ---------- Document files ----------

const FILES_DIR = fileURLToPath(new URL("../data/files/", import.meta.url));
const MEDIA: Record<string, AgentImage["mediaType"]> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** Loads a document image. Only files inside data/files/ are allowed, so a claim can't point at other files. */
export function loadDocumentFile(file: string): AgentImage & { sha256: string } {
  const path = resolve(FILES_DIR, file);
  if (!path.startsWith(FILES_DIR.endsWith(sep) ? FILES_DIR : FILES_DIR + sep)) {
    throw new Error(`document file must be inside data/files: ${file}`);
  }
  const mediaType = MEDIA[extname(path).toLowerCase()];
  if (!mediaType) throw new Error(`unsupported document file type (send PDFs through OCR first): ${file}`);
  const bytes = readFileSync(path);
  return { mediaType, data: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex") };
}

function fileHashes(claim: Claim) {
  const hashes: { hash: string; type: string }[] = [];
  for (const doc of claim.documents) {
    if (!doc.file) continue;
    try {
      hashes.push({ hash: loadDocumentFile(doc.file).sha256, type: doc.type });
    } catch {
      // An unreadable file is the document check's problem, not the fraud tool's.
    }
  }
  return hashes;
}

// ---------- Claims seen so far (stand-in for the fraud graph) ----------
// Each claim gets an arrival number, so only EARLIER claims count against a new one:
// the first person to send a photo is not flagged when someone else reuses it.

const seen = new Map<string, PriorClaim & { seq: number }>();
let nextSeq = 0;

export function recordClaim(claim: Claim) {
  const seq = seen.get(claim.id)?.seq ?? nextSeq++;
  seen.set(claim.id, {
    id: claim.id,
    tenantId: claim.tenantId,
    customerId: claim.customerId,
    customerName: claim.customerName,
    assetId: claim.assetId,
    incidentDate: claim.incidentDate,
    amount: claim.amountClaimed,
    phone: claim.phone,
    payeeAccount: claim.payeeAccount,
    fileHashes: fileHashes(claim),
    seq,
  });
}

function earlierClaims(claim: Claim): PriorClaim[] {
  const mySeq = seen.get(claim.id)?.seq ?? Infinity;
  // Each client organisation's cases are compared only with its own, never another tenant's.
  const sameTenant = (p: PriorClaim) => (p.tenantId ?? "") === (claim.tenantId ?? "");
  const fromBrain = [...seen.values()].filter((p) => p.id !== claim.id && p.seq < mySeq && sameTenant(p));
  return [...data.priorClaims.filter(sameTenant), ...fromBrain];
}

/** P3: the same asset claimed within 30 days, by this customer or anyone else. */
export function findDuplicates(claim: Claim): PriorClaim[] {
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  return earlierClaims(claim).filter(
    (p) => p.assetId === claim.assetId && days(p.incidentDate, claim.incidentDate) <= 30,
  );
}

/** P3: earlier claims by OTHER customers that share this claim's phone or payout account. */
export function findLinkedClaims(claim: Claim) {
  const links: { claimId: string; customerName: string; shared: string[] }[] = [];
  for (const p of earlierClaims(claim)) {
    if (p.customerId === claim.customerId) continue;
    const shared: string[] = [];
    if (claim.phone && p.phone === claim.phone) shared.push("phone");
    if (claim.payeeAccount && p.payeeAccount === claim.payeeAccount) shared.push("payout account");
    if (shared.length) links.push({ claimId: p.id, customerName: p.customerName, shared });
  }
  return links;
}

/** P3: files in this claim that are byte-for-byte the same as files sent with an earlier claim. */
export function findReusedFiles(claim: Claim) {
  const mine = fileHashes(claim);
  const reused: { type: string; earlierClaimId: string; earlierCustomer: string }[] = [];
  for (const p of earlierClaims(claim)) {
    for (const f of p.fileHashes ?? []) {
      const match = mine.find((m) => m.hash === f.hash);
      if (match) reused.push({ type: match.type, earlierClaimId: p.id, earlierCustomer: p.customerName });
    }
  }
  return reused;
}
