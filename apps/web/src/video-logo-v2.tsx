// Artist logo templates of the 9:16 video editor (T225), shown in the picker
// and on the preview. The renderer and its mesh load only when one is on screen.
import {useEffect,useRef} from 'react';
import type {PiropoLogoV2} from './video-logo-piropo-v2.ts';
import {getVideoLogoV2} from './video-art-v2.ts';

const reducedMotion=()=>typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;

/** `seconds` is the moment of the segment on screen; null while it is stopped. */
export default function VideoLogoV2({id,seconds=null,animateOnHover=false}:{id:string;seconds?:number|null;animateOnHover?:boolean}){
 const host=useRef<HTMLSpanElement|null>(null);
 const logo=useRef<PiropoLogoV2|null>(null);
 const spin=useRef(0);
 const time=seconds===null||reducedMotion()?0:seconds;
 const latest=useRef(time);latest.current=time;
 useEffect(()=>{
  const node=host.current;if(!node)return;
  let alive=true,observer:ResizeObserver|null=null;
  void import('./video-logo-piropo-v2.ts').then(({createPiropoLogoV2})=>{
   if(!alive)return;
   const pixels=()=>Math.max(1,node.clientWidth)*Math.min(3,window.devicePixelRatio||1);
   const made=createPiropoLogoV2(pixels());
   logo.current=made;node.append(made.canvas);made.render(latest.current);
   if(typeof ResizeObserver==='function'){
    observer=new ResizeObserver(()=>{made.resize(pixels());made.render(latest.current);});
    observer.observe(node);
   }
  }).catch(()=>{/* the picker keeps its label; the export reports the failure */});
  return()=>{
   alive=false;observer?.disconnect();cancelAnimationFrame(spin.current);
   logo.current?.canvas.remove();logo.current?.dispose();logo.current=null;
  };
 },[id]);
 useEffect(()=>{logo.current?.render(time);},[time]);
 const stop=()=>{cancelAnimationFrame(spin.current);logo.current?.render(latest.current);};
 const start=()=>{
  if(!animateOnHover||reducedMotion())return;
  cancelAnimationFrame(spin.current);
  const from=performance.now();
  const tick=(now:number)=>{logo.current?.render(Math.max(0,now-from)/1000);spin.current=requestAnimationFrame(tick);};
  spin.current=requestAnimationFrame(tick);
 };
 return <span ref={host} className="onece-video-logo" style={{aspectRatio:getVideoLogoV2(id)?.aspect}} aria-hidden="true"
  onPointerEnter={start} onPointerLeave={animateOnHover?stop:undefined}/>;
}
