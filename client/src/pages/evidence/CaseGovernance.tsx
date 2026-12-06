// Retention, legal holds, disposal approvals, disclosure packages and verification manifests for
// one case. Every button maps to a database function that re-checks the member's role and the
// case's state; this component only shows what the database allows and explains why not.
import { Archive, Ban, CalendarClock, Check, Copy, FileDown, Gavel, Link2, Lock, LockOpen, Send, ShieldCheck, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  actorNames, addRetentionPolicy, cancelDisposition, carryOutDisposal, createDisclosure, currentUserId, decideDisposition, disclosureAccess,
  downloadManifest, listDisclosures, listDisposals, listHolds, listRetentionPolicies, placeHold, releaseHold, requestDisposition, retentionStatus,
  retryStorageHolds, revokeDisclosure, setCaseRetention, setPolicyActive,
  type CaseRecord, type DisclosureAccess, type DisclosurePackage, type DispositionRequest, type EvidenceItem, type HoldSync, type LegalHold,
  type RetentionPolicy, type RetentionStatus, type Role,
} from "@/lib/evidenceApi";
import { redactionsForItems, type Redaction } from "@/lib/reviewApi";

const fmt = (value: string) => new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
const fmtDate = (value: string) => new Intl.DateTimeFormat("en-CA", { dateStyle: "medium" }).format(new Date(value));
const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);
const policyLength = (p: RetentionPolicy) => (p.retention_days == null ? "kept indefinitely" : p.retention_days % 365 === 0 ? `${p.retention_days / 365} year${p.retention_days === 365 ? "" : "s"} after closure` : `${p.retention_days} days after closure`);
const DISPOSAL_STATUS: Record<string, string> = { pending: "Waiting for approvals", approved: "Approved, ready to carry out", rejected: "Rejected", cancelled: "Cancelled", disposing: "Deleting from storage", disposed: "Disposed" };
// "Waiting for approvals (1 of 2)" for a pending request, otherwise its status in words.
const disposalText = (d: DispositionRequest) => d.status === "pending" ? `Waiting for approvals (${d.disposition_approvals.filter((a) => a.approve).length} of 2)` : DISPOSAL_STATUS[d.status] ?? d.status;
const ACCESS_TEXT: Record<string, string> = { opened: "Opened the link", viewed: "Viewed a file", downloaded: "Downloaded a file", manifest: "Downloaded the manifest" };

function holdSyncText(sync: HoldSync): string {
  if (!sync) return "Storage locking is not configured on this deployment, so the hold is enforced by the database only.";
  if (!sync.pending) return sync.applied ? `The storage lock was switched on or off for ${sync.applied} stored file${sync.applied === 1 ? "" : "s"}.` : "Stored files already match the holds.";
  return `${sync.pending} stored file${sync.pending === 1 ? "" : "s"} could not be locked in storage yet (${sync.errors[0] ?? "unknown error"}). The database still blocks disposal.`;
}

export function CaseGovernance({ caseRecord, items, role, onChanged }: { caseRecord: CaseRecord; items: EvidenceItem[]; role?: Role; onChanged: () => void }) {
  const [me, setMe] = useState<string | null>(null);
  const [policies, setPolicies] = useState<RetentionPolicy[]>([]);
  const [status, setStatus] = useState<Record<string, RetentionStatus>>({});
  const [holds, setHolds] = useState<LegalHold[]>([]);
  const [packages, setPackages] = useState<DisclosurePackage[]>([]);
  const [access, setAccess] = useState<DisclosureAccess[]>([]);
  const [disposals, setDisposals] = useState<DispositionRequest[]>([]);
  const [copies, setCopies] = useState<Redaction[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [policyChoice, setPolicyChoice] = useState(caseRecord.retention_policy_id ?? "");
  const [holdForm, setHoldForm] = useState({ scope: "case", reason: "", authority: "" });
  const [releasing, setReleasing] = useState<{ id: string; reason: string } | null>(null);
  const [disposalAsk, setDisposalAsk] = useState<{ id: string; reason: string } | null>(null);
  const [decision, setDecision] = useState<{ id: string; approve: boolean; note: string } | null>(null);
  const [cancelling, setCancelling] = useState<{ id: string; reason: string } | null>(null);
  const [disclosureForm, setDisclosureForm] = useState({ open: false, title: "", recipientName: "", recipientOrg: "", recipientEmail: "", purpose: "", days: "30", items: [] as string[], copies: {} as Record<string, string> });
  const [newLink, setNewLink] = useState<{ link: string; recipient: string } | null>(null);
  const [revoking, setRevoking] = useState<{ id: string; reason: string } | null>(null);
  const [openLog, setOpenLog] = useState<string | null>(null);
  const [policyForm, setPolicyForm] = useState({ open: false, name: "", offence_category: "", years: "", days: "", indefinite: false, basis: "" });

  const isAdmin = role === "admin";
  const canManage = role === "investigator" || role === "admin";
  const canDecide = role === "admin" || role === "auditor";
  const canExport = role === "investigator" || role === "auditor" || role === "admin";
  const itemIds = useMemo(() => items.map((i) => i.id), [items]);
  const itemTitle = useCallback((id: string | null) => items.find((i) => i.id === id)?.title ?? "an item", [items]);
  const who = (id: string | null) => (id ? (id === me ? "you" : names[id] ?? `Member ${id.slice(0, 8)}`) : "unknown");

  const load = useCallback(async () => {
    const [uid, pol, st, hl, pk, dp] = await Promise.all([
      currentUserId(), listRetentionPolicies(), retentionStatus(caseRecord.id), listHolds(caseRecord.id, itemIds), listDisclosures(caseRecord.id), listDisposals(itemIds),
    ]);
    const [log, ready] = await Promise.all([disclosureAccess(pk.map((p) => p.id)), redactionsForItems(itemIds).catch(() => [] as Redaction[])]);
    setCopies(ready);
    setMe(uid); setPolicies(pol.filter((p) => p.org_id === caseRecord.org_id));
    setStatus(Object.fromEntries(st.map((s) => [s.evidence_id, s]))); setHolds(hl); setPackages(pk); setAccess(log); setDisposals(dp);
    const people = [...hl.flatMap((h) => [h.placed_by, h.released_by ?? ""]), ...pk.map((p) => p.created_by), ...dp.flatMap((d) => [d.requested_by, ...d.disposition_approvals.map((a) => a.approver)])];
    setNames(await actorNames(people).catch(() => ({})));
  }, [caseRecord.id, caseRecord.org_id, itemIds]);

  useEffect(() => { setPolicyChoice(caseRecord.retention_policy_id ?? ""); }, [caseRecord.retention_policy_id]);
  useEffect(() => { load().catch((e) => setMessage(errorText(e, "Could not load retention and disclosure details."))); }, [load]);

  async function act(work: () => Promise<string | void>, fallback: string) {
    setBusy(true); setMessage("");
    try {
      const done = await work();
      await load();
      onChanged();
      if (done) setMessage(done);
    } catch (e) { setMessage(errorText(e, fallback)); }
    finally { setBusy(false); }
  }

  const policy = policies.find((p) => p.id === caseRecord.retention_policy_id);
  const activeHolds = holds.filter((h) => !h.released_at);
  const lockPending = items.filter((i) => ["verified", "mismatch", "failed"].includes(i.status ?? "") && (status[i.id]?.on_hold ?? false) !== Boolean(i.storage_hold_applied));
  const verifiedItems = items.filter((i) => i.status === "verified");
  const openRequest = (id: string) => disposals.find((d) => d.evidence_id === id && ["pending", "approved", "disposing"].includes(d.status));

  return <div className="gov">
    {message && <p className="login-message" role="status">{message}</p>}

    <div className="gov-card">
      <div className="gov-card-top"><CalendarClock size={18} aria-hidden /><div><span className="panel-kicker">Retention and legal holds</span><strong>{policy ? `${policy.name} (${policyLength(policy)})` : "No retention policy assigned"}</strong>
        <small>{caseRecord.status === "open" ? "The retention clock starts when the case closes." : caseRecord.closed_at ? `Case closed ${fmt(caseRecord.closed_at)}; the retention clock started then.` : "Closed."} A legal hold stops disposal whatever the retention date.</small></div></div>
      {canManage && <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); act(async () => { await setCaseRetention(caseRecord.id, policyChoice || null); return "Retention policy saved."; }, "Could not save the retention policy."); }}>
        <label><span className="sr-only">Retention policy</span><select value={policyChoice} onChange={(e) => setPolicyChoice(e.target.value)}><option value="">No policy</option>{policies.filter((p) => p.active || p.id === caseRecord.retention_policy_id).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.offence_category} · {policyLength(p)}</option>)}</select></label>
        <button className="custody-clear" type="submit" disabled={busy || policyChoice === (caseRecord.retention_policy_id ?? "")}>Save policy</button>
      </form>}

      {items.length > 0 && <table className="ws-table gov-table"><thead><tr><th scope="col">Item</th><th scope="col">Keep until</th><th scope="col">Hold</th><th scope="col">Disposal</th></tr></thead><tbody>{items.map((i) => { const s = status[i.id]; const req = openRequest(i.id); return <tr key={i.id}>
        <td>{i.title}<small>{i.status === "disposed" ? "Disposed: the file is deleted; its record and history remain" : i.status}</small></td>
        <td>{s?.retain_until ? fmtDate(s.retain_until) : policy?.retention_days == null && policy ? "Indefinitely" : "Not set yet"}</td>
        <td>{s?.on_hold ? <span className="ws-status is-verifying"><Lock size={12} aria-hidden /> On hold{i.storage_hold_applied ? ", locked in storage" : ""}</span> : i.storage_hold_applied ? "Unlocking in storage" : "None"}</td>
        <td>{i.status === "disposed" ? "Done" : req ? disposalText(req) : s?.disposal_blocker ? <small>{s.disposal_blocker[0].toUpperCase() + s.disposal_blocker.slice(1)}</small>
          : isAdmin ? (disposalAsk?.id === i.id ? <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); act(async () => { await requestDisposition(i.id, disposalAsk.reason); setDisposalAsk(null); return "Disposal requested. Two admins or auditors other than you must approve it."; }, "Could not request disposal."); }}><input required minLength={5} maxLength={2000} value={disposalAsk.reason} onChange={(e) => setDisposalAsk({ id: i.id, reason: e.target.value })} placeholder="Reason, e.g. schedule 4.2 period ended" aria-label="Reason for disposal" /><button className="custody-clear" type="submit" disabled={busy}>Ask</button><button type="button" className="link-button" onClick={() => setDisposalAsk(null)}>Cancel</button></form>
            : <button type="button" className="custody-clear" onClick={() => setDisposalAsk({ id: i.id, reason: "" })}><Trash2 size={13} aria-hidden /> Request disposal</button>) : "Eligible (an admin can request it)"}</td>
      </tr>; })}</tbody></table>}

      <div className="gov-sub"><strong><Gavel size={15} aria-hidden /> Legal holds</strong>
        {holds.length ? <ul className="gov-list">{holds.map((h) => <li key={h.id} className={h.released_at ? "is-muted" : ""}>
          <div><b>{h.case_id ? "Whole case" : itemTitle(h.evidence_id)}</b> · {h.reason}{h.authority ? ` · ${h.authority}` : ""}</div>
          <small>Placed by {who(h.placed_by)} on {fmt(h.placed_at)}{h.released_at ? ` · released by ${who(h.released_by)} on ${fmt(h.released_at)}: ${h.release_reason}` : ""}</small>
          {!h.released_at && isAdmin && (releasing?.id === h.id ? <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); act(async () => { const out = await releaseHold(h.id, releasing.reason); setReleasing(null); return `Hold released. ${holdSyncText(out.storage)}`; }, "Could not release the hold."); }}><input required minLength={5} maxLength={2000} value={releasing.reason} onChange={(e) => setReleasing({ id: h.id, reason: e.target.value })} placeholder="Why the hold can end" aria-label="Reason for release" /><button className="custody-clear" type="submit" disabled={busy}>Release</button><button type="button" className="link-button" onClick={() => setReleasing(null)}>Cancel</button></form>
            : <button type="button" className="link-button" onClick={() => setReleasing({ id: h.id, reason: "" })}><LockOpen size={13} aria-hidden /> Release</button>)}
        </li>)}</ul> : <p className="gov-empty">No legal holds on this case.</p>}
        {canManage && <form className="gov-form" onSubmit={(e) => { e.preventDefault(); act(async () => { const scope = holdForm.scope; const out = await placeHold({ caseId: scope === "case" ? caseRecord.id : undefined, evidenceId: scope === "case" ? undefined : scope, reason: holdForm.reason, authority: holdForm.authority || undefined }); setHoldForm({ scope: "case", reason: "", authority: "" }); return `Legal hold placed. ${holdSyncText(out.storage)}`; }, "Could not place the hold."); }}>
          <label>Hold<select value={holdForm.scope} onChange={(e) => setHoldForm({ ...holdForm, scope: e.target.value })}><option value="case">The whole case, including items added later</option>{items.filter((i) => i.status !== "disposed").map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}</select></label>
          <label>Reason<input required minLength={5} maxLength={2000} value={holdForm.reason} onChange={(e) => setHoldForm({ ...holdForm, reason: e.target.value })} placeholder="e.g. Civil claim filed" /></label>
          <label>Authority <span>(optional)</span><input maxLength={500} value={holdForm.authority} onChange={(e) => setHoldForm({ ...holdForm, authority: e.target.value })} placeholder="e.g. Court file CV-26-1234" /></label>
          <button className="button button-dark" type="submit" disabled={busy}><Lock size={15} aria-hidden /> Place legal hold</button>
        </form>}
        {lockPending.length > 0 && <p className="gov-note">{activeHolds.length ? "Storage lock pending" : "Storage unlock pending"} for {lockPending.length} file{lockPending.length === 1 ? "" : "s"}{lockPending[0].storage_hold_error ? ` (last attempt: ${lockPending[0].storage_hold_error})` : ""}. The database enforces the hold either way. {canManage && <button type="button" className="link-button" onClick={() => act(async () => holdSyncText((await retryStorageHolds()).storage), "Could not reach storage.")}>Retry now</button>}</p>}
      </div>
    </div>

    {disposals.length > 0 && <div className="gov-card">
      <div className="gov-card-top"><Archive size={18} aria-hidden /><div><span className="panel-kicker">Disposal</span><strong>Requests and approvals</strong><small>A disposal needs an admin to ask and two other admins or auditors to approve. Storage deletes the file only after that; the record and its history stay.</small></div></div>
      <ul className="gov-list">{disposals.map((d) => { const decided = d.disposition_approvals.some((a) => a.approver === me); const mayDecide = canDecide && d.status === "pending" && d.requested_by !== me && !decided; return <li key={d.id}>
        <div><b>{itemTitle(d.evidence_id)}</b> · {disposalText(d)} · {d.reason}</div>
        <small>Asked by {who(d.requested_by)} on {fmt(d.requested_at)}{d.disposition_approvals.map((a) => ` · ${a.approve ? "approved" : "rejected"} by ${who(a.approver)}${a.note ? ` (${a.note})` : ""}`).join("")}{d.disposed_at ? ` · disposed ${fmt(d.disposed_at)}` : ""}</small>
        {d.last_error && <small className="gov-error">Last attempt: {d.last_error}</small>}
        <div className="gov-actions">
          {mayDecide && (decision?.id === d.id ? <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); act(async () => { const out = await decideDisposition(d.id, decision.approve, decision.note); setDecision(null); return out === "approved" ? "Approved by two people. An admin can now carry out the disposal." : out === "rejected" ? "Disposal rejected." : "Approval recorded. One more is needed."; }, "Could not record the decision."); }}><input required={!decision.approve} minLength={decision.approve ? 0 : 5} maxLength={2000} value={decision.note} onChange={(e) => setDecision({ ...decision, note: e.target.value })} placeholder={decision.approve ? "Note (optional)" : "Why it should be kept"} aria-label="Decision note" /><button className="custody-clear" type="submit" disabled={busy}>{decision.approve ? "Approve" : "Reject"}</button><button type="button" className="link-button" onClick={() => setDecision(null)}>Cancel</button></form>
            : <><button type="button" className="custody-clear" onClick={() => setDecision({ id: d.id, approve: true, note: "" })}><Check size={13} aria-hidden /> Approve</button><button type="button" className="custody-clear" onClick={() => setDecision({ id: d.id, approve: false, note: "" })}><X size={13} aria-hidden /> Reject</button></>)}
          {isAdmin && d.status === "approved" && <button type="button" className="custody-clear gov-danger" disabled={busy} onClick={() => act(async () => { const out = await carryOutDisposal(d.id); return `Disposed. Storage deleted ${out.versionsDeleted} stored version${out.versionsDeleted === 1 ? "" : "s"}; the record and its history remain.`; }, "The disposal could not be carried out.")}><Trash2 size={13} aria-hidden /> Carry out disposal</button>}
          {isAdmin && ["pending", "approved"].includes(d.status) && (cancelling?.id === d.id ? <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); act(async () => { await cancelDisposition(d.id, cancelling.reason); setCancelling(null); return "Disposal request cancelled."; }, "Could not cancel."); }}><input required minLength={5} maxLength={2000} value={cancelling.reason} onChange={(e) => setCancelling({ id: d.id, reason: e.target.value })} placeholder="Why it is cancelled" aria-label="Reason for cancelling" /><button className="custody-clear" type="submit" disabled={busy}>Cancel request</button><button type="button" className="link-button" onClick={() => setCancelling(null)}>Keep</button></form>
            : <button type="button" className="link-button" onClick={() => setCancelling({ id: d.id, reason: "" })}>Cancel request</button>)}
        </div>
      </li>; })}</ul>
    </div>}

    <div className="gov-card">
      <div className="gov-card-top"><Send size={18} aria-hidden /><div><span className="panel-kicker">Disclosure</span><strong>Share evidence with a named recipient</strong><small>The recipient gets a private link to exact copies of the originals, or to redacted copies you choose, a signed manifest to check them against, and nothing else. A redacted copy is listed in the manifest with the original's fingerprint and exactly what was removed. Every open and download is logged and written to each item's history. Links expire within 90 days and can be revoked.</small></div></div>
      {newLink && <div className="gov-link" role="status"><strong>Link for {newLink.recipient}. Copy it now: it is shown only once.</strong><code>{newLink.link}</code><div className="gov-actions"><button type="button" className="custody-clear" onClick={() => navigator.clipboard.writeText(newLink.link).then(() => setMessage("Link copied."), () => setMessage("Copy the link manually."))}><Copy size={13} aria-hidden /> Copy link</button><button type="button" className="link-button" onClick={() => setNewLink(null)}>Done</button></div><small>Send it through a channel the recipient trusts. Anyone with the link can open the package until it expires or is revoked.</small></div>}
      {canManage && !disclosureForm.open && <button type="button" className="button button-dark" disabled={!verifiedItems.length} onClick={() => setDisclosureForm({ ...disclosureForm, open: true, copies: {}, items: verifiedItems.map((i) => i.id), title: `Disclosure, case ${caseRecord.case_number}` })}><Link2 size={15} aria-hidden /> New disclosure package</button>}
      {canManage && !verifiedItems.length && <p className="gov-empty">Only items that passed their integrity check can be disclosed.</p>}
      {disclosureForm.open && <form className="gov-form" onSubmit={(e) => { e.preventDefault(); act(async () => {
        const out = await createDisclosure({ caseId: caseRecord.id, title: disclosureForm.title, recipientName: disclosureForm.recipientName, recipientOrg: disclosureForm.recipientOrg, recipientEmail: disclosureForm.recipientEmail, purpose: disclosureForm.purpose, expiresAt: new Date(Date.now() + Number(disclosureForm.days) * 86_400_000), evidenceIds: disclosureForm.items, redactionIds: disclosureForm.items.map((id) => disclosureForm.copies[id]).filter(Boolean) });
        setNewLink({ link: out.link, recipient: disclosureForm.recipientName }); setDisclosureForm({ ...disclosureForm, open: false, recipientName: "", recipientOrg: "", recipientEmail: "", purpose: "" });
      }, "Could not create the disclosure."); }}>
        <fieldset><legend>Items</legend>{verifiedItems.map((i) => { const ready = copies.filter((c) => c.evidence_id === i.id && c.derivative_id); return <div key={i.id} className="gov-item-choice"><label className="checkbox-label"><input type="checkbox" checked={disclosureForm.items.includes(i.id)} onChange={(e) => setDisclosureForm({ ...disclosureForm, items: e.target.checked ? [...disclosureForm.items, i.id] : disclosureForm.items.filter((x) => x !== i.id) })} /> {i.title}</label>
          {ready.length > 0 && disclosureForm.items.includes(i.id) && <label><span className="sr-only">Version of {i.title} to disclose</span><select value={disclosureForm.copies[i.id] ?? ""} onChange={(e) => setDisclosureForm({ ...disclosureForm, copies: { ...disclosureForm.copies, [i.id]: e.target.value } })}><option value="">The original</option>{ready.map((c) => <option key={c.id} value={c.id}>Redacted copy: {c.title}</option>)}</select></label>}</div>; })}</fieldset>
        <label>Package title<input required maxLength={300} value={disclosureForm.title} onChange={(e) => setDisclosureForm({ ...disclosureForm, title: e.target.value })} /></label>
        <label>Recipient<input required maxLength={200} value={disclosureForm.recipientName} onChange={(e) => setDisclosureForm({ ...disclosureForm, recipientName: e.target.value })} placeholder="Name of the person receiving it" /></label>
        <label>Office <span>(optional)</span><input maxLength={200} value={disclosureForm.recipientOrg} onChange={(e) => setDisclosureForm({ ...disclosureForm, recipientOrg: e.target.value })} placeholder="e.g. Crown Attorney's Office, Toronto" /></label>
        <label>Email <span>(optional, for your records)</span><input type="email" maxLength={320} value={disclosureForm.recipientEmail} onChange={(e) => setDisclosureForm({ ...disclosureForm, recipientEmail: e.target.value })} /></label>
        <label>Purpose<input required minLength={5} maxLength={2000} value={disclosureForm.purpose} onChange={(e) => setDisclosureForm({ ...disclosureForm, purpose: e.target.value })} placeholder="e.g. Crown disclosure, R. v. Doe" /></label>
        <label>Link expires after<select value={disclosureForm.days} onChange={(e) => setDisclosureForm({ ...disclosureForm, days: e.target.value })}>{["7", "14", "30", "60", "90"].map((d) => <option key={d} value={d}>{d} days</option>)}</select></label>
        <div className="ws-form-actions"><button className="button button-dark" type="submit" disabled={busy || !disclosureForm.items.length}>Create link</button><button type="button" className="link-button" onClick={() => setDisclosureForm({ ...disclosureForm, open: false })}>Cancel</button></div>
      </form>}
      {packages.length > 0 && <ul className="gov-list">{packages.map((p) => { const log = access.filter((a) => a.package_id === p.id); const state = p.revoked_at ? "Revoked" : new Date(p.expires_at) <= new Date() ? "Expired" : "Active"; return <li key={p.id} className={state === "Active" ? "" : "is-muted"}>
        <div><b>{p.recipient_name}</b>{p.recipient_org ? `, ${p.recipient_org}` : ""} · {p.title} · {p.disclosure_items.length} item{p.disclosure_items.length === 1 ? "" : "s"}{p.disclosure_items.some((d) => d.derivative_id) ? ` (${p.disclosure_items.filter((d) => d.derivative_id).length} redacted)` : ""} · <span className={`custody-badge ${state === "Active" ? "" : "is-muted"}`}>{state}</span></div>
        <small>{p.purpose} · created by {who(p.created_by)} on {fmt(p.created_at)} · {state === "Active" ? `expires ${fmt(p.expires_at)}` : p.revoked_at ? `revoked ${fmt(p.revoked_at)}: ${p.revoke_reason}` : `expired ${fmt(p.expires_at)}`}</small>
        <div className="gov-actions"><button type="button" className="link-button" onClick={() => setOpenLog(openLog === p.id ? null : p.id)}>{log.length} access{log.length === 1 ? "" : "es"} logged</button>
          {canManage && state === "Active" && (revoking?.id === p.id ? <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); act(async () => { await revokeDisclosure(p.id, revoking.reason); setRevoking(null); return "Disclosure revoked. The link no longer works."; }, "Could not revoke."); }}><input required minLength={5} maxLength={2000} value={revoking.reason} onChange={(e) => setRevoking({ id: p.id, reason: e.target.value })} placeholder="Why it is revoked" aria-label="Reason for revoking" /><button className="custody-clear" type="submit" disabled={busy}>Revoke</button><button type="button" className="link-button" onClick={() => setRevoking(null)}>Cancel</button></form>
            : <button type="button" className="link-button" onClick={() => setRevoking({ id: p.id, reason: "" })}><Ban size={13} aria-hidden /> Revoke</button>)}</div>
        {openLog === p.id && (log.length ? <ol className="gov-log">{log.map((a) => <li key={a.id}>{fmt(a.created_at)} · {ACCESS_TEXT[a.action] ?? a.action}{a.evidence_id ? `: ${itemTitle(a.evidence_id)}` : ""}{a.ip ? ` · ${a.ip}` : ""}{a.user_agent ? ` · ${a.user_agent.slice(0, 80)}` : ""}</li>)}</ol> : <p className="gov-empty">The recipient has not opened the link yet.</p>)}
      </li>; })}</ul>}
    </div>

    <div className="gov-card">
      <div className="gov-card-top"><ShieldCheck size={18} aria-hidden /><div><span className="panel-kicker">Verification manifest</span><strong>Proof anyone can check offline</strong><small>A signed file listing each item's verified SHA-256 and its complete chain of custody. Courts, counsel or oversight bodies can check it, and the files, with the <a href="/evidence/verify">OpenPinna verifier</a> or the open command-line tool, without trusting OpenPinna.</small></div></div>
      {canExport ? <button type="button" className="custody-clear" disabled={busy} onClick={() => act(async () => { await downloadManifest(caseRecord); return "Manifest downloaded. The export was recorded in each item's history."; }, "Could not export the manifest.")}><FileDown size={14} aria-hidden /> Download signed manifest</button> : <p className="gov-empty">Investigators, auditors and admins can export manifests.</p>}
    </div>

    {isAdmin && <div className="gov-card">
      <div className="gov-card-top"><CalendarClock size={18} aria-hidden /><div><span className="panel-kicker">Your organization</span><strong>Retention schedules</strong><small>A schedule's length cannot be changed once created, so no retention date ever moves silently. To change a period, add a new schedule and retire the old one.</small></div></div>
      {policies.length ? <ul className="gov-list">{policies.map((p) => <li key={p.id} className={p.active ? "" : "is-muted"}><div><b>{p.name}</b> · {p.offence_category} · {policyLength(p)}{p.active ? "" : " · retired"}</div>{p.basis && <small>{p.basis}</small>}<div className="gov-actions"><button type="button" className="link-button" onClick={() => act(async () => { await setPolicyActive(p.id, !p.active); }, "Could not update the schedule.")}>{p.active ? "Retire" : "Offer again"}</button></div></li>)}</ul> : <p className="gov-empty">No schedules yet.</p>}
      {!policyForm.open ? <button type="button" className="custody-clear" onClick={() => setPolicyForm({ ...policyForm, open: true })}>Add a schedule</button>
        : <form className="gov-form" onSubmit={(e) => { e.preventDefault(); act(async () => {
          const days = policyForm.indefinite ? null : Number(policyForm.years || 0) * 365 + Number(policyForm.days || 0);
          if (days !== null && days < 1) throw new Error("Enter a length, or choose to keep indefinitely.");
          await addRetentionPolicy({ org_id: caseRecord.org_id, name: policyForm.name.trim(), offence_category: policyForm.offence_category.trim(), retention_days: days, basis: policyForm.basis.trim() || null });
          setPolicyForm({ open: false, name: "", offence_category: "", years: "", days: "", indefinite: false, basis: "" }); return "Schedule added.";
        }, "Could not add the schedule."); }}>
          <label>Name<input required maxLength={200} value={policyForm.name} onChange={(e) => setPolicyForm({ ...policyForm, name: e.target.value })} placeholder="e.g. Summary offences" /></label>
          <label>Offence category<input required maxLength={200} value={policyForm.offence_category} onChange={(e) => setPolicyForm({ ...policyForm, offence_category: e.target.value })} placeholder="e.g. Summary conviction" /></label>
          <label className="checkbox-label"><input type="checkbox" checked={policyForm.indefinite} onChange={(e) => setPolicyForm({ ...policyForm, indefinite: e.target.checked })} /> Keep indefinitely</label>
          {!policyForm.indefinite && <div className="gov-row"><label>Years after closure<input type="number" min={0} max={100} value={policyForm.years} onChange={(e) => setPolicyForm({ ...policyForm, years: e.target.value })} /></label><label>Plus days<input type="number" min={0} max={36500} value={policyForm.days} onChange={(e) => setPolicyForm({ ...policyForm, days: e.target.value })} /></label></div>}
          <label>Legal basis <span>(optional)</span><input maxLength={2000} value={policyForm.basis} onChange={(e) => setPolicyForm({ ...policyForm, basis: e.target.value })} placeholder="e.g. Records retention by-law, schedule 4.2" /></label>
          <div className="ws-form-actions"><button className="button button-dark" type="submit" disabled={busy}>Add schedule</button><button type="button" className="link-button" onClick={() => setPolicyForm({ ...policyForm, open: false })}>Cancel</button></div>
        </form>}
    </div>}
  </div>;
}
