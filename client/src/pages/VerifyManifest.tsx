// Public verifier (/evidence/verify). Checks an OpenPinna manifest in the browser: the Ed25519
// signature, every custody hash and link, and, for any files chosen, that their SHA-256 matches
// the verified value. Nothing is uploaded. The same checks run offline in tools/verify-manifest.ts.
import { ResponsiveImage } from '@/components/ResponsiveImage';
import { Link } from 'wouter';
import { CheckCircle2, FileCheck2, KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { MANIFEST_FORMATS, verifyManifest, type Manifest, type ManifestReport } from '../../../shared/custody.ts';
import { sha256OfFile } from '@/lib/evidenceUpload';

type Published = { alg: string; key_id: string; public_key: string } | null;
type FileRow = { name: string; size: number; sha256?: string; progress: number; matched?: string; error?: string };

export default function VerifyManifest() {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [manifestName, setManifestName] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [rows, setRows] = useState<FileRow[]>([]);
  const [report, setReport] = useState<ManifestReport | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [published, setPublished] = useState<Published | undefined>(undefined);

  useEffect(() => {
    let active = true;
    fetch('/api/evidence/signing-key', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((k) => { if (active) setPublished(k?.key_id ? k : null); }).catch(() => { if (active) setPublished(null); });
    return () => { active = false; };
  }, []);

  async function chooseManifest(file?: File) {
    setReport(null); setMessage('');
    if (!file) { setManifest(null); setManifestName(''); return; }
    try {
      const parsed = JSON.parse(await file.text());
      if (!MANIFEST_FORMATS.includes(parsed?.format)) throw new Error('This file is not an OpenPinna manifest.');
      setManifest(parsed); setManifestName(file.name);
    } catch (e) { setManifest(null); setManifestName(''); setMessage(e instanceof Error && e.message.startsWith('This file') ? e.message : 'That file is not valid JSON.'); }
  }

  async function run() {
    if (!manifest) return;
    setBusy(true); setMessage(''); setReport(null);
    const next: FileRow[] = files.map((f) => ({ name: f.name, size: f.size, progress: 0 }));
    setRows(next);
    const hashes: Record<string, string> = {};
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const sha = await sha256OfFile(f, (done, total) => setRows((r) => r.map((row, j) => (j === i ? { ...row, progress: total ? done / total : 1 } : row))));
        // Match by the name the recipient received first (a redacted copy has its own name), then by
        // fingerprint (a renamed copy still counts).
        const nameOf = (it: Manifest['items'][number]) => (it.disclosed_file?.kind === 'redacted' ? it.disclosed_file.filename : it.original_filename);
        const shaOf = (it: Manifest['items'][number]) => (it.disclosed_file?.kind === 'redacted' ? it.disclosed_file.sha256 : it.verified_sha256);
        const byName = manifest.items.find((it) => nameOf(it) === f.name && !hashes[it.evidence_id]);
        const byHash = manifest.items.find((it) => shaOf(it) === sha && !hashes[it.evidence_id]);
        const target = byName ?? byHash;
        if (target) hashes[target.evidence_id] = sha;
        next[i] = { ...next[i], sha256: sha, progress: 1, matched: target?.title, error: target ? undefined : 'Not listed in this manifest' };
        setRows([...next]);
      }
      setReport(await verifyManifest(manifest, hashes));
    } catch (e) { setMessage(e instanceof Error ? e.message : 'The check could not finish.'); }
    finally { setBusy(false); }
  }

  const keyNote = !report || report.signature !== 'valid' ? null
    : published === undefined ? 'Checking the key this site publishes…'
    : published === null ? `Signed with key ${report.key_id}. This site does not publish a signing key right now, so confirm the key id with the organization that sent the manifest.`
    : published.key_id === report.key_id ? `Signed with key ${report.key_id}, the key this OpenPinna deployment publishes.`
    : `Signed with key ${report.key_id}, which is NOT the key this site publishes (${published.key_id}). Confirm it with the sender.`;

  return <div className="portal-page">
    <header className="portal-header"><Link href="/" className="portal-brand"><ResponsiveImage name="logo" sizes="150px" alt="OpenPinna home" priority /></Link><span className="disclose-tag"><ShieldCheck size={14} aria-hidden /> Manifest verifier</span></header>
    <main className="shell disclose-main">
      <section className="custody-card" aria-labelledby="verify-title">
        <p className="eyebrow">Independent check</p>
        <h1 id="verify-title" className="disclose-title">Verify an evidence manifest</h1>
        <p className="disclose-help">Choose a manifest exported from OpenPinna and, if you have them, the files it lists. This page checks the signature, recomputes every custody hash and fingerprints each file on your device. Nothing leaves your computer.</p>
        <div className="gov-form">
          <label>Manifest (.json)<input type="file" accept="application/json,.json" onChange={(e) => chooseManifest(e.target.files?.[0])} /></label>
          <label>Evidence files <span>(optional)</span><input type="file" multiple onChange={(e) => { setFiles(Array.from(e.target.files ?? [])); setReport(null); setRows([]); }} /></label>
          <button type="button" className="button button-dark" disabled={!manifest || busy} onClick={run}><FileCheck2 size={15} aria-hidden /> {busy ? 'Checking…' : 'Verify'}</button>
        </div>
        {manifestName && manifest && <p className="disclose-help">{manifestName}: {manifest.items?.length ?? 0} item{manifest.items?.length === 1 ? '' : 's'}{manifest.case ? `, case ${manifest.case.case_number}` : ''}{manifest.organization ? `, ${manifest.organization}` : ''}, generated {manifest.generated_at}.</p>}
        {message && <p className="login-message" role="status">{message}</p>}
        {rows.length > 0 && <ul className="gov-list">{rows.map((r) => <li key={r.name} className={r.error ? 'is-muted' : ''}><div><b>{r.name}</b>{r.matched ? ` · matched to "${r.matched}"` : ''}{r.error ? ` · ${r.error}` : ''}</div>{r.sha256 ? <code className="custody-hash">SHA-256 {r.sha256}</code> : <small>Fingerprinting… {Math.floor(r.progress * 100)}%</small>}</li>)}</ul>}
      </section>

      {report && <section className="custody-card" aria-labelledby="result-title" role="status">
        <div className={`verify-verdict ${report.ok ? '' : 'is-broken'}`}>{report.ok ? <CheckCircle2 size={22} aria-hidden /> : <ShieldAlert size={22} aria-hidden />}<div><strong id="result-title">{report.ok ? 'Every check passed' : 'Some checks failed'}</strong><small>{report.signature === 'valid' ? 'Signature valid.' : report.signature === 'unsigned' ? 'This manifest is not signed, so only the custody hashes and files could be checked.' : 'Signature invalid.'}</small></div></div>
        {keyNote && <p className="disclose-help"><KeyRound size={14} aria-hidden /> {keyNote}</p>}
        {report.problems.map((p) => <p key={p} className="gov-note">{p}</p>)}
        <ul className="gov-list">{report.items.map((it) => <li key={it.evidence_id} className={it.problems.length ? 'verify-bad' : ''}>
          <div><b>{it.title}</b>{it.filename ? ` · ${it.filename}` : ''}{it.disclosed === 'redacted' ? ' · redacted copy' : ''}</div>
          <small>{it.events} custody event{it.events === 1 ? '' : 's'} · chain {it.chain_intact ? 'intact' : 'BROKEN'} · file {it.file === 'match' ? 'matches' : it.file === 'differs' ? 'DIFFERS' : 'not checked'}{it.expected_sha256 ? ` · expected SHA-256 ${it.expected_sha256}` : ''}</small>
          {it.problems.map((p) => <small key={p} className="gov-error">{p}</small>)}
        </li>)}</ul>
      </section>}

      <section className="custody-card" aria-labelledby="offline-title">
        <div className="gov-card-top"><ShieldCheck size={18} aria-hidden /><div><span className="panel-kicker">Offline</span><strong id="offline-title">Check without this website</strong><small>The same checks run from the open-source command-line tool in the OpenPinna repository: <code>node --experimental-strip-types tools/verify-manifest.ts manifest.json files/ --key-id &lt;id&gt;</code>. Manifests are signed with Ed25519 over canonical JSON, and custody hashes are SHA-256, so any developer can write an independent checker.</small></div></div>
      </section>
    </main>
    <footer className="portal-footer shell"><span>© 2026 OpenPinna Evidence System</span><Link href="/security">Security</Link></footer>
  </div>;
}
