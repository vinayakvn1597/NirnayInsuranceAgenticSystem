import { z } from "zod";

// ---------- Inputs ----------

/** The pack id (motor, home, health, chargeback...). See packs/ and src/packs.ts. */
export type Line = string;

export interface ClaimDocument {
  type: string; // what the customer says it is, e.g. "claim_form", "photos", "repair_estimate"
  content: string; // OCR text or a description; may be "" when a file is attached
  file?: string; // an image under data/files/ (png, jpg, webp) for the document reader to look at
}

export interface Claim {
  id: string;
  channel: "portal" | "email" | "app" | "adviser" | "phone" | "parametric" | "api";
  customerId: string;
  customerName: string;
  policyNumber: string;
  line: Line; // the domain pack this case belongs to
  region: string;
  incidentDate: string; // ISO date
  assetId: string; // vehicle reg or property id
  description: string;
  amountClaimed: number;
  currency: string;
  documents: ClaimDocument[];
  // Contact and payment details, used to link claims for fraud screening (P3).
  phone?: string;
  payeeAccount?: string; // masked, e.g. "****4417"
  // The language the customer wants replies in (ISO 639-1: en, hi, mr, ta...). Defaults to what intake detects.
  language?: string;
  // White-label: which client organisation this case belongs to. Set by the API from the caller's key.
  tenantId?: string;
}

// ---------- Agent outputs (structured, validated with zod) ----------

// "peril" is the pack's category: cause of loss, dispute reason, fault type... Each pack lists its own,
// and intakeSchema() limits the model to that list, so checklists and events match on the same words.
export const IntakeSchema = z.object({
  peril: z.string().describe("The category, from the pack's list"),
  severity: z.enum(["low", "medium", "high"]),
  language: z.string().describe("ISO 639-1 code, e.g. en, hi, mr"),
  summary: z.string().describe("One or two sentences a claims handler can read at a glance"),
  acknowledgement: z.string().describe("Short message confirming receipt to the customer"),
});
export type Intake = z.infer<typeof IntakeSchema>;

const intakeSchemas = new Map<string, z.ZodType<Intake>>();
/** The intake schema for one pack: the category must be one of the pack's categories. */
export function intakeSchema(categories: readonly string[]) {
  const key = categories.join("|");
  if (!intakeSchemas.has(key)) {
    intakeSchemas.set(key, IntakeSchema.extend({ peril: z.enum(categories as [string, ...string[]]).describe("The category, from the list given") }));
  }
  return intakeSchemas.get(key)!;
}

export const DocumentReadSchema = z.object({
  actualType: z.string().describe("What the document really is, e.g. repair_estimate, photos, claim_form, invoice, other"),
  matchesStatedType: z.boolean().describe("False if it is not the document the customer said it was"),
  readable: z.boolean().describe("False if too blurred, dark, cropped or partial to rely on"),
  facts: z.object({
    dates: z.array(z.string()).describe("Dates shown, as YYYY-MM-DD"),
    amounts: z.array(z.number()).describe("Money amounts shown, as plain numbers"),
    totalAmount: z.number().nullable().describe("The document's total, if it has one"),
    assetIds: z.array(z.string()).describe("Identifiers of the insured item or case shown: vehicle registrations, property ids, serial numbers, transaction or booking references, plot numbers, identity numbers"),
    names: z.array(z.string()).describe("People or businesses named"),
  }),
  issues: z.array(z.string()).describe("Quality or authenticity concerns, e.g. unsigned, cropped, signs of editing"),
});
export type DocumentRead = z.infer<typeof DocumentReadSchema>;

export const DocumentCheckSchema = z.object({
  complete: z.boolean(),
  missing: z.array(z.string()).describe("Required document types that are absent or unusable"),
  inconsistencies: z.array(z.string()).describe("Facts that disagree across documents or with the claim"),
});
export type DocumentCheck = z.infer<typeof DocumentCheckSchema>;

export const CoverageSchema = z.object({
  covered: z.boolean(),
  reason: z.string(),
  limit: z.number(),
  deductible: z.number(),
});
export type Coverage = z.infer<typeof CoverageSchema>;

export const FraudSchema = z.object({
  riskScore: z.number().min(0).max(1),
  signals: z.array(z.string()).describe("Each signal that raised the score, in plain words"),
  recommendation: z.enum(["proceed", "review", "refer_to_siu"]),
});
export type Fraud = z.infer<typeof FraudSchema>;

export const DecisionDraftSchema = z.object({
  recommendation: z.enum(["pay", "pay_partial", "decline", "need_more_info"]),
  amount: z.number(),
  rationale: z.string(),
  letter: z.string().describe("Draft decision letter for the adjuster to edit and sign"),
});
export type DecisionDraft = z.infer<typeof DecisionDraftSchema>;

// Recovery (subrogation): after paying, can the money be recovered from someone else?
export const RecoverySchema = z.object({
  recoverable: z.boolean(),
  party: z.string().describe("Who may be liable, e.g. 'the other driver', 'merchant's bank', 'subcontracted carrier'; empty if none"),
  basis: z.string().describe("Why, citing the case facts; or why there is no one to recover from"),
  share: z.number().min(0).max(1).describe("Share of the payout that looks recoverable, 0 to 1"),
  nextStep: z.string().describe("The first concrete step to start recovery, or empty"),
});
export type RecoveryCheck = z.infer<typeof RecoverySchema>;
export interface Recovery extends RecoveryCheck {
  amount: number; // share x payout, worked out in code
}

export const MessageSchema = z.object({
  subject: z.string(),
  body: z.string(),
});
export type Message = z.infer<typeof MessageSchema>;

export const CatEventActionSchema = z.object({
  action: z.string().describe("One concrete operational step"),
  basedOn: z.string().describe("The input figures that justify it, with their values, e.g. 'highSeverityClaims = 4'"),
});

/** What the event agent writes. Trend, the fraud watch and guard rails are added in code. */
export const CatEventDraftSchema = z.object({
  name: z.string().describe("Short name for the event, e.g. 'Pune monsoon floods, late November'"),
  summary: z.string().describe("Two or three sentences for the claims operations lead, using the given numbers"),
  actions: z.array(CatEventActionSchema),
  customerBroadcast: MessageSchema.describe("One message for every affected customer in the region"),
});
export type CatEventDraft = z.infer<typeof CatEventDraftSchema>;

export interface CatEventBrief extends CatEventDraft {
  trend: "rising" | "steady" | "falling";
  dropped: string[]; // what the guard rails removed or replaced, and why
}

// ---------- Harness state ----------

export type Route = "fast_track" | "adjuster" | "siu";

export type Status =
  | "received"
  | "awaiting_documents"
  | "siu_review"
  | "awaiting_adjuster"
  | "settled"
  | "closed";

export interface Settlement {
  payout: number;
  reserve: number;
  reinsuranceRecovery: number;
}

export interface AuditEntry {
  at: string;
  actor: string; // agent or rule that acted
  action: string;
  detail?: unknown;
}

export interface ClaimState {
  claim: Claim;
  status: Status;
  intake?: Intake;
  reads?: (DocumentRead & { file: string; statedType: string })[];
  documents?: DocumentCheck;
  coverage?: Coverage;
  fraud?: Fraud;
  route?: Route;
  routeReasons?: string[];
  draft?: DecisionDraft;
  settlement?: Settlement;
  eventId?: string; // catastrophe event this claim belongs to (P1)
  recovery?: Recovery; // money that may be recoverable from a third party after payment
  outbound: Message[];
  audit: AuditEntry[];
}
