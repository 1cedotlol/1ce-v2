// Cover template ("art") layer of the 9:16 video editor: choice, options and
// the pure CSS/SVG helpers used to draw a template into the video frames.
import {
 COVER_TEMPLATES_V2,getCoverTemplateV2,isCoverPaletteIdV2,isCoverTemplateIdV2,resolveCoverColorV2,
 type CoverColorChoiceV2,type CoverTemplateMetaV2,type CoverTemplateOptionsV2
} from './cover-templates-v2.ts';

export type VideoArtV2={template:string|null;color:CoverColorChoiceV2;showTitle:boolean};
export const defaultVideoArtV2:VideoArtV2=Object.freeze({template:null,color:'auto',showTitle:true});
/** Width of the art at scale 1, in % of the 1080 px frame width. */
export const VIDEO_ART_WIDTH_V2=52;

/** Artist logos drawn in 3D: video editor only, not covers of the library (T225). */
export type VideoLogoMetaV2={readonly id:string;readonly name:string;
 /** Width at scale 1, in % of the frame width, and width / height of its box. */
 readonly width:number;readonly aspect:number};
export const VIDEO_LOGOS_V2:readonly VideoLogoMetaV2[]=[{id:'piropo-logo',name:'Piropo logo',width:86,aspect:2.4}];
export const getVideoLogoV2=(id:unknown):VideoLogoMetaV2|null=>VIDEO_LOGOS_V2.find(entry=>entry.id===id)??null;

/** Saved drafts and old states: anything unexpected falls back to "no template". */
export function normalizeVideoArtV2(input:unknown):VideoArtV2{
 const value=input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:{};
 return {
  template:isCoverTemplateIdV2(value.template)?value.template:getVideoLogoV2(value.template)?.id??null,
  color:isCoverPaletteIdV2(value.color)?value.color:'auto',
  showTitle:typeof value.showTitle==='boolean'?value.showTitle:true
 };
}

/** CDs first, then pack frames (same order as the library). */
export const videoArtTemplatesV2:readonly CoverTemplateMetaV2[]=[
 ...COVER_TEMPLATES_V2.filter(entry=>entry.kind==='cd'),
 ...COVER_TEMPLATES_V2.filter(entry=>entry.kind==='pack-frame')
];

export type VideoArtTextV2={beatName:string;credit:string;bpm:string;musicalKey:string};
/** Template options for the editor's text fields, or null without a template. */
export function videoArtOptionsV2(input:unknown,text:VideoArtTextV2):CoverTemplateOptionsV2|null{
 const art=normalizeVideoArtV2(input);
 const meta=getCoverTemplateV2(art.template);
 if(!meta)return null;
 const title=text.beatName.trim();
 return {
  kind:meta.kind,templateId:meta.id,
  // Auto: the same beat name always gets the same Paleta 1 colour.
  color:resolveCoverColorV2(art.color,title.toLowerCase()||'1ce'),
  title:title||'Beat',
  author:text.credit.replace(/@/g,'').replace(/\s+/g,' ').trim()||null,
  showTitle:art.showTitle,fit:'full',
  fields:{bpm:text.bpm||null,key:text.musicalKey||null}
 };
}

/** Removes reduced-motion overrides: the exported video always carries the motion. */
export function stripReducedMotionCssV2(css:string):string{
 return css.replace(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g,'');
}

/**
 * Freezes every CSS animation of a template at `seconds`: paused, shifted by a
 * negative delay. Existing delays keep their offset (calc(original - t)).
 */
export function freezeTemplateCssV2(css:string,seconds:number):string{
 const shift=Math.max(0,Number.isFinite(seconds)?seconds:0).toFixed(3)+'s';
 return css
  .replace(/animation-delay:([^;}]+)/g,(_,value:string)=>{
   const important=/!important\s*$/.test(value);
   return 'animation-delay:calc('+value.replace(/!important\s*$/,'').trim()+' - '+shift+')'+(important?'!important':'');
  })
  .replace(/animation-play-state:[^;}]+/g,'animation-play-state:paused')
  .replace(/(^|[^-])(animation:[^;}]+)/g,'$1$2;animation-delay:-'+shift+';animation-play-state:paused');
}

/** Standalone SVG image (foreignObject) of a filled template element and its CSS. */
export function templateSvgV2(markup:string,css:string,size:number):string{
 const px=Math.max(1,Math.round(size));
 return '<svg xmlns="http://www.w3.org/2000/svg" width="'+px+'" height="'+px+'" viewBox="0 0 '+px+' '+px+'">'+
  '<foreignObject x="0" y="0" width="'+px+'" height="'+px+'">'+
  '<div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;width:'+px+'px;height:'+px+'px;overflow:hidden">'+
  '<style><![CDATA['+css.split(']]>').join(']]]]><![CDATA[>')+']]></style>'+markup+
  '</div></foreignObject></svg>';
}
export const svgDataUrlV2=(svg:string)=>'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
