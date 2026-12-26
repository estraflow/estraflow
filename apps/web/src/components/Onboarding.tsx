/** First win in about three minutes: who you are → a recipe → connect its app (or a demo) → try it → turn it on. */
import { useMemo, useState } from 'react';
import { CONNECTORS, STEPS, type Workflow } from '@estraflow/core';
import { api } from '../api';
import { useStore } from '../state/store';
import { connectDemo, connectTriggerApp, createFromRecipe, errMsg, finishOnboarding, openConsent, refreshWorkflows, saveSettings, toast, wireSaved } from '../state/actions';
import { BUSINESSES, ROLES, profileOf, recipeApps, recipeFits, rankRecipes, type Profile, type Recipe } from '../lib/words';
import { Wordmark } from './Shell';
import { Ic } from './common';
import { RecipeCard } from './Home';
import { TryItPanel, TurnOnSummary } from './TryIt';

const STEPS_N = 4;

function guessCurrency(tz: string, lang: string): string {
  if (/Kolkata|Calcutta/.test(tz) || /-IN$/.test(lang)) return 'INR';
  if (/^Europe\/London/.test(tz) || /-GB$/.test(lang)) return 'GBP';
  if (/^Europe\//.test(tz)) return 'EUR';
  if (/Dubai/.test(tz)) return 'AED';
  if (/Singapore/.test(tz)) return 'SGD';
  if (/Sydney|Melbourne/.test(tz)) return 'AUD';
  return 'USD';
}

/** "What do you do?" — also used in Settings → Your business. */
export function ProfileForm({ initial, onSave, saveLabel }: { initial: Profile; onSave: (p: Profile) => Promise<void> | void; saveLabel: string }) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const lang = navigator.language || 'en';
  const [p, setP] = useState<Profile>({ timezone: tz, language: lang, currency: guessCurrency(tz, lang), whatsappNumber: '', ...initial });
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Profile, v: string) => setP(x => ({ ...x, [k]: v }));
  const Chips = ({ k, list }: { k: 'role' | 'businessType'; list: string[] }) => (
    <div className="chiprow" role="radiogroup">{list.map(x => <button type="button" key={x} role="radio" aria-checked={p[k] === x} className={'pchip' + (p[k] === x ? ' on' : '')} onClick={() => set(k, x)}>{x}</button>)}</div>
  );
  return (
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); await onSave(p); setBusy(false); }}>
      <div className="field"><span>What do you do?</span><Chips k="role" list={ROLES} /></div>
      <div className="field"><span>What kind of business?</span><Chips k="businessType" list={BUSINESSES} /></div>
      <label className="field"><span>Business name</span><input value={p.companyName ?? ''} onChange={e => set('companyName', e.target.value)} placeholder="e.g. Sunrise Bakery" /></label>
      <button type="button" className="linkbtn small" onClick={() => setMore(m => !m)}>{more ? 'Fewer details' : 'Time zone, currency, language, WhatsApp number'}</button>
      {more && (
        <div className="grid2">
          <label className="field"><span>Time zone</span><input value={p.timezone ?? ''} onChange={e => set('timezone', e.target.value)} /></label>
          <label className="field"><span>Currency</span><input value={p.currency ?? ''} onChange={e => set('currency', e.target.value.toUpperCase().slice(0, 3))} /></label>
          <label className="field"><span>Language</span><input value={p.language ?? ''} onChange={e => set('language', e.target.value)} /></label>
          <label className="field"><span>Your WhatsApp number</span><input value={p.whatsappNumber ?? ''} onChange={e => set('whatsappNumber', e.target.value)} placeholder="+91 …" inputMode="tel" /></label>
        </div>
      )}
      <div className="row" style={{ marginTop: 16 }}><button type="submit" className="btn primary big" disabled={busy || !p.role}>{busy ? 'Saving…' : saveLabel}</button></div>
    </form>
  );
}

/** Save the profile (and keep a local copy, in case this API does not store it yet). */
export async function saveProfile(p: Profile): Promise<boolean> {
  try { localStorage.setItem('estraflow.profile', JSON.stringify(p)); } catch { /* ignore */ }
  return saveSettings({ profile: p });
}

export function Onboarding() {
  const settings = useStore(s => s.settings);
  const templates = useStore(s => s.templates) as Recipe[];
  const conns = useStore(s => s.connections);
  const [step, setStep] = useState(1);
  const [prof, setProf] = useState<Profile>(() => profileOf(settings));
  const [wf, setWf] = useState<Workflow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [on, setOn] = useState(false);

  const picks = useMemo(() => {
    const fit = rankRecipes(templates.filter(t => recipeFits(t, prof.role, prof.businessType)), prof.role, prof.businessType);
    return (fit.length ? fit : templates).slice(0, 4);
  }, [templates, prof.role, prof.businessType]);
  const needApps = wf ? recipeAppsOfDoc(wf) : [];
  const missing = needApps.filter(a => !conns.some(c => c.app === a && c.status === 'active'));

  const pick = async (t: Recipe) => {
    setBusy(t.id);
    const w = await createFromRecipe(t.id, false);
    setBusy(null);
    if (!w) return;
    setWf(w);
    setStep(recipeApps(t).length ? 3 : 4);
  };
  const toTry = async () => { if (!wf) return; setBusy('wire'); const w = await wireSaved(wf.id); setBusy(null); if (w) { setWf(w); setStep(4); } };
  const turnOn = async () => {
    if (!wf) return;
    setBusy('on');
    try { const res = await api.publish(wf.id); void connectTriggerApp(wf.id, res.doc ?? wf.doc); await refreshWorkflows(); setOn(true); }
    catch (e) { toast(errMsg(e)); }
    setBusy(null);
  };

  return (
    <div className="onb">
      <div className="onbhead">
        <Wordmark size={30} />
        <div className="onbprog" aria-label={`Step ${step} of ${STEPS_N}`}>{[1, 2, 3, 4].map(i => <i key={i} className={i <= step ? 'on' : ''} />)}<span className="muted small">Step {step} of {STEPS_N}</span></div>
        <button className="linkbtn small" onClick={() => finishOnboarding()}>Skip for now</button>
      </div>
      <div className="onbbody">
        {step === 1 && (
          <>
            <h1>Welcome! Let's set up your first automation.</h1>
            <p className="muted">It takes about three minutes. First, a little about you, so we can suggest the right recipes.</p>
            <ProfileForm initial={prof} saveLabel="Continue" onSave={async p => { setProf(p); await saveProfile(p); setStep(2); }} />
          </>
        )}
        {step === 2 && (
          <>
            <h1>Pick one to start with</h1>
            <p className="muted">Recommended for {prof.role ? prof.role.toLowerCase() : 'you'}{prof.businessType ? ` · ${prof.businessType.toLowerCase()}` : ''}. You can change everything later.</p>
            <div className="rgrid">{picks.map(t => <RecipeCard key={t.id} t={t} busy={busy === t.id} onUse={() => void pick(t)} />)}</div>
            <button className="linkbtn small" style={{ marginTop: 10 }} onClick={() => setStep(1)}>← Back</button>
          </>
        )}
        {step === 3 && wf && (
          <>
            <h1>Connect the app{needApps.length > 1 ? 's' : ''} it uses</h1>
            <p className="muted">You sign in with the app itself. EstraFlow never sees your password. Not ready? Try it with a demo account. Nothing is really sent.</p>
            <div className="needlist">
              {needApps.map(a => {
                const C = CONNECTORS[a]; if (!C) return null;
                const ok = conns.some(c => c.app === a && c.status === 'active');
                return (
                  <div key={a} className="needrow"><Ic glyph={C.glyph} color={C.color} /><span style={{ flex: 1 }}><b>{C.name}</b></span>
                    {ok ? <span className="okc">✓ Connected</span> : <button className="btn small primary" onClick={() => openConsent(a)}>Connect</button>}</div>
                );
              })}
            </div>
            <div className="row" style={{ marginTop: 16 }}>
              {missing.length ? <button className="btn big" disabled={busy === 'demo'} onClick={async () => { setBusy('demo'); await connectDemo(missing); setBusy(null); }}>{busy === 'demo' ? 'Setting up…' : 'Try with a demo account'}</button> : null}
              <button className="btn primary big" disabled={!!missing.length || busy === 'wire'} onClick={() => void toTry()}>Continue</button>
            </div>
          </>
        )}
        {step === 4 && wf && !on && (
          <>
            <h1>Try it</h1>
            <p className="muted">Here is what “{wf.name}” would do, with sample data.</p>
            <TryItPanel wf={wf} onTurnOn={() => void turnOn()} />
            <details className="tosumwrap"><summary>What it does when it's on</summary><TurnOnSummary wf={wf} /></details>
          </>
        )}
        {on && wf && (
          <>
            <h1>🎉 It's on</h1>
            <p>“{wf.name}” now runs by itself. You'll see everything it does on your Home page, and anything that needs your OK.</p>
            <div className="row" style={{ marginTop: 16 }}><button className="btn primary big" onClick={() => finishOnboarding()}>Go to my Home</button></div>
          </>
        )}
      </div>
    </div>
  );
}

function recipeAppsOfDoc(wf: Workflow): string[] {
  return [...new Set(wf.doc.nodes.map(n => STEPS[n.type]?.conn).filter((x): x is string => !!x))].filter(a => CONNECTORS[a] && !CONNECTORS[a].later);
}
