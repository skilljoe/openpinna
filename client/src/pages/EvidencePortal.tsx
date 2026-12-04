// Evidence System entry: invite-only sign-in with a required second step (TOTP).
// Access is enforced by Supabase Auth and database row-level security, not by this page.
import { ResponsiveImage } from '@/components/ResponsiveImage';
import { Link, useLocation } from 'wouter';
import { ArrowLeft, ArrowUpRight, KeyRound, LockKeyhole, ShieldCheck, ArrowRight } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { evidenceConfigured, hasVerifiedSession, nextMfaStep, requestPasswordReset, signIn, verifyCode, type SignInResult } from '@/lib/evidenceApi';
import { SUPPORT_EMAIL } from '@/lib/site';

type Stage =
  | { name: 'password' }
  | { name: 'reset' }
  | { name: 'verify'; factorId: string }
  | { name: 'enroll'; factorId: string; qrCode: string; secret: string };

export default function EvidencePortal() {
  const [, navigate] = useLocation();
  const [stage, setStage] = useState<Stage>({ name: 'password' });
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const connected = evidenceConfigured();

  useEffect(() => {
    let active = true;
    hasVerifiedSession().then((ok) => { if (active && ok) navigate('/evidence/workspace'); }).catch(() => undefined);
    return () => { active = false; };
  }, [navigate]);

  async function run(task: () => Promise<void>) {
    setMessage(''); setNotice(''); setBusy(true);
    try { await task(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Something went wrong. Please try again.'); } finally { setBusy(false); }
  }

  function after(result: SignInResult) {
    if (result.step === 'done') navigate('/evidence/workspace');
    else if (result.step === 'verify') { setCode(''); setStage({ name: 'verify', factorId: result.factorId }); }
    else { setCode(''); setStage({ name: 'enroll', factorId: result.factorId, qrCode: result.qrCode, secret: result.secret }); }
  }

  const handlePassword = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); run(async () => after(await signIn(email, password))); };
  const handleCode = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (stage.name !== 'verify' && stage.name !== 'enroll') return;
    run(async () => { await verifyCode(stage.factorId, code); after(await nextMfaStep()); });
  };
  const handleReset = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    run(async () => { await requestPasswordReset(email); setNotice('If that address has an account, a reset link is on its way.'); setStage({ name: 'password' }); });
  };

  return <div className="portal-page">
    <header className="portal-header"><Link href="/" className="portal-brand"><ResponsiveImage name="logo" sizes="150px" alt="OpenPinna home" priority /></Link><nav aria-label="Evidence System"><a href="#security">Security</a><a href="#access">Access</a><a href={`mailto:${SUPPORT_EMAIL}`}>Support <ArrowUpRight size={14} aria-hidden /></a></nav><Link href="/" className="portal-exit"><ArrowLeft size={15} aria-hidden /> Return to public site</Link></header>
    <main className="portal-main shell" id="access">
      <div className="portal-intro"><p className="eyebrow">Evidence System · Authorized workspace</p><h1>Keep guidance<br /><em>close to the moment.</em></h1><p>Authorized teams use the Evidence System to access approved reference knowledge, review case context, and keep a clear line between what is known, what is reported, and what still needs human review.</p><div className="portal-evidence-strip"><span>ACCESS STATE</span><strong>Invite-only access</strong><small>Two-step sign-in · organization isolation · audited access</small></div><div className="portal-status"><span className="status-pulse" /> {connected ? 'Accounts are issued by invitation to authorized organizations' : 'Pilot workspace: accounts open to approved organizations soon'}</div></div>
      <div className="portal-login">
        <div className="login-top"><div className="lock-mark">{stage.name === 'password' || stage.name === 'reset' ? <LockKeyhole size={20} aria-hidden /> : <KeyRound size={20} aria-hidden />}</div><div><p className="eyebrow">Authorized access</p><h2>{stage.name === 'enroll' ? 'Set up two-step sign-in' : stage.name === 'verify' ? 'Enter your code' : stage.name === 'reset' ? 'Reset your password' : 'Sign in'}</h2></div></div>

        {stage.name === 'password' && <form onSubmit={handlePassword}>
          <label>Email address<input required type="email" autoComplete="username" placeholder="you@organization.org" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>Password<input required type="password" autoComplete="current-password" placeholder="Enter your password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <div className="login-options"><button type="button" className="link-button" onClick={() => { setMessage(''); setStage({ name: 'reset' }); }}>Forgot password?</button><Link href="/evidence/request">Request access</Link></div>
          <button className="button button-dark" type="submit" disabled={busy || !connected}>{busy ? 'Signing in…' : 'Continue'} <ArrowRight size={16} aria-hidden /></button>
        </form>}

        {stage.name === 'reset' && <form onSubmit={handleReset}>
          <label>Email address<input required type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <div className="login-options"><button type="button" className="link-button" onClick={() => setStage({ name: 'password' })}>Back to sign in</button></div>
          <button className="button button-dark" type="submit" disabled={busy || !connected}>{busy ? 'Sending…' : 'Send reset link'}</button>
        </form>}

        {stage.name === 'enroll' && <div className="mfa-enroll">
          <p>Scan this code with an authenticator app (such as 1Password, Google Authenticator or Microsoft Authenticator), then enter the 6-digit code it shows.</p>
          <img className="mfa-qr" src={stage.qrCode} alt="QR code for your authenticator app" width={176} height={176} />
          <p className="mfa-secret">Can't scan? Enter this key: <code>{stage.secret}</code></p>
        </div>}

        {(stage.name === 'verify' || stage.name === 'enroll') && <form onSubmit={handleCode}>
          <label>6-digit code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} autoFocus /></label>
          <button className="button button-dark" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Enter Evidence System'} <ArrowRight size={16} aria-hidden /></button>
        </form>}

        {message && <p className="login-message" role="alert">{message}</p>}
        {notice && <p className="login-message" role="status">{notice}</p>}
        {!connected && <p className="login-message" role="status">Sign-in opens once your organization's accounts are issued. <Link href="/evidence/request">Request access</Link>.</p>}
        <div className="login-trust"><ShieldCheck size={17} aria-hidden /><span>Use this portal only for authorized work. Do not upload material until your organization has confirmed the approved channel. OpenPinna provides informational guidance from approved sources; official policy, applicable law, and human judgment remain essential.</span></div>
      </div>
    </main>
    <section className="portal-bottom" id="security"><div className="shell portal-bottom-grid"><div><p className="eyebrow">A separate layer by design</p><h2>Public accountability and private evidence should not share a front door.</h2></div><p>The public OpenPinna site explains the platform and its evidence boundaries. The Evidence System is invite-only, requires two-step sign-in, keeps each organization's records separate, and records every access in a tamper-evident chain of custody. <Link href="/security">How we protect it</Link>.</p></div></section>
    <footer className="portal-footer shell"><span>© 2026 OpenPinna Evidence System</span><a href={`mailto:${SUPPORT_EMAIL}`}>Contact support</a></footer>
  </div>;
}
