// Full-text search across transcripts (current versions), document text (including OCR), custody
// notes and item titles, in English and French, ignoring accents. The database returns only what the
// member may see; snippets are shown as text, with matches highlighted, never as HTML.
import { FileText, Languages, MessageSquare, Search, Tag } from "lucide-react";
import { useState } from "react";
import { formatClock, searchEvidence, snippetParts, type SearchHit } from "@/lib/reviewApi";

const SOURCE: Record<SearchHit["source"], { label: string; icon: typeof Search }> = {
  transcript: { label: "Transcript", icon: Languages }, document: { label: "Document", icon: FileText }, note: { label: "Custody note", icon: MessageSquare }, item: { label: "Item", icon: Tag },
};

export function CaseSearch({ caseId, onOpen }: { caseId: string; onOpen: (hit: SearchHit) => void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setBusy(true); setMessage("");
    try { const out = await searchEvidence(query.trim(), caseId, 100); setHits(out); if (out.length === 100) setMessage("Showing the 100 best matches. Add words to narrow the search."); }
    catch (err) { setMessage(err instanceof Error ? err.message : "Search is unavailable."); setHits(null); }
    finally { setBusy(false); }
  }

  return <div className="gov-card">
    <div className="gov-card-top"><Search size={18} aria-hidden /><div><span className="panel-kicker">Search this case</span><strong>Find words in transcripts, documents and notes</strong>
      <small>Searches English and French, ignoring accents and word endings (camion finds camions). Use quotes for an exact phrase, OR for either word, and a minus sign to leave a word out. Machine transcripts and OCR can mishear or misread, so a word that is not found may still be there.</small></div></div>
    <form className="ws-inline-form" role="search" onSubmit={run}>
      <label><span className="sr-only">Search words</span><input type="search" minLength={2} maxLength={500} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={'e.g. "blue truck" or camion'} /></label>
      <button className="custody-clear" type="submit" disabled={busy || query.trim().length < 2}><Search size={13} aria-hidden /> {busy ? "Searching…" : "Search"}</button>
    </form>
    {message && <p className="login-message" role="status">{message}</p>}
    {hits && (hits.length ? <ol className="rv-hits">{hits.map((h, i) => { const S = SOURCE[h.source]; return <li key={`${h.evidence_id}-${h.source}-${h.start_ms ?? h.page ?? h.chain_index ?? i}`}>
      <button type="button" onClick={() => onOpen(h)}>
        <span className="rv-hit-top"><S.icon size={13} aria-hidden /> <b>{h.evidence_title}</b> · {S.label}{h.start_ms != null ? ` at ${formatClock(h.start_ms / 1000)}` : ""}{h.page != null ? `, page ${h.page}` : ""}{h.chain_index != null ? `, event ${h.chain_index}` : ""}</span>
        <span className="rv-snippet">{snippetParts(h.snippet).map((p, j) => (p.hit ? <mark key={j}>{p.text}</mark> : <span key={j}>{p.text}</span>))}</span>
      </button>
    </li>; })}</ol> : <p className="gov-empty">No matches in this case.</p>)}
  </div>;
}
