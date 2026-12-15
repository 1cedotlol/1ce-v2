import React from 'react';

export default function RecordCoverV2({src,alt='',active=false,discColor,children}:{src:string;alt?:string;active?:boolean;discColor?:string|null;children?:React.ReactNode}){
 // The dock opts into the exact sleeve disc, rather than another image
 // treatment. Beat detail keeps its existing cover/brand artwork.
 if(discColor!==undefined)return <div className={'v2-record-cover is-colored-disc'+(active?' is-active':'')} style={discColor?{'--v2-pack-disc-color':discColor} as React.CSSProperties:undefined}>
  <div className="v2-record-art"><span className="v2-pack-sleeve-vinyl" aria-hidden="true">{children}</span></div>
 </div>;
 return <div className={'v2-record-cover'+(!src?' is-brand-fallback':'')+(active?' is-active':'')}>
  <div className={"v2-record-art"+(!src?" is-brand-fallback":"")}>{src?<img src={src} alt={alt}/>:<img src="/1ce-logo.png" alt="1CE" className="v2-record-brand-logo"/>}</div>
 </div>;
}
