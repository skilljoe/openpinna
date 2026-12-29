// Evidence System: request an account, and finish a password reset.
import { ResponsiveImage } from '@/components/ResponsiveImage';
import { Link, useLocation } from 'wouter';
import { ArrowLeft, ArrowUpRight, ShieldCheck, ArrowRight } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { Turnstile, submitForm } from '@/components/forms/Turnstile';
import { shake } from '@/lib/shake';
import { updatePassword } from '@/lib/evidenceApi';
import { SUPPORT_EMAIL } from '@/lib/site';

function PortalFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="portal-page">
    <header className="portal-header"><Link href="/" className="portal-brand"><ResponsiveImage name="logo" sizes="150px" alt="OpenPinna home" priority /></Link><nav aria-label="Evidence System"><Link href="/evidence">Sign in</Link><a href={`mailto:${SUPPORT_EMAIL}`}>Support <ArrowUpRight size={14} aria-hidden /></a></nav><Link href="/" className="portal-exit"><ArrowLeft size={15} aria-hidden /> Return to public site</Link></header>
    <main className="portal-main shell"><div className="portal-intro"><p className="eyebrow">Evidence System · Authorized workspace</p><h1>{title}</h1></div><div className="portal-login">{children}<div className="login-trust"><ShieldCheck size={17} aria-hidden /><span>Accounts are issued only to people a participating organization confirms are authorized. Every sign-in requires a second step.</span></div></div></main>
    <footer className="portal-footer shell"><span>© 2026 OpenPinna Evidence System</span><a href={`mailto:${SUPPORT_EMAIL}`}>Contact support</a></footer>
  </div>;
}

export function EvidenceRequestAccess() {
  const [form, setForm] = useState({ name: '', email: '', organization: '', role_title: '', reason: '', website: '' });
  const [token, setToken] = useState('');
  const [reset, setReset] = useState(0);
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState('');
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError(''); setState('sending');
    try { await submitForm('/api/access-request', { ...form, 'cf-turnstile-response': token }); setState('sent'); }
    catch (err) { setError(err instanceof Error ? err.message : 'Something went wrong.'); setState('idle'); setReset((n) => n + 1); }
  }

  return <PortalFrame title="Request access.">
    <div className="login-top"><div><p className="eyebrow">Authorized organizations only</p><h2>{state === 'sent' ? 'Request received' : 'Tell us who you are'}</h2></div></div>
    {state === 'sent'
      ? <p className="login-message rise-in" role="status">Thank you. We confirm every request with your organization before an account is created, usually within 3 business days. You'll get an invitation email from OpenPinna when it's ready.</p>
      : <form onSubmit={onSubmit} onInvalid={(e) => shake(e.target as Element)}>
        <label>Full name<input required autoComplete="name" value={form.name} onChange={set('name')} maxLength={200} /></label>
        <label>Work email<input required type="email" autoComplete="email" value={form.email} onChange={set('email')} maxLength={320} /></label>
        <label>Organization<input required autoComplete="organization" value={form.organization} onChange={set('organization')} maxLength={200} /></label>
        <label>Role or title<input autoComplete="organization-title" value={form.role_title} onChange={set('role_title')} maxLength={200} /></label>
        <label>Why do you need access?<textarea rows={3} value={form.reason} onChange={set('reason')} maxLength={2000} /></label>
        <label className="hp-field" aria-hidden="true" inert>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} /></label>
        <Turnstile onToken={setToken} resetKey={reset} />
        <button className={`button button-dark${state === 'sending' ? ' is-sending' : ''}`} type="submit" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Send request'} <ArrowRight size={16} aria-hidden /></button>
        {error && <p key={reset} className="login-message shake-in" role="alert">{error}</p>}
      </form>}
  </PortalFrame>;
}

export function EvidenceResetPassword() {
  const [, navigate] = useLocation();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError('');
    if (password.length < 12) return setError('Use at least 12 characters.');
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    try { await updatePassword(password); navigate('/evidence'); }
    catch (err) { setError(err instanceof Error ? err.message : 'Something went wrong.'); }
    finally { setBusy(false); }
  }

  return <PortalFrame title="Choose a new password.">
    <div className="login-top"><div><p className="eyebrow">Password reset</p><h2>New password</h2></div></div>
    <form onSubmit={onSubmit}>
      <label>New password<input required type="password" autoComplete="new-password" minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <label>Confirm password<input required type="password" autoComplete="new-password" minLength={12} value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
      <button className="button button-dark" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>
      {error && <p className="login-message" role="alert">{error}</p>}
    </form>
  </PortalFrame>;
}
