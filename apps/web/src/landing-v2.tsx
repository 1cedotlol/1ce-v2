import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import CoverTemplateV2 from './cover-template-v2';
import { COVER_TEMPLATE_CATALOG_V2 } from './cover-templates-catalog-v2';
import { COVER_PALETTE_V2, type CoverTemplateFitV2 } from './cover-templates-v2';
import './landing-v2.css';

// Public landing (direction "Pressed", T130/T131). Every picture is a real capture of
// the app or one of the 40 cover templates, served as WebP from /landing.
type Screen={name:string;w:number;h:number;sizes:number[]};
const screens={
 home:{name:'home',w:1260,h:640,sizes:[640,1260]},
 beat:{name:'beat',w:630,h:550,sizes:[630]},
 edit:{name:'edit',w:1060,h:778,sizes:[640,1060]},
 portal:{name:'portal',w:568,h:566,sizes:[568]},
 video:{name:'video',w:1420,h:887,sizes:[640,1420]},
 desktop:{name:'desktop',w:1280,h:800,sizes:[640,1280]},
 phoneLock:{name:'phone-lock',w:390,h:844,sizes:[390]},
 phoneShared:{name:'phone-shared',w:390,h:844,sizes:[390]},
} satisfies Record<string,Screen>;

function Shot({screen,alt,sizes}:{screen:Screen;alt:string;sizes:string}){
 const largest=screen.sizes[screen.sizes.length-1];
 return <img src={`/landing/${screen.name}-${largest}.webp`} srcSet={screen.sizes.map(size=>`/landing/${screen.name}-${size}.webp ${size}w`).join(', ')} sizes={sizes} width={screen.w} height={screen.h} alt={alt} loading="lazy" decoding="async"/>;
}

const discs=[16,25,4,20,18,26,22,6];
const covers=Array.from({length:40},(_,index)=>String(index).padStart(2,'0'));
const sideA=[['Packs & folders','Home'],['Versions — v1, v2, v3','Beat page'],['Comments on the waveform','Beat page'],['Shared link with password','Link'],['Download per track or all','Link']];
const sideB=[['Upload portal per folder','Portal'],['40 cover templates','Edit'],['9:16 video editor','Upload'],['Publish to YouTube, Instagram, TikTok','Upload'],['1CE Desktop — alpha, Windows','Bonus']];

// Covers and discs whose template moves in the app (spin, glint, slide...) play
// here too: the real template runs over its still picture, which stays visible
// until the template has loaded. cover-NN and disc-NN follow this order (the
// 40 source templates), rendered with the same demo item (plum, "markdown 140 b"
// / "Night Pack"). T164: the six still twins are no longer in the app catalog,
// so their pictures stay still.
const WALL_TEMPLATE_IDS=[
 'boss-cd-anel-luz','boss-cd-cristal','boss-cd-cristal-giro','boss-cd-fosco','boss-cd-impresso','boss-cd-impresso-giro',
 'boss-cd-vinil-giro','boss-cd-vinil-gravado','boss-pack-acrilico','boss-pack-acrilico-brilho','boss-pack-etiqueta',
 'boss-pack-fosco','boss-pack-mecanico','boss-pack-mecanico-giro','boss-pack-sai-gira','edu-cd-codigo-barras','edu-cd-cromo',
 'edu-cd-cromo-brilho','edu-cd-ficha','edu-cd-flip','edu-cd-glitch','edu-cd-gota','edu-cd-meio-tom','edu-cd-nanquim',
 'edu-cd-ponto-vermelho','edu-cd-texto-orbita','edu-cd-tribal','edu-pack-cromo','edu-pack-envelope','edu-pack-espinhos',
 'edu-pack-fume','edu-pack-gelo','edu-pack-grade','edu-pack-holo','edu-pack-jewel','edu-pack-jewel-3d','edu-pack-letreiro',
 'edu-pack-malha','edu-pack-obi','edu-pack-scanner'
] as const;
const wallEntry=(index:number)=>COVER_TEMPLATE_CATALOG_V2.find(entry=>entry.id===WALL_TEMPLATE_IDS[index]);
const isAnimated=(index:number)=>wallEntry(index)?.animated===true;
function LiveCover({index,fit}:{index:number;fit:CoverTemplateFitV2}){
 const entry=wallEntry(index)!;
 return <CoverTemplateV2 kind={entry.kind} templateId={entry.id} color={COVER_PALETTE_V2[0]} title={entry.kind==='cd'?'markdown 140 b':'Night Pack'}
  author="tofdidthat" fields={{bpm:140,key:'B',count:3}} fit={fit} playing/>;
}
// Template chunks load only when the wall comes near the screen.
function useNear<T extends Element>(){
 const ref=useRef<T|null>(null);
 const [near,setNear]=useState(false);
 useEffect(()=>{
  const element=ref.current;
  if(!element||near)return;
  if(typeof IntersectionObserver==='undefined'){setNear(true);return;}
  const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){setNear(true);observer.disconnect();}},{rootMargin:'600px 0px'});
  observer.observe(element);
  return()=>observer.disconnect();
 },[near]);
 return [ref,near] as const;
}

function Ctas(){return <div className="lp-ctas"><Link to="/register" className="lp-btn lp-join">Join the beta</Link><Link to="/login" className="lp-btn lp-login">Log in</Link></div>}

export default function LandingPageV2(){
 useEffect(()=>{
  const previous=document.title;
  document.title='1CE — Press every beat';
  return()=>{document.title=previous;};
 },[]);
 const [wall,wallNear]=useNear<HTMLDivElement>();
 return <div className="lp">
  <header className="lp-header">
   <span className="lp-pill"><i/>Invite-only beta</span>
   <nav><Link to="/login" className="lp-btn lp-login">Log in</Link><Link to="/register" className="lp-btn lp-join">Join the beta</Link></nav>
  </header>

  <section className="lp-hero">
   {discs.map((id,index)=>{
    const src=`/landing/disc-${String(id).padStart(2,'0')}.webp`;
    return isAnimated(id)
     ?<span key={id} className={`lp-disc lp-disc-${index+1} lp-live lp-live-disc`} aria-hidden="true"><img src={src} width={202} height={202} alt="" decoding="async"/><span className="lp-live-art"><LiveCover index={id} fit="disc"/></span></span>
     :<img key={id} className={`lp-disc lp-disc-${index+1}`} src={src} width={202} height={202} alt="" aria-hidden="true" decoding="async"/>;
   })}
   <div className="lp-hero-flow">
    <img className="lp-logo" src="/landing/logo-900.webp" srcSet="/landing/logo-450.webp 450w, /landing/logo-900.webp 900w, /landing/logo-1800.webp 1800w" sizes="(max-width: 600px) 330px, (max-width: 1100px) 560px, 820px" width={1005} height={520} alt="1CE" fetchPriority="high"/>
    <h1 className="lp-cond">Press every beat.<span>Cover it. Link it. Post it.</span></h1>
    <p className="lp-sub">1CE turns your beats and packs into objects: 40 covers, password links with per-track downloads, a drop-box portal and a 9:16 video for every release.</p>
    <Ctas/>
   </div>
  </section>

  <div className="lp-marquee lp-cond" aria-hidden="true">Join the beta ✦ 40 covers ✦ one link ✦ no account for listeners ✦ YouTube · Instagram · TikTok ✦ Join the beta ✦ 40 covers ✦</div>

  <section className="lp-wall">
   <div className="lp-wall-top"><h2 className="lp-cond lp-chrome">The wall.<br/>40 covers.</h2><p>Twenty discs, twenty packs. Chrome, crystal, vinyl, barcode, obi, jewel case. Every beat on 1CE wears one — on Home, in the player and on the shared link.</p></div>
   <div className="lp-grid" role="img" aria-label="The 40 cover templates of 1CE" ref={wall}>
    {covers.map((id,index)=>isAnimated(index)
     ?<span key={id} className="lp-live lp-live-tile"><img src={`/landing/cover-${id}.webp`} width={222} height={222} alt="" loading="lazy" decoding="async"/>{wallNear&&<span className="lp-live-art"><LiveCover index={index} fit="full"/></span>}</span>
     :<img key={id} src={`/landing/cover-${id}.webp`} width={222} height={222} alt="" loading="lazy" decoding="async"/>)}
   </div>
   <div className="lp-edit"><Shot screen={screens.edit} alt="The Edit window with the cover templates" sizes="(max-width: 1100px) 92vw, 720px"/><div><h3 className="lp-cond lp-chrome">One click<br/>in the Edit window.</h3><p>Pick a template, keep the title or hide it, or drop your own JPG, PNG or WebP. The preview turns while you choose.</p></div></div>
  </section>

  <section className="lp-back">
   <div>
    <h2 className="lp-cond">Tracklist</h2>
    <div className="lp-side"><h3 className="lp-cond">Side A — Keep &amp; send</h3><ul>{sideA.map(([title,where])=><li key={title}><span>{title}</span><em>{where}</em></li>)}</ul></div>
    <div className="lp-side"><h3 className="lp-cond">Side B — Receive &amp; post</h3><ul>{sideB.map(([title,where])=><li key={title}><span>{title}</span><em>{where}</em></li>)}</ul></div>
   </div>
   <div className="lp-jewel lp-tilt"><Shot screen={screens.home} alt="1CE Home with folders, packs and beats" sizes="(max-width: 1100px) 92vw, 760px"/></div>
  </section>

  <section className="lp-cases">
   <article className="lp-case"><h3 className="lp-cond">Loop it. Talk on it.</h3><div className="lp-jewel"><Shot screen={screens.beat} alt="A beat page with its version, a looped region and comments on the waveform" sizes="(max-width: 1100px) 92vw, 620px"/></div><p>Every beat page shows its version, lets you loop a region and save the cut as a copy, and keeps comments pinned to the second.</p></article>
   <article className="lp-case"><h3 className="lp-cond">Lock it. Send it.</h3><div className="lp-jewel"><div className="lp-phones"><Shot screen={screens.phoneLock} alt="A shared link asking for its password" sizes="(max-width: 600px) 40vw, 270px"/><Shot screen={screens.phoneShared} alt="A shared pack with comments and per-track downloads" sizes="(max-width: 600px) 40vw, 270px"/></div></div><p>Share a pack as a link, with a password if you want. Listeners play, comment and download — one track or all — without an account.</p></article>
   <article className="lp-case"><h3 className="lp-cond">Let them drop it.</h3><div className="lp-jewel"><Shot screen={screens.portal} alt="The upload portal page of a folder" sizes="(max-width: 1100px) 92vw, 620px"/></div><p>One link per folder. Artists drop MP3, WAV or a ZIP, and the files land in your folder with their name on it.</p></article>
   <article className="lp-case"><h3 className="lp-cond">Turn it vertical.</h3><div className="lp-jewel"><Shot screen={screens.video} alt="The 9:16 video editor in Upload" sizes="(max-width: 1100px) 92vw, 620px"/></div><p>Cover, name, BPM, key, waveform and credits on a 9:16 video, then publish to YouTube, Instagram and TikTok from the same page.</p></article>
  </section>

  <section className="lp-bonus">
   <div className="lp-obi lp-cond" aria-hidden="true">Bonus · Alpha</div>
   <div className="lp-bonus-text"><h2 className="lp-cond lp-chrome">1CE Desktop</h2><p>An early alpha for Windows. It renders the queue, finds the key while the next beat renders, renames, and exports WAV, MP3 and stems as a ZIP.</p>
    <div className="lp-tags"><span>Windows</span><span>Alpha</span><span>Find Key</span><span>WAV · MP3 · Stems ZIP</span></div></div>
   <div className="lp-bonus-img"><Shot screen={screens.desktop} alt="The 1CE Desktop render queue" sizes="(max-width: 1100px) 88vw, 700px"/></div>
  </section>

  <section className="lp-final">
   <h2 className="lp-cond">Get pressed.</h2>
   <p>1CE is in invite-only beta.</p>
   <Ctas/>
  </section>
  <footer className="lp-footer"><span>© 2026 1CE</span><nav><Link to="/terms">Terms of Service</Link><Link to="/privacy">Privacy Policy</Link></nav><div className="lp-bars" aria-hidden="true"/></footer>
 </div>;
}
