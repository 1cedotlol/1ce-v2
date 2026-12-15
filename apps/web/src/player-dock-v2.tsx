// Visual-only audio dock. No hooks, no Audio elements, no API requests.
// LibraryItemsV2 remains the sole owner of playback, queue and audio lifecycle.
// Home, Catalog and Saves share the same dock.
import React from 'react';
import {Play,Pause,Shuffle,Repeat,Repeat1,ListMusic,MessageSquare,Volume2,VolumeX,X} from 'lucide-react';
import RecordCoverV2 from './record-cover-v2';
import CoverTemplateV2 from './cover-template-v2';
import {dockDiscV2} from './dock-disc-v2';
import DockWaveformV2 from './dock-waveform-v2';
import {upcomingQueueV2,queueTrackKeyV2,removeQueueTrackV2,moveQueueTrackV2,type PlaybackQueueTrackV2} from './playback-queue-v2';
import PlayerQueueListV2 from './player-queue-list-v2';

type RepeatMode='off'|'all'|'one';
type PopupMode='queue'|'volume'|null;
// T144: optional timed comments (share link page). Without this prop the dock
// renders exactly as before.
export type DockCommentV2={id:string;at:number;name:string};
export type DockCommentsV2={
 markers:DockCommentV2[];focused:string|null;open:boolean;
 onToggle:()=>void;onMarker:(comment:DockCommentV2)=>void;panel:React.ReactNode;
};
type Props={
 current:PlaybackQueueTrackV2;
 coverUrl:string;
 discColor:string|null;
 waveBars:number[];
 viewerId?:number;
 elapsed:number;
 duration:number;
 playing:boolean;
 queue:PlaybackQueueTrackV2[];
 setQueue:React.Dispatch<React.SetStateAction<PlaybackQueueTrackV2[]>>;
 repeat:RepeatMode;
 shuffle:boolean;
 preview:boolean;
 togglePreview:()=>void;
 popup:PopupMode;
 muted:boolean;
 volume:number;
 playerError:string;
 audioRef:React.RefObject<HTMLAudioElement|null>;
 previous:()=>void;
 toggle:()=>void;
 next:()=>void;
 setShuffle:React.Dispatch<React.SetStateAction<boolean>>;
 setRepeat:React.Dispatch<React.SetStateAction<RepeatMode>>;
 setPopup:React.Dispatch<React.SetStateAction<PopupMode>>;
 setMuted:React.Dispatch<React.SetStateAction<boolean>>;
 setVolume:React.Dispatch<React.SetStateAction<number>>;
 setCurrent:React.Dispatch<React.SetStateAction<PlaybackQueueTrackV2|null>>;
 setActivePackId:React.Dispatch<React.SetStateAction<string|null>>;
 setElapsed:React.Dispatch<React.SetStateAction<number>>;
 formatTime:(seconds:number)=>string;
 SkipBackIcon:React.ComponentType;
 SkipForwardIcon:React.ComponentType;
 comments?:DockCommentsV2;
};

export default function PlayerDockV2({current,coverUrl,discColor,waveBars,viewerId,elapsed,duration,playing,queue,setQueue,repeat,shuffle,preview,togglePreview,popup,muted,volume,playerError,audioRef,previous,toggle,next,setShuffle,setRepeat,setPopup,setMuted,setVolume,setCurrent,setActivePackId,setElapsed,formatTime,SkipBackIcon,SkipForwardIcon,comments}:Props){
 const progress=duration?elapsed/duration*100:0;
 const disc=dockDiscV2(current,coverUrl,discColor);
 return <>
  <div className="onece-global-player">
   <div className="onece-player-cover" aria-hidden="true">{disc.mode==='cd'?<CoverTemplateV2 kind="cd" templateId={disc.templateId} color={disc.color} title={current.title} showTitle={disc.showTitle} playing={playing} fit="disc" label={current.title+' cover'}/>:
    disc.mode==='record'?<RecordCoverV2 src="" active discColor={disc.discColor}><CoverTemplateV2 kind="pack-frame" templateId={disc.templateId} color={disc.color} title={current.title} showTitle={disc.showTitle} spin={false} fit="record"/></RecordCoverV2>:
    <RecordCoverV2 src={coverUrl} active discColor={disc.discColor}/>}</div>
   <div className="onece-player-meta"><span className="onece-player-title" title={current.title}>{current.title}</span><span className="onece-player-author">1CE</span></div>
   <div className="onece-player-wave" style={{'--played':progress+'%'} as React.CSSProperties}>
    <DockWaveformV2 key={viewerId??'anonymous'} trackKey={queueTrackKeyV2(current)+':'+current.audio_file_id} bars={waveBars} progress={progress}/>
    <span className="onece-wave-cursor" aria-hidden="true"/>
    <input type="range" min="0" max={duration||1} step="0.1" value={Math.min(elapsed,duration||1)} disabled={!duration} aria-label="Playback position" onChange={e=>{if(audioRef.current)audioRef.current.currentTime=Number(e.target.value)}}/>
    {comments&&duration>0&&comments.markers.map(comment=><button key={comment.id} type="button" className={'onece-wave-marker'+(comments.focused===comment.id?' is-on':'')}
     style={{left:Math.min(100,comment.at/duration*100)+'%'}} title={comment.name+' · '+formatTime(comment.at)}
     aria-label={'Comment by '+comment.name+' at '+formatTime(comment.at)} onClick={()=>comments.onMarker(comment)}/>)}
   </div>
   <div className="onece-player-time">{formatTime(elapsed)} <span>/</span> {formatTime(duration)}</div>
   <div className="onece-player-controls">
    <div className="onece-player-transport" role="group" aria-label="Transport controls">
    <button type="button" className="onece-player-icon" title="Previous" aria-label="Previous" disabled={!current} onClick={previous}><SkipBackIcon/></button>
    <button type="button" className="onece-player-icon onece-player-play" title={playing?'Pause':'Play'} aria-label={playing?'Pause':'Play'} onClick={toggle}>{playing?<Pause/>:<Play/>}</button>
    <button type="button" className="onece-player-icon" title="Next" aria-label="Next" disabled={queue.length<2&&repeat!=='all'} onClick={next}><SkipForwardIcon/></button>
    </div>
    <div className="onece-player-options" role="group" aria-label="Playback options">
    <button type="button" className="onece-player-preview" title="Advance after 29 seconds of playback" aria-pressed={preview} onClick={togglePreview}>Preview</button>
    <button type="button" className={'onece-player-icon'+(shuffle?' is-active':'')} title="Shuffle" aria-label="Shuffle" aria-pressed={shuffle} onClick={()=>setShuffle(v=>!v)}><Shuffle/></button>
    <button type="button" className={'onece-player-icon'+(repeat!=='off'?' is-active':'')} title={'Repeat: '+repeat} aria-label="Repeat" aria-pressed={repeat!=='off'} onClick={()=>setRepeat(v=>v==='off'?'all':v==='all'?'one':'off')}>{repeat==='one'?<Repeat1/>:<Repeat/>}</button>
    <button type="button" className={'onece-player-icon onece-player-queue'+(popup==='queue'?' is-active':'')} title="Playback queue" aria-label="Playback queue" aria-expanded={popup==='queue'} onClick={()=>setPopup(v=>v==='queue'?null:'queue')}><ListMusic/>{upcomingQueueV2(queue,current).length>0&&<span className="onece-queue-count">{upcomingQueueV2(queue,current).length}</span>}</button>
    {comments&&<button type="button" className={'onece-player-icon'+(comments.open?' is-active':'')} title="Comments" aria-label="Comments" aria-expanded={comments.open} onClick={comments.onToggle}><MessageSquare/>{comments.markers.length>0&&<span className="onece-queue-count">{comments.markers.length}</span>}</button>}
    <div className="onece-player-volume">
     <button type="button" className={'onece-player-icon'+(popup==='volume'?' is-active':'')} title="Volume" aria-label="Volume" aria-expanded={popup==='volume'} onClick={()=>setPopup(v=>v==='volume'?null:'volume')}>{muted||volume===0?<VolumeX/>:<Volume2/>}</button>
     {popup==='volume'&&<div className="onece-volume-popup v2-volume-popup" role="group" aria-label="Volume control"><div className="v2-volume-track"><input type="range" min="0" max="1" step="0.01" value={muted?0:volume} style={{'--volume-level':((muted?0:volume)*100)+'%'} as React.CSSProperties} onChange={e=>{setMuted(false);setVolume(Number(e.target.value))}} aria-label="Volume level" aria-orientation="vertical"/></div></div>}
    </div>
    </div>
   </div>
  </div>
  {playerError&&<p className="onece-player-error" role="alert">{playerError}</p>}
  {popup==='queue'&&<section className="onece-queue-popup" role="region" aria-label="Playback queue"><header><h2>Playback queue</h2><button type="button" className="onece-player-icon" aria-label="Close queue" onClick={()=>setPopup(null)}><X/></button></header><div className="onece-queue-current"><small>Now playing</small><p>{current.title}</p></div><PlayerQueueListV2 tracks={upcomingQueueV2(queue,current)} onPlay={beat=>{setCurrent(beat);setActivePackId(beat.queue_pack_id??null);setElapsed(0);setPopup(null)}} onRemove={key=>setQueue(items=>removeQueueTrackV2(items,key))} onMove={(from,to)=>setQueue(items=>moveQueueTrackV2(items,from,to))}/></section>}
  {comments?.open&&<section className="onece-queue-popup onece-comments-popup" role="region" aria-label="Comments"><header><h2>Comments</h2><button type="button" className="onece-player-icon" aria-label="Close comments" onClick={comments.onToggle}><X/></button></header>{comments.panel}</section>}

 </>;
}
