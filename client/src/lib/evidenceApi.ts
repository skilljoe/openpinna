// Evidence System client. Authentication and authorization are enforced by Supabase
// (invite-only accounts, TOTP multi-factor, row-level security per organization).
// Nothing in this file grants access on its own: the browser only holds the session
// Supabase issues, and every read is checked by the database.
import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

let client: SupabaseClient | null = null;

export function evidenceConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

export function supabase(): SupabaseClient {
  if (!evidenceConfigured()) throw new Error("The Evidence System is not connected yet. Please contact support.");
  if (!client) {
    client = createClient(SUPABASE_URL!, SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: "openpinna-evidence-auth" },
    });
  }
  return client;
}

export type SignInResult =
  | { step: "done" }
  | { step: "verify"; factorId: string }
  | { step: "enroll"; factorId: string; qrCode: string; secret: string };

// Step 1: password. Step 2: an existing TOTP factor is challenged, or a first factor is enrolled.
export async function signIn(email: string, password: string): Promise<SignInResult> {
  const sb = supabase();
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message === "Invalid login credentials" ? "Incorrect email or password." : error.message);
  return nextMfaStep();
}

export async function nextMfaStep(): Promise<SignInResult> {
  const sb = supabase();
  const { data: aal, error: aalError } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError) throw new Error(aalError.message);
  if (aal.currentLevel === "aal2") return { step: "done" };
  const { data: factors, error: listError } = await sb.auth.mfa.listFactors();
  if (listError) throw new Error(listError.message);
  const verified = factors.totp.find((f) => f.status === "verified");
  if (verified) return { step: "verify", factorId: verified.id };
  // Remove abandoned, unverified enrolments before starting a new one.
  for (const f of factors.all.filter((f) => f.status === "unverified")) await sb.auth.mfa.unenroll({ factorId: f.id });
  const { data: enrolled, error: enrollError } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "OpenPinna authenticator" });
  if (enrollError) throw new Error(enrollError.message);
  // The QR code arrives as SVG; some versions already include the data-URL prefix.
  const svg = enrolled.totp.qr_code;
  const qrCode = svg.startsWith("data:") ? svg : `data:image/svg+xml;utf-8,${encodeURIComponent(svg)}`;
  return { step: "enroll", factorId: enrolled.id, qrCode, secret: enrolled.totp.secret };
}

export async function verifyCode(factorId: string, code: string) {
  const sb = supabase();
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code: code.replace(/\s+/g, "") });
  if (error) throw new Error("That code didn't match. Check your authenticator app and try again.");
}

export async function requestPasswordReset(email: string) {
  const { error } = await supabase().auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/evidence/reset`,
  });
  if (error) throw new Error(error.message);
}

export async function updatePassword(password: string) {
  const { error } = await supabase().auth.updateUser({ password });
  if (error) throw new Error(error.message);
}

export async function currentSession(): Promise<Session | null> {
  if (!evidenceConfigured()) return null;
  const { data } = await supabase().auth.getSession();
  return data.session;
}

// True only for a signed-in session that has completed multi-factor verification.
export async function hasVerifiedSession() {
  if (!(await currentSession())) return false;
  const { data } = await supabase().auth.mfa.getAuthenticatorAssuranceLevel();
  return data?.currentLevel === "aal2";
}

export async function signOut() {
  if (evidenceConfigured()) await supabase().auth.signOut();
}

export type Role = "viewer" | "investigator" | "auditor" | "admin";
export type Membership = { org_id: string; role: Role; organization: { name: string } | null };
export type CaseStatus = "open" | "closed" | "archived";
export type CaseRecord = { id: string; org_id: string; case_number: string; title: string; description: string | null; status: CaseStatus; restricted: boolean; created_by: string; created_at: string; retention_policy_id?: string | null; closed_at?: string | null };
export type EvidenceStatus = "uploading" | "verifying" | "verified" | "mismatch" | "failed" | "cancelled" | "disposed";
export type EvidenceItem = {
  id: string; org_id: string; case_id: string | null; title: string; sha256: string; created_at: string;
  kind?: string; original_filename?: string | null; mime_type?: string | null; size_bytes?: number | null;
  captured_at?: string | null; source_device?: string | null; status?: EvidenceStatus; verified_sha256?: string | null; verified_at?: string | null;
  storage_hold_applied?: boolean; storage_hold_error?: string | null;
};
export type CustodyEntry = {
  sequence: number;
  evidence_id: string;
  actor_id: string | null;
  actor_label: string | null;
  action: string;
  note: string | null;
  file_sha256: string | null;
  chain_index: number;
  hash_version: number;
  prev_hash: string | null;
  hash_signature: string;
  created_at: string;
};

const EVIDENCE_COLUMNS = "id, org_id, case_id, title, sha256, created_at, kind, original_filename, mime_type, size_bytes, captured_at, source_device, status, verified_sha256, verified_at, storage_hold_applied, storage_hold_error";
const CASE_COLUMNS = "id, org_id, case_number, title, description, status, restricted, created_by, created_at, retention_policy_id, closed_at";

// The member's access token, refreshed if needed, for calls to the evidence file API.
export async function accessToken(): Promise<string> {
  const { data, error } = await supabase().auth.getSession();
  if (error || !data.session) throw new Error("Your session has ended. Please sign in again.");
  return data.session.access_token;
}

export async function myMemberships(): Promise<Membership[]> {
  const { data: user } = await supabase().auth.getUser();
  if (!user.user) return [];
  const { data, error } = await supabase()
    .from("memberships").select("org_id, role, organization:organizations(name)").eq("user_id", user.user.id);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Membership[];
}

export async function listCases(): Promise<CaseRecord[]> {
  const { data, error } = await supabase()
    .from("cases").select(CASE_COLUMNS)
    .order("created_at", { ascending: false }).limit(500);
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function createCase(input: { org_id: string; case_number: string; title: string; description?: string; restricted: boolean }): Promise<CaseRecord> {
  const { data, error } = await supabase().from("cases").insert(input)
    .select(CASE_COLUMNS).single();
  if (error) throw new Error(error.code === "23505" ? "That case number is already in use in your organization." : error.message);
  return data;
}

export async function setCaseStatus(id: string, status: CaseStatus) {
  const { error } = await supabase().from("cases").update({ status }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function listEvidence(caseId?: string): Promise<EvidenceItem[]> {
  let q = supabase().from("evidence_items").select(EVIDENCE_COLUMNS).order("created_at", { ascending: false }).limit(500);
  if (caseId) q = q.eq("case_id", caseId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as EvidenceItem[];
}

export async function getEvidence(id: string): Promise<EvidenceItem | null> {
  const { data, error } = await supabase().from("evidence_items").select(EVIDENCE_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as EvidenceItem | null;
}

export async function custodyFor(evidenceId: string): Promise<CustodyEntry[]> {
  const { data, error } = await supabase()
    .from("custody_events")
    .select("sequence, evidence_id, actor_id, actor_label, action, note, file_sha256, chain_index, hash_version, prev_hash, hash_signature, created_at")
    .eq("evidence_id", evidenceId)
    .order("chain_index", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

// Adds a note to an item's custody history (investigators, auditors and admins).
export async function addCustodyNote(item: EvidenceItem, note: string) {
  const { error } = await supabase()
    .from("custody_events")
    .insert({ evidence_id: item.id, org_id: item.org_id, action: "NOTE", note, hash_signature: "server-computed" });
  if (error) throw new Error(error.message);
}

// Opens or downloads the file itself. The database records the access in the chain of custody
// before the API returns a link that works for five minutes.
export async function accessEvidence(evidenceId: string, action: "VIEW" | "DOWNLOAD", reason?: string): Promise<{ url: string; sha256: string; mimeType: string | null }> {
  const res = await fetch("/api/evidence/access", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await accessToken()}` },
    body: JSON.stringify({ evidenceId, action, reason }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "The file could not be opened.");
  return data;
}

// Names of the people in a custody history. Members can read colleagues' names only.
export async function actorNames(ids: string[]): Promise<Record<string, string>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return {};
  const { data, error } = await supabase().from("profiles").select("id, full_name").in("id", unique);
  if (error) throw new Error(error.message);
  return Object.fromEntries((data ?? []).filter((p) => p.full_name).map((p) => [p.id, p.full_name as string]));
}

// Records that the signed-in user viewed an item. The database fills in the actor,
// time and hash; the client cannot set them.
export async function recordView(item: EvidenceItem) {
  const { error } = await supabase()
    .from("custody_events")
    .insert({ evidence_id: item.id, org_id: item.org_id, action: "VIEW", note: "Opened the evidence record", hash_signature: "server-computed" });
  if (error) throw new Error(error.message);
}

// Recomputes every hash in the browser the same way the database does, so reviewers can
// see for themselves that no event was altered, removed or reordered.
export { verifyEntries as verifyChain, type LinkCheck } from "./custodyHash";

// Disclosure, retention, legal holds and disposal ------------------------------------------------
// Reads go through row-level security; changes go through database functions (directly, or via
// the API when storage must change too). Nothing here decides who may do what.

export async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase().rpc(fn, args);
  if (error) throw new Error(error.message ? error.message[0].toUpperCase() + error.message.slice(1) : "The evidence service refused the request.");
  return data as T;
}

export async function evidenceApi<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/evidence/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await accessToken()}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "The evidence service refused the request.");
  return data as T;
}

export type RetentionPolicy = { id: string; org_id: string; name: string; offence_category: string; retention_days: number | null; basis: string | null; active: boolean };
export type RetentionStatus = { evidence_id: string; retain_until: string | null; on_hold: boolean; disposal_blocker: string | null };
export type LegalHold = { id: string; org_id: string; case_id: string | null; evidence_id: string | null; reason: string; authority: string | null; placed_by: string; placed_at: string; released_by: string | null; released_at: string | null; release_reason: string | null };
export type HoldSync = { applied: number; pending: number; errors: string[] } | null;
export type DisclosurePackage = { id: string; case_id: string; title: string; recipient_name: string; recipient_org: string | null; recipient_email: string | null; purpose: string; expires_at: string; created_by: string; created_at: string; revoked_at: string | null; revoke_reason: string | null; disclosure_items: { evidence_id: string; derivative_id: string | null }[] };
export type DisclosureAccess = { id: number; package_id: string; evidence_id: string | null; action: string; ip: string | null; user_agent: string | null; created_at: string };
export type DispositionRequest = { id: string; evidence_id: string; reason: string; status: string; requested_by: string; requested_at: string; decided_at: string | null; disposed_at: string | null; last_error: string | null; disposition_approvals: { approver: string; approve: boolean; note: string | null; created_at: string }[] };

export async function listRetentionPolicies(): Promise<RetentionPolicy[]> {
  const { data, error } = await supabase().from("retention_policies").select("id, org_id, name, offence_category, retention_days, basis, active").order("name");
  if (error) throw new Error(error.message);
  return data ?? [];
}
export async function addRetentionPolicy(input: { org_id: string; name: string; offence_category: string; retention_days: number | null; basis: string | null }) {
  const { error } = await supabase().from("retention_policies").insert(input);
  if (error) throw new Error(error.code === "23505" ? "A policy with that name already exists." : error.message);
}
export async function setPolicyActive(id: string, active: boolean) {
  const { error } = await supabase().from("retention_policies").update({ active }).eq("id", id);
  if (error) throw new Error(error.message);
}
export const setCaseRetention = (caseId: string, policyId: string | null) => rpc<void>("set_case_retention", { p_case: caseId, p_policy: policyId });
export const retentionStatus = (caseId: string) => rpc<RetentionStatus[]>("retention_status", { p_case: caseId });

export async function listHolds(caseId: string, evidenceIds: string[]): Promise<LegalHold[]> {
  const filter = evidenceIds.length ? `case_id.eq.${caseId},evidence_id.in.(${evidenceIds.join(",")})` : `case_id.eq.${caseId}`;
  const { data, error } = await supabase().from("legal_holds").select("*").or(filter).order("placed_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}
export const placeHold = (input: { caseId?: string; evidenceId?: string; reason: string; authority?: string }) => evidenceApi<{ holdId: string; storage: HoldSync }>("hold-place", input);
export const releaseHold = (holdId: string, reason: string) => evidenceApi<{ holdId: string; storage: HoldSync }>("hold-release", { holdId, reason });
export const retryStorageHolds = () => evidenceApi<{ storage: HoldSync }>("hold-sync", {});

export async function listDisclosures(caseId: string): Promise<DisclosurePackage[]> {
  const { data, error } = await supabase().from("disclosure_packages")
    .select("id, case_id, title, recipient_name, recipient_org, recipient_email, purpose, expires_at, created_by, created_at, revoked_at, revoke_reason, disclosure_items(evidence_id, derivative_id)")
    .eq("case_id", caseId).order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as DisclosurePackage[];
}
export async function disclosureAccess(packageIds: string[]): Promise<DisclosureAccess[]> {
  if (!packageIds.length) return [];
  const { data, error } = await supabase().from("disclosure_access_log").select("id, package_id, evidence_id, action, ip, user_agent, created_at")
    .in("package_id", packageIds).order("created_at", { ascending: false }).limit(1000);
  if (error) throw new Error(error.message);
  return (data ?? []) as DisclosureAccess[];
}
// redactionIds: rendered redactions whose copies the recipient gets instead of the originals
// (at most one per item; the database checks each belongs to a disclosed item and is rendered).
export async function createDisclosure(input: { caseId: string; title: string; recipientName: string; recipientOrg?: string; recipientEmail?: string; purpose: string; expiresAt: Date; evidenceIds: string[]; redactionIds?: string[] }) {
  const rows = await rpc<{ package_id: string; token: string }[]>("create_disclosure_package", {
    p_case: input.caseId, p_title: input.title, p_recipient_name: input.recipientName, p_recipient_org: input.recipientOrg || null,
    p_recipient_email: input.recipientEmail || null, p_purpose: input.purpose, p_expires_at: input.expiresAt.toISOString(), p_evidence: input.evidenceIds,
    p_redactions: input.redactionIds ?? [],
  });
  const row = rows[0];
  // The token goes after "#", so it never reaches a server log or a Referer header.
  return { packageId: row.package_id, link: `${window.location.origin}/evidence/disclose#${row.token}` };
}
export const revokeDisclosure = (packageId: string, reason: string) => rpc<void>("revoke_disclosure_package", { p_package: packageId, p_reason: reason });

export async function listDisposals(evidenceIds: string[]): Promise<DispositionRequest[]> {
  if (!evidenceIds.length) return [];
  const { data, error } = await supabase().from("disposition_requests")
    .select("id, evidence_id, reason, status, requested_by, requested_at, decided_at, disposed_at, last_error, disposition_approvals(approver, approve, note, created_at)")
    .in("evidence_id", evidenceIds).order("requested_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as DispositionRequest[];
}
export const requestDisposition = (evidenceId: string, reason: string) => rpc<string>("request_disposition", { p_evidence: evidenceId, p_reason: reason });
export const decideDisposition = (requestId: string, approve: boolean, note?: string) => rpc<string>("decide_disposition", { p_request: requestId, p_approve: approve, p_note: note || null });
export const cancelDisposition = (requestId: string, reason: string) => rpc<void>("cancel_disposition", { p_request: requestId, p_reason: reason });
export const carryOutDisposal = (requestId: string) => evidenceApi<{ status: string; versionsDeleted: number }>("dispose", { requestId });

export async function currentUserId(): Promise<string | null> {
  const { data } = await supabase().auth.getUser();
  return data.user?.id ?? null;
}

// Downloads a signed verification manifest for the case. The export is recorded in custody.
export async function downloadManifest(caseRecord: CaseRecord) {
  const manifest = await evidenceApi<Record<string, unknown>>("manifest", { caseId: caseRecord.id });
  saveJson(manifest, `openpinna-manifest-${caseRecord.case_number.replace(/[^A-Za-z0-9._-]+/g, "_")}.json`);
  return manifest;
}

export function saveJson(value: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
