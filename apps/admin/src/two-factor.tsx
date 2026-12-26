import {useMemo,useState,type FormEvent,type ReactNode} from 'react';
import {Check,Copy,ShieldCheck} from 'lucide-react';
import {encode} from 'uqr';
import {AdminError,messageOf,post,type TwoFactor} from './api';

/** Drawn here on purpose: the link holds the secret and must never reach a QR service.
 * Every module is 5 whole pixels: uneven modules are hard for a camera to read. */
export function QrCode({value}:{value:string}){
 const {size,path}=useMemo(()=>{
  const qr=encode(value,{ecc:'L',border:4});
  return {size:qr.size,path:qr.data.map((row,y)=>row.map((dark,x)=>dark?`M${x} ${y}h1v1h-1z`:'').join('')).join('')};
 },[value]);
 return <svg className="ad-qr" width={size*5} height={size*5} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code for the authenticator app" shapeRendering="crispEdges"><rect width={size} height={size} fill="#fff"/><path d={path} fill="#000"/></svg>;
}

function CopyButton({text,children}:{text:string;children:ReactNode}){
 const [copied,setCopied]=useState(false);
 return <button type="button" className="ad-ghost-button" onClick={()=>{navigator.clipboard.writeText(text).then(()=>setCopied(true),()=>setCopied(false));}}>{copied?<Check size={15}/>:<Copy size={15}/>}{copied?'Copied':children}</button>;
}

/** One code field and its button; the same form confirms, verifies and authorizes. */
function CodeForm({action,busyLabel='Checking…',recovery=false,autoFocus=true,onCode,children}:{action:string;busyLabel?:string;recovery?:boolean;autoFocus?:boolean;onCode:(code:string)=>Promise<void>;children?:ReactNode}){
 const [code,setCode]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const clean=recovery?code.trim().toUpperCase():code.replace(/\D/g,'');
 const ready=recovery?clean.length>=10:clean.length===6;
 async function submit(event:FormEvent){
  event.preventDefault();
  if(!ready||busy)return;
  setBusy(true);setError('');
  try{await onCode(clean);}catch(caught){setError(messageOf(caught));setCode('');}
  finally{setBusy(false);}
 }
 return <form className="ad-code" onSubmit={event=>void submit(event)}>
  <input aria-label={recovery?'Recovery code':'6-digit code'} value={code} onChange={event=>{setCode(event.target.value);setError('');}} inputMode={recovery?'text':'numeric'} autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} maxLength={recovery?16:7} placeholder={recovery?'XXXXX-XXXXX':'000000'} autoFocus={autoFocus}/>
  <button type="submit" className="ad-approve" disabled={!ready||busy}>{busy?busyLabel:action}</button>
  {children}
  {error&&<p className="ad-error" role="alert">{error}</p>}
 </form>;
}

/** Second step of the sign-in, also shown when the 12 hours end. */
export function VerifyV2({onDone}:{onDone:()=>void}){
 const [recovery,setRecovery]=useState(false);
 return <section className="ad-step" aria-labelledby="ad-verify">
  <h1 id="ad-verify">Two-step sign-in</h1>
  <p>{recovery?'Type one of your recovery codes. Each one works once.':'Open your authenticator app and type the code for 1CE.'}</p>
  <CodeForm key={String(recovery)} action="Continue" recovery={recovery} onCode={async code=>{await post('/api/admin/two-factor/verify',{code});onDone();}}/>
  <button type="button" className="ad-link" onClick={()=>setRecovery(!recovery)}>{recovery?'Use the authenticator app':'Use a recovery code'}</button>
 </section>;
}

/** QR code, then the first code. The recovery codes go up: they are shown once. */
export function SetupV2({onCodes,onChanged}:{onCodes:(codes:string[])=>void;onChanged:()=>void}){
 const [setup,setSetup]=useState<{secret:string;otpauthUrl:string}|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 async function start(){
  setBusy(true);setError('');
  try{setSetup(await post('/api/admin/two-factor/setup'));}
  catch(caught){setError(messageOf(caught));if(caught instanceof AdminError&&caught.code==='two_factor_enabled')onChanged();}
  finally{setBusy(false);}
 }
 async function confirm(code:string){
  try{onCodes((await post<{recoveryCodes:string[]}>('/api/admin/two-factor/confirm',{code})).recoveryCodes);}
  catch(caught){
   // Older than 15 minutes: this QR code no longer works.
   if(caught instanceof AdminError&&caught.code==='two_factor_setup_missing'){setSetup(null);setError('This QR code expired. Start again.');return;}
   if(caught instanceof AdminError&&caught.code==='two_factor_enabled')onChanged();
   throw caught;
  }
 }
 if(!setup)return <div className="ad-stack">
  <p>After your 1CE login, this panel will also ask for a 6-digit code from an app on your phone, such as Google Authenticator or 1Password.</p>
  <button type="button" className="ad-approve" disabled={busy} onClick={()=>void start()}><ShieldCheck size={15}/>{busy?'Starting…':'Set up'}</button>
  {error&&<p className="ad-error" role="alert">{error}</p>}
 </div>;
 return <div className="ad-setup">
  <QrCode value={setup.otpauthUrl}/>
  <ol>
   <li><b>Scan this code</b> with your authenticator app.
    <div className="ad-secret"><span>Or type this key:</span><code>{setup.secret.replace(/(.{4})(?=.)/g,'$1 ')}</code><CopyButton text={setup.secret}>Copy key</CopyButton></div></li>
   <li><b>Type the 6 digits</b> the app shows now.<CodeForm action="Turn on" onCode={confirm}/></li>
  </ol>
 </div>;
}

/** Shown once, above everything else, until the owner says they are saved. */
export function RecoveryCodesV2({codes,onDone}:{codes:string[];onDone:()=>void}){
 return <section className="ad-step" aria-labelledby="ad-codes">
  <h1 id="ad-codes">Save your recovery codes</h1>
  <p>If you lose your phone, each code opens this panel once. They are not shown again. Keep them somewhere safe, away from the phone.</p>
  <ul className="ad-codes">{codes.map(code=><li key={code}><code>{code}</code></li>)}</ul>
  <div className="ad-buttons"><CopyButton text={codes.join('\n')}>Copy codes</CopyButton><button type="button" className="ad-approve" onClick={onDone}>I saved them</button></div>
 </section>;
}

export function SecurityV2({twoFactor,onCodes,onChanged}:{twoFactor:TwoFactor;onCodes:(codes:string[])=>void;onChanged:()=>void}){
 const [action,setAction]=useState<'codes'|'off'|null>(null);
 if(!twoFactor.enabled)return <section aria-label="Security"><h2>Two-step sign-in <span>Off</span></h2><SetupV2 onCodes={onCodes} onChanged={onChanged}/></section>;
 const left=twoFactor.recoveryCodesLeft;
 return <section aria-label="Security">
  <h2>Two-step sign-in <span>On</span></h2>
  <div className="ad-stack">
   <p>This panel asks for a code from your authenticator app every 12 hours.</p>
   <p className={left<3?'ad-warn':undefined}>{left} recovery {left===1?'code':'codes'} left.{left<3?' Create new ones soon.':''}</p>
   <div className="ad-buttons">
    <button type="button" className="ad-ghost-button" aria-expanded={action==='codes'} onClick={()=>setAction(action==='codes'?null:'codes')}>New recovery codes</button>
    {!twoFactor.required&&<button type="button" className="ad-ghost-button ad-danger" aria-expanded={action==='off'} onClick={()=>setAction(action==='off'?null:'off')}>Turn off</button>}
   </div>
   {action&&<div className="ad-confirm" key={action}>
    <p>{action==='codes'?'The current recovery codes stop working.':'This panel will open with your 1CE login alone.'} Type a new code from your app; each code works once.</p>
    {action==='codes'?
     <CodeForm action="Create codes" onCode={async code=>{onCodes((await post<{recoveryCodes:string[]}>('/api/admin/two-factor/recovery-codes',{code})).recoveryCodes);}}/>:
     <CodeForm action="Turn off" onCode={async code=>{await post('/api/admin/two-factor/disable',{code});onChanged();}}/>}
   </div>}
  </div>
 </section>;
}
