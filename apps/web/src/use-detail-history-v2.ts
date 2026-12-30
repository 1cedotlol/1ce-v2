// T161: an open pack and an open beat are layers of the same page. Each open
// layer owns one browser history entry, so the phone or browser Back closes
// the open beat first, then the pack, and only then leaves the page. Closing a
// layer inside the app rewinds its entry, so Back never reopens it.
import {useEffect,useLayoutEffect,useRef} from 'react';

const DEPTH_KEY='oneceDetailDepth';

/** How many open detail layers the current history entry stands for. */
export function detailEntryDepthV2(){
 const state:unknown=window.history.state;
 const depth=state&&typeof state==='object'?(state as Record<string,unknown>)[DEPTH_KEY]:undefined;
 return typeof depth==='number'&&Number.isInteger(depth)&&depth>0?depth:0;
}

type Layers={enabled:boolean;depth:number;closeTo:(depth:number)=>void};

function syncEntry(layers:Layers,rewinding:{current:boolean}){
 if(!layers.enabled||rewinding.current)return;
 const entry=detailEntryDepthV2();
 try{
  if(layers.depth>entry){
   // The entries keep the router state, so the page and its route stay the same.
   for(let level=entry+1;level<=layers.depth;level++)window.history.pushState({...window.history.state,[DEPTH_KEY]:level},'');
  }else if(layers.depth<entry){
   rewinding.current=true;
   window.history.go(layers.depth-entry);
  }
 }catch{rewinding.current=false;}
}

/**
 * Keeps one history entry per open detail layer while the page is visible.
 * closeTo(depth) must close the layers above depth when Back leaves them.
 */
export function useDetailHistoryV2(enabled:boolean,depth:number,closeTo:(depth:number)=>void){
 const layers=useRef<Layers>({enabled,depth,closeTo});
 const rewinding=useRef(false);
 useLayoutEffect(()=>{
  layers.current={enabled,depth,closeTo};
  syncEntry(layers.current,rewinding);
 });
 useEffect(()=>{
  const onPop=()=>{
   const ours=rewinding.current;
   rewinding.current=false;
   const current=layers.current;
   if(!current.enabled)return;
   const target=detailEntryDepthV2();
   if(!ours&&target<current.depth)current.closeTo(target);
   else syncEntry(current,rewinding);
  };
  window.addEventListener('popstate',onPop);
  return()=>window.removeEventListener('popstate',onPop);
 },[]);
}
