// Draws a 1CE cover template (HTML/CSS) into the 9:16 video frames through an
// SVG foreignObject image. Animated templates are re-rendered at the recording
// clock (each frame frozen at its time), so the MP4 carries the same motion.
import {coverTemplateCssV2,createCoverTemplateElementV2} from './cover-template-v2';
import {COVER_TEMPLATE_LOGO_SRC_V2,coverColorCssV2,getCoverTemplateV2,resolveCoverTemplateIdV2,type CoverTemplateOptionsV2} from './cover-templates-v2.ts';
import {loadVideoLogoMeshV2} from './video-logo-mesh-v2.ts';
import {freezeTemplateCssV2,stripReducedMotionCssV2,svgDataUrlV2,templateSvgV2} from './video-art-v2.ts';

export type VideoArtLayerV2={
 animated:boolean;
 /** Latest rendered frame (never null after prepare). */
 current:()=>CanvasImageSource;
 /** Keeps re-rendering animated art at clock() seconds until dispose. */
 follow:(clock:()=>number)=>void;
 dispose:()=>void;
};

// The artwork's logo is a large PNG: inline a small copy once per page.
let logoPromise:Promise<string>|null=null;
function logoDataUrlV2():Promise<string>{
 logoPromise??=(async()=>{
  const response=await fetch(COVER_TEMPLATE_LOGO_SRC_V2);
  if(!response.ok)throw Error('logo');
  const bitmap=await createImageBitmap(await response.blob(),{resizeWidth:384,resizeQuality:'high'});
  const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
  canvas.getContext('2d')?.drawImage(bitmap,0,0);bitmap.close();
  return canvas.toDataURL('image/png');
 })().catch(()=>{logoPromise=null;return '';});
 return logoPromise;
}

// Chrome marks an ImageBitmap of a foreignObject SVG as cross-origin, but not a
// canvas that drew the same image: always rasterize through a canvas.
async function rasterize(svg:string,target:HTMLCanvasElement):Promise<HTMLCanvasElement>{
 const image=new Image();
 image.src=svgDataUrlV2(svg);
 await image.decode();
 const g=target.getContext('2d');if(!g)throw Error('canvas');
 g.clearRect(0,0,target.width,target.height);
 g.drawImage(image,0,0,target.width,target.height);
 return target;
}
/** A canvas that drew foreignObject content must stay readable, or recording fails. */
function assertReadable(canvas:HTMLCanvasElement){
 canvas.getContext('2d')?.getImageData(0,0,1,1);
}
const blankCanvas=(px:number)=>{const canvas=document.createElement('canvas');canvas.width=px;canvas.height=px;return canvas;};

export async function prepareVideoArtV2(options:CoverTemplateOptionsV2,size:number):Promise<VideoArtLayerV2>{
 const id=resolveCoverTemplateIdV2(options.kind,options.templateId);
 const meta=getCoverTemplateV2(id)!;
 const px=Math.max(64,Math.min(2048,Math.round(size)));
 const [element,css,logo]=await Promise.all([
  createCoverTemplateElementV2({...options,templateId:id,playing:false,animateOnHover:false}),
  coverTemplateCssV2(id),logoDataUrlV2()
 ]);
 for(const image of Array.from(element.querySelectorAll('img'))){
  if(logo)image.setAttribute('src',logo);else image.remove();
 }
 const markup=new XMLSerializer().serializeToString(element);
 const baseCss=stripReducedMotionCssV2(css);
 const render=(seconds:number,target:HTMLCanvasElement)=>rasterize(templateSvgV2(markup,meta.animated?freezeTemplateCssV2(baseCss,seconds):baseCss,px),target);
 // Two buffers: the recorder draws `latest` while the next frame renders into `spare`.
 let latest=await render(0,blankCanvas(px)),spare=meta.animated?blankCanvas(px):null;
 assertReadable(latest);
 let running=false,disposed=false;
 return {
  animated:meta.animated,
  current:()=>latest,
  follow:clock=>{
   if(!meta.animated||running||disposed)return;
   running=true;
   void (async()=>{
    // Render slightly ahead by the last render time, so frames land on time.
    let lead=0.04;
    while(running){
     const started=performance.now();
     if(!spare)break;
     let next:HTMLCanvasElement;
     try{next=await render(clock()+lead,spare);}catch{break;}
     if(!running)break;
     spare=latest;latest=next;
     const took=performance.now()-started;
     lead=Math.min(0.5,took/1000);
     // Rasterizing runs on the main thread: rest twice as long as it took, so
     // the 30 fps frame loop (and the rest of the video) keeps most of it.
     await new Promise(resolve=>setTimeout(resolve,Math.max(16,took*2)));
    }
   })();
  },
  dispose:()=>{running=false;disposed=true;}
 };
}

/** 3D logo (T225): turned to the recording clock at the moment each frame is drawn. */
export async function prepareVideoLogoV2(id:string,width:number):Promise<VideoArtLayerV2>{
 const [{createPiropoLogoV2},mesh]=await Promise.all([import('./video-logo-piropo-v2.ts'),loadVideoLogoMeshV2(id)]);
 // Drawn larger than shown, so its thin edges stay smooth while it turns.
 const logo=createPiropoLogoV2(width*1.5,mesh);
 let clock=()=>0;
 return {
  animated:true,
  current:()=>{logo.render(clock());return logo.canvas;},
  follow:next=>{clock=next;},
  dispose:logo.dispose
 };
}

/** Fallback when the browser cannot draw HTML into a canvas: the template's colour shape. */
export function fallbackVideoArtV2(options:CoverTemplateOptionsV2,size:number):VideoArtLayerV2{
 const meta=getCoverTemplateV2(resolveCoverTemplateIdV2(options.kind,options.templateId))!;
 const px=Math.max(64,Math.min(2048,Math.round(size)));
 const canvas=document.createElement('canvas');canvas.width=px;canvas.height=px;
 const g=canvas.getContext('2d');
 if(g){
  const [x,y,w,h]=meta.box.map(value=>value/100*px);
  const gradient=g.createLinearGradient(x,y,x+w,y+h);
  gradient.addColorStop(0,coverColorCssV2(options.color,12));
  gradient.addColorStop(.55,coverColorCssV2(options.color));
  gradient.addColorStop(1,coverColorCssV2(options.color,-10));
  g.fillStyle=gradient;g.beginPath();
  if(meta.kind==='cd')g.ellipse(x+w/2,y+h/2,w/2,h/2,0,0,Math.PI*2);else g.roundRect(x,y,w,h,px*0.04);
  g.fill();
 }
 return {animated:false,current:()=>canvas,follow:()=>{},dispose:()=>{}};
}
