// Draws one share card (1200x630) with the app's own cover components.
// Rendered by build.mjs; never part of the site bundle.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {preloadCoverTemplateV2} from '../../src/cover-template-v2';
import {COVER_PALETTE_V2,COVER_TEMPLATES_V2} from '../../src/cover-templates-v2';
import ProjectCoverV2,{ProjectCoverCacheProviderV2} from '../../src/project-cover-v2';
import './page.css';

const root=createRoot(document.getElementById('root')!);
function Card({template,color}:{template:string;color:string}){
 const kind=COVER_TEMPLATES_V2.find(entry=>entry.id===template)!.kind==='cd'?'beat' as const:'pack' as const;
 const {h,s}=COVER_PALETTE_V2.find(entry=>entry.id===color)!;
 const cover=<ProjectCoverV2 title="" className="v2-item-cover" kind={kind} coverStyle={{template,color,showTitle:false}}/>;
 return <ProjectCoverCacheProviderV2><div className={'card '+template} style={{'--ch':h,'--cs':s+'%'} as React.CSSProperties}>
  {kind==='beat'?<div className="disc">{cover}</div>:
   <div className="v2-pack-sleeve"><span className="v2-pack-sleeve-record"><span className="v2-pack-sleeve-vinyl"/></span>{cover}</div>}
 </div></ProjectCoverCacheProviderV2>;
}
Object.assign(window,{
 cards:COVER_TEMPLATES_V2.flatMap(entry=>COVER_PALETTE_V2.map(color=>[entry.id,color.id])),
 show:async(template:string,color:string)=>{
  await preloadCoverTemplateV2(template);
  flushSync(()=>root.render(<Card key={template+color} template={template} color={color}/>));
  await document.fonts.ready;
  await Promise.all(Array.from(document.images).map(image=>image.decode().catch(()=>{})));
  await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
 }
});
