// T188: what a shared link looks like when it is pasted into a chat. Preview
// robots (Instagram, WhatsApp, iMessage…) do not run the site's JavaScript, so
// vercel.json sends only them here, for the item's title and cover. People keep
// getting the normal page. Links that are off, unknown or behind a password
// show the plain 1CE preview: nothing about the item leaves the API.
import {coverTemplateKindForProjectV2,normalizeCoverStyleV2,resolveCoverColorV2,resolveCoverTemplateIdV2} from '../src/cover-templates-v2.ts';

const API='https://1ce-v2-production.up.railway.app';
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const MAX_COVER=16*1024*1024;
/** Raise when the pictures in public/share-cards change: chats keep the old address. */
const CARDS='?v=1';
const WIDTH=1200,HEIGHT=630;

export type SharePreviewV2={
 id:string;owner_id:number;kind:'beat'|'pack';title:string;author:string|null;
 bpm:string|number|null;track_count:number|null;cover_file_id:number|string|null;cover_style:unknown;
};
type CardTagsV2={title:string;description:string;image:string;alt:string};

const text=(value:unknown,max:number)=>Array.from(String(value??'').replace(/[\u0000-\u001f\u007f\s]+/g,' ').trim()).slice(0,max).join('');
const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,char=>'&#'+char.charCodeAt(0)+';');

export async function readPreview(token:string):Promise<SharePreviewV2|null>{
 const response=await fetch(API+'/api/public/shared/'+token+'/preview',{signal:AbortSignal.timeout(5000)});
 if(!response.ok)return null;
 const preview=(await response.json() as {preview?:SharePreviewV2}).preview;
 return preview&&(preview.kind==='beat'||preview.kind==='pack')&&text(preview.title,1)?preview:null;
}

export function shareTags(origin:string,token:string,preview:SharePreviewV2|null):CardTagsV2{
 if(!preview)return {title:'1CE — Press every beat',description:'Cover it. Link it. Post it. Private links, plays and downloads, an upload portal and 9:16 videos for producers. Invite-only beta.',
  image:origin+'/landing/og-1200x630.jpg',alt:'The chrome 1CE logo with cover discs and the line Press every beat.'};
 const title=text(preview.title,120),author=text(preview.author,60);
 const beat=preview.kind==='beat',count=Number(preview.track_count);
 const facts=[(beat?'Beat':'Pack')+(author?' by '+author:''),
  beat?(preview.bpm?text(preview.bpm,8)+' BPM':''):count>0?count+(count===1?' beat':' beats'):'','Listen on 1CE'];
 let image:string;
 if(/^\d+$/.test(String(preview.cover_file_id??'')))image=origin+'/shared/'+token+'/card.jpg?v='+preview.cover_file_id;
 else{
  // The same template and colour as the app (see ProjectCoverV2).
  const kind=coverTemplateKindForProjectV2(preview.kind);
  const style=normalizeCoverStyleV2(preview.cover_style,kind);
  const color=resolveCoverColorV2(style.color,preview.id+':'+preview.owner_id,kind);
  image=origin+'/share-cards/'+resolveCoverTemplateIdV2(kind,style.template)+'-'+color.id+'.jpg'+CARDS;
 }
 return {title,description:facts.filter(Boolean).join(' · '),image,alt:title+' cover'};
}

export function shareHtml(url:string,tags:CardTagsV2):string{
 const og:[string,string][]=[['og:site_name','1CE'],['og:type','website'],['og:url',url],['og:title',tags.title],['og:description',tags.description],
  ['og:image',tags.image],['og:image:type','image/jpeg'],['og:image:width',String(WIDTH)],['og:image:height',String(HEIGHT)],['og:image:alt',tags.alt]];
 const twitter:[string,string][]=[['twitter:card','summary_large_image'],['twitter:title',tags.title],['twitter:description',tags.description],['twitter:image',tags.image]];
 return '<!doctype html><html lang="en"><head><meta charset="UTF-8"><title>'+escapeHtml(tags.title)+'</title>'+
  '<meta name="description" content="'+escapeHtml(tags.description)+'">'+
  og.map(([key,value])=>'<meta property="'+key+'" content="'+escapeHtml(value)+'">').join('')+
  twitter.map(([key,value])=>'<meta name="'+key+'" content="'+escapeHtml(value)+'">').join('')+
  '</head><body><a href="'+escapeHtml(url)+'">'+escapeHtml(tags.title)+'</a></body></html>';
}

/** The card's backdrop: the cover's own hue, as dark as the template cards. */
function backdropHsl({r,g,b}:{r:number;g:number;b:number}):[number,number]{
 const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;
 if(delta<12)return [0,0];
 const hue=max===r?((g-b)/delta+6)%6:max===g?(b-r)/delta+2:(r-g)/delta+4;
 return [Math.round(hue*60),Math.round(Math.min(38,delta/max*60))];
}

/** An uploaded cover on the same card as the templates: a CD for a beat, a sleeve for a pack. */
export async function composeCard(cover:Uint8Array,kind:'beat'|'pack'):Promise<Uint8Array>{
 const {default:sharp}=await import('sharp');
 const size=kind==='beat'?530:470,half=size/2;
 const left=kind==='beat'?(WIDTH-size)/2:319,top=(HEIGHT-size)/2;
 const art=await sharp(cover,{limitInputPixels:120e6}).rotate().resize(size,size,{fit:'cover'}).flatten({background:'#101015'}).png().toBuffer();
 const {dominant}=await sharp(art).stats();
 const [h,s]=backdropHsl(dominant);
 const cx=left+half,cy=HEIGHT/2;
 const svg=(body:string,width=WIDTH,height=HEIGHT)=>Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'">'+body+'</svg>');
 const hole=half*.16,r=size*.47,rx=cx+r*2*.28;
 const mask=svg(kind==='beat'
  ?'<path fill-rule="evenodd" d="M0 '+half+'a'+half+' '+half+' 0 1 0 '+size+' 0a'+half+' '+half+' 0 1 0 -'+size+' 0zM'+(half-hole)+' '+half+'a'+hole+' '+hole+' 0 1 0 '+hole*2+' 0a'+hole+' '+hole+' 0 1 0 -'+hole*2+' 0z"/>'
  :'<rect width="'+size+'" height="'+size+'" rx="26"/>',size,size);
 const masked=await sharp(art).ensureAlpha().composite([{input:mask,blend:'dest-in'}]).png().toBuffer();
 const back=svg('<defs><radialGradient id="b" cx=".5" cy=".42" r="1" gradientTransform="translate(.5 .42) scale(.9 1.2) translate(-.5 -.42)">'+
  '<stop offset="0" stop-color="hsl('+h+','+s+'%,34%)"/><stop offset=".55" stop-color="hsl('+h+','+s+'%,19%)"/><stop offset="1" stop-color="hsl('+h+','+s+'%,9%)"/></radialGradient>'+
  '<radialGradient id="v" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="hsl('+h+','+s+'%,46%)"/><stop offset=".55" stop-color="hsl('+h+','+s+'%,30%)"/><stop offset="1" stop-color="hsl('+h+','+s+'%,20%)"/></radialGradient>'+
  '<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".04"/><stop offset=".42" stop-color="#fff" stop-opacity=".3"/><stop offset=".6" stop-color="#fff" stop-opacity=".06"/><stop offset="1" stop-color="#fff" stop-opacity=".16"/></linearGradient>'+
  '<filter id="s" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur stdDeviation="20"/></filter></defs>'+
  '<rect width="100%" height="100%" fill="url(#b)"/><g fill-opacity=".6" filter="url(#s)">'+
  (kind==='beat'?'<circle cx="'+cx+'" cy="'+(cy+26)+'" r="'+half+'"/>'
   :'<circle cx="'+rx+'" cy="'+(cy+26)+'" r="'+r+'"/><rect x="'+left+'" y="'+(top+26)+'" width="'+size+'" height="'+size+'" rx="26"/>')+'</g>'+
  (kind==='pack'?'<circle cx="'+rx+'" cy="'+cy+'" r="'+r+'" fill="url(#v)"/><circle cx="'+rx+'" cy="'+cy+'" r="'+(r*.96)+'" fill="url(#g)"/><circle cx="'+rx+'" cy="'+cy+'" r="'+(r-.5)+'" fill="none" stroke="#fff" stroke-opacity=".14"/>':''));
 const hub=svg('<circle cx="'+cx+'" cy="'+cy+'" r="'+half*.24+'" fill="none" stroke="#25242b" stroke-width="'+half*.16+'"/><g fill="none" stroke="#000" stroke-opacity=".5"><circle cx="'+cx+'" cy="'+cy+'" r="'+half*.32+'"/><circle cx="'+cx+'" cy="'+cy+'" r="'+half*.165+'"/></g>');
 return sharp(back).composite([{input:masked,left,top},...(kind==='beat'?[{input:hub}]:[])]).jpeg({quality:82,mozjpeg:true}).toBuffer();
}

async function readCover(token:string,fileId:string):Promise<Uint8Array|null>{
 const response=await fetch(API+'/api/public/shared/'+token+'/cover/'+fileId,{signal:AbortSignal.timeout(8000)});
 if(!response.ok||Number(response.headers.get('content-length')??0)>MAX_COVER)return null;
 const bytes=new Uint8Array(await response.arrayBuffer());
 return bytes.length<=MAX_COVER?bytes:null;
}

export async function handleShare(request:Request):Promise<Response>{
 const url=new URL(request.url,'https://1ce.lol');
 const host=request.headers.get('x-forwarded-host')??request.headers.get('host')??'';
 const origin='https://'+(/^[a-z0-9.-]+$/i.test(host)?host:'1ce.lol');
 const token=url.searchParams.get('token')??'';
 const preview=TOKEN.test(token)?await readPreview(token).catch(()=>null):null;
 if(url.searchParams.get('card')==='1'){
  const card=preview&&/^\d+$/.test(String(preview.cover_file_id??''))
   ?await readCover(token,String(preview.cover_file_id)).then(cover=>cover&&composeCard(cover,preview.kind)).catch(()=>null):null;
  // A cover that cannot be read must not leave the chat without a picture.
  if(!card)return new Response(null,{status:302,headers:{Location:origin+'/landing/og-1200x630.jpg','Cache-Control':'no-store'}});
  return new Response(card as BodyInit,{headers:{'Content-Type':'image/jpeg','Cache-Control':'public, max-age=600'}});
 }
 const page=TOKEN.test(token)?origin+'/shared/'+token:origin+'/';
 return new Response(shareHtml(page,shareTags(origin,token,preview)),{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
}

export default {fetch:handleShare};
