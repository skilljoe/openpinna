// Evidence System workspace. Shows only what the database lets this member read
// (their organizations, after two-step sign-in), and verifies each custody hash in the browser.
import { ResponsiveImage } from '@/components/ResponsiveImage';
import { AlertTriangle, ArrowLeft, Check, CheckCircle2, Clock3, FileCheck2, FileText, Filter, LogOut, PlayCircle, Search, ShieldAlert, ShieldCheck, Sparkles, TriangleAlert, Video, X } from "lucide-react";
import { Link, useLocation } from "wouter";
import { useCallback, useEffect, useMemo, useState } from "react";
import { actorNames, custodyFor, hasVerifiedSession, listEvidence, recordView, signOut, verifyChain, type CustodyEntry, type EvidenceItem, type LinkCheck } from "@/lib/evidenceApi";
import { SUPPORT_EMAIL } from "@/lib/site";

// Illustrative preview of the review tools that are still being built. Never real case data.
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
const formatTimestamp = (value: string) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
const shortHash = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;

export default function EvidenceWorkspace() {
  const [, navigate] = useLocation();
  const [status, setStatus] = useState("Checking authorized access…");
  const [ready, setReady] = useState(false);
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
  const [selectedVideoId, setSelectedVideoId] = useState("preview");
  const [triggerStates, setTriggerStates] = useState<Record<string, TriggerState>>({});

  useEffect(() => {
    let active = true;
    (async () => {
      if (!(await hasVerifiedSession())) { if (active) navigate("/evidence"); return; }
      const list = await listEvidence();
      if (!active) return;
      setItems(list); setReady(true);
      setStatus(list.length ? `${list.length} evidence item${list.length === 1 ? "" : "s"} in your organization` : "Connected. No evidence items have been added for your organization yet.");
    })().catch((error) => { if (active) setStatus(error instanceof Error ? error.message : "The evidence service is unavailable."); });
    return () => { active = false; };
  }, [navigate]);

  const loadCustody = useCallback(async (item: EvidenceItem) => {
    setTimelineStatus("Loading custody history…");
    const history = await custodyFor(item.id);
    const [verified, people] = await Promise.all([verifyChain(history), actorNames(history.map((e) => e.actor_id ?? ""))]);
    setEntries(history); setChecks(verified); setNames(people);
    const intact = verified.every((c) => c.linked && c.hashMatches);
    setTimelineStatus(!history.length ? "No custody events are recorded for this item." : intact ? `All ${history.length} hashes verified in your browser` : "Integrity check failed. Contact your administrator.");
  }, []);

  async function openItem(item: EvidenceItem) {
    setSelected(item); clearFilters();
    try { await recordView(item); await loadCustody(item); }
    catch (error) { setTimelineStatus(error instanceof Error ? error.message : "Could not load the custody history."); }
  }

  async function logout() { await signOut().catch(() => undefined); navigate("/evidence"); }

  const actorLabel = (id: string | null) => (id ? names[id] ?? `Member ${id.slice(0, 8)}` : "Unknown actor");
  const actions = useMemo(() => Array.from(new Set(entries.map((e) => e.action))).sort(), [entries]);
  const actors = useMemo(() => Array.from(new Set(entries.map((e) => e.actor_id).filter((a): a is string => Boolean(a)))).sort(), [entries]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.map((entry, i) => ({ entry, check: checks[i] })).filter(({ entry }) => {
      const searchable = [entry.action, entry.note, entry.actor_id, entry.actor_id ? names[entry.actor_id] : "", entry.hash_signature, String(entry.sequence)].filter(Boolean).join(" ").toLowerCase();
      const localDate = new Date(entry.created_at).toLocaleDateString("en-CA");
      return (!q || searchable.includes(q)) && (actionFilter === "ALL" || entry.action === actionFilter) && (actorFilter === "ALL" || entry.actor_id === actorFilter) && (!dateFilter || localDate === dateFilter);
    });
  }, [entries, checks, names, query, actionFilter, actorFilter, dateFilter]);
  const hasFilters = Boolean(query || actionFilter !== "ALL" || actorFilter !== "ALL" || dateFilter);
  function clearFilters() { setQuery(""); setActionFilter("ALL"); setActorFilter("ALL"); setDateFilter(""); }
  const chainIntact = checks.length > 0 && checks.every((c) => c.linked && c.hashMatches);

  const selectedVideo = previewVideos.find((v) => v.id === selectedVideoId) || previewVideos[0];
  function selectVideo(id: string) { setSelectedVideoId(id); setTriggerStates({}); }
  function setTriggerState(title: string, state: TriggerState) { setTriggerStates((current) => ({ ...current, [title]: state })); }

  return <div className="portal-page">
    <header className="portal-header"><Link href="/" className="portal-brand"><ResponsiveImage name="logo" sizes="150px" alt="OpenPinna home" priority /></Link><nav aria-label="Workspace"><a href="#workspace">Evidence</a><a href="#custody">Custody</a><a href={`mailto:${SUPPORT_EMAIL}`}>Support</a></nav><button className="portal-exit" type="button" onClick={logout}><LogOut size={15} aria-hidden /> Sign out</button></header>

    <main className="portal-main shell" id="workspace">
      <div className="portal-intro"><p className="eyebrow">Evidence System · Authorized workspace</p><h1>Context for<br /><em>human judgment.</em></h1><p>Review your organization's evidence and follow each item's history from intake through every authorized access. The database decides what you can see; this page only shows it.</p><div className="portal-status" role="status"><span className="status-pulse" /> {status}</div></div>
      <section className="portal-login" aria-labelledby="items-heading">
        <div className="login-top"><div className="lock-mark"><ShieldCheck size={20} aria-hidden /></div><div><p className="eyebrow">Your organization</p><h2 id="items-heading">Evidence items</h2></div></div>
        {items.length ? <ul className="evidence-list">{items.map((item) => <li key={item.id}><button type="button" className={`evidence-item ${selected?.id === item.id ? "is-selected" : ""}`} aria-pressed={selected?.id === item.id} onClick={() => openItem(item)}><strong>{item.title}</strong><small>Added {formatTimestamp(item.created_at)}</small><code title={item.sha256}>SHA-256 {shortHash(item.sha256)}</code></button></li>)}</ul>
          : <p className="login-message">{ready ? "When your organization adds evidence, it will appear here. Opening an item records your view in its custody history." : "Waiting for the evidence service."}</p>}
        <Link href="/" className="button button-dark"><ArrowLeft size={16} aria-hidden /> Return to public site</Link>
        <div className="login-trust"><ShieldCheck size={17} aria-hidden /><span>Only use this workspace for authorized work. Applicable policy, law, and human review remain essential.</span></div>
      </section>
    </main>

    <section className="custody-section shell" id="custody" aria-labelledby="custody-heading">
      <div className="custody-heading"><div><p className="eyebrow">Chain of custody</p><h2 id="custody-heading">Evidence history, in sequence.</h2></div><span className={`custody-status ${checks.length && !chainIntact ? "is-broken" : ""}`} role="status">{checks.length && !chainIntact ? <ShieldAlert size={15} aria-hidden /> : <CheckCircle2 size={15} aria-hidden />} {timelineStatus}</span></div>
      <div className="custody-card">
        <div className="custody-card-top"><div><span className="panel-kicker">Evidence item</span><strong>{selected ? selected.title : "No item selected"}</strong>{selected && <code className="custody-hash" title={selected.sha256}>File SHA-256 {selected.sha256}</code>}</div>{checks.length > 0 && <span className={`custody-badge ${chainIntact ? "" : "is-broken"}`}>{chainIntact ? "Chain intact" : "Chain broken"}</span>}</div>
        <div className="custody-filters" role="search" aria-label="Filter custody history"><label className="custody-search"><Search size={16} aria-hidden /><span className="sr-only">Search evidence history</span><input type="search" placeholder="Search action, person, note, signature…" value={query} onChange={(e) => setQuery(e.target.value)} disabled={!entries.length} /></label><label><span className="sr-only">Filter by action</span><select value={actionFilter} onChange={(e) => setActionFilter(e.target.value)} disabled={!entries.length}><option value="ALL">All actions</option>{actions.map((a) => <option key={a} value={a}>{a.replaceAll("_", " ").toLowerCase()}</option>)}</select></label><label><span className="sr-only">Filter by person</span><select value={actorFilter} onChange={(e) => setActorFilter(e.target.value)} disabled={!entries.length}><option value="ALL">Everyone</option>{actors.map((a) => <option key={a} value={a}>{actorLabel(a)}</option>)}</select></label><label className="custody-date"><span className="sr-only">Filter by date</span><input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} disabled={!entries.length} /></label>{hasFilters && <button className="custody-clear" type="button" onClick={clearFilters}><X size={14} aria-hidden /> Clear</button>}</div>
        <div className="custody-results"><span><Filter size={14} aria-hidden /> Showing {filtered.length} of {entries.length} events</span>{hasFilters && <strong>Filters active</strong>}</div>
        {filtered.length ? <ol className="custody-timeline">{filtered.map(({ entry, check }) => { const ok = check?.linked && check?.hashMatches; return <li key={`${entry.sequence}-${entry.hash_signature}`}><div className={`custody-node ${ok ? "" : "is-broken"}`}>{ok ? <FileCheck2 size={16} aria-hidden /> : <ShieldAlert size={16} aria-hidden />}</div><div className="custody-event"><div className="custody-event-top"><strong>{entry.action.replaceAll("_", " ").toLowerCase()}</strong><time dateTime={entry.created_at}><Clock3 size={13} aria-hidden /> {formatTimestamp(entry.created_at)}</time></div><p>By <b>{actorLabel(entry.actor_id)}</b>{entry.note ? ` · ${entry.note}` : ""}</p><small>Sequence {entry.sequence} · signature {shortHash(entry.hash_signature)} · {ok ? "verified" : !check?.linked ? "does not link to the previous event" : "hash does not match its contents"}</small></div></li>; })}</ol>
          : <p className="login-message">{entries.length ? "No custody events match the selected filters." : timelineStatus}</p>}
      </div>
    </section>

    <section className="review-section shell" id="review" aria-labelledby="review-heading">
      <div className="review-heading"><div><p className="eyebrow">Coming next · illustrative preview</p><h2 id="review-heading">Select an item. See the context.</h2></div><span className="preview-label"><Video size={14} aria-hidden /> Sample data, not real cases</span></div>
      <div className="review-grid"><div className="video-list">{previewVideos.map((video) => <button className={`video-item ${selectedVideo.id === video.id ? "is-selected" : ""}`} key={video.id} type="button" aria-pressed={selectedVideo.id === video.id} onClick={() => selectVideo(video.id)}><span className="video-thumb"><PlayCircle size={22} aria-hidden /><small>{video.duration}</small></span><span className="video-copy"><strong>{video.title}</strong><small>{video.caseName} · {video.timestamp}</small><em>{video.status}</em></span></button>)}</div><div className="transcript-panel"><div className="transcript-top"><div><span className="panel-kicker">Sample item</span><h3>{selectedVideo.title}</h3><p>{selectedVideo.caseName} · {selectedVideo.timestamp}</p></div><span className="custody-badge">{selectedVideo.status}</span></div><div className="transcript-body"><div className="transcript-label"><FileText size={15} aria-hidden /> Transcript sample</div><pre>{selectedVideo.transcript}</pre></div><p className="filler-note">Sample transcript. Transcription, speaker separation and confidence review will come from the evidence service, and every interpretation stays with authorized people.</p></div></div>
      <div className="trigger-heading"><div><p className="eyebrow">Automatic prompts · illustrative preview</p><h3>Signals that bring the next step forward.</h3></div><span>Sample data</span></div>
      <div className="trigger-grid">{previewTriggers.map((trigger) => { const Icon = trigger.icon; const state = triggerStates[trigger.title] || "open"; return <article className={`trigger-card trigger-${trigger.tone} trigger-state-${state}`} key={trigger.title}><div className="trigger-card-icon"><Icon size={18} aria-hidden /><span className="trigger-state-label">{state === "open" ? "Needs attention" : state}</span></div><span>{trigger.label}</span><h4>{trigger.title}</h4><p>{trigger.detail}</p><div className="trigger-actions">{state === "open" ? <><button type="button" onClick={() => setTriggerState(trigger.title, "reviewed")}><Check size={14} aria-hidden /> Review</button><button type="button" onClick={() => setTriggerState(trigger.title, "dismissed")}><X size={14} aria-hidden /> Dismiss</button><button type="button" onClick={() => setTriggerState(trigger.title, "escalated")}><TriangleAlert size={14} aria-hidden /> Escalate</button></> : <button className="trigger-reset" type="button" onClick={() => setTriggerState(trigger.title, "open")}>Reopen</button>}</div></article>; })}</div>
    </section>

    <footer className="portal-footer shell"><span>© 2026 OpenPinna Evidence System</span><button type="button" onClick={logout}>Sign out</button></footer>
  </div>;
}
