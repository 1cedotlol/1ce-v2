import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import CoverTemplateV2 from './cover-template-v2';
import { COVER_TEMPLATE_CATALOG_V2 } from './cover-templates-catalog-v2';
import { COVER_PALETTE_V2, type CoverTemplateFitV2 } from './cover-templates-v2';
import './landing-v2.css';

// Public landing (direction "Pressed", T130/T131; use cases, T182). Every picture is a
// real capture of the app or a cover template, served as WebP from /landing.
// Browsers keep these files for hours: raise ART whenever a picture changes under the same name.
const ART='?v=2';
type Screen={name:string;w:number;h:number;sizes:number[]};
const screens={
 home:{name:'home',w:1260,h:640,sizes:[640,1260,2520]},
 phoneLock:{name:'phone-lock',w:390,h:844,sizes:[390,780]},
 phoneShared:{name:'phone-shared',w:390,h:844,sizes:[390,780]},
 activity:{name:'activity',w:520,h:606,sizes:[520,1040]},
 portal:{name:'portal',w:840,h:887,sizes:[840,1680]},
 versions:{name:'versions',w:840,h:784,sizes:[840,1680]},
 beat:{name:'beat',w:840,h:747,sizes:[840,1680]},
 video:{name:'video',w:840,h:598,sizes:[840,1680]},
 desktop:{name:'desktop',w:1280,h:712,sizes:[640,1280,2560]},
 naming:{name:'naming',w:553,h:352,sizes:[553,1106]},
 pitch:{name:'pitch',w:635,h:458,sizes:[635,1270]},
 connected:{name:'connected',w:539,h:123,sizes:[539,1078]},
} satisfies Record<string,Screen>;

// The page has no max width, so pictures grow with the window. On desktop `sizes` asks for
// about twice the drawn width: tilted captures with small text look soft at 1x.
function Shot({screen,alt,sizes}:{screen:Screen;alt:string;sizes:string}){
 const largest=screen.sizes[screen.sizes.length-1];
 return <img src={`/landing/${screen.name}-${largest}.webp${ART}`} srcSet={screen.sizes.map(size=>`/landing/${screen.name}-${size}.webp${ART} ${size}w`).join(', ')} sizes={sizes} width={screen.w} height={screen.h} alt={alt} loading="lazy" decoding="async"/>;
}

const sideA=[['Packs & folders','Home'],['Versions — v1, v2, v3','Beat page'],['Comments on the waveform','Beat page'],['Private link with password','Link'],['Opens, plays and downloads','Link'],['Download per track or all','Link']];
const sideB=[['Upload portal per folder','Portal'],['Cut a loop, save it as a copy','Beat page'],['9:16 video editor','Upload'],['Publish to YouTube, Instagram, TikTok','Upload'],['50 cover templates','Edit'],['1CE Desktop — Windows','Coming soon']];

// Hero discs and the covers strip: a still picture of each template, with the real
// template running over it when it moves in the app (spin, glint, slide...). The
// still stays visible until the template has loaded.
const heroDiscs=[['16','edu-cd-cromo'],['25','edu-cd-texto-orbita'],['04','boss-cd-impresso'],['20','edu-cd-glitch'],['18','edu-cd-ficha'],['26','edu-cd-tribal'],['22','edu-cd-meio-tom'],['06','boss-cd-vinil-giro']] as const;
const stripCovers=[['cassette','edu-pack-cassette'],['eclipse','edu-cd-eclipse'],['sampler','edu-pack-sampler'],['radar','edu-cd-radar'],['cartridge','edu-pack-cartridge'],['waveform','edu-cd-waveform'],['floppy','edu-pack-floppy'],['liquid','edu-cd-liquid'],['equalizer','edu-pack-equalizer'],['contour','edu-cd-contour']] as const;
const templateEntry=(id:string)=>COVER_TEMPLATE_CATALOG_V2.find(entry=>entry.id===id);
const isAnimated=(id:string)=>templateEntry(id)?.animated===true;
function LiveCover({id,fit}:{id:string;fit:CoverTemplateFitV2}){
 const entry=templateEntry(id)!;
 return <CoverTemplateV2 kind={entry.kind} templateId={entry.id} color={COVER_PALETTE_V2[0]} title={entry.kind==='cd'?'markdown 140 b':'Night Pack'}
  author="tofdidthat" fields={{bpm:140,key:'B',count:3}} fit={fit} playing/>;
}
// Template chunks load only when the strip comes near the screen.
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
 const [strip,stripNear]=useNear<HTMLDivElement>();
 return <div className="lp">
  <header className="lp-header">
   <span className="lp-pill"><i/>Invite-only beta</span>
   <nav><Link to="/login" className="lp-btn lp-login">Log in</Link><Link to="/register" className="lp-btn lp-join">Join the beta</Link></nav>
  </header>

  <section className="lp-hero">
   {heroDiscs.map(([file,id],index)=>{
    const src=`/landing/disc-${file}.webp${ART}`;
    return isAnimated(id)
     ?<span key={id} className={`lp-disc lp-disc-${index+1} lp-live lp-live-disc`} aria-hidden="true"><img src={src} width={202} height={202} alt="" decoding="async"/><span className="lp-live-art"><LiveCover id={id} fit="disc"/></span></span>
     :<img key={id} className={`lp-disc lp-disc-${index+1}`} src={src} width={202} height={202} alt="" aria-hidden="true" decoding="async"/>;
   })}
   <div className="lp-hero-flow">
    <img className="lp-logo" src="/landing/logo-900.webp" srcSet="/landing/logo-450.webp 450w, /landing/logo-900.webp 900w, /landing/logo-1640.webp 1640w" sizes="(max-width: 600px) 330px, (max-width: 1100px) 560px, 1640px" width={1005} height={520} alt="1CE" fetchPriority="high"/>
    <h1 className="lp-cond">Press every beat.<span>Cover it. Link it. Post it.</span></h1>
    <p className="lp-sub">Keep every version of a beat in one place, send it on a private link, see who played it, receive files back and post it as a 9:16 video.</p>
    <Ctas/>
   </div>
  </section>

  <div className="lp-marquee lp-cond" aria-hidden="true">Join the beta ✦ private links ✦ see who played it ✦ no account for listeners ✦ upload portal ✦ YouTube · Instagram · TikTok ✦ Join the beta ✦</div>

  <section className="lp-send">
   <div className="lp-send-text"><h2 className="lp-cond lp-chrome">Lock it. Send it.</h2>
    <p>One link for a beat, a pack or a folder. Artists play, comment and download without an account.</p>
    <ul>
     <li><b>Password</b> if you want one.</li>
     <li><b>Downloads</b> for all tracks, some, or none.</li>
     <li><b>Activity</b> with every open, play and download.</li>
     <li><b>Bell alert</b> when someone opens or plays it.</li>
    </ul>
   </div>
   <div className="lp-send-art">
    <div className="lp-phones"><Shot screen={screens.phoneLock} alt="A shared link asking for its password" sizes="(max-width: 1100px) 42vw, 32vw"/><Shot screen={screens.phoneShared} alt="A shared pack with comments and per-track downloads" sizes="(max-width: 1100px) 42vw, 32vw"/></div>
    <div className="lp-send-activity"><Shot screen={screens.activity} alt="The Activity tab of a link with its opens, plays and downloads" sizes="(max-width: 1100px) 92vw, 52vw"/></div>
   </div>
  </section>

  <section className="lp-back">
   <div>
    <h2 className="lp-cond">Tracklist</h2>
    <div className="lp-side"><h3 className="lp-cond">Side A — Keep &amp; send</h3><ul>{sideA.map(([title,where])=><li key={title}><span>{title}</span><em>{where}</em></li>)}</ul></div>
    <div className="lp-side"><h3 className="lp-cond">Side B — Receive &amp; post</h3><ul>{sideB.map(([title,where])=><li key={title}><span>{title}</span><em>{where}</em></li>)}</ul></div>
   </div>
   <div className="lp-jewel lp-tilt"><Shot screen={screens.home} alt="1CE Home with folders, packs and beats" sizes="(max-width: 1100px) 92vw, 120vw"/></div>
  </section>

  <section className="lp-cases">
   <article className="lp-case"><h3 className="lp-cond">Let them drop it.</h3><div className="lp-jewel"><Shot screen={screens.portal} alt="The upload portal page of a folder" sizes="(max-width: 1100px) 92vw, 84vw"/></div><p>Need vocals or stems back? Send the folder’s portal link. Artists drop MP3, WAV or a ZIP, and the files land in your folder with their name on it.</p></article>
   <article className="lp-case"><h3 className="lp-cond">Keep every take.</h3><div className="lp-jewel"><Shot screen={screens.versions} alt="The versions of a beat, from v1 to v3" sizes="(max-width: 1100px) 92vw, 84vw"/></div><p>New mix? Add it as v3 on the same beat. Go back to any version whenever you want, and the link you already sent stays the same.</p></article>
   <article className="lp-case"><h3 className="lp-cond">Loop it. Talk on it.</h3><div className="lp-jewel"><Shot screen={screens.beat} alt="A beat page with its version, a looped region and comments on the waveform" sizes="(max-width: 1100px) 92vw, 84vw"/></div><p>Loop the part you are working on, save the cut as a copy, and read comments pinned to the second they talk about.</p></article>
   <article className="lp-case"><h3 className="lp-cond">Turn it vertical.</h3><div className="lp-jewel"><Shot screen={screens.video} alt="The 9:16 video editor in Upload" sizes="(max-width: 1100px) 92vw, 84vw"/></div><p>Cover, name, BPM, key, waveform and credits on a 9:16 video, then publish to YouTube, Instagram and TikTok from the same page.</p></article>
  </section>

  <section className="lp-strip">
   <div className="lp-strip-top"><h2 className="lp-cond">50 covers. One click.</h2><p>No artwork yet? Pick a disc or a pack template, or use your own image.</p></div>
   <div className="lp-grid" role="img" aria-label="Ten of the 50 cover templates of 1CE" ref={strip}>
    {stripCovers.map(([file,id])=>isAnimated(id)
     ?<span key={id} className="lp-live lp-live-tile"><img src={`/landing/cover-${file}.webp`} width={300} height={300} alt="" loading="lazy" decoding="async"/>{stripNear&&<span className="lp-live-art"><LiveCover id={id} fit="full"/></span>}</span>
     :<img key={id} src={`/landing/cover-${file}.webp`} width={300} height={300} alt="" loading="lazy" decoding="async"/>)}
   </div>
  </section>

  <section className="lp-bonus">
   <div className="lp-obi lp-cond" aria-hidden="true"><span>Coming soon</span><span>Coming soon</span><span>Coming soon</span></div>
   <div className="lp-bonus-body">
    <div className="lp-bonus-text"><div><h2 className="lp-cond lp-chrome">1CE Desktop</h2><div className="lp-tags"><span className="is-soon">Coming soon</span><span>Windows</span><span>Private alpha</span><span>Part of the paid plan</span></div></div>
     <p>The studio half of 1CE. It opens your FL Studio projects, exports them one after the other and uploads the result to your 1CE.</p></div>
    <div className="lp-bonus-img"><Shot screen={screens.desktop} alt="1CE Desktop exporting a queue of beats to MP3, WAV and stems" sizes="(max-width: 600px) 150vw, (max-width: 1100px) 84vw, 172vw"/></div>
    <h3 className="lp-cond lp-chrome">Export the whole queue.</h3>
    <p className="lp-bonus-lead">Line up your projects, choose MP3, WAV and stems, and press export once. Each format goes to the folder you picked.</p>
    <div className="lp-bonus-cases">
     <article><h4 className="lp-cond">Name it right.</h4><p>One pattern names every file with its BPM, key and producer. Key detection is experimental.</p><Shot screen={screens.naming} alt="The naming pattern and export folders" sizes="(max-width: 1100px) 84vw, 54vw"/></article>
     <article><h4 className="lp-cond">Pitch it.</h4><p>A private link for each artist, so you know who opened and who played. You always send the message yourself.</p><Shot screen={screens.pitch} alt="A pitch contact with its private link and activity" sizes="(max-width: 1100px) 84vw, 54vw"/></article>
     <article><h4 className="lp-cond">Ask Claude.</h4><p>Type what you need. 1CE Desktop exports on your computer and uploads it. Works with ChatGPT too, only if you turn it on.</p><blockquote>“Export Midnight Drive and put it on my 1CE.”</blockquote><Shot screen={screens.connected} alt="The setting that lets Claude or ChatGPT ask for an export" sizes="(max-width: 1100px) 84vw, 54vw"/></article>
    </div>
    <div className="lp-bonus-cta"><Link to="/register" className="lp-btn lp-join">Join the beta</Link><span>Start with 1CE on the web.</span></div>
   </div>
  </section>

  <section className="lp-final">
   <h2 className="lp-cond">Get pressed.</h2>
   <p>1CE is in invite-only beta.</p>
   <Ctas/>
  </section>
  <footer className="lp-footer"><span>© 2026 1CE</span><nav><Link to="/terms">Terms of Service</Link><Link to="/privacy">Privacy Policy</Link></nav><div className="lp-bars" aria-hidden="true"/></footer>
 </div>;
}
