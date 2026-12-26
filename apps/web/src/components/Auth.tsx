/** Sign-in screens: log in, sign up, forgot and reset password, two-step code, invites and the email-confirmation notice. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Role } from '@estraflow/core';
import { useStore } from '../state/store';
import { afterSignIn, errMsg, go, resolveNext, signOut, toast, toggleTheme } from '../state/actions';
import { api, ApiError, type AuthConfig } from '../api';
import { authClient, authErrorText } from '../lib/auth';
import { Wordmark } from './Shell';

const ORIGIN = window.location.origin;
const ROLE_TEXT: Record<Role, string> = { owner: 'an owner', admin: 'an admin', editor: 'an editor', viewer: 'a viewer' };
/** A hash path ("/w/abc") or an absolute URL on this origin; anything else becomes "/". */
const safeNext = (n?: string): string => { if (!n) return '/'; const r = resolveNext(n); return r.href ?? r.hash ?? '/'; };
/** Full URL to come back to after a redirect sign-in (magic link, Google, Microsoft). */
const backUrl = (next: string): string => (/^https?:/.test(next) ? next : `${ORIGIN}/#${next}`);
const withNext = (path: string, next?: string): string => (next && next !== '/' ? `${path}?next=${encodeURIComponent(next)}` : path);

export function AuthScreens() {
  const auth = useStore(s => s.auth);
  if (!auth) return null;
  const p = auth.params;
  let body: ReactNode;
  switch (auth.view) {
    case 'signup': body = <Signup key={'s' + (p.invite ?? '')} params={p} />; break;
    case 'forgot': body = <Forgot initialEmail={p.email} />; break;
    case 'reset': body = <Reset token={p.token} error={p.error} />; break;
    case 'invite': body = <Invite key={p.token} token={p.token ?? ''} />; break;
    case 'verify': body = <VerifyNotice email={p.email ?? ''} />; break;
    default: body = <Login key={p.next ?? ''} params={p} />;
  }
  return (
    <div className="auth">
      <div className="auth-top">
        <a className="auth-brand" href="#/" aria-label="EstraFlow"><Wordmark size={34} /></a>
        <ThemeBtn />
      </div>
      <main className="auth-card">{body}</main>
      <p className="auth-foot muted small">Workflow automation with AI built in.</p>
    </div>
  );
}

function ThemeBtn() {
  const theme = useStore(s => s.theme);
  return <button className="btn small" onClick={toggleTheme} aria-label="Switch light or dark">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</button>;
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

function useAuthConfig(): AuthConfig | null {
  const [cfg, setCfg] = useState<AuthConfig | null>(null);
  useEffect(() => { api.authConfig().then(setCfg).catch(() => setCfg({ google: false, microsoft: false, email: false })); }, []);
  return cfg;
}

const GoogleMark = () => (
  <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" /><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" /><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" /><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" /></svg>
);
const MicrosoftMark = () => (
  <svg width="15" height="15" viewBox="0 0 23 23" aria-hidden="true"><path fill="#F35325" d="M1 1h10v10H1z" /><path fill="#81BC06" d="M12 1h10v10H12z" /><path fill="#05A6F0" d="M1 12h10v10H1z" /><path fill="#FFBA08" d="M12 12h10v10H12z" /></svg>
);

function SocialButtons({ cfg, next }: { cfg: AuthConfig | null; next: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!cfg || (!cfg.google && !cfg.microsoft)) return null;
  const go2 = async (provider: 'google' | 'microsoft') => {
    setBusy(provider);
    const { error } = await authClient.signIn.social({ provider, callbackURL: backUrl(next), errorCallbackURL: `${ORIGIN}/#/login` });
    if (error) { setBusy(null); toast(authErrorText(error)); }
  };
  return (
    <>
      <div className="auth-social">
        {cfg.google && <button type="button" className="btn wide" disabled={!!busy} onClick={() => void go2('google')}><GoogleMark /> Continue with Google</button>}
        {cfg.microsoft && <button type="button" className="btn wide" disabled={!!busy} onClick={() => void go2('microsoft')}><MicrosoftMark /> Continue with Microsoft</button>}
      </div>
      <div className="auth-or"><span>or</span></div>
    </>
  );
}

/* ------------------------------------------------------------------ login */

function Login({ params }: { params: Record<string, string> }) {
  const cfg = useAuthConfig();
  const next = safeNext(params.next);
  const [email, setEmail] = useState(params.email ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(params.error ? linkError(params.error) : null);
  const [linkSent, setLinkSent] = useState(false);
  const [twoStep, setTwoStep] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!email.trim() || !password) { setErr('Enter your email and password.'); return; }
    setBusy(true);
    const { data, error } = await authClient.signIn.email({ email: email.trim(), password });
    if (error) {
      setBusy(false);
      if (error.code === 'EMAIL_NOT_VERIFIED') { go(`/verify?email=${encodeURIComponent(email.trim())}`); return; }
      setErr(authErrorText(error));
      return;
    }
    if (data && 'twoFactorRedirect' in data && data.twoFactorRedirect) { setBusy(false); setTwoStep(true); return; }
    await afterSignIn(next);
    setBusy(false);
  };

  const sendLink = async () => {
    setErr(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setErr('Enter your email first, then press “Email me a sign-in link”.'); return; }
    setBusy(true);
    const { error } = await authClient.signIn.magicLink({ email: email.trim(), callbackURL: backUrl(next), errorCallbackURL: `${ORIGIN}/#/login` });
    setBusy(false);
    if (error) { setErr(authErrorText(error)); return; }
    setLinkSent(true);
  };

  if (twoStep) return <TwoStep next={next} onBack={() => { setTwoStep(false); setPassword(''); }} />;
  if (linkSent) {
    return (
      <>
        <h1>Check your email</h1>
        <p className="muted">We sent a sign-in link to <b>{email.trim()}</b>. It works once and expires in 10 minutes.</p>
        {cfg && !cfg.email && <div className="notice small">Email sending is not set up on this server, so the link is written to the API log instead.</div>}
        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn" onClick={() => setLinkSent(false)}>Back to log in</button>
          <button className="btn" disabled={busy} onClick={() => void sendLink()}>Send it again</button>
        </div>
      </>
    );
  }
  return (
    <>
      <h1>Log in to EstraFlow</h1>
      <p className="muted">Welcome back.</p>
      <SocialButtons cfg={cfg} next={next} />
      <form onSubmit={e => void submit(e)} noValidate>
        <Field label="Email"><input type="email" autoComplete="email" autoFocus value={email} onChange={e => setEmail(e.target.value)} /></Field>
        <Field label="Password"><input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
        {err && <div className="errbox" role="alert">{err}</div>}
        <button type="submit" className="btn primary wide" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
        <button type="button" className="btn wide" style={{ marginTop: 8 }} disabled={busy} onClick={() => void sendLink()}>Email me a sign-in link</button>
      </form>
      <div className="auth-links">
        <a href={`#/forgot${email.trim() ? '?email=' + encodeURIComponent(email.trim()) : ''}`}>Forgot password?</a>
        <span>New here? <a href={'#' + withNext('/signup', next)}>Create an account</a></span>
      </div>
    </>
  );
}

function linkError(code: string): string {
  if (/expired|invalid|INVALID_TOKEN|EXPIRED_TOKEN/i.test(code)) return 'That sign-in link has expired or was already used. Ask for a new one.';
  if (/access_denied|cancel/i.test(code)) return 'Sign-in was cancelled.';
  return 'We could not sign you in with that link. Try again.';
}

function TwoStep({ next, onBack }: { next: string; onBack: () => void }) {
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState(false);
  const [trust, setTrust] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    const c = code.replace(/\s+/g, '');
    if (!c) { setErr(backup ? 'Enter one of your backup codes.' : 'Enter the 6-digit code from your app.'); return; }
    setBusy(true);
    const { error } = backup
      ? await authClient.twoFactor.verifyBackupCode({ code: c, trustDevice: trust })
      : await authClient.twoFactor.verifyTotp({ code: c, trustDevice: trust });
    if (error) { setBusy(false); setErr(authErrorText(error)); return; }
    await afterSignIn(next);
    setBusy(false);
  };
  return (
    <>
      <h1>Two-step login</h1>
      <p className="muted">{backup ? 'Enter one of the backup codes you saved. Each code works once.' : 'Open your authenticator app and enter the 6-digit code for EstraFlow.'}</p>
      <form onSubmit={e => void submit(e)} noValidate>
        <Field label={backup ? 'Backup code' : 'Code'}>
          <input className="mono codein" autoFocus inputMode={backup ? 'text' : 'numeric'} autoComplete="one-time-code" maxLength={backup ? 24 : 8}
            value={code} onChange={e => setCode(e.target.value)} placeholder={backup ? 'xxxxx-xxxxx' : '123 456'} />
        </Field>
        <label className="tog"><input type="checkbox" checked={trust} onChange={e => setTrust(e.target.checked)} /><span>Trust this browser for 30 days</span></label>
        {err && <div className="errbox" role="alert">{err}</div>}
        <button type="submit" className="btn primary wide" disabled={busy}>{busy ? 'Checking…' : 'Verify and log in'}</button>
      </form>
      <div className="auth-links">
        <button className="linkbtn" onClick={() => { setBackup(!backup); setCode(''); setErr(null); }}>{backup ? 'Use the code from my app' : 'Use a backup code'}</button>
        <button className="linkbtn" onClick={onBack}>Back</button>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- sign up */

function Signup({ params }: { params: Record<string, string> }) {
  const cfg = useAuthConfig();
  const invite = params.invite;
  const next = safeNext(invite ? `/invite/${invite}` : params.next);
  const [name, setName] = useState('');
  const [email, setEmail] = useState(params.email ?? '');
  const [password, setPassword] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!name.trim()) return setErr('Enter your name.');
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setErr('Enter a valid email address.');
    if (password.length < 8) return setErr('Use at least 8 characters for your password.');
    setBusy(true);
    const { data, error } = await authClient.signUp.email({ name: name.trim(), email: email.trim(), password, callbackURL: backUrl(next) });
    if (error) { setBusy(false); setErr(authErrorText(error)); return; }
    if (!data?.token) {
      // The server asks people to confirm their email before the first sign-in.
      setBusy(false);
      go(`/verify?email=${encodeURIComponent(email.trim())}`);
      return;
    }
    if (invite) {
      try { await api.acceptInvite(invite); } catch (e2) { toast(`Account created, but the invite could not be accepted: ${errMsg(e2)}`, 5000); }
      await afterSignIn('/');
    } else {
      if (workspace.trim()) { try { await api.renameWorkspace(workspace.trim()); } catch { /* keep the default name */ } }
      await afterSignIn(next);
      toast('Welcome to EstraFlow.', 3000);
    }
    setBusy(false);
  };
  return (
    <>
      <h1>{invite ? 'Create your account to join' : 'Create your EstraFlow account'}</h1>
      <p className="muted">{invite ? 'Then you join the workspace you were invited to.' : 'Free to start. No card needed.'}</p>
      {!invite && <SocialButtons cfg={cfg} next={next} />}
      <form onSubmit={e => void submit(e)} noValidate>
        <Field label="Your name"><input autoComplete="name" autoFocus value={name} onChange={e => setName(e.target.value)} /></Field>
        <Field label="Work email"><input type="email" autoComplete="email" value={email} readOnly={!!invite && !!params.email} onChange={e => setEmail(e.target.value)} /></Field>
        <Field label="Password" hint="At least 8 characters."><input type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
        {!invite && <Field label="Workspace name (optional)" hint="Usually your company or team. You can change it later."><input value={workspace} placeholder="Acme Operations" onChange={e => setWorkspace(e.target.value)} /></Field>}
        {err && <div className="errbox" role="alert">{err}</div>}
        <button type="submit" className="btn primary wide" disabled={busy}>{busy ? 'Creating your account…' : 'Create account'}</button>
      </form>
      <div className="auth-links"><span>Already have an account? <a href={'#' + withNext('/login', next)}>Log in</a></span></div>
    </>
  );
}

/* ------------------------------------------------------- forgot and reset */

function Forgot({ initialEmail }: { initialEmail?: string }) {
  const [email, setEmail] = useState(initialEmail ?? '');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setErr('Enter the email you use for EstraFlow.');
    setBusy(true);
    const { error } = await authClient.requestPasswordReset({ email: email.trim(), redirectTo: `${ORIGIN}/#/reset` });
    setBusy(false);
    if (error && error.status === 429) return setErr(authErrorText(error));
    setSent(true);
  };
  if (sent) {
    return (
      <>
        <h1>Check your email</h1>
        <p className="muted">If an account exists for <b>{email.trim()}</b>, we sent a link to choose a new password. The link expires in an hour.</p>
        <div className="row" style={{ marginTop: 16 }}><a className="btn" href="#/login">Back to log in</a></div>
      </>
    );
  }
  return (
    <>
      <h1>Reset your password</h1>
      <p className="muted">Enter your email and we will send you a link to choose a new password.</p>
      <form onSubmit={e => void submit(e)} noValidate>
        <Field label="Email"><input type="email" autoComplete="email" autoFocus value={email} onChange={e => setEmail(e.target.value)} /></Field>
        {err && <div className="errbox" role="alert">{err}</div>}
        <button type="submit" className="btn primary wide" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
      </form>
      <div className="auth-links"><a href="#/login">Back to log in</a></div>
    </>
  );
}

function Reset({ token, error }: { token?: string; error?: string }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (location.search) history.replaceState(null, '', location.pathname + location.hash); }, []);
  if (error || !token) {
    return (
      <>
        <h1>This link has expired</h1>
        <p className="muted">Reset links work once and expire after an hour. Ask for a new one.</p>
        <div className="row" style={{ marginTop: 16 }}><a className="btn primary" href="#/forgot">Send a new link</a><a className="btn" href="#/login">Back to log in</a></div>
      </>
    );
  }
  if (done) {
    return (
      <>
        <h1>Password changed</h1>
        <p className="muted">Your new password is set. For your safety we signed you out everywhere else too.</p>
        <div className="row" style={{ marginTop: 16 }}><a className="btn primary" href="#/login">Log in</a></div>
      </>
    );
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (pw.length < 8) return setErr('Use at least 8 characters.');
    if (pw !== pw2) return setErr('The two passwords don’t match.');
    setBusy(true);
    const { error: er } = await authClient.resetPassword({ newPassword: pw, token });
    setBusy(false);
    if (er) return setErr(authErrorText(er));
    setDone(true);
  };
  return (
    <>
      <h1>Choose a new password</h1>
      <form onSubmit={e => void submit(e)} noValidate>
        <Field label="New password" hint="At least 8 characters."><input type="password" autoComplete="new-password" autoFocus value={pw} onChange={e => setPw(e.target.value)} /></Field>
        <Field label="New password again"><input type="password" autoComplete="new-password" value={pw2} onChange={e => setPw2(e.target.value)} /></Field>
        {err && <div className="errbox" role="alert">{err}</div>}
        <button type="submit" className="btn primary wide" disabled={busy}>{busy ? 'Saving…' : 'Set new password'}</button>
      </form>
    </>
  );
}

/* ----------------------------------------------------------------- invite */

function Invite({ token }: { token: string }) {
  const me = useStore(s => s.me);
  const [info, setInfo] = useState<{ workspaceName: string; email: string; role: Role } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.inviteInfo(token).then(setInfo).catch(e => setErr(e instanceof ApiError && (e.status === 410 || e.status === 404) ? 'This invite has expired or was already used. Ask the person who invited you for a new link.' : errMsg(e)));
  }, [token]);
  if (err) return <><h1>Invite not found</h1><p className="muted">{err}</p><div className="row" style={{ marginTop: 16 }}><a className="btn" href="#/">Go to EstraFlow</a></div></>;
  if (!info) return <p className="muted">Checking your invite…</p>;
  const accept = async () => {
    setBusy(true);
    try {
      const m = await api.acceptInvite(token);
      await afterSignIn('/');
      toast(`You joined ${m.workspace.name}.`);
    } catch (e) { toast(errMsg(e)); }
    setBusy(false);
  };
  const otherEmail = me && me.user.email.toLowerCase() !== info.email.toLowerCase();
  return (
    <>
      <div className="invite-badge">Invitation</div>
      <h1>Join {info.workspaceName}</h1>
      <p className="muted">You were invited as {ROLE_TEXT[info.role]} ({info.email}).</p>
      {me ? (
        <>
          {otherEmail && <div className="notice small" style={{ marginBottom: 12 }}>You are logged in as <b>{me.user.email}</b>. The invite was sent to {info.email}. You can still accept it with this account, or log out and use the other one.</div>}
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => void accept()}>{busy ? 'Joining…' : `Accept and join`}</button>
            {otherEmail && <button className="btn" onClick={() => void signOut().then(() => go(withNext('/login', `/invite/${token}`)))}>Log out</button>}
            <a className="btn" href="#/">Not now</a>
          </div>
        </>
      ) : (
        <div className="auth-choice">
          <a className="btn primary wide" href={`#/signup?invite=${encodeURIComponent(token)}&email=${encodeURIComponent(info.email)}`}>Create an account</a>
          <a className="btn wide" href={'#' + withNext(`/login`, `/invite/${token}`) + `&email=${encodeURIComponent(info.email)}`}>I already have an account</a>
        </div>
      )}
    </>
  );
}

/* --------------------------------------------------------- verify notice */

function VerifyNotice({ email }: { email: string }) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const resend = async () => {
    if (!email) return;
    setBusy(true);
    const { error } = await authClient.sendVerificationEmail({ email, callbackURL: `${ORIGIN}/#/` });
    setBusy(false);
    if (error) toast(authErrorText(error)); else setSent(true);
  };
  return (
    <>
      <h1>Confirm your email</h1>
      <p className="muted">We sent a confirmation link to {email ? <b>{email}</b> : 'your email'}. Open it to finish setting up your account. Then you are signed in automatically.</p>
      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn" disabled={busy || !email || sent} onClick={() => void resend()}>{sent ? 'Sent again' : 'Send the email again'}</button>
        <a className="btn" href="#/login">Back to log in</a>
      </div>
      <p className="muted small" style={{ marginTop: 14 }}>Can’t find it? Check your spam folder.</p>
    </>
  );
}
