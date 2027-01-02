// T241: the picture of a shared link, drawn from its uploaded cover. The two
// functions below are a copy of apps/web/api/share.ts, which still serves the
// Vercel site: change both or neither (apps/web/test/t241-share-card.test.mjs
// compares them). Only share-card-process.ts runs this, outside the API process.
const WIDTH=1200,HEIGHT=630;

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
