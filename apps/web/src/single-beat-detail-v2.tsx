import React from 'react';
import RecordCoverV2 from './record-cover-v2';
import CoverTemplateV2 from './cover-template-v2';
import {normalizeCoverStyleV2,resolveCoverColorV2} from './cover-templates-v2';
import {queueTrackKeyV2} from './playback-queue-v2';
import type {LibraryBeatV2} from './project-read-v2';

type Props={beat:LibraryBeatV2;author:string|null;coverUrl:string;activeRecord:boolean;onClose:()=>void;tools?:React.ReactNode;songsSection?:React.ReactNode;onOpenBaseBeat?:()=>void};

// Non-modal focus stage: the shared dock remains interactive.
export default function SingleBeatDetailV2({beat,author,coverUrl,activeRecord,onClose,tools,songsSection,onOpenBaseBeat}:Props){
 const stage=React.useRef<HTMLDivElement|null>(null);
 React.useLayoutEffect(()=>{
  const previous=document.activeElement;
  stage.current?.focus({preventScroll:true});
  return()=>{if(previous instanceof HTMLElement&&previous.isConnected&&document.activeElement===document.body)previous.focus({preventScroll:true});};
 },[]);
 const coverNode=React.useRef<HTMLDivElement|null>(null);
 const coverIdentity=queueTrackKeyV2(beat)+':'+coverUrl;
 const previousCover=React.useRef(coverIdentity);
 React.useLayoutEffect(()=>{
  if(previousCover.current===coverIdentity)return;
  previousCover.current=coverIdentity;
  if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const animation=coverNode.current?.animate([{opacity:.35,transform:'translateX(18px) rotate(-6deg) scale(.94)'},{opacity:1,transform:'none'}],{duration:240,easing:'cubic-bezier(.22,1,.36,1)'});
  return()=>animation?.cancel();
 },[coverIdentity]);
 const coverStyle=normalizeCoverStyleV2(beat.cover_style,'cd');
 const coverColor=resolveCoverColorV2(coverStyle.color,beat.id+':'+beat.owner_id,'cd');
 const song=beat.track_type==='song';
 // Only the owner's Library row knows the link (base_beat_id is null or an id there).
 const baseState=song&&beat.base_beat_id!==undefined?(!beat.base_beat_id?'none':beat.base_beat_in_trash?'trash':beat.base_beat_title?'linked':'missing'):null;
 const baseTitle=beat.base_beat_title??'';
 return <div className="v2-beat-overlay" onClick={onClose}>
  <div ref={stage} className={'v2-beat-stage'+(tools?' has-wave':'')} role="dialog" aria-label={beat.title} tabIndex={-1} onClick={event=>event.stopPropagation()}>
   <div className="v2-beat-record" ref={coverNode}>
    {!coverUrl&&coverStyle.template?<div className={'v2-beat-template'+(activeRecord?' is-active':'')} aria-label={beat.title+' cover'}><CoverTemplateV2 kind="cd" templateId={coverStyle.template} color={coverColor} title={beat.title} author={author} showTitle={coverStyle.showTitle} playing={activeRecord} fit="disc" label={beat.title+' cover'}/></div>:<RecordCoverV2 src={coverUrl} alt={beat.title+' cover'} active={activeRecord}/>}
   </div>
   {author&&<p className="v2-beat-author">{author}</p>}
   <h2 className="v2-beat-title">{beat.title}{song&&<span className="v2-song-badge v2-song-detail-badge">Song with vocals</span>}{Number(beat.version)>1&&<span className="v2-version-badge" title={'Version '+beat.version}>v{beat.version}</span>}</h2>
   {baseState&&<div className="v2-beat-song-links">
    {baseState==='linked'?(onOpenBaseBeat?<button type="button" className="v2-beat-link" onClick={onOpenBaseBeat}>Beat: {baseTitle}</button>:<span className="v2-beat-note">Beat: {baseTitle}</span>):null}
    {baseState==='trash'&&<span className="v2-beat-note">Beat is in Trash</span>}
    {baseState==='missing'&&<span className="v2-beat-note">Beat not in your library</span>}
    {baseState==='none'&&<span className="v2-beat-note">No beat linked</span>}
    {baseState==='linked'&&(onOpenBaseBeat?<button type="button" className="v2-beat-stems-link" onClick={onOpenBaseBeat}>Beat stems are on the beat page</button>:<span className="v2-beat-note">Beat stems are on the beat page</span>)}
   </div>}
   {tools}
   {songsSection}
  </div>
 </div>;
}
