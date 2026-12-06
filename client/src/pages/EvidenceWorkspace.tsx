// Evidence System workspace. Shows only what the database lets this member read (their
// organizations and cases, after two-step sign-in). Files go straight from this page to
// storage; each one is verified by an independent integrity check, and every custody hash is
// recomputed here in the browser so a reviewer can see for themselves that history is intact.
import { ResponsiveImage } from '@/components/ResponsiveImage';
import { AlertTriangle, ArrowLeft, Check, CheckCircle2, Clock3, Download, Eye, FileCheck2, FileText, Filter, FolderOpen, Lock, LogOut, MessageSquarePlus, PlayCircle, Plus, Search, ShieldAlert, ShieldCheck, Sparkles, TriangleAlert, Upload, Video, X } from "lucide-react";
import { Link, useLocation } from "wouter";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  accessEvidence, accessToken, actorNames, addCustodyNote, createCase, custodyFor, getEvidence, hasVerifiedSession, listCases, listEvidence,
  myMemberships, recordView, setCaseStatus, signOut, verifyChain, type CaseRecord, type CustodyEntry, type EvidenceItem, type LinkCheck, type Membership,
} from "@/lib/evidenceApi";
import { uploadEvidence, type UploadProgress } from "@/lib/evidenceUpload";
import { CaseGovernance } from "./evidence/CaseGovernance";
import { CaseSearch } from "./evidence/review/CaseSearch";
import { ReviewPanel, type Focus } from "./evidence/review/ReviewPanel";
import type { SearchHit } from "@/lib/reviewApi";
import { SUPPORT_EMAIL } from "@/lib/site";

// Illustrative preview of guidance prompts, which are still being built (the viewer, transcripts,
// redaction and search above are real). Never real case data.
const previewVideos = [
  { id: "preview", title: "Intersection response · camera 01", caseName: "Sample case A", duration: "18:42", status: "Analyzed", timestamp: "Sample · 13:42", transcript: "[00:00:04] Unit arrives at the intersection and identifies the primary contact.\n[00:02:16] Guidance prompt: establish scene perimeter before moving toward the vehicle.\n[00:07:31] Officer states the reason for the stop and requests identification.\n[00:13:08] Secondary unit acknowledges and confirms the next procedural step." },
  { id: "preview-002", title: "Public contact · camera 02", caseName: "Sample case A", duration: "09:16", status: "Ready for review", timestamp: "Sample · 14:01", transcript: "[00:00:12] Contact begins near the north entrance.\n[00:01:48] Participant response requires human review.\n[00:05:22] Context marker: additional source material may clarify sequence." },
  { id: "preview-003", title: "Supervisor arrival · camera 01", caseName: "Sample case B", duration: "06:54", status: "Analyzed", timestamp: "Sample · 14:07", transcript: "[00:00:08] Supervisor arrives and receives a concise situation summary.\n[00:02:40] Guidance prompt: confirm welfare check protocol.\n[00:04:55] Handoff language detected; final interpretation remains with authorized personnel." },
];
const previewTriggers = [
  { icon: AlertTriangle, label: "Protocol cue", title: "Scene-perimeter guidance surfaced", detail: "A procedural reference was matched to the selected segment.", tone: "violet" },
  { icon: Sparkles, label: "Context signal", title: "Two speakers identified", detail: "The system marked a possible handoff for human review.", tone: "green" },
  { icon: FileText, label: "Review task", title: "Transcript segment needs confirmation", detail: "One phrase is flagged as unclear in this sample.", tone: "pink" },
];

type TriggerState = "open" | "reviewed" | "dismissed" | "escalated";
type UploadRow = { key: string; name: string; progress: UploadProgress; evidenceId?: string; controller: AbortController };

const formatTimestamp = (value: string) => new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
const shortHash = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;
const formatBytes = (n?: number | null) => {
  if (n == null) return "Unknown size";
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${i ? v.toFixed(1) : v} ${units[i]}`;
};
const STATUS_TEXT: Record<string, string> = {
  uploading: "Uploading", verifying: "Integrity check running", verified: "Verified", mismatch: "Hash mismatch", failed: "Check failed", cancelled: "Cancelled", disposed: "Disposed",
};
const ACTION_TEXT: Record<string, string> = {
  INGEST_STARTED: "Upload started", UPLOAD_RECEIVED: "Upload received", UPLOAD_CANCELLED: "Upload cancelled", HASH_VERIFIED: "Integrity verified",
  HASH_MISMATCH: "Integrity mismatch", VERIFICATION_FAILED: "Integrity check failed", UPLOAD_VERIFIED: "Upload verified", VIEW: "Viewed",
  DOWNLOAD: "Downloaded", NOTE: "Note", TAG_UPDATE: "Tags updated", SHARE: "Shared", EXPORT: "Exported", SEAL: "Sealed",
  DISCLOSED: "Disclosed", DISCLOSURE_OPENED: "Opened by disclosure recipient", DISCLOSURE_REVOKED: "Disclosure revoked", HOLD_PLACED: "Legal hold placed",
  HOLD_RELEASED: "Legal hold released", DISPOSITION_REQUESTED: "Disposal requested", DISPOSITION_APPROVED: "Disposal approved", DISPOSITION_REJECTED: "Disposal rejected", DISPOSED: "Disposed",
};
const SYSTEM_ACTORS: Record<string, string> = {
  "system:integrity-worker": "OpenPinna integrity check", "system:disclosure-portal": "Disclosure recipient (via secure link)", "system:storage-service": "OpenPinna storage service",
};
const PHASE_TEXT: Record<UploadProgress["phase"], string> = {
  hashing: "Fingerprinting (SHA-256)", uploading: "Sending to secure storage", finishing: "Confirming every byte arrived", verifying: "Received. Independent integrity check running.", verified: "Verified: the stored file matches this device's fingerprint", mismatch: "Stored file does not match this device's fingerprint", cancelled: "Cancelled", error: "Stopped",
};
const canWrite = (role?: string) => role === "investigator" || role === "admin";

export default function EvidenceWorkspace() {
  const [, navigate] = useLocation();
  const [status, setStatus] = useState("Checking authorized access…");
  const [ready, setReady] = useState(false);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [activeCase, setActiveCase] = useState<CaseRecord | null>(null);
  const [items, setItems] = useState<EvidenceItem[]>([]);
  const [selected, setSelected] = useState<EvidenceItem | null>(null);
  const [entries, setEntries] = useState<CustodyEntry[]>([]);
  const [checks, setChecks] = useState<LinkCheck[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [timelineStatus, setTimelineStatus] = useState("Select an evidence item to see its history.");
  const [query, setQuery] = useState("");
  const [actionFilter, setActionFilter] = useState("ALL");
  const [actorFilter, setActorFilter] = useState("ALL");
  const [dateFilter, setDateFilter] = useState("");
  const [showNewCase, setShowNewCase] = useState(false);
  const [caseForm, setCaseForm] = useState({ org_id: "", case_number: "", title: "", description: "", restricted: false });
  const [caseMessage, setCaseMessage] = useState("");
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [dragging, setDragging] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [itemMessage, setItemMessage] = useState("");
  const [downloadReason, setDownloadReason] = useState("");
  const [askReason, setAskReason] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [selectedVideoId, setSelectedVideoId] = useState("preview");
  const [triggerStates, setTriggerStates] = useState<Record<string, TriggerState>>({});

  const roleIn = useCallback((orgId?: string) => memberships.find((m) => m.org_id === orgId)?.role, [memberships]);
  const writableOrgs = memberships.filter((m) => canWrite(m.role));

  useEffect(() => {
    let active = true;
    (async () => {
      if (!(await hasVerifiedSession())) { if (active) navigate("/evidence"); return; }
      const [mine, list] = await Promise.all([myMemberships(), listCases()]);
      if (!active) return;
      setMemberships(mine); setCases(list); setReady(true);
      setCaseForm((f) => ({ ...f, org_id: mine.find((m) => canWrite(m.role))?.org_id ?? "" }));
      setStatus(list.length ? `${list.length} case${list.length === 1 ? "" : "s"} you can open` : "Connected. No cases have been opened for your organization yet.");
    })().catch((error) => { if (active) setStatus(error instanceof Error ? error.message : "The evidence service is unavailable."); });
    return () => { active = false; };
  }, [navigate]);

  const openCase = useCallback(async (c: CaseRecord) => {
    setActiveCase(c); setSelected(null); setEntries([]); setChecks([]); setReviewing(false); setFocus(null);
    setTimelineStatus("Select an evidence item to see its history.");
    try { setItems(await listEvidence(c.id)); } catch (error) { setCaseMessage(error instanceof Error ? error.message : "Could not load this case."); }
  }, []);

  const loadCustody = useCallback(async (item: EvidenceItem) => {
    setTimelineStatus("Loading custody history…");
    const history = await custodyFor(item.id);
    const [verified, people] = await Promise.all([verifyChain(history), actorNames(history.map((e) => e.actor_id ?? ""))]);
    setEntries(history); setChecks(verified); setNames(people);
    const intact = verified.every((c) => c.linked && c.hashMatches);
    setTimelineStatus(!history.length ? "No custody events are recorded for this item." : intact ? `All ${history.length} hashes verified in your browser` : "Integrity check failed. Contact your administrator.");
  }, []);

  async function openItem(item: EvidenceItem) {
    setSelected(item); clearFilters(); setReviewing(false); setFocus(null); setItemMessage(""); setAskReason(false); setDownloadReason(""); setNote("");
    try { await recordView(item); await loadCustody(item); }
    catch (error) { setTimelineStatus(error instanceof Error ? error.message : "Could not load the custody history."); }
  }

  // While anything in the open case is still being checked, refresh it every 5 seconds.
  useEffect(() => {
    if (!activeCase || !items.some((i) => i.status === "uploading" || i.status === "verifying")) return;
    const t = setInterval(async () => {
      const fresh = await listEvidence(activeCase.id).catch(() => null);
      if (!fresh) return;
      setItems(fresh);
      if (selected) {
        const now = fresh.find((i) => i.id === selected.id);
        if (now && now.status !== selected.status) { setSelected(now); loadCustody(now).catch(() => undefined); }
      }
    }, 5000);
    return () => clearInterval(t);
  }, [activeCase, items, selected, loadCustody]);

  async function submitCase(e: React.FormEvent) {
    e.preventDefault(); setCaseMessage(""); setBusy(true);
    try {
      const created = await createCase({ org_id: caseForm.org_id, case_number: caseForm.case_number.trim(), title: caseForm.title.trim(), description: caseForm.description.trim() || undefined, restricted: caseForm.restricted });
      setCases((c) => [created, ...c]); setShowNewCase(false);
      setCaseForm((f) => ({ ...f, case_number: "", title: "", description: "", restricted: false }));
      await openCase(created);
    } catch (error) { setCaseMessage(error instanceof Error ? error.message : "The case could not be opened."); }
    finally { setBusy(false); }
  }

  async function toggleCaseStatus() {
    if (!activeCase) return;
    const next = activeCase.status === "open" ? "closed" : "open";
    try {
      await setCaseStatus(activeCase.id, next);
      await refreshCase(activeCase.id);
    } catch (error) { setCaseMessage(error instanceof Error ? error.message : "The case could not be updated."); }
  }

  function addFiles(files: FileList | File[]) {
    if (!activeCase) return;
    for (const file of Array.from(files)) {
      const key = `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2)}`;
      const controller = new AbortController();
      const row: UploadRow = { key, name: file.name, controller, progress: { phase: "hashing", done: 0, total: file.size } };
      setUploads((u) => [row, ...u]);
      const update = (patch: Partial<UploadRow>) => setUploads((u) => u.map((r) => (r.key === key ? { ...r, ...patch } : r)));
      const caseId = activeCase.id;
      uploadEvidence({ token: accessToken, caseId, file, onProgress: (progress) => update({ progress }), signal: controller.signal })
        .then(async ({ evidenceId }) => { update({ evidenceId }); setItems(await listEvidence(caseId)); })
        .catch(async () => { setItems(await listEvidence(caseId).catch(() => [])); });
    }
  }

  // Opens the review panel (viewer, transcript, text, redaction). The panel records the view.
  function openFile() {
    if (!selected) return;
    setItemMessage(""); setReviewing(true);
    requestAnimationFrame(() => document.getElementById("viewer")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  // A search result: open its item, then jump to the line, page or custody event it found.
  async function openHit(hit: SearchHit) {
    const item = items.find((i) => i.id === hit.evidence_id) ?? (await getEvidence(hit.evidence_id).catch(() => null));
    if (!item) return;
    await openItem(item);
    if (hit.source === "note" && hit.chain_index != null) { setQuery(String(hit.chain_index)); document.getElementById("custody")?.scrollIntoView({ behavior: "smooth" }); return; }
    if (item.status === "verified") {
      setReviewing(true);
      setFocus({ ms: hit.start_ms, page: hit.page, key: Date.now() });
      requestAnimationFrame(() => document.getElementById("viewer")?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  }

  async function downloadFile(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setItemMessage(""); setBusy(true);
    try {
      const out = await accessEvidence(selected.id, "DOWNLOAD", downloadReason.trim());
      const a = document.createElement("a"); a.href = out.url; a.rel = "noopener"; document.body.appendChild(a); a.click(); a.remove();
      setAskReason(false); setDownloadReason("");
      setItemMessage(`Download started. Its SHA-256 should be ${out.sha256}; any change to the file will change that value.`);
      await loadCustody(selected);
    } catch (error) { setItemMessage(error instanceof Error ? error.message : "The file could not be downloaded."); }
    finally { setBusy(false); }
  }

  async function submitNote(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !note.trim()) return;
    setBusy(true);
    try { await addCustodyNote(selected, note.trim()); setNote(""); await loadCustody(selected); }
    catch (error) { setItemMessage(error instanceof Error ? error.message : "The note could not be added."); }
    finally { setBusy(false); }
  }

  async function refreshSelected() {
    if (!selected) return;
    const fresh = await getEvidence(selected.id).catch(() => null);
    if (fresh) { setSelected(fresh); await loadCustody(fresh).catch(() => undefined); }
  }

  // Reloads cases and this case's items after a change made elsewhere (closure date, retention
  // policy, holds, disposal), so the screen always shows what the database now holds.
  async function refreshCase(caseId: string) {
    const [list, fresh] = await Promise.all([listCases(), listEvidence(caseId)]);
    setCases(list); setItems(fresh);
    const current = list.find((c) => c.id === caseId);
    if (current) setActiveCase(current);
    if (selected) { const s = fresh.find((i) => i.id === selected.id); if (s) { setSelected(s); await loadCustody(s).catch(() => undefined); } }
  }

  async function logout() { await signOut().catch(() => undefined); navigate("/evidence"); }

  const actorLabel = (entry: Pick<CustodyEntry, "actor_id" | "actor_label">) =>
    entry.actor_label ? SYSTEM_ACTORS[entry.actor_label] ?? entry.actor_label : entry.actor_id ? names[entry.actor_id] ?? `Member ${entry.actor_id.slice(0, 8)}` : "Unknown actor";
  const actions = useMemo(() => Array.from(new Set(entries.map((e) => e.action))).sort(), [entries]);
  const actors = useMemo(() => Array.from(new Set(entries.map((e) => e.actor_id ?? e.actor_label).filter((a): a is string => Boolean(a)))).sort(), [entries]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.map((entry, i) => ({ entry, check: checks[i] })).filter(({ entry }) => {
      const who = entry.actor_id ?? entry.actor_label;
      const searchable = [entry.action, ACTION_TEXT[entry.action], entry.note, who, entry.actor_id ? names[entry.actor_id] : SYSTEM_ACTORS[entry.actor_label ?? ""], entry.hash_signature, entry.file_sha256, String(entry.chain_index)].filter(Boolean).join(" ").toLowerCase();
      const localDate = new Date(entry.created_at).toLocaleDateString("en-CA");
      return (!q || searchable.includes(q)) && (actionFilter === "ALL" || entry.action === actionFilter) && (actorFilter === "ALL" || who === actorFilter) && (!dateFilter || localDate === dateFilter);
    });
  }, [entries, checks, names, query, actionFilter, actorFilter, dateFilter]);
  const hasFilters = Boolean(query || actionFilter !== "ALL" || actorFilter !== "ALL" || dateFilter);
  function clearFilters() { setQuery(""); setActionFilter("ALL"); setActorFilter("ALL"); setDateFilter(""); }
  const chainIntact = checks.length > 0 && checks.every((c) => c.linked && c.hashMatches);
  const caseRole = roleIn(activeCase?.org_id);
  const itemRole = roleIn(selected?.org_id);

  const selectedVideo = previewVideos.find((v) => v.id === selectedVideoId) || previewVideos[0];
  function selectVideo(id: string) { setSelectedVideoId(id); setTriggerStates({}); }
  function setTriggerState(title: string, state: TriggerState) { setTriggerStates((current) => ({ ...current, [title]: state })); }

  return <div className="portal-page">
    <header className="portal-header"><Link href="/" className="portal-brand"><ResponsiveImage name="logo" sizes="150px" alt="OpenPinna home" priority /></Link><nav aria-label="Workspace"><a href="#workspace">Cases</a><a href="#case">Evidence</a><a href="#custody">Custody</a><a href={`mailto:${SUPPORT_EMAIL}`}>Support</a></nav><button className="portal-exit" type="button" onClick={logout}><LogOut size={15} aria-hidden /> Sign out</button></header>

    <main className="portal-main shell" id="workspace">
      <div className="portal-intro"><p className="eyebrow">Evidence System · Authorized workspace</p><h1>Context for<br /><em>human judgment.</em></h1><p>Open a case, add its evidence, and follow each item from intake through every authorized access. Files go straight to secure storage and are independently re-checked before anyone can open them. The database decides what you can see; this page only shows it.</p><div className="portal-status" role="status"><span className="status-pulse" /> {status}</div></div>
      <section className="portal-login" aria-labelledby="cases-heading">
        <div className="login-top"><div className="lock-mark"><FolderOpen size={20} aria-hidden /></div><div><p className="eyebrow">Your organization</p><h2 id="cases-heading">Cases</h2></div></div>
        {writableOrgs.length > 0 && !showNewCase && <button type="button" className="button button-dark ws-new-case" onClick={() => { setShowNewCase(true); setCaseMessage(""); }}><Plus size={16} aria-hidden /> Open a new case</button>}
        {showNewCase && <form className="ws-case-form" onSubmit={submitCase}>
          {writableOrgs.length > 1 && <label>Organization<select required value={caseForm.org_id} onChange={(e) => setCaseForm({ ...caseForm, org_id: e.target.value })}>{writableOrgs.map((m) => <option key={m.org_id} value={m.org_id}>{m.organization?.name ?? m.org_id}</option>)}</select></label>}
          <label>Case number<input required maxLength={64} value={caseForm.case_number} onChange={(e) => setCaseForm({ ...caseForm, case_number: e.target.value })} placeholder="e.g. 24-001234" /></label>
          <label>Title<input required maxLength={300} value={caseForm.title} onChange={(e) => setCaseForm({ ...caseForm, title: e.target.value })} placeholder="Short description of the incident" /></label>
          <label>Details <span>(optional)</span><textarea maxLength={5000} rows={3} value={caseForm.description} onChange={(e) => setCaseForm({ ...caseForm, description: e.target.value })} /></label>
          <label className="checkbox-label"><input type="checkbox" checked={caseForm.restricted} onChange={(e) => setCaseForm({ ...caseForm, restricted: e.target.checked })} /> Restricted: only people added to the case, admins and auditors can see it</label>
          <div className="ws-form-actions"><button className="button button-dark" type="submit" disabled={busy}>{busy ? "Opening…" : "Open case"}</button><button type="button" className="link-button" onClick={() => setShowNewCase(false)}>Cancel</button></div>
        </form>}
        {caseMessage && <p className="login-message" role="alert">{caseMessage}</p>}
        {cases.length ? <ul className="evidence-list">{cases.map((c) => <li key={c.id}><button type="button" className={`evidence-item ${activeCase?.id === c.id ? "is-selected" : ""}`} aria-pressed={activeCase?.id === c.id} onClick={() => openCase(c)}><strong>{c.case_number} · {c.title}</strong><small>{c.status === "open" ? "Open" : c.status === "closed" ? "Closed" : "Archived"} · opened {formatTimestamp(c.created_at)}{c.restricted ? " · restricted" : ""}</small></button></li>)}</ul>
          : <p className="login-message">{ready ? "When your organization opens a case, it will appear here." : "Waiting for the evidence service."}</p>}
        <Link href="/" className="button button-dark ws-return"><ArrowLeft size={16} aria-hidden /> Return to public site</Link>
        <div className="login-trust"><ShieldCheck size={17} aria-hidden /><span>Only use this workspace for authorized work. Applicable policy, law, and human review remain essential.</span></div>
      </section>
    </main>

    {activeCase && <section className="custody-section shell ws-case" id="case" aria-labelledby="case-heading">
      <div className="custody-heading"><div><p className="eyebrow">Case {activeCase.case_number}{activeCase.restricted ? " · restricted" : ""}</p><h2 id="case-heading">{activeCase.title}</h2>{activeCase.description && <p className="ws-case-description">{activeCase.description}</p>}</div>
        <div className="ws-case-actions"><span className={`custody-badge ${activeCase.status === "open" ? "" : "is-muted"}`}>{activeCase.status}</span>{canWrite(caseRole) && <button type="button" className="custody-clear" onClick={toggleCaseStatus}>{activeCase.status === "open" ? <><Lock size={13} aria-hidden /> Close case</> : <>Reopen case</>}</button>}</div></div>
      <div className="custody-card">
        {canWrite(caseRole) && activeCase.status === "open" && <div className={`ws-dropzone ${dragging ? "is-dragging" : ""}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}>
          <Upload size={22} aria-hidden /><div><strong>Add evidence</strong><p>Drop video, audio, photos or documents here. Each file is fingerprinted on this device, sent straight to secure storage in Canada, then re-checked independently.</p></div>
          <button type="button" className="button button-dark" onClick={() => fileInput.current?.click()}>Choose files</button>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
        </div>}
        {uploads.length > 0 && <ul className="ws-uploads" aria-label="Uploads">{uploads.map((u) => { const pct = u.progress.total ? Math.floor((u.progress.done / u.progress.total) * 100) : 0; const live = ["hashing", "uploading", "finishing"].includes(u.progress.phase); return <li key={u.key} className={`ws-upload is-${u.progress.phase}`}><div className="ws-upload-top"><strong>{u.name}</strong><span>{PHASE_TEXT[u.progress.phase]}{live ? ` · ${pct}%` : ""}</span>{live && <button type="button" className="link-button" onClick={() => u.controller.abort()}>Cancel</button>}</div><div className="ws-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${u.name} progress`}><span style={{ width: `${live ? pct : 100}%` }} /></div>{u.progress.message && <small>{u.progress.message}</small>}</li>; })}</ul>}
        {items.length ? <table className="ws-table"><thead><tr><th scope="col">Item</th><th scope="col">Type</th><th scope="col">Size</th><th scope="col">Captured</th><th scope="col">Integrity</th></tr></thead><tbody>{items.map((item) => <tr key={item.id} className={selected?.id === item.id ? "is-selected" : ""}><td><button type="button" className="link-button" onClick={() => openItem(item)}>{item.title}</button>{item.original_filename && item.original_filename !== item.title && <small>{item.original_filename}</small>}</td><td>{item.kind}</td><td>{formatBytes(item.size_bytes)}</td><td>{item.captured_at ? formatTimestamp(item.captured_at) : "Not recorded"}</td><td><span className={`ws-status is-${item.status}`}>{STATUS_TEXT[item.status ?? ""] ?? item.status}</span></td></tr>)}</tbody></table>
          : <p className="login-message">{canWrite(caseRole) ? "No evidence in this case yet. Add the first file above." : "No evidence has been added to this case yet."}</p>}
      </div>
      <CaseSearch caseId={activeCase.id} onOpen={openHit} />
      <CaseGovernance caseRecord={activeCase} items={items} role={caseRole} onChanged={() => refreshCase(activeCase.id)} />
    </section>}

    <section className="custody-section shell" id="custody" aria-labelledby="custody-heading">
      <div className="custody-heading"><div><p className="eyebrow">Chain of custody</p><h2 id="custody-heading">Evidence history, in sequence.</h2></div><span className={`custody-status ${checks.length && !chainIntact ? "is-broken" : ""}`} role="status">{checks.length && !chainIntact ? <ShieldAlert size={15} aria-hidden /> : <CheckCircle2 size={15} aria-hidden />} {timelineStatus}</span></div>
      <div className="custody-card">
        <div className="custody-card-top"><div><span className="panel-kicker">Evidence item</span><strong>{selected ? selected.title : "No item selected"}</strong>
          {selected && <><code className="custody-hash" title={selected.sha256}>Device SHA-256 {selected.sha256}</code>{selected.verified_sha256 && <code className="custody-hash" title={selected.verified_sha256}>Stored file SHA-256 {selected.verified_sha256}</code>}<small className="ws-item-meta">{selected.original_filename ?? ""}{selected.size_bytes ? ` · ${formatBytes(selected.size_bytes)}` : ""}{selected.mime_type ? ` · ${selected.mime_type}` : ""}{selected.source_device ? ` · ${selected.source_device}` : ""}</small></>}</div>
          <div className="ws-item-badges">{selected?.status && <span className={`ws-status is-${selected.status}`}>{STATUS_TEXT[selected.status]}</span>}{checks.length > 0 && <span className={`custody-badge ${chainIntact ? "" : "is-broken"}`}>{chainIntact ? "Chain intact" : "Chain broken"}</span>}</div></div>
        {selected && <div className="ws-item-actions">
          {selected.status === "verified" ? <>
            <button type="button" className="custody-clear" onClick={openFile} disabled={busy || reviewing}><Eye size={14} aria-hidden /> Open in viewer</button>
            {!askReason ? <button type="button" className="custody-clear" onClick={() => setAskReason(true)}><Download size={14} aria-hidden /> Download</button>
              : <form className="ws-inline-form" onSubmit={downloadFile}><label><span className="sr-only">Reason for download</span><input required minLength={5} maxLength={2000} value={downloadReason} onChange={(e) => setDownloadReason(e.target.value)} placeholder="Reason, e.g. Crown disclosure request 24-001" /></label><button type="submit" className="custody-clear" disabled={busy}>Download</button><button type="button" className="link-button" onClick={() => setAskReason(false)}>Cancel</button></form>}
          </> : <span className="ws-hint">{selected.status === "mismatch" ? "The stored file does not match what the uploading device sent. It cannot be opened; contact your administrator." : selected.status === "failed" ? "The stored file could not be read for its integrity check. Contact your administrator." : selected.status === "cancelled" ? "This upload was cancelled before it finished." : selected.status === "disposed" ? "This file was disposed of under its retention schedule after two approvals. Its record and full custody history are kept." : <>The file opens once its integrity check passes. <button type="button" className="link-button" onClick={refreshSelected}>Refresh</button></>}</span>}
          {itemRole && itemRole !== "viewer" && <form className="ws-inline-form" onSubmit={submitNote}><label><span className="sr-only">Add a note to the custody history</span><input maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note to the custody history" /></label><button type="submit" className="custody-clear" disabled={busy || !note.trim()}><MessageSquarePlus size={14} aria-hidden /> Add note</button></form>}
        </div>}
        {itemMessage && <p className="login-message" role="status">{itemMessage}</p>}
        {reviewing && selected && selected.status === "verified" && <div id="viewer"><ReviewPanel item={selected} role={itemRole} focus={focus} onCustodyChanged={() => { loadCustody(selected).catch(() => undefined); }} onClose={() => { setReviewing(false); setFocus(null); }} /></div>}
        <div className="custody-filters" role="search" aria-label="Filter custody history"><label className="custody-search"><Search size={16} aria-hidden /><span className="sr-only">Search evidence history</span><input type="search" placeholder="Search action, person, note, signature…" value={query} onChange={(e) => setQuery(e.target.value)} disabled={!entries.length} /></label><label><span className="sr-only">Filter by action</span><select value={actionFilter} onChange={(e) => setActionFilter(e.target.value)} disabled={!entries.length}><option value="ALL">All actions</option>{actions.map((a) => <option key={a} value={a}>{ACTION_TEXT[a] ?? a}</option>)}</select></label><label><span className="sr-only">Filter by person</span><select value={actorFilter} onChange={(e) => setActorFilter(e.target.value)} disabled={!entries.length}><option value="ALL">Everyone</option>{actors.map((a) => <option key={a} value={a}>{a.startsWith("system:") ? SYSTEM_ACTORS[a] ?? a : actorLabel({ actor_id: a, actor_label: null })}</option>)}</select></label><label className="custody-date"><span className="sr-only">Filter by date</span><input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} disabled={!entries.length} /></label>{hasFilters && <button className="custody-clear" type="button" onClick={clearFilters}><X size={14} aria-hidden /> Clear</button>}</div>
        <div className="custody-results"><span><Filter size={14} aria-hidden /> Showing {filtered.length} of {entries.length} events</span>{hasFilters && <strong>Filters active</strong>}</div>
        {filtered.length ? <ol className="custody-timeline">{filtered.map(({ entry, check }) => { const ok = check?.linked && check?.hashMatches; return <li key={`${entry.sequence}-${entry.hash_signature}`}><div className={`custody-node ${ok ? "" : "is-broken"}`}>{ok ? <FileCheck2 size={16} aria-hidden /> : <ShieldAlert size={16} aria-hidden />}</div><div className="custody-event"><div className="custody-event-top"><strong>{ACTION_TEXT[entry.action] ?? entry.action}</strong><time dateTime={entry.created_at}><Clock3 size={13} aria-hidden /> {formatTimestamp(entry.created_at)}</time></div><p>By <b>{actorLabel(entry)}</b>{entry.note ? ` · ${entry.note}` : ""}</p><small>Event {entry.chain_index + 1} · signature {shortHash(entry.hash_signature)}{entry.file_sha256 ? ` · file ${shortHash(entry.file_sha256)}` : ""} · {ok ? "verified" : !check?.linked ? "does not link to the previous event" : "hash does not match its contents"}</small></div></li>; })}</ol>
          : <p className="login-message">{entries.length ? "No custody events match the selected filters." : timelineStatus}</p>}
      </div>
    </section>

    <section className="review-section shell" id="review" aria-labelledby="review-heading">
      <div className="review-heading"><div><p className="eyebrow">Coming next · guidance prompts · illustrative preview</p><h2 id="review-heading">Select an item. See the context.</h2></div><span className="preview-label"><Video size={14} aria-hidden /> Sample data, not real cases</span></div>
      <div className="review-grid"><div className="video-list">{previewVideos.map((video) => <button className={`video-item ${selectedVideo.id === video.id ? "is-selected" : ""}`} key={video.id} type="button" aria-pressed={selectedVideo.id === video.id} onClick={() => selectVideo(video.id)}><span className="video-thumb"><PlayCircle size={22} aria-hidden /><small>{video.duration}</small></span><span className="video-copy"><strong>{video.title}</strong><small>{video.caseName} · {video.timestamp}</small><em>{video.status}</em></span></button>)}</div><div className="transcript-panel"><div className="transcript-top"><div><span className="panel-kicker">Sample item</span><h3>{selectedVideo.title}</h3><p>{selectedVideo.caseName} · {selectedVideo.timestamp}</p></div><span className="custody-badge">{selectedVideo.status}</span></div><div className="transcript-body"><div className="transcript-label"><FileText size={15} aria-hidden /> Transcript sample</div><pre>{selectedVideo.transcript}</pre></div><p className="filler-note">Sample transcript. Transcription, speaker separation and confidence review will come from the evidence service, and every interpretation stays with authorized people.</p></div></div>
      <div className="trigger-heading"><div><p className="eyebrow">Automatic prompts · illustrative preview</p><h3>Signals that bring the next step forward.</h3></div><span>Sample data</span></div>
      <div className="trigger-grid">{previewTriggers.map((trigger) => { const Icon = trigger.icon; const state = triggerStates[trigger.title] || "open"; return <article className={`trigger-card trigger-${trigger.tone} trigger-state-${state}`} key={trigger.title}><div className="trigger-card-icon"><Icon size={18} aria-hidden /><span className="trigger-state-label">{state === "open" ? "Needs attention" : state}</span></div><span>{trigger.label}</span><h4>{trigger.title}</h4><p>{trigger.detail}</p><div className="trigger-actions">{state === "open" ? <><button type="button" onClick={() => setTriggerState(trigger.title, "reviewed")}><Check size={14} aria-hidden /> Review</button><button type="button" onClick={() => setTriggerState(trigger.title, "dismissed")}><X size={14} aria-hidden /> Dismiss</button><button type="button" onClick={() => setTriggerState(trigger.title, "escalated")}><TriangleAlert size={14} aria-hidden /> Escalate</button></> : <button className="trigger-reset" type="button" onClick={() => setTriggerState(trigger.title, "open")}>Reopen</button>}</div></article>; })}</div>
    </section>

    <footer className="portal-footer shell"><span>© 2026 OpenPinna Evidence System</span><button type="button" onClick={logout}>Sign out</button></footer>
  </div>;
}
