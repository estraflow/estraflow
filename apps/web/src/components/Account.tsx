/** Workspace switcher and account menu (rail popovers), plus the two-step login, password and new-workspace dialogs. */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { renderSVG } from 'uqr';
import { PLANS, type Role } from '@estraflow/core';
import { setState, useStore } from '../state/store';
import { closeModal, createWorkspace, go, openModal, signOut, switchWorkspace, toast } from '../state/actions';
import { authClient, authErrorText } from '../lib/auth';
import { Modal, copyText } from './common';

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', editor: 'Editor', viewer: 'Viewer' };
export const initials = (name: string, email = ''): string => {
  const src = (name || email.split('@')[0] || '?').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
};

/** Closes a popover when the user clicks outside it. */
function useOutside(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!ref.current?.contains(t) && !t.closest('[data-railmenu]')) onClose();
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [onClose]);
  return ref;
}
const closeRail = () => setState({ railMenu: null });

export function WorkspaceMenu() {
  const me = useStore(s => s.me);
  const ref = useOutside(closeRail);
  if (!me) return null;
  return (
    <div className="railpop" ref={ref} role="menu" aria-label="Workspaces" style={{ top: 58 }}>
      <div className="rp-title">Workspaces</div>
      {me.workspaces.map(w => (
        <button key={w.id} role="menuitemradio" aria-checked={w.id === me.workspace.id} className={'rp-ws' + (w.id === me.workspace.id ? ' on' : '')} onClick={() => void switchWorkspace(w.id)}>
          <span className="ws-av">{initials(w.name)}</span>
          <span className="rp-main"><b>{w.name}</b><small>{ROLE_LABEL[w.role]} · {PLANS[w.plan]?.name ?? w.plan} plan</small></span>
          {w.id === me.workspace.id && <span className="okc">✓</span>}
        </button>
      ))}
      <hr />
      <button role="menuitem" className="rp-item" onClick={() => { closeRail(); openModal('newworkspace'); }}>+ New workspace</button>
      <button role="menuitem" className="rp-item" onClick={() => { closeRail(); go('/settings/workspace'); }}>Workspace settings</button>
    </div>
  );
}

export function AccountMenu() {
  const me = useStore(s => s.me);
  const theme = useStore(s => s.theme);
  const ref = useOutside(closeRail);
  const session = authClient.useSession();
  if (!me) return null;
  const twoOn = !!(session.data?.user as { twoFactorEnabled?: boolean | null } | undefined)?.twoFactorEnabled;
  return (
    <div className="railpop bottom" ref={ref} role="menu" aria-label="Account">
      <div className="rp-me">
        <span className="ws-av me">{initials(me.user.name, me.user.email)}</span>
        <span className="rp-main"><b>{me.user.name || me.user.email}</b><small>{me.user.email}</small></span>
      </div>
      <div className="rp-sub muted small">{ROLE_LABEL[me.role]} in {me.workspace.name}</div>
      <hr />
      <button role="menuitem" className="rp-item" onClick={() => { closeRail(); openModal('twofactor'); }}>
        Two-step login <span className={'tagpill ' + (twoOn ? 'ok' : '')}>{twoOn ? 'On' : 'Off'}</span>
      </button>
      <button role="menuitem" className="rp-item" onClick={() => { closeRail(); openModal('password'); }}>Change password</button>
      <button role="menuitem" className="rp-item" onClick={() => { closeRail(); go('/settings'); }}>Settings</button>
      <button role="menuitem" className="rp-item" onClick={() => { closeRail(); document.documentElement.dataset.theme = theme === 'dark' ? 'light' : 'dark'; try { localStorage.setItem('estraflow.theme', theme === 'dark' ? 'light' : 'dark'); } catch { /* ignore */ } setState({ theme: theme === 'dark' ? 'light' : 'dark' }); }}>
        {theme === 'dark' ? 'Light mode' : 'Dark mode'}
      </button>
      <hr />
      <button role="menuitem" className="rp-item danger" onClick={() => void signOut()}>Sign out</button>
    </div>
  );
}

/* ----------------------------------------------------------- new workspace */

export function NewWorkspaceModal() {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return toast('Give the workspace a name.');
    setBusy(true);
    const ok = await createWorkspace(name.trim());
    setBusy(false);
    if (ok) closeModal();
  };
  return (
    <Modal title="New workspace" narrow onClose={closeModal} closeLabel="Cancel">
      <form onSubmit={e => void submit(e)}>
        <p className="muted" style={{ marginTop: 0 }}>A workspace has its own workflows, connections, members and plan. You will be its owner.</p>
        <label className="field"><span>Name</span><input value={name} onChange={e => setName(e.target.value)} placeholder="Marketing team" /></label>
        <div className="row"><button type="submit" className="btn primary" disabled={busy}>{busy ? 'Creating…' : 'Create workspace'}</button></div>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------- change password */

export function PasswordModal() {
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [others, setOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!cur) return setErr('Enter your current password.');
    if (pw.length < 8) return setErr('Use at least 8 characters for the new password.');
    if (pw !== pw2) return setErr('The two new passwords don’t match.');
    setBusy(true);
    const { error } = await authClient.changePassword({ currentPassword: cur, newPassword: pw, revokeOtherSessions: others });
    setBusy(false);
    if (error) return setErr(authErrorText(error));
    closeModal();
    toast(others ? 'Password changed. Other devices were signed out.' : 'Password changed.');
  };
  return (
    <Modal title="Change password" narrow onClose={closeModal} closeLabel="Cancel">
      <form onSubmit={e => void submit(e)} noValidate>
        <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" value={cur} onChange={e => setCur(e.target.value)} /></label>
        <label className="field"><span>New password</span><input type="password" autoComplete="new-password" value={pw} onChange={e => setPw(e.target.value)} /><small>At least 8 characters.</small></label>
        <label className="field"><span>New password again</span><input type="password" autoComplete="new-password" value={pw2} onChange={e => setPw2(e.target.value)} /></label>
        <label className="tog"><input type="checkbox" checked={others} onChange={e => setOthers(e.target.checked)} /><span>Sign out my other devices</span></label>
        {err && <div className="errbox" role="alert">{err}</div>}
        <div className="row"><button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button></div>
        <p className="muted small">Signed up with Google, Microsoft or a link and never set a password? Log out and use “Forgot password?” to set one.</p>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------- two-step */

function Qr({ text }: { text: string }) {
  const svg = renderSVG(text, { border: 2, pixelSize: 6, blackColor: '#0E1424', whiteColor: '#FFFFFF' });
  // The SVG is generated locally from our own string, so it is safe to inline.
  return <div className="qr" role="img" aria-label="QR code for your authenticator app" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function BackupCodes({ codes }: { codes: string[] }) {
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`EstraFlow backup codes\nEach code works once.\n\n${text}\n`], { type: 'text/plain' }));
    const a = document.createElement('a'); a.href = url; a.download = 'estraflow-backup-codes.txt'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="backup">
      <div className="codes">{codes.map(c => <code key={c}>{c}</code>)}</div>
      <div className="row"><button type="button" className="btn small" onClick={() => void copyText(text, 'Backup codes copied')}>Copy</button><button type="button" className="btn small" onClick={download}>Download</button></div>
      <small className="muted">Keep these somewhere safe. If you lose your phone, each code lets you log in once.</small>
    </div>
  );
}

export function TwoFactorModal() {
  const session = authClient.useSession();
  const enabled = !!(session.data?.user as { twoFactorEnabled?: boolean | null } | undefined)?.twoFactorEnabled;
  const [step, setStep] = useState<'start' | 'scan' | 'done' | 'manage'>('start');
  const [password, setPassword] = useState('');
  const [uri, setUri] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const secret = (() => { try { return new URL(uri).searchParams.get('secret') ?? ''; } catch { return ''; } })();

  const view = enabled && step === 'start' ? 'manage' : step;

  const begin = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (!password) return setErr('Enter your password to continue.');
    setBusy(true);
    const { data, error } = await authClient.twoFactor.enable({ password, issuer: 'EstraFlow' });
    setBusy(false);
    if (error || !data) return setErr(authErrorText(error));
    const d = data as { totpURI?: string; backupCodes?: string[] };
    setUri(d.totpURI ?? ''); setCodes(d.backupCodes ?? []); setStep('scan');
  };
  const verify = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    const c = code.replace(/\s+/g, '');
    if (c.length < 6) return setErr('Enter the 6-digit code your app shows.');
    setBusy(true);
    const { error } = await authClient.twoFactor.verifyTotp({ code: c });
    setBusy(false);
    if (error) return setErr(authErrorText(error));
    setStep('done');
    void session.refetch?.();
    toast('Two-step login is on.');
  };
  const newCodes = async () => {
    setErr(null);
    if (!password) return setErr('Enter your password first.');
    setBusy(true);
    const { data, error } = await authClient.twoFactor.generateBackupCodes({ password });
    setBusy(false);
    if (error || !data) return setErr(authErrorText(error));
    setCodes((data as { backupCodes?: string[] }).backupCodes ?? []);
    toast('New backup codes made. The old ones no longer work.');
  };
  const turnOff = async () => {
    setErr(null);
    if (!password) return setErr('Enter your password first.');
    setBusy(true);
    const { error } = await authClient.twoFactor.disable({ password });
    setBusy(false);
    if (error) return setErr(authErrorText(error));
    void session.refetch?.();
    setPassword(''); setCodes([]); setStep('start');
    toast('Two-step login is off.');
  };

  return (
    <Modal title="Two-step login" narrow onClose={closeModal}>
      {view === 'start' && (
        <form onSubmit={e => void begin(e)} noValidate>
          <p className="muted" style={{ marginTop: 0 }}>Add a code from an authenticator app (such as Google Authenticator, Microsoft Authenticator or 1Password) when you log in. Someone with your password still can’t get in without your phone.</p>
          <label className="field"><span>Your password</span><input type="password" autoComplete="current-password" autoFocus value={password} onChange={e => setPassword(e.target.value)} /></label>
          {err && <div className="errbox" role="alert">{err}</div>}
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Starting…' : 'Set up two-step login'}</button>
        </form>
      )}
      {view === 'scan' && (
        <form onSubmit={e => void verify(e)} noValidate>
          <p style={{ marginTop: 0 }}><b>1.</b> Scan this code with your authenticator app.</p>
          <div className="qrwrap">
            {uri && <Qr text={uri} />}
            {secret && <div className="small muted">Can’t scan? Enter this key instead:<br /><code className="secret">{secret.replace(/(.{4})/g, '$1 ').trim()}</code></div>}
          </div>
          <p><b>2.</b> Save your backup codes.</p>
          <BackupCodes codes={codes} />
          <p><b>3.</b> Enter the 6-digit code from the app to finish.</p>
          <label className="field"><span>Code</span><input className="mono codein" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={e => setCode(e.target.value)} placeholder="123 456" /></label>
          {err && <div className="errbox" role="alert">{err}</div>}
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Checking…' : 'Turn on two-step login'}</button>
        </form>
      )}
      {view === 'done' && (
        <>
          <div className="notice" style={{ marginBottom: 12 }}>Two-step login is on. Next time you log in, EstraFlow asks for a code from your app.</div>
          <button className="btn primary" onClick={closeModal}>Done</button>
        </>
      )}
      {view === 'manage' && (
        <>
          <div className="notice" style={{ marginBottom: 14 }}>Two-step login is on for your account.</div>
          <label className="field"><span>Your password (needed for changes)</span><input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
          {codes.length > 0 && <BackupCodes codes={codes} />}
          {err && <div className="errbox" role="alert">{err}</div>}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn" disabled={busy} onClick={() => void newCodes()}>Make new backup codes</button>
            <button className="btn danger" disabled={busy} onClick={() => void turnOff()}>Turn off</button>
          </div>
        </>
      )}
    </Modal>
  );
}
