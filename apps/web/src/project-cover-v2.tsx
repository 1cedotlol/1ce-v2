import React,{createContext,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ProjectCoverCacheV2,type CoverLoaderV2} from './project-cover-cache-v2';
import {subscribeV2DataChanges} from './data-refresh-v2';
import CoverTemplateV2 from './cover-template-v2';
import {createPortal} from 'react-dom';
import {coverColorCssV2,coverTemplateKindForProjectV2,coverTemplateRecordBoxV2,normalizeCoverStyleV2,resolveCoverColorV2,resolveCoverTemplateIdV2,type CoverColorV2} from './cover-templates-v2';
import {apiBase,apiRequest} from './api-client-v2';
import './project-grid-tokens-v2.css';

type CoverContextValueV2={cache:ProjectCoverCacheV2;revision:number};
const CoverContext=createContext<CoverContextValueV2|null>(null);

// Always request authorization from the API; the browser keeps only a bounded
// in-memory copy of the response for this viewer's current Workspace lifetime.
async function loadAuthorizedCover(ownerId:number,fileId:number,signal:AbortSignal):Promise<Blob>{
 if(!apiBase)throw Error('Cover API is not configured');
 const response=await apiRequest('/api/public/cover/'+ownerId+'/'+fileId,{cache:'no-store',signal});
 if(!response.ok)throw Error('Cover unavailable');
 return response.blob();
}

export function ProjectCoverCacheProviderV2({viewerId,loader=loadAuthorizedCover,children}:{viewerId?:number|null;loader?:CoverLoaderV2;children:React.ReactNode}){
 // A new viewer gets a completely separate cache, including when switching
 // between anonymous and authenticated profiles within one SPA session.
 // T144: a share link page passes a token-scoped loader (stable per token).
 const cache=useMemo(()=>new ProjectCoverCacheV2(loader),[viewerId,loader]);
 const [revision,setRevision]=useState(0);
 useEffect(()=>()=>cache.clear(),[cache]);
 // Relevant owner mutations invalidate that owner's covers immediately. Bumping
 // the revision re-runs every mounted cover lease, so a changed, deleted or
 // first-published cover is fetched again without waiting for the 30 minute TTL
 // and without touching other accounts' cached covers.
 useEffect(()=>subscribeV2DataChanges(['library','publications'],change=>{
  if(change.actorId===null)return;
  cache.invalidateOwner(change.actorId);
  setRevision(value=>value+1);
 }),[cache]);
 return <CoverContext.Provider value={{cache,revision}}>{children}</CoverContext.Provider>;
}

export function useProjectCoverUrlV2(ownerId?:number|null,fileId?:number|null):string{
 const context=useContext(CoverContext);
 if(!context)throw Error('ProjectCoverCacheProviderV2 is required above cover consumers');
 const {cache,revision}=context;
 const valid=Number.isSafeInteger(ownerId)&&Number(ownerId)>0&&Number.isSafeInteger(fileId)&&Number(fileId)>0;
 const key=valid?ownerId+':'+fileId:'';
 const [loaded,setLoaded]=useState<{cache:ProjectCoverCacheV2;key:string;url:string|null}|null>(null);
 // Never render the previous viewer's, previous file's or invalidated Blob URL,
 // even for a single render before the effect for the new identity runs.
 const cached=valid?cache.peek(Number(ownerId),Number(fileId)):null;
 const url=loaded?.cache===cache&&loaded.key===key&&cached?loaded.url:cached;
 useEffect(()=>{
  if(!valid){setLoaded(null);return;}
  const lease=cache.acquire(Number(ownerId),Number(fileId));
  let alive=true;
  setLoaded({cache,key,url:lease.url});
  void lease.ready.then(next=>{if(alive)setLoaded({cache,key,url:next});});
  return()=>{alive=false;lease.release();};
 },[cache,key,revision]);
 return url||'';
}

// Sample only the already authorized, loaded cover image (its URL is a
// viewer-scoped Blob URL). This never makes a second request or persists pixels.
function dominantPackCoverColorV2(image:HTMLImageElement):string|null{
 try{
  const canvas=document.createElement('canvas');
  canvas.width=36;canvas.height=36;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  if(!context)return null;
  context.drawImage(image,0,0,canvas.width,canvas.height);
  const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;
  const buckets=new Map<number,{weight:number,count:number,r:number,g:number,b:number}>();
  for(let i=0;i<pixels.length;i+=4){
   const alpha=pixels[i+3]/255;
   if(alpha<.4)continue;
   const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
   const max=Math.max(r,g,b),min=Math.min(r,g,b);
   const saturation=max?((max-min)/max):0;
   // Group similar colors rather than taking a flat average. Slightly favor
   // visible chromatic areas over black artwork borders or highlights.
   const weight=alpha*(.8+1.2*saturation)*(max<24?.65:1);
   const key=((r>>5)<<6)|((g>>5)<<3)|(b>>5);
   const bucket=buckets.get(key)||{weight:0,count:0,r:0,g:0,b:0};
   bucket.weight+=weight;bucket.count++;bucket.r+=r;bucket.g+=g;bucket.b+=b;
   buckets.set(key,bucket);
  }
  let winner:{weight:number;count:number;r:number;g:number;b:number}|null=null;
  for(const bucket of buckets.values())if(!winner||bucket.weight>winner.weight)winner=bucket;
  if(!winner)return null;
  const r=winner.r/winner.count,g=winner.g/winner.count,b=winner.b/winner.count;
  // Keep very dark covers visible as a disc without changing their hue.
  const peak=Math.max(r,g,b);
  const lift=peak<64?64/Math.max(1,peak):1;
  return 'rgb('+[r,g,b].map(channel=>Math.min(255,Math.round(channel*lift))).join(',')+')';
 }catch{return null;} // Unsupported canvas or tainted image: neutral disc.
}

// Use exactly the sleeve's palette algorithm for the dock. Decoding an
// existing viewer-authorized Blob URL makes no new media request.
export function useRecordDiscColorV2(src:string):string|null{
 const [sample,setSample]=useState<{src:string;color:string|null}|null>(null);
 useEffect(()=>{
  if(!src){setSample(null);return;}
  let alive=true;
  const image=new Image();
  image.onload=()=>{if(alive)setSample({src,color:dominantPackCoverColorV2(image)});};
  image.onerror=()=>{if(alive)setSample({src,color:null});};
  image.src=src;
  return()=>{alive=false;image.onload=null;image.onerror=null;};
 },[src]);
 return sample?.src===src?sample.color:null;
}

function coverColorBackground(color:CoverColorV2,kind:'beat'|'pack'):string{
 if(kind==='beat')return 'radial-gradient(circle at 35% 30%,hsl('+color.h+' '+color.s+'% '+Math.min(82,color.l+14)+'%) 0%,hsl('+color.h+' '+color.s+'% '+color.l+'%) 55%,hsl('+color.h+' '+color.s+'% '+Math.max(6,color.l-10)+'%) 100%)';
 return 'linear-gradient(150deg,hsl('+color.h+' '+color.s+'% '+Math.min(80,color.l+12)+'%) 0%,hsl('+color.h+' '+color.s+'% '+color.l+'%) 55%,hsl('+color.h+' '+color.s+'% '+Math.max(6,color.l-10)+'%) 100%)';
}

// One cover component across Library, Catalog, Saves and pack/beat details.
// A missing or unauthorized image has the same fallback in every view: the
// item's fixed palette colour, optionally with one of the 40 cover templates.
export default function ProjectCoverV2({ownerId,fileId,title,className,alt,fallbackLogo=false,fallbackPackLogo=false,
 coverStyle,kind,projectId,author,playing=false,animateOnHover=false,fields}:{
 ownerId?:number|null;fileId?:number|null;title:string;className:string;alt?:string;
 fallbackLogo?:boolean;fallbackPackLogo?:boolean;
 coverStyle?:unknown;kind?:'beat'|'pack';projectId?:string|null;author?:string|null;
 playing?:boolean;animateOnHover?:boolean;fields?:{bpm?:string|number|null;key?:string|null;count?:number|null};
}) {
 const src=useProjectCoverUrlV2(ownerId,fileId);
 const root=useRef<HTMLDivElement|null>(null);
 const resolvedKind: 'beat'|'pack'=kind??(fallbackPackLogo?'pack':'beat');
 const templateKind=coverTemplateKindForProjectV2(resolvedKind);
 const style=normalizeCoverStyleV2(coverStyle,templateKind);
 // Stable per item: the same colour in Home, the open pack, the player and the
 // shared link, on every device.
 const color=resolveCoverColorV2(style.color,(projectId??title)+':'+(ownerId??0),templateKind);
 // T152: a CD without a cover image uses the default CD template (and its
 // colour) instead of a plain palette circle; a chosen template still wins.
 const hasTemplate=!src&&(style.template!==null||(resolvedKind==='beat'&&!fileId));
 // T164: a pack template with its own disc lends that disc to the sleeve.
 const recordBox=hasTemplate&&resolvedKind==='pack'?coverTemplateRecordBoxV2(resolveCoverTemplateIdV2(templateKind,style.template)):null;
 const [vinyl,setVinyl]=useState<HTMLElement|null>(null);
 useLayoutEffect(()=>{
  const sleeve=root.current?.closest<HTMLElement>('.v2-pack-sleeve');
  setVinyl(sleeve?.querySelector<HTMLElement>(':scope>.v2-pack-sleeve-record>.v2-pack-sleeve-vinyl')??null);
 },[]);
 // Never carry the previous cover's palette across account, pack, or asset changes.
 // Without a cover image the plain disc wears the item's colour (not grey).
 const discColor=coverColorCssV2(color);
 useLayoutEffect(()=>{
  const sleeve=root.current?.closest<HTMLElement>('.v2-pack-sleeve');
  sleeve?.style.removeProperty('--v2-pack-disc-color');
  if(!src)sleeve?.style.setProperty('--v2-pack-disc-color',discColor);
  return()=>{sleeve?.style.removeProperty('--v2-pack-disc-color');};
 },[src,ownerId,fileId,discColor]);
 const onCoverLoad=(event:React.SyntheticEvent<HTMLImageElement>)=>{
  const sleeve=root.current?.closest<HTMLElement>('.v2-pack-sleeve');
  if(!sleeve)return;
  const color=dominantPackCoverColorV2(event.currentTarget);
  if(color)sleeve.style.setProperty('--v2-pack-disc-color',color);
 };
 const colored=!src&&!hasTemplate;
 return <div ref={root}
  className={className+(!src?' is-cover-fallback':'')+(!src&&!fallbackLogo&&fallbackPackLogo?' v2-pack-logo-fallback':'')+(hasTemplate?' v2-cover-template':'')}
  style={colored?{backgroundImage:coverColorBackground(color,resolvedKind)}:undefined}>
  {src?<img src={src} alt={alt??(title+' cover')} onLoad={onCoverLoad}/>:
   hasTemplate?<CoverTemplateV2 kind={templateKind} templateId={style.template} color={color} title={title}
    author={author??null} showTitle={style.showTitle} playing={playing} animateOnHover={animateOnHover}
    fit={resolvedKind==='pack'?'sleeve':'disc'} fields={fields} label={alt??(title+' cover')}/>:
   fallbackLogo?<img className="v2-brand-fallback-logo" src="/1ce-logo.png" alt="1CE"/>:
   fallbackPackLogo?<img className="v2-brand-pack-fallback-logo" src="/1ce-logo.png" alt="1CE"/>:
   <span>{title.trim().charAt(0).toUpperCase()||'♪'}</span>}
  {recordBox&&vinyl&&createPortal(<CoverTemplateV2 kind={templateKind} templateId={style.template} color={color} title={title}
   author={author??null} showTitle={style.showTitle} spin={false} fit="record" fields={fields}/>,vinyl)}
 </div>;
}
