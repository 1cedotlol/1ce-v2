import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import './landing-v2.css';
import './register-v2.css';
import {apiBase,apiFetch} from './api-client-v2';

// "Join the beta" (T133): an invite request reviewed by hand in the owner's admin.
// The server answers the same way for new e-mails, repeated requests and existing
// accounts, so this page never says whether an account exists.
const ABOUT_MAX=300;

export default function RegisterPageV2(){
 const [name,setName]=useState('');
 const [email,setEmail]=useState('');
 const [instagram,setInstagram]=useState('');
 const [about,setAbout]=useState('');
 const [website,setWebsite]=useState('');
 // A friend's invite link (/register?invite=CODE) fills the code; with a valid
 // code the request is approved at once and the person can log in right away.
 const [invite,setInvite]=useState(()=>new URLSearchParams(window.location.search).get('invite')?.slice(0,20)||'');
 const [status,setStatus]=useState<'idle'|'sending'|'sent'|'approved'>('idle');
 const [error,setError]=useState('');
 useEffect(()=>{
  const previous=document.title;
  document.title='Join the beta — 1CE';
  return()=>{document.title=previous;};
 },[]);
 async function submit(event:React.FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(status==='sending')return;
  if(!apiBase){setError('Requests are unavailable right now.');return;}
  setStatus('sending');setError('');
  try{
   // The beta request is anonymous: it never sends the session cookie.
   const data=await apiFetch('/api/public/beta-requests',{method:'POST',credentials:'same-origin',cache:'no-store',
    json:{name,email,instagram,about,website,...(invite.trim()?{invite:invite.trim()}:{})},error:'Unable to send your request. Please try again.'});
   setStatus(data.approved===true?'approved':'sent');
  }catch(caught){
   setError(caught instanceof Error&&caught.message!=='Failed to fetch'?caught.message:'Unable to send your request. Please try again.');
   setStatus('idle');
  }
 }
 const left=ABOUT_MAX-[...about].length;
 return <div className="lp rg">
  <header className="lp-header">
   <Link to="/" className="rg-home" aria-label="1CE home"><img src="/landing/logo-450.webp" width={450} height={233} alt="1CE"/></Link>
   <nav><span className="lp-pill rg-pill"><i/>Invite-only beta</span><Link to="/login" className="lp-btn lp-login">Log in</Link></nav>
  </header>
  <main className="rg-main">
   <section className="rg-intro">
    <img className="rg-disc rg-disc-1" src="/landing/disc-20.webp" width={202} height={202} alt="" aria-hidden="true"/>
    <img className="rg-disc rg-disc-2" src="/landing/disc-16.webp" width={202} height={202} alt="" aria-hidden="true"/>
    <h1 className="lp-cond">Join the beta.</h1>
    <p>1CE is invite-only for now. Tell us who you are and what you make — every request is read by a person.</p>
    <ul className="rg-points">
     <li>Packs, folders and 50 cover templates</li>
     <li>Password links with per-track downloads</li>
     <li>An upload portal and 9:16 videos for every beat</li>
    </ul>
   </section>
   <section className="rg-card" aria-live="polite">
    {status==='approved'?<div className="rg-done" role="status">
     <h2 className="lp-cond">You're in.</h2>
     <p>Your invite code worked{name.trim()?', '+name.trim().split(' ')[0]:''}.</p>
     <p>Log in with Google using <b>{email.trim().toLowerCase()}</b>.</p>
     <div className="lp-ctas rg-done-ctas"><Link to="/login" className="lp-btn rg-btn-light">Log in</Link><Link to="/" className="lp-btn rg-btn-outline">Back to home</Link></div>
    </div>:status==='sent'?<div className="rg-done" role="status">
     <h2 className="lp-cond">Request received.</h2>
     <p>Thanks{name.trim()?', '+name.trim().split(' ')[0]:''}. We review every request by hand.</p>
     <p>When yours is approved, log in with Google using <b>{email.trim().toLowerCase()}</b>. Until then, the login page will say this account has no beta access yet.</p>
     <div className="lp-ctas rg-done-ctas"><Link to="/" className="lp-btn rg-btn-light">Back to home</Link><Link to="/login" className="lp-btn rg-btn-outline">Log in</Link></div>
    </div>:
    <form onSubmit={event=>void submit(event)} noValidate={false}>
     <h2 className="lp-cond">Request an invite</h2>
     <label className="rg-field"><span>Name</span><input value={name} onChange={event=>setName(event.target.value)} required maxLength={80} autoComplete="name" disabled={status==='sending'}/></label>
     <label className="rg-field"><span>E-mail <small>use the Google account you will log in with</small></span><input type="email" value={email} onChange={event=>setEmail(event.target.value)} required maxLength={254} autoComplete="email" disabled={status==='sending'}/></label>
     <label className="rg-field"><span>Instagram <small>optional</small></span><span className="rg-at"><i aria-hidden="true">@</i><input value={instagram} onChange={event=>setInstagram(event.target.value)} maxLength={60} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="yourhandle" disabled={status==='sending'}/></span></label>
     <label className="rg-field"><span>What do you make? <small>one sentence</small></span>
      <textarea value={about} onChange={event=>setAbout(event.target.value)} required maxLength={ABOUT_MAX} rows={3} placeholder="I produce trap and drill beats and send packs to artists." disabled={status==='sending'}/>
      <small className={left<20?'rg-count rg-count-low':'rg-count'} aria-live="polite">{left} characters left</small>
     </label>
     <label className="rg-field"><span>Invite code <small>optional · from a friend on 1CE, gets you in right away</small></span><input value={invite} onChange={event=>setInvite(event.target.value)} maxLength={20} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCD-EFGH" disabled={status==='sending'}/></label>
     <div className="rg-hp" aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" value={website} onChange={event=>setWebsite(event.target.value)}/></label></div>
     {error&&<p className="rg-error" role="alert">{error}</p>}
     <button type="submit" className="lp-btn rg-submit" disabled={status==='sending'}>{status==='sending'?'Sending…':'Join the beta'}</button>
     <p className="rg-privacy">We keep your name, e-mail, Instagram handle and this sentence only to review your request and contact you about the beta. With an invite code we also note who invited you, and they see your name in their invites. Nothing is sold. See the <Link to="/privacy#beta-requests">Privacy Policy</Link>.</p>
    </form>}
   </section>
  </main>
  <footer className="lp-footer"><span>© 2026 1CE</span><nav><Link to="/terms">Terms of Service</Link><Link to="/privacy">Privacy Policy</Link></nav><div className="lp-bars" aria-hidden="true"/></footer>
 </div>;
}
