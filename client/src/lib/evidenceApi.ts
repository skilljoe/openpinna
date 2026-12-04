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
export type CaseRecord = { id: string; org_id: string; case_number: string; title: string; description: string | null; status: CaseStatus; restricted: boolean; created_by: string; created_at: string };
export type EvidenceStatus = "uploading" | "verifying" | "verified" | "mismatch" | "failed" | "cancelled";
export type EvidenceItem = {
  id: string; org_id: string; case_id: string | null; title: string; sha256: string; created_at: string;
  kind?: string; original_filename?: string | null; mime_type?: string | null; size_bytes?: number | null;
  captured_at?: string | null; source_device?: string | null; status?: EvidenceStatus; verified_sha256?: string | null; verified_at?: string | null;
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

const EVIDENCE_COLUMNS = "id, org_id, case_id, title, sha256, created_at, kind, original_filename, mime_type, size_bytes, captured_at, source_device, status, verified_sha256, verified_at";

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
    .from("cases").select("id, org_id, case_number, title, description, status, restricted, created_by, created_at")
    .order("created_at", { ascending: false }).limit(500);
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function createCase(input: { org_id: string; case_number: string; title: string; description?: string; restricted: boolean }): Promise<CaseRecord> {
  const { data, error } = await supabase().from("cases").insert(input)
    .select("id, org_id, case_number, title, description, status, restricted, created_by, created_at").single();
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
