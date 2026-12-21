import {COVER_TEMPLATE_CATALOG_V2,COVER_TEMPLATE_MERGED_IDS_V2,type CoverTemplateAssetV2,type CoverTemplateCatalogEntryV2,type CoverTemplateFieldV2,type CoverTemplateKindV2} from './cover-templates-catalog-v2.ts';

export {COVER_TEMPLATE_SHARED_CSS_V2} from './cover-templates-catalog-v2.ts';
export type {CoverTemplateAssetV2,CoverTemplateFieldV2,CoverTemplateKindV2};
export type CoverTemplateMetaV2=CoverTemplateCatalogEntryV2;
/** Root-relative logo used by the artwork (inline it as a data URL for canvas/foreignObject). */
export const COVER_TEMPLATE_LOGO_SRC_V2='/1ce-logo.png';

/**
 * Templates whose 1CE logo sits on the centre of the disc. Over the hole, the
 * logo's "C" draws a ring around it that reads as a second hole, so the logo is
 * printed smaller, below the hole (T128).
 */
export const COVER_TEMPLATE_HUB_LOGO_IDS_V2=[
 'boss-cd-anel-luz','boss-cd-fosco','boss-cd-vinil-giro',
 'boss-pack-acrilico-brilho','boss-pack-mecanico-giro',
 'edu-cd-cromo','edu-cd-cromo-brilho','edu-cd-glitch','edu-cd-texto-orbita'
] as const;
// Component-level rules; injected before the shared and per-template CSS.
export const COVER_TEMPLATE_BASE_CSS_V2=[
 '.v2-tpl{--spin-duration:8s;--play:paused;position:relative;display:block;width:100%;height:100%;container-type:size;transform-origin:0 0;font-family:Inter,ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased;line-height:normal;color:#f2f2ef;user-select:none;-webkit-user-select:none}',
 '.v2-tpl *,.v2-tpl *::before,.v2-tpl *::after{box-sizing:border-box;margin:0;padding:0}',
 '.v2-tpl img{-webkit-user-drag:none}',
 // Animated templates only move while the item plays (or on hover when enabled).
 '.v2-tpl.is-playing,.v2-tpl.is-hover-play:hover{--play:running}',
 // The app rotates the disc itself (real audio time): lock only the template's disc spin.
 '.v2-tpl.no-spin{--spin-play:paused}',
 '.v2-tpl.is-untitled .ttl,.v2-tpl.is-untitled [data-layer="title"],.v2-tpl.is-untitled [data-layer="title-ring"]{display:none!important}',
 // Sleeve: the app keeps its own disc that slides out, so the template's is hidden.
 '.v2-tpl.fit-sleeve .rec,.v2-tpl.fit-sleeve [data-layer="disc"]{display:none!important}',
 // T164 record: the sleeve's disc shows the template's own disc, at rest (the
 // app turns it with the player); the case, frame and text are not drawn.
 '.v2-tpl.fit-record *{visibility:hidden}',
 '.v2-tpl.fit-record :is(.cd,.cd *,.hole){visibility:visible}',
 '.v2-tpl.fit-record :is(.rec,.obj){transform:none!important;animation:none!important}',
 // T164 acrylic: the case stays still; only the disc inside turns while playing.
 '.v2-tpl[data-tpl="boss-pack-acrilico-brilho"] .sweep{display:none}',
 // While a template loads, show its colour in its own disc/frame box.
 '.v2-tpl.is-loading::before{content:"";position:absolute;left:calc(var(--v2tpl-bx)*1%);top:calc(var(--v2tpl-by)*1%);width:calc(var(--v2tpl-bw)*1%);height:calc(var(--v2tpl-bh)*1%);background:linear-gradient(150deg,hsl(var(--h) var(--s) calc(var(--l) + 12%)),hsl(var(--h) var(--s) var(--l)) 55%,hsl(var(--h) var(--s) calc(var(--l) - 10%)))}',
 '.v2-tpl.is-loading[data-kind="cd"]::before{border-radius:50%}',
 '.v2-tpl.is-loading[data-kind="pack-frame"]::before{border-radius:4cqw}',
 // T128: one hole per disc.
 // The app's old player widget styles `.spin` (width/height 100%) and `.bar`
 // (margins) globally. On a template that moved the spinning disc off its centre,
 // so the disc's own cut-out showed as a second hole circling the real one.
 '.v2-tpl .spin{width:auto;height:auto}',
 '.v2-tpl .bar{margin:0}',
 // T173: the hole is a real opening, so any page background (light themes too)
 // shows through it. Same size as the edu discs; the vinyl keeps its small one.
 '.v2-tpl .hole{background:none!important;box-shadow:none!important}',
 '.v2-tpl .cut{--hub:16%;-webkit-mask:radial-gradient(circle closest-side,#0000 calc(var(--hub) - .4%),#000 calc(var(--hub) + .3%))!important;mask:radial-gradient(circle closest-side,#0000 calc(var(--hub) - .4%),#000 calc(var(--hub) + .3%))!important}',
 '.v2-tpl[data-tpl="boss-cd-vinil-giro"] .cut{--hub:6.5%}',
 // T174: the clear plastic hub of a real CD: a lit rim on the opening, a
 // see-through band and a fine outer line. It sits under
 // the logo (z-index 5). The other edu discs draw their own.
 '.v2-tpl :is(.cut,.pv,.orb,.mt)::after{--hub-ring:var(--hub,16%);content:"";position:absolute;inset:0;border-radius:50%;pointer-events:none;z-index:4;background:radial-gradient(circle closest-side,#0000 calc(var(--hub-ring) - .4%),#ffffffc4 calc(var(--hub-ring) + .2%) calc(var(--hub-ring) + 1%),#0000004d calc(var(--hub-ring) + 1.6%) calc(var(--hub-ring) + 2.2%),#ffffff2e calc(var(--hub-ring) + 2.8%) calc(var(--hub-ring) + 8.4%),#ffffff8c calc(var(--hub-ring) + 8.8%) calc(var(--hub-ring) + 9.4%),#00000038 calc(var(--hub-ring) + 9.9%) calc(var(--hub-ring) + 10.3%),#0000 calc(var(--hub-ring) + 10.8%))}',
 // Crystal and acrylic discs: no concentric rings around the hole (their own
 // first background layer); the sheen and the tint stay.
 ...(()=>{
  const sheen='conic-gradient(from 200deg,#ffffff10,#ffffff55 20deg,#ffffff10 40deg,#ffffff08 120deg,#9cc2f555 150deg,#f0b7ff66 165deg,#fff3a855 180deg,#9fd8c955 195deg,#ffffff10 215deg,#ffffff08 300deg,#ffffff40 330deg,#ffffff10 350deg)';
  return [
   '.v2-tpl[data-tpl="boss-cd-cristal-giro"] .crystal{background:'+sheen+',radial-gradient(circle,#2a2a30cc,#16161acc)!important}',
   '.v2-tpl[data-tpl="boss-pack-acrilico-brilho"] .crystal{background:'+sheen+',radial-gradient(circle at 35% 30%,hsl(var(--h) var(--s) calc(var(--l) + 12%)),hsl(var(--h) var(--s) calc(var(--l) - 4%)))!important}'
  ];
 })(),
 // Ice keeps its own frosty tint for every item colour; only the disc inside takes the colour.
 '.v2-tpl[data-tpl="edu-pack-gelo"] .ice{--h:205}',
 // On a sleeve the item's disc rests behind the frame: a fixed ice base stops it tinting the frost.
 '.v2-tpl.fit-sleeve[data-tpl="edu-pack-gelo"] .ice{background-color:#5b666e}',
 // Logo below the hole. `translate`/`scale` compose with the templates' own
 // transform animations (glitch, spin); the logo turns with the disc.
 '.v2-tpl:is('+COVER_TEMPLATE_HUB_LOGO_IDS_V2.map(id=>'[data-tpl="'+id+'"]').join(',')+') .cd :is(.logo,.ch,.sl){translate:0 37%;scale:.75}',
 '@media (prefers-reduced-motion:reduce){.v2-tpl,.v2-tpl *{animation:none!important;transition:none!important}}'
].join('');

// Coverless beats and packs: a fixed dark, low-saturation colour per item
// ("Paleta 1 - Escuros foscos", approved by the owner) under the white logo.
export const COVER_PALETTE_V2=[
 {id:'plum',name:'Plum',h:268,s:24,l:26},
 {id:'navy',name:'Navy',h:222,s:30,l:25},
 {id:'petrol',name:'Petrol',h:188,s:28,l:22},
 {id:'moss',name:'Moss',h:152,s:20,l:21},
 {id:'olive',name:'Olive',h:78,s:16,l:23},
 {id:'caramel',name:'Caramel',h:36,s:24,l:28},
 {id:'brick',name:'Brick',h:14,s:32,l:27},
 {id:'wine',name:'Wine',h:350,s:28,l:26},
 {id:'slate',name:'Slate',h:212,s:12,l:28},
 {id:'graphite',name:'Graphite',h:0,s:0,l:20}
] as const;
export type CoverPaletteIdV2=typeof COVER_PALETTE_V2[number]['id'];
export type CoverColorV2=typeof COVER_PALETTE_V2[number];
export type CoverColorChoiceV2='auto'|CoverPaletteIdV2;

/**
 * T164: the source ships some looks twice, once still and once animated, with
 * the same artwork. The generator ports only the animated one (animations run
 * while the item plays or on hover); the still id stays valid for items saved
 * with it and resolves to the kept template.
 */
export const COVER_TEMPLATE_ALIASES_V2:ReadonlyMap<string,string>=new Map(Object.entries(COVER_TEMPLATE_MERGED_IDS_V2));
export const COVER_TEMPLATES_V2:readonly CoverTemplateMetaV2[]=COVER_TEMPLATE_CATALOG_V2;
export const DEFAULT_CD_TEMPLATE_V2='boss-cd-fosco';
export const DEFAULT_PACK_TEMPLATE_V2='boss-pack-sai-gira';

/**
 * T164: where each pack template draws its disc, in % of the template square
 * [x, y, width, height], measured with the case at rest. The library's sleeve
 * slides this disc out instead of a plain grey one. Label has no disc; Acrylic
 * case and Mechanical show their disc inside the case, so the sleeve shows no
 * second one (COVER_TEMPLATE_DISC_INSIDE_IDS_V2).
 */
const PACK_RECORD_BOX_V2:readonly [number,number,number,number]=[6,12,76,76];
export const COVER_TEMPLATE_DISC_INSIDE_IDS_V2=['boss-pack-acrilico-brilho','boss-pack-mecanico-giro'] as const;
export const COVER_TEMPLATE_RECORD_BOXES_V2:ReadonlyMap<string,readonly [number,number,number,number]>=new Map([
 ['boss-pack-sai-gira',PACK_RECORD_BOX_V2],
 ...COVER_TEMPLATE_CATALOG_V2.filter(entry=>entry.id.startsWith('edu-pack-')).map(entry=>[entry.id,PACK_RECORD_BOX_V2] as const)
]);

const templatesById=new Map(COVER_TEMPLATES_V2.map(entry=>[entry.id,entry]));
const paletteById=new Map<string,CoverColorV2>(COVER_PALETTE_V2.map(color=>[color.id,color]));

export function coverTemplateKindForProjectV2(projectKind:'beat'|'pack'):CoverTemplateKindV2{
 return projectKind==='pack'?'pack-frame':'cd';
}
// A merged (still) id returns the kept template.
export function getCoverTemplateV2(id:unknown):CoverTemplateMetaV2|undefined{
 return typeof id==='string'?templatesById.get(COVER_TEMPLATE_ALIASES_V2.get(id)??id):undefined;
}
export function isCoverTemplateIdV2(id:unknown,kind?:CoverTemplateKindV2):id is string{
 const entry=getCoverTemplateV2(id);
 return Boolean(entry&&(!kind||entry.kind===kind));
}
export function coverTemplatesForKindV2(kind:CoverTemplateKindV2):readonly CoverTemplateMetaV2[]{
 return COVER_TEMPLATES_V2.filter(entry=>entry.kind===kind);
}
// An unknown, removed or wrong-kind template falls back to the default look.
export function resolveCoverTemplateIdV2(kind:CoverTemplateKindV2,id?:string|null):string{
 const entry=getCoverTemplateV2(id);
 return entry&&entry.kind===kind?entry.id:kind==='pack-frame'?DEFAULT_PACK_TEMPLATE_V2:DEFAULT_CD_TEMPLATE_V2;
}
/** The disc box of a pack template, or null when it has no disc (or is a CD template). */
export function coverTemplateRecordBoxV2(id?:string|null):readonly [number,number,number,number]|null{
 const entry=getCoverTemplateV2(id);
 return entry&&entry.kind==='pack-frame'?COVER_TEMPLATE_RECORD_BOXES_V2.get(entry.id)??null:null;
}

export function isCoverPaletteIdV2(value:unknown):value is CoverPaletteIdV2{
 return typeof value==='string'&&paletteById.has(value);
}
// Stable across sessions, devices and viewers: the same item always gets the
// same colour in Home, the open pack, the player and the shared link.
export function autoCoverColorV2(seed:string|number):CoverColorV2{
 let hash=0x811c9dc5;
 for(const char of String(seed)){
  hash^=char.codePointAt(0)??0;
  hash=Math.imul(hash,0x01000193)>>>0;
 }
 return COVER_PALETTE_V2[hash%COVER_PALETTE_V2.length];
}
// T154: a CD on 'auto' wears the CD template's own colour (Plum, the template
// default) instead of a per-item hash; packs keep the per-item colour.
export const CD_TEMPLATE_COLOR_V2:CoverPaletteIdV2='plum';
export function resolveCoverColorV2(choice:unknown,seed:string|number,kind?:CoverTemplateKindV2):CoverColorV2{
 if(isCoverPaletteIdV2(choice))return paletteById.get(choice)!;
 return kind==='cd'?paletteById.get(CD_TEMPLATE_COLOR_V2)!:autoCoverColorV2(seed);
}
export function coverColorCssV2(color:CoverColorV2,shift=0):string{
 return 'hsl('+color.h+' '+color.s+'% '+Math.max(0,Math.min(100,color.l+shift))+'%)';
}

// Per-item choice saved by the Edit window. Anything unexpected (old rows,
// tampered requests, removed templates) normalizes to the safe default.
export type CoverStyleV2={color:CoverColorChoiceV2;template:string|null;showTitle:boolean};
export const DEFAULT_COVER_STYLE_V2:CoverStyleV2=Object.freeze({color:'auto',template:null,showTitle:true});
export function normalizeCoverStyleV2(input:unknown,kind?:CoverTemplateKindV2):CoverStyleV2{
 const value=input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:{};
 return {
  color:isCoverPaletteIdV2(value.color)?value.color:'auto',
  template:isCoverTemplateIdV2(value.template,kind)?getCoverTemplateV2(value.template)!.id:null,
  showTitle:typeof value.showTitle==='boolean'?value.showTitle:true
 };
}

// User text reaches templates only as a CSS string value (inline custom
// property) or textContent, never as markup.
export function coverCssStringV2(value:unknown,max=120):string{
 const text=typeof value==='string'||typeof value==='number'?String(value):'';
 const clean=Array.from(text.replace(/[\u0000-\u001f\u007f]+/g,' ').trim()).slice(0,max).join('');
 return '"'+clean.replace(/[\\"]/g,'\\$&')+'"';
}

// full: the whole template (Edit picker, video editor).
// disc: a CD's disc fills the parent circle. sleeve: a pack's frame fills the
// parent square and the template's own disc is hidden. record: only a pack's
// own disc, filling the parent circle (the disc that slides out of the sleeve).
export type CoverTemplateFitV2='full'|'disc'|'sleeve'|'record';
export function resolveCoverTemplateFitV2(kind:CoverTemplateKindV2,fit?:CoverTemplateFitV2|null):CoverTemplateFitV2{
 if(fit==='disc'&&kind==='cd')return 'disc';
 if((fit==='sleeve'||fit==='record')&&kind==='pack-frame')return fit;
 return 'full';
}
const round=(value:number)=>Math.round(value*10000)/10000;
export function coverTemplateFitTransformV2(box:readonly [number,number,number,number],fit:CoverTemplateFitV2):string|null{
 if(fit==='full')return null;
 const [x,y,w,h]=box,sx=100/w,sy=100/h;
 return 'translate('+round(-x*sx)+'%,'+round(-y*sy)+'%) scale('+round(sx)+','+round(sy)+')';
}

export type CoverTemplateOptionsV2={
 kind:CoverTemplateKindV2;
 /** null/unknown/wrong kind uses the default look for the kind. */
 templateId?:string|null;
 color:CoverColorV2;
 title?:string|null;
 author?:string|null;
 showTitle?:boolean;
 /** Animated templates only move while playing (and on hover when enabled). */
 playing?:boolean;
 animateOnHover?:boolean;
 /** false locks only the disc rotation (the app rotates the disc itself). */
 spin?:boolean;
 spinSeconds?:number|null;
 fit?:CoverTemplateFitV2;
 fields?:{bpm?:string|number|null;key?:string|null;count?:number|null};
 className?:string;
 /** Accessible name; without it the artwork is decorative. */
 label?:string;
};
export function coverTemplateClassNameV2(options:CoverTemplateOptionsV2,loading:boolean):string{
 const fit=resolveCoverTemplateFitV2(options.kind,options.fit);
 return ['v2-tpl','fit-'+fit,loading&&'is-loading',options.playing&&'is-playing',options.animateOnHover&&'is-hover-play',
  options.spin===false&&'no-spin',options.showTitle===false&&'is-untitled',options.className].filter(Boolean).join(' ');
}
// Inline custom properties for one rendered instance. `uid` makes SVG ids unique.
export function coverTemplateStyleV2(options:CoverTemplateOptionsV2,uid:string):Record<string,string>{
 const id=resolveCoverTemplateIdV2(options.kind,options.templateId);
 const meta=getCoverTemplateV2(id)!;
 const showTitle=options.showTitle!==false;
 const style:Record<string,string>={
  '--h':String(options.color.h),'--s':options.color.s+'%','--l':options.color.l+'%',
  '--title':showTitle?coverCssStringV2(options.title):'""',
  '--author':coverCssStringV2(options.author),
  '--bpm':coverCssStringV2(options.fields?.bpm,16),
  '--key':coverCssStringV2(options.fields?.key,8),
  '--v2tpl-bx':String(meta.box[0]),'--v2tpl-by':String(meta.box[1]),'--v2tpl-bw':String(meta.box[2]),'--v2tpl-bh':String(meta.box[3])
 };
 if(!showTitle)style['--title-display']='none';
 const spinSeconds=options.spinSeconds;
 if(typeof spinSeconds==='number'&&Number.isFinite(spinSeconds)&&spinSeconds>0)style['--spin-duration']=spinSeconds+'s';
 for(const urlId of meta.urlIds)style['--v2tpl-u-'+urlId]='url(#'+urlId+'-'+uid+')';
 const fit=resolveCoverTemplateFitV2(options.kind,options.fit);
 const transform=coverTemplateFitTransformV2(fit==='record'?coverTemplateRecordBoxV2(id)??meta.box:meta.box,fit);
 if(transform)style.transform=transform;
 return style;
}

export type CoverTemplateFieldValuesV2={title?:string|null;author?:string|null;bpm?:string|number|null;count?:number|null};
const pad=(value:number)=>String(value).padStart(2,'0');
const cleanText=(value:unknown,max=80)=>Array.from((typeof value==='string'||typeof value==='number'?String(value):'').replace(/[\u0000-\u001f\u007f]+/g,' ').trim()).slice(0,max).join('');
export function coverTemplateFieldTextV2(field:CoverTemplateFieldV2,values:CoverTemplateFieldValuesV2):string{
 const author=cleanText(values.author);
 const bpm=cleanText(values.bpm,16);
 const count=Number.isSafeInteger(values.count)&&Number(values.count)>0?Number(values.count):0;
 switch(field){
  case 'prod-author':return author?'prod. '+author:'';
  case 'author-upper':return (author||'1CE').toUpperCase();
  case 'count-beats':return count?count+(count===1?' BEAT':' BEATS'):'';
  case 'bpm-label':return bpm?bpm+' BPM':'';
  case 'count-fraction':return count?'01 / '+pad(count):'';
  case 'side-count':return count?'A / '+pad(count):'A';
  case 'orbit':{
   const title=cleanText(values.title).toUpperCase()||'1CE';
   const parts=author?[title,author.toUpperCase(),title,author.toUpperCase()]:[title,title,title,title];
   return parts.join(' ✦ ')+' ✦ ';
  }
 }
}
