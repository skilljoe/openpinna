// Pilot and general inquiries. Posts to /api/contact (functions/api/contact.ts), which checks
// Turnstile and the honeypot, stores the inquiry in Supabase and emails the team.
import { FormEvent, useState } from 'react';
import { Check, Send } from 'lucide-react';
import { Link } from 'wouter';
import { Turnstile, submitForm } from '@/components/forms/Turnstile';
import { shake } from '@/lib/shake';

const empty = { name: '', email: '', organization: '', phone: '', message: '', website: '' };

export function ContactForm() {
  const [form, setForm] = useState(empty);
  const [token, setToken] = useState('');
  const [reset, setReset] = useState(0);
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState('');
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError(''); setState('sending');
    try { await submitForm('/api/contact', { ...form, 'cf-turnstile-response': token }); setState('sent'); setForm(empty); }
    catch (err) { setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.'); setState('idle'); setReset((n) => n + 1); }
  }

  if (state === 'sent') return <div className="form-success" role="status">
    <div className="success-icon"><Check size={21} aria-hidden /></div>
    <h3>Thank you. Your message reached us.</h3>
    <p>Someone from OpenPinna will reply to the email you gave, usually within two business days. If this is a sensitive matter, say so in your reply and we will arrange a secure channel.</p>
    <button className="text-link" type="button" onClick={() => { setState('idle'); setReset((n) => n + 1); }}>Send another message</button>
  </div>;

  return <form onSubmit={onSubmit} onInvalid={(e) => shake(e.target as Element)}>
    <div className="form-row">
      <label>Name<input required name="name" autoComplete="name" maxLength={200} value={form.name} onChange={set('name')} /></label>
      <label>Email<input required type="email" name="email" autoComplete="email" maxLength={320} value={form.email} onChange={set('email')} /></label>
    </div>
    <label>Organization<input name="organization" autoComplete="organization" maxLength={200} value={form.organization} onChange={set('organization')} /></label>
    <label>Phone <span>(optional)</span><input name="phone" type="tel" autoComplete="tel" maxLength={50} value={form.phone} onChange={set('phone')} /></label>
    <label>Message<textarea required name="message" rows={4} maxLength={5000} value={form.message} onChange={set('message')} /></label>
    <label className="hp-field" aria-hidden="true" inert>Website<input tabIndex={-1} autoComplete="off" name="website" value={form.website} onChange={set('website')} /></label>
    <Turnstile onToken={setToken} resetKey={reset} />
    <button className={`button button-dark${state === 'sending' ? ' is-sending' : ''}`} type="submit" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Join the pilot conversation'} <Send size={16} aria-hidden /></button>
    {error && <p key={reset} className="form-error shake-in" role="alert">{error}</p>}
    <p className="form-disclaimer">Please do not include case evidence, confidential personal information, or requests for legal advice. We use what you send only to reply to you. <Link href="/privacy">Privacy notice</Link>.</p>
  </form>;
}
