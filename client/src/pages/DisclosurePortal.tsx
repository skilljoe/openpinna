// Disclosure recipient page (/evidence/disclose#<token>). No account: the private link is the
// authority, and the token stays after "#" so it is never sent in a request line, a log or a
// Referer. Recipients get exact originals (a watermark on a file would change its SHA-256 and
// break verification), so the watermark is drawn over this page instead, naming the recipient.
// Every open, view and download is logged by the evidence service and written to each item's
// chain of custody.
import { ResponsiveImage } from '@/components/ResponsiveImage';
import { Link } from 'wouter';
import { Download, Eye, FileDown, LockKeyhole, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

type Item = { evidence_id: string; title: string; original_filename: string | null; mime_type: string | null; kind: string | null; size_bytes: number | null; sha256: string | null; status: string; redacted?: boolean };
type Package = { id: string; title: string; recipient_name: string; recipient_org: string | null; purpose: string; organization: string | null; case_number: string | null; created_at: string; expires_at: string; items: Item[] };
type Preview = { url: string; mimeType: string | null; title: string; sha256: string; redacted: boolean };

const fmt = (value: string) => new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
const formatBytes = (n?: number | null) => {
  if (n == null) return 'Unknown size';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${i ? v.toFixed(1) : v} ${units[i]}`;
};

async function call<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`/api/disclosure/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), referrerPolicy: 'no-referrer', cache: 'no-store' });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof out.error === 'string' ? out.error : 'The disclosure service is unavailable. Please try again.');
  return out as T;
}

function saveJson(value: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function DisclosurePortal() {
  const [token] = useState(() => (typeof window === 'undefined' ? '' : decodeURIComponent(window.location.hash.slice(1))));
  const [pkg, setPkg] = useState<Package | null>(null);
  const [status, setStatus] = useState('Opening the disclosure package…');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [openedAt] = useState(() => new Date().toISOString());

  useEffect(() => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) { setStatus('This link is incomplete. Open the full link you were sent, including everything after the # sign.'); return; }
    let active = true;
    call<Package>('open', { token }).then((p) => { if (active) { setPkg(p); setStatus(''); } }).catch((e) => { if (active) setStatus(e instanceof Error ? e.message : 'The package could not be opened.'); });
    return () => { active = false; };
  }, [token]);

  const watermark = useMemo(() => pkg ? `Disclosed to ${pkg.recipient_name}${pkg.recipient_org ? `, ${pkg.recipient_org}` : ''} · package ${pkg.id.slice(0, 8)} · opened ${fmt(openedAt)}` : '', [pkg, openedAt]);

  async function access(item: Item, action: 'VIEW' | 'DOWNLOAD') {
    setMessage(''); setBusy(true);
    try {
      const out = await call<{ url: string; sha256: string; mimeType: string | null }>('file', { token, evidenceId: item.evidence_id, action });
      if (action === 'VIEW') setPreview({ url: out.url, mimeType: out.mimeType, title: item.title, sha256: out.sha256, redacted: Boolean(item.redacted) });
      else {
        const a = document.createElement('a'); a.href = out.url; a.rel = 'noopener noreferrer'; document.body.appendChild(a); a.click(); a.remove();
        setMessage(`Download started for ${item.original_filename ?? item.title}. Its SHA-256 must be ${out.sha256}.`);
      }
    } catch (e) { setMessage(e instanceof Error ? e.message : 'The file could not be opened.'); }
    finally { setBusy(false); }
  }

  async function manifest() {
    if (!pkg) return;
    setMessage(''); setBusy(true);
    try {
      saveJson(await call('manifest', { token }), `openpinna-disclosure-${pkg.id.slice(0, 8)}.json`);
      setMessage('Manifest downloaded. Check it, and the files, with the verifier described below.');
    } catch (e) { setMessage(e instanceof Error ? e.message : 'The manifest could not be downloaded.'); }
    finally { setBusy(false); }
  }

  return <div className="portal-page disclose-page">
    {pkg && <div className="disclose-watermark" aria-hidden>{Array.from({ length: 40 }, (_, i) => <span key={i}>{watermark}</span>)}</div>}
    <header className="portal-header"><Link href="/" className="portal-brand"><ResponsiveImage name="logo" sizes="150px" alt="OpenPinna home" priority /></Link><span className="disclose-tag"><LockKeyhole size={14} aria-hidden /> Secure disclosure</span></header>

    <main className="shell disclose-main">
      {!pkg ? <div className="custody-card"><p className="eyebrow">Evidence disclosure</p><h1 className="disclose-title">Disclosure package</h1><p className="login-message" role="status">{status}</p>
        <p className="disclose-help">Links expire on the date set by the sender and can be revoked. If you need access again, contact the person who sent you the link.</p></div>
      : <>
        <section className="custody-card disclose-summary" aria-labelledby="pkg-title">
          <p className="eyebrow">{pkg.organization ?? 'Evidence disclosure'}{pkg.case_number ? ` · case ${pkg.case_number}` : ''}</p>
          <h1 id="pkg-title" className="disclose-title">{pkg.title}</h1>
          <dl className="disclose-facts">
            <div><dt>Disclosed to</dt><dd>{pkg.recipient_name}{pkg.recipient_org ? `, ${pkg.recipient_org}` : ''}</dd></div>
            <div><dt>Purpose</dt><dd>{pkg.purpose}</dd></div>
            <div><dt>Created</dt><dd>{fmt(pkg.created_at)}</dd></div>
            <div><dt>Link expires</dt><dd>{fmt(pkg.expires_at)}</dd></div>
          </dl>
          <p className="disclose-help">This link was issued to you personally. Every open, view and download is recorded with the time and network address, and written to each item's chain of custody. Please do not forward it.</p>
        </section>

        <section className="custody-card" aria-labelledby="items-heading">
          <div className="gov-card-top"><FileDown size={18} aria-hidden /><div><span className="panel-kicker">Items</span><strong id="items-heading">{pkg.items.length} file{pkg.items.length === 1 ? '' : 's'}{pkg.items.some((i) => i.redacted) ? `, ${pkg.items.filter((i) => i.redacted).length} redacted` : ''}</strong><small>Originals are exact copies of the stored files; the SHA-256 next to each is the fingerprint the evidence service verified when it was stored. A redacted copy is a new file made from a verified original with some areas blacked out or sounds removed; the manifest lists the original's fingerprint, the copy's, and exactly what was removed.</small></div></div>
          <ul className="gov-list disclose-items">{pkg.items.map((item) => <li key={item.evidence_id}>
            <div><b>{item.title}</b>{item.redacted ? <> · <span className="ws-status is-verifying">Redacted copy</span></> : null}{item.original_filename && item.original_filename !== item.title ? ` · ${item.original_filename}` : ''} · {formatBytes(item.size_bytes)}{item.mime_type ? ` · ${item.mime_type}` : ''}</div>
            {item.sha256 && <code className="custody-hash" title={item.sha256}>SHA-256 {item.sha256}</code>}
            {item.status === 'verified' ? <div className="gov-actions">
              <button type="button" className="custody-clear" disabled={busy} onClick={() => access(item, 'VIEW')}><Eye size={14} aria-hidden /> View</button>
              <button type="button" className="custody-clear" disabled={busy} onClick={() => access(item, 'DOWNLOAD')}><Download size={14} aria-hidden /> {item.redacted ? 'Download redacted copy' : 'Download original'}</button>
            </div> : <small>This item is no longer available.</small>}
          </li>)}</ul>
          {message && <p className="login-message" role="status">{message}</p>}
          {preview && <div className="ws-preview disclose-preview"><div className="ws-preview-top"><strong>{preview.title}</strong><button type="button" className="link-button" onClick={() => setPreview(null)}>Close</button></div>
            <div className="disclose-preview-media">
              {preview.mimeType?.startsWith('video/') ? <video controls src={preview.url} /> : preview.mimeType?.startsWith('audio/') ? <audio controls src={preview.url} /> : preview.mimeType?.startsWith('image/') ? <img src={preview.url} alt={preview.title} /> : <p><a href={preview.url} target="_blank" rel="noopener noreferrer">Open the file in a new tab</a> (the link works for 5 minutes).</p>}
              <span className="disclose-preview-mark" aria-hidden>{watermark}</span>
            </div>
            <small>Showing the {preview.redacted ? 'redacted copy' : 'stored original'} whose SHA-256 is {preview.sha256}. This view was recorded.</small></div>}
        </section>

        <section className="custody-card" aria-labelledby="verify-heading">
          <div className="gov-card-top"><ShieldCheck size={18} aria-hidden /><div><span className="panel-kicker">Check it yourself</span><strong id="verify-heading">Verify the files without trusting anyone</strong><small>The manifest is a signed file listing each item's SHA-256 and its full chain of custody. Anyone can check it offline.</small></div></div>
          <ol className="disclose-steps">
            <li>Download the manifest and the original files.</li>
            <li>Open the <a href="/evidence/verify" target="_blank" rel="noopener">OpenPinna verifier</a>, choose the manifest and the files. Nothing is uploaded: the check runs in your browser.</li>
            <li>Or run the open-source command-line check: <code>node --experimental-strip-types tools/verify-manifest.ts manifest.json files/</code>. Any SHA-256 tool can confirm a single file's fingerprint as well.</li>
          </ol>
          <button type="button" className="button button-dark" disabled={busy} onClick={manifest}><FileDown size={15} aria-hidden /> Download signed manifest</button>
        </section>
      </>}
    </main>
    <footer className="portal-footer shell"><span>© 2026 OpenPinna Evidence System</span><Link href="/security">Security</Link></footer>
  </div>;
}
