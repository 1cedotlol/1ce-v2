import React from 'react';
import {Plus,Mic} from 'lucide-react';
import ProjectCoverV2 from './project-cover-v2';
import {useProjectMergeCardV2} from './project-merge-drag-v2';
import './project-grid-tokens-v2.css';

export type ProjectCardModel={id:string;kind:'beat'|'pack';title:string;cover_file_id?:number|null;owner_id?:number|null;cover_style?:unknown;version?:number|null;submitted_by?:string|null;
 /** T167 song fields (optional; missing track_type means an ordinary beat). */
 track_type?:'beat'|'song';base_beat_id?:string|null;artist_name?:string|null;base_beat_title?:string|null;base_beat_in_trash?:boolean;song_count?:number};
type Props={
 id?:string;project:ProjectCardModel;ownerId?:number|null;variant:'library'|'profile';
 secondary:string;playing:boolean;spinning?:boolean;packCurrent?:boolean;mergeEnabled?:boolean;onPlay?:()=>void;onOpen?:()=>void;
 /** Files dropped from the computer (not card merges). Owner beats only. */
 onFileDrop?:(file:File)=>void;
 onContextMenu?:(event:React.MouseEvent<HTMLElement>)=>void;
 onPointerEnter?:(event:React.PointerEvent<HTMLElement>)=>void;
 onFocusCapture?:(event:React.FocusEvent<HTMLElement>)=>void;
 tone?:number;className?:string;selected?:boolean;
};
function PlayIcon(){return <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m8 5 12 7-12 7Z"/></svg>}
function PauseIcon(){return <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>}

// One behavioral card with two layout variants. Media loading and Play control
// never belong to the owning view; only project actions/callbacks differ.
export default function ProjectCardV2({id,project,ownerId,variant,secondary,playing,spinning,packCurrent,mergeEnabled=false,onPlay,onOpen,onFileDrop,onContextMenu,onPointerEnter,onFocusCapture,tone=0,className='',selected=false}:Props){
 const library=variant==='library';
 const [fileOver,setFileOver]=React.useState(false);
 const fileDrag=(event:React.DragEvent)=>Boolean(onFileDrop)&&Array.from(event.dataTransfer.types).includes('Files');
 const version=Number(project.version);
 const versionBadge=project.kind==='beat'&&Number.isSafeInteger(version)&&version>1?<span className="v2-version-badge" title={'Version '+version}>v{version}</span>:null;
 const songBadge=project.kind==='beat'&&project.track_type==='song'?<span className="v2-song-badge" title="Song with vocals"><Mic size={11} aria-hidden="true"/>Song</span>:null;
 const disc=project.kind==='beat';
 const discSpinning=disc&&(spinning??playing);
 const sleevePlaying=!disc&&playing;
 const sleeveCurrent=!disc&&(packCurrent??playing);
 const merge=useProjectMergeCardV2({kind:project.kind,id:project.id,title:project.title,ownerId:ownerId??project.owner_id??0,coverFileId:project.cover_file_id,coverStyle:project.cover_style},mergeEnabled);
 const art=<ProjectCoverV2 ownerId={ownerId??project.owner_id} fileId={project.cover_file_id} title={project.title} className={(library?'v2-item-cover':'onece-profile-project-cover')+(disc?' v2-project-disc-media':'')} alt={library?project.title+' cover':''} fallbackLogo={disc} fallbackPackLogo={!disc} coverStyle={project.cover_style} kind={project.kind} projectId={project.id} playing={playing} animateOnHover={library}/>;
 const play=onPlay?<button type="button" className={library?'v2-card-play':'v2-card-play onece-profile-project-play'} aria-label={(playing?'Pause ':'Play ')+project.title} title={playing?'Pause':'Play'} onClick={event=>{event.stopPropagation();onPlay()}}>{playing?<PauseIcon/>:<PlayIcon/>}</button>:null;
 return <article id={id} className={(library?'v2-library-card':'onece-profile-project')+(onOpen?' v2-project-openable':'')+(merge.draggable?' v2-merge-card':'')+(merge.source?' v2-merge-source':'')+(merge.target?' v2-merge-target':'')+(fileOver?' v2-version-drop':'')+(className?' '+className:'')+(selected?' v2-multi-selected':'')}
  data-v2-home-project={library?project.kind+':'+project.id:undefined} data-v2-selected={library&&selected?'true':undefined} draggable={merge.draggable} data-v2-merge-key={merge.mergeKey} data-v2-merge-owner={merge.owner} data-v2-merge-kind={merge.kind} data-v2-merge-title={merge.title}
  onDragStart={merge.onDragStart}
  onDragOver={event=>{if(fileDrag(event)){event.preventDefault();event.dataTransfer.dropEffect='copy';if(!fileOver)setFileOver(true);return;}merge.onDragOver(event)}}
  onDragLeave={event=>{if(fileOver&&!(event.relatedTarget instanceof Node&&event.currentTarget.contains(event.relatedTarget)))setFileOver(false);merge.onDragLeave(event)}}
  onDrop={event=>{if(fileDrag(event)){event.preventDefault();event.stopPropagation();setFileOver(false);const file=event.dataTransfer.files[0];if(file)onFileDrop?.(file);return;}merge.onDrop(event)}}
  onDragEnd={merge.onDragEnd} onTouchStart={merge.onTouchStart}
  onClick={onOpen?event=>{if(merge.suppressClick())return;if(event.target instanceof Element&&!event.target.closest('button,[role=button]'))onOpen()}:undefined}
  onContextMenu={event=>{if(merge.source||merge.suppressClick()){event.preventDefault();return;}onContextMenu?.(event)}} onPointerEnter={onPointerEnter} onFocusCapture={onFocusCapture}>
  {library?
   <div className={'beat-pack-art beat-art-'+tone+(disc?' v2-project-disc':' v2-pack-sleeve')+(discSpinning||sleevePlaying?' is-spinning':'')+(sleevePlaying?' is-playing':'')+(sleeveCurrent?' is-current':'')+' v2-art-openable'} role="button" tabIndex={0}
    onClick={onOpen?()=>{if(!merge.suppressClick())onOpen()}:undefined} onKeyDown={event=>{if(onOpen&&event.target===event.currentTarget&&(event.key==='Enter'||event.key===' ')){event.preventDefault();onOpen()}}}
    aria-label={'Open '+project.kind+' '+project.title}>{merge.target&&<span className="v2-merge-overlay" aria-hidden="true"><Plus size={31} strokeWidth={2}/></span>}{!disc&&<span className="v2-pack-sleeve-record" aria-hidden="true"><span className="v2-pack-sleeve-vinyl"/></span>}{art}{play}</div>
   :<div className={'onece-profile-project-art'+(disc?' v2-project-disc':' v2-pack-sleeve')+(discSpinning?' is-spinning':'')+(sleevePlaying?' is-playing':'')+(sleeveCurrent?' is-current':'')+(onOpen?' v2-art-openable':'')} role={onOpen?'button':undefined}
    tabIndex={onOpen?0:undefined} aria-label={onOpen?'Open '+project.kind+' '+project.title:undefined}
    onClick={onOpen?()=>{if(!merge.suppressClick())onOpen()}:undefined} onKeyDown={event=>{if(onOpen&&event.target===event.currentTarget&&(event.key==='Enter'||event.key===' ')){event.preventDefault();onOpen()}}}>{merge.target&&<span className="v2-merge-overlay" aria-hidden="true"><Plus size={31} strokeWidth={2}/></span>}{!disc&&<span className="v2-pack-sleeve-record" aria-hidden="true"><span className="v2-pack-sleeve-vinyl"/></span>}{art}{play}</div>}
  {library?<><div className="beat-pack-caption"><span className="v2-card-name">{project.title}</span>{songBadge}{versionBadge}</div><p>{secondary}</p>
   {project.submitted_by&&<span className="v2-submitted-badge" title={'Sent through the folder upload link by '+project.submitted_by}>Submitted by {project.submitted_by}</span>}</>
   :<div className="onece-profile-project-info"><strong>{project.title}</strong><span>{secondary}</span></div>}
  {fileOver&&<span className="v2-version-drop-hint" role="status">Drop to add a new version</span>}
 </article>;
}
