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

export type EvidenceItem = { id: string; org_id: string; title: string; sha256: string; created_at: string };
export type CustodyEntry = {
  sequence: number;
  evidence_id: string;
  actor_id: string | null;
  action: string;
  note: string | null;
  prev_hash: string | null;
  hash_signature: string;
  created_at: string;
};

export async function listEvidence(): Promise<EvidenceItem[]> {
  const { data, error } = await supabase()
    .from("evidence_items")
    .select("id, org_id, title, sha256, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function custodyFor(evidenceId: string): Promise<CustodyEntry[]> {
  const { data, error } = await supabase()
    .from("custody_events")
    .select("sequence, evidence_id, actor_id, action, note, prev_hash, hash_signature, created_at")
    .eq("evidence_id", evidenceId)
    .order("sequence", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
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
    .insert({ evidence_id: item.id, org_id: item.org_id, action: "VIEW", hash_signature: "server-computed" });
  if (error) throw new Error(error.message);
}

// Recomputes every hash in the browser the same way the database does, so reviewers can
// see for themselves that no event was altered, removed or reordered.
export { verifyEntries as verifyChain, type LinkCheck } from "./custodyHash";
