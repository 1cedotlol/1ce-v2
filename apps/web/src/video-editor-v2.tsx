// T116 lab: 9:16 video editor for the multi-platform upload.
// One template (bob's layout) drawn over the cover; elements are draggable.
// The server renderer still receives a still frame + full audio for now.
import {useEffect,useMemo,useRef,useState,type KeyboardEvent as ReactKeyboardEvent,type CSSProperties,type ReactNode,type PointerEvent as ReactPointerEvent,type SyntheticEvent} from 'react';
import {Download,Film,Image as ImageIcon,Move,Pause,Play,RotateCcw,Sparkles,X} from 'lucide-react';
import './video-editor-v2.css';
import CoverTemplateV2 from './cover-template-v2';
import {COVER_PALETTE_V2,coverColorCssV2,getCoverTemplateV2,resolveCoverColorV2} from './cover-templates-v2';
import {VIDEO_ART_WIDTH_V2,VIDEO_LOGOS_V2,getVideoLogoV2,normalizeVideoArtV2,videoArtOptionsV2,videoArtTemplatesV2,type VideoArtV2} from './video-art-v2';
import VideoLogoV2,{VideoLogoNoticeV2} from './video-logo-v2';
import {canChooseTemplateV2,usePrivateTemplatesV2} from './private-templates-v2';
import {fallbackVideoArtV2,prepareVideoArtV2,prepareVideoLogoV2,type VideoArtLayerV2} from './video-art-raster-v2';

export type VideoFontId='script'|'inter';
export type VideoElementId='cover'|'art'|'title'|'info'|'wave'|'credit';
/** Centre (in % of the 9:16 frame) and size multiplier of each element.
 * Cover scale 1 fills the frame. */
export type VideoPlacement={x:number;y:number;scale:number};
export type VideoLayout=Record<VideoElementId,VideoPlacement>;
/** color: solid colour; blur: the front media blurred; media: its own image or video.
 * blur is in px of the 1080 px wide frame; dim darkens the front media.
 * x/y move the background image or video, in % of the frame width/height (T126). */
export type VideoBackground={mode:'color'|'blur'|'media';color:string;dim:number;blur:number;x:number;y:number};
/** Elements that can be turned off in the preview, the PNG and the MP4 (T126). */
export type OptionalVideoElementId='title'|'info'|'wave'|'credit';
export type VideoEditorState={
 font:VideoFontId;
 beatName:string;
 bpm:string;
 musicalKey:string;
 credit:string;
 start:number;
 length:number;
 layout:VideoLayout;
 background:VideoBackground;
 /** 1CE cover template drawn over the front media (T121). Missing = none. */
 art?:VideoArtV2;
 /** Elements turned off (T126). Missing = all shown. */
 hidden?:OptionalVideoElementId[];
};

// Same positions as bob's 1080x1920 cuts, over a full-frame cover.
export const defaultLayout:VideoLayout={
 cover:{x:50,y:50,scale:1},
 art:{x:50,y:48.5,scale:1},
 title:{x:50,y:29.9,scale:1},
 info:{x:50,y:95.2,scale:1},
 wave:{x:50,y:68.8,scale:1},
 credit:{x:50,y:76.7,scale:1}
};
export const defaultBackground:VideoBackground={mode:'color',color:'#000000',dim:45,blur:40,x:0,y:0};
const MAX_BLUR=120;
const MAX_BACKGROUND_SHIFT=50;
const sameBackground=(a:VideoBackground,b:VideoBackground)=>a.mode===b.mode&&a.color===b.color&&a.dim===b.dim&&a.blur===b.blur&&backgroundShift(a.x)===backgroundShift(b.x)&&backgroundShift(a.y)===backgroundShift(b.y);
/** Background offset in % of the frame; drafts saved before T126 have none. */
export const backgroundShift=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?Math.round(Math.max(-MAX_BACKGROUND_SHIFT,Math.min(MAX_BACKGROUND_SHIFT,value))*10)/10:0;
export const videoElementIds:VideoElementId[]=['cover','art','title','info','wave','credit'];
export const elementLabels:Record<VideoElementId,string>={cover:'Cover',art:'Template',title:'Title',info:'BPM and key',wave:'Waveform',credit:'Credits'};
export const optionalVideoElementIds:OptionalVideoElementId[]=['title','info','wave','credit'];
/** What the editor opens with, and what Reset goes back to. */
export type VideoLook=Pick<VideoEditorState,'layout'|'background'>&{hidden:OptionalVideoElementId[]};
/** "Make video" on a beat: title, BPM, waveform and credits over a dimmed cover. */
export const beatVideoLook:VideoLook={layout:defaultLayout,background:defaultBackground,hidden:[]};
/** T209: 1CE Upload opened by itself: only the chosen media; the user turns on what they want. */
export const emptyVideoLook:VideoLook={layout:defaultLayout,background:{...defaultBackground,dim:0},hidden:optionalVideoElementIds};
/** False when the element is turned off (preview, PNG and MP4 all follow it). */
export const isVideoElementShown=(state:Pick<VideoEditorState,'hidden'>,id:VideoElementId)=>
 !(Array.isArray(state.hidden)&&state.hidden.includes(id as OptionalVideoElementId));
// Layouts saved before an element existed fall back to its default placement.
const placementOf=(layout:VideoLayout,id:VideoElementId)=>layout[id]??defaultLayout[id];
const sameLayout=(a:VideoLayout,b:VideoLayout)=>videoElementIds.every(id=>{const p=placementOf(a,id),q=placementOf(b,id);return p.x===q.x&&p.y===q.y&&p.scale===q.scale;});
const clampPosition=(id:VideoElementId,value:number)=>id==='cover'?Math.max(-50,Math.min(150,value)):Math.max(3,Math.min(97,value));
export const scaleLimits:Record<VideoElementId,[number,number]>={cover:[0.2,3.2],art:[0.3,1.85],title:[0.3,2.5],info:[0.4,3],wave:[0.3,1.25],credit:[0.4,3]};
const clampScale=(id:VideoElementId,value:number)=>Math.round(Math.max(scaleLimits[id][0],Math.min(scaleLimits[id][1],value))*100)/100;
export const videoFonts:{id:VideoFontId;label:string;family:string}[]=[
 {id:'script',label:'Pinyon Script',family:"'Pinyon Script', cursive"},
 // Same stack as the rest of the app (styles.css :root).
 {id:'inter',label:'1CE text',family:'Inter, ui-sans-serif, system-ui, sans-serif'}
];
const durations=[15,20,30,45,60];
export const defaultSegmentLength=20;
/** The base layer (shown as "cover") can be an image or a video clip. */
export const isVideoFile=(file:File|null)=>!!file&&(file.type.startsWith('video/')||/\.(mp4|mov|webm)$/i.test(file.name));
const labelFor=(id:VideoElementId,video:boolean)=>id==='cover'&&video?'Video':elementLabels[id];
/** Time in the clip for a moment of the segment; clips shorter than the segment loop. */
const clipTime=(duration:number,offset:number,t:number)=>{
 const x=Math.max(0,offset+t);
 return Number.isFinite(duration)&&duration>0?x%duration:x;
};

/** "name 140 f# @producer" -> fields used by the Black template. */
export function parseBeatFileName(fileName:string){
 const stem=fileName.replace(/\.[^.]+$/,'').trim();
 const handles=stem.match(/@[\w.]+/g)||[];
 const rest=stem.replace(/@[\w.]+/g,' ').replace(/\bprod\.?\b/ig,' ').replace(/\s+/g,' ').trim();
 const bpmMatch=rest.match(/\b(\d{2,3})\s*(?:bpm)?\b/i);
 const bpm=bpmMatch&&+bpmMatch[1]>=60&&+bpmMatch[1]<=220?bpmMatch[1]:'';
 const after=bpm&&bpmMatch?rest.slice((bpmMatch.index||0)+bpmMatch[0].length):'';
 const keyMatch=after.match(/(?:^|\s)([A-Ga-g][#b]?(?:m|min|maj)?)(?=\s|$)/);
 const name=(bpm&&bpmMatch?rest.slice(0,bpmMatch.index):rest).replace(/[-_x\s]+$/,'').trim()||stem;
 return {
  beatName:name,
  bpm,
  musicalKey:keyMatch?keyMatch[1].charAt(0).toUpperCase()+keyMatch[1].slice(1):'',
  credit:handles.join(' x ')
 };
}

type Analysis={file:File;duration:number;peaks:number[];energy:number[]};
const BINS=480;

async function analyse(file:File):Promise<Omit<Analysis,'file'>>{
 const context=new OfflineAudioContext(1,1,22050);
 const buffer=await context.decodeAudioData(await file.arrayBuffer());
 const data=buffer.getChannelData(0);
 const step=Math.max(1,Math.floor(data.length/BINS));
 const peaks:number[]=[],energy:number[]=[];
 for(let bin=0;bin<BINS;bin++){
  let peak=0,sum=0;
  const from=bin*step,to=Math.min(data.length,from+step);
  for(let i=from;i<to;i+=4){const v=Math.abs(data[i]);if(v>peak)peak=v;sum+=v*v;}
  peaks.push(peak);energy.push(Math.sqrt(sum/Math.max(1,(to-from)/4)));
 }
 const max=Math.max(...peaks,0.0001);
 return {duration:buffer.duration,peaks:peaks.map(p=>p/max),energy};
}

/** Loudest window of `length` seconds, aligned to the bar when BPM is known. */
export function suggestSegmentStart(energy:number[],duration:number,length:number,bpm?:number){
 if(!energy.length||duration<=length)return 0;
 const perBin=duration/energy.length,span=Math.max(1,Math.round(length/perBin));
 let best=0,bestSum=-1,sum=0;
 for(let i=0;i<energy.length;i++){
  sum+=energy[i];
  if(i>=span)sum-=energy[i-span];
  if(i>=span-1&&sum>bestSum){bestSum=sum;best=i-span+1;}
 }
 let start=best*perBin;
 if(bpm&&bpm>0){const bar=240/bpm;start=Math.round(start/bar)*bar;}
 return Math.max(0,Math.min(duration-length,start));
}

const clock=(seconds:number)=>{
 const s=Math.max(0,seconds);
 return Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
};

type EditorProps={
 audioFile:File|null;
 audioUrl:string;
 state:VideoEditorState;
 onChange:(patch:Partial<VideoEditorState>)=>void;
 onPlayback:(position:number|null)=>void;
 onWaveform:(waveform:{peaks:number[];duration:number})=>void;
 hasCover:boolean;
 selected:VideoElementId|null;
 onSelect:(id:VideoElementId|null)=>void;
 onClose:()=>void;
 /** Image under the elements, used when recording the video. */
 cover:File|null;
 /** Keep the saved segment instead of suggesting one when this audio loads. */
 keepSegment:boolean;
 /** Second of the video clip shown at the start of the segment. */
 videoStart:number;
 /** Own background image or video (background mode "media"). */
 backgroundFile:File|null;
 onBackgroundFile:(file:File|null)=>void;
 /** Replaces the front image or video (same as the Media picker). */
 onFrontFile:(file:File)=>void;
 /** Look restored by Reset. */
 opening:VideoLook;
};

const mediaAccept='image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm';
const isMediaFile=(file:File)=>/^(image|video)\//.test(file.type)||/\.(png|jpe?g|webp|mp4|mov|webm)$/i.test(file.name);

function MediaPicker({label,file,onFile,onRemove}:{label:string;file:File|null;onFile:(file:File)=>void;onRemove?:()=>void}){
 const input=useRef<HTMLInputElement|null>(null);
 return <div className="onece-video-media">
  <button type="button" className="onece-video-media-pick" onClick={()=>input.current?.click()} aria-label={label+': '+(file?.name||'choose image or video')}>
   {isVideoFile(file)?<Film size={15}/>:<ImageIcon size={15}/>}
   <span>{file?.name||'Choose image or video'}</span>
  </button>
  {file&&onRemove&&<button type="button" className="onece-video-media-remove" onClick={onRemove} aria-label={'Remove '+label.toLowerCase()} title="Remove"><X size={14}/></button>}
  <input ref={input} type="file" hidden accept={mediaAccept} onChange={event=>{
   const picked=event.target.files?.[0];event.target.value='';
   if(picked&&isMediaFile(picked))onFile(picked);
  }}/>
 </div>;
}

export function VideoEditorPanel({audioFile,audioUrl,state,onChange,onPlayback,onWaveform,hasCover,selected,onSelect,onClose,cover,keepSegment,videoStart,backgroundFile,onBackgroundFile,onFrontFile,opening}:EditorProps){
 const coverIsVideo=isVideoFile(cover);
 const audioIsVideo=coverIsVideo&&audioFile===cover;
 const [recording,setRecording]=useState<{progress:number;error:string}|null>(null);
 const recordRequest=useRef<AbortController|null>(null);
 useEffect(()=>()=>recordRequest.current?.abort(),[]);
 const download=async()=>{
  if(!audioFile||recordRequest.current)return;
  const controller=new AbortController();recordRequest.current=controller;
  setRecording({progress:0,error:''});
  try{
   const file=await recordTemplateVideo(state,cover,audioFile,progress=>setRecording({progress,error:''}),controller.signal,videoStart,backgroundFile);
   const url=URL.createObjectURL(file);
   const link=document.createElement('a');link.href=url;link.download=file.name;document.body.append(link);link.click();link.remove();
   setTimeout(()=>URL.revokeObjectURL(url),60_000);
   setRecording(null);
  }catch(error){
   setRecording(controller.signal.aborted?null:{progress:0,error:error instanceof Error?error.message:'Unable to render the video'});
  }finally{recordRequest.current=null;}
 };
 const allowed=usePrivateTemplatesV2();
 const art=normalizeVideoArtV2(state.art);
 const setArt=(patch:Partial<VideoArtV2>)=>onChange({art:{...art,...patch}});
 const unavailable=(id:VideoElementId)=>(id==='cover'&&!hasCover)||(id==='art'&&!art.template)||!isVideoElementShown(state,id);
 const setShown=(id:OptionalVideoElementId,shown:boolean)=>{
  const hidden=(Array.isArray(state.hidden)?state.hidden:[]).filter(item=>item!==id);
  onChange({hidden:shown?hidden:[...hidden,id]});
  if(!shown&&selected===id)onSelect(null);
 };
 const sized=selected&&!unavailable(selected)?selected:null;
 const setScale=(id:VideoElementId,scale:number)=>onChange({layout:{...state.layout,[id]:{...placementOf(state.layout,id),scale:clampScale(id,scale)}}});
 const artText={beatName:state.beatName,credit:state.credit,bpm:state.bpm,musicalKey:state.musicalKey};
 const artColor=resolveCoverColorV2(art.color,state.beatName.trim().toLowerCase()||'1ce');
 const artMeta=getCoverTemplateV2(art.template);
 const artLogo=getVideoLogoV2(art.template);
 const setBackground=(patch:Partial<VideoBackground>)=>onChange({background:{...state.background,...patch}});
 const [analysis,setAnalysis]=useState<Analysis|null>(null);
 const [failed,setFailed]=useState<File|null>(null);
 const current=analysis&&analysis.file===audioFile?analysis:null;
 useEffect(()=>{
  if(!audioFile)return;
  let alive=true;
  analyse(audioFile).then(result=>{
   if(!alive)return;
   setAnalysis({file:audioFile,...result});
   onWaveform({peaks:result.peaks,duration:result.duration});
   const length=Math.min(state.length,result.duration);
   if(keepSegment){onChange({length,start:Math.min(state.start,Math.max(0,result.duration-length))});return;}
   onChange({length,start:suggestSegmentStart(result.energy,result.duration,length,Number(state.bpm)||undefined)});
  }).catch(()=>{if(alive)setFailed(audioFile)});
  return()=>{alive=false};
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[audioFile]);

 const suggest=()=>{
  if(!current)return;
  onChange({start:suggestSegmentStart(current.energy,current.duration,state.length,Number(state.bpm)||undefined)});
 };
 const setLength=(length:number)=>{
  if(!current){onChange({length});return;}
  const value=Math.min(length,current.duration);
  onChange({length:value,start:Math.min(state.start,Math.max(0,current.duration-value))});
 };

 return <div className="onece-multi-panel onece-video-editor">
  <div className="onece-video-heading">
   <h2>Video 9:16</h2>
   <button type="button" className="onece-video-reset" onClick={()=>onChange(opening)}
    disabled={sameLayout(state.layout,opening.layout)&&sameBackground(state.background,opening.background)&&
     optionalVideoElementIds.every(id=>isVideoElementShown(state,id)===isVideoElementShown(opening,id))}><RotateCcw size={13}/> Reset</button>
   <button type="button" className="onece-video-close" onClick={onClose} aria-label="Close video editor" title="Close"><X size={16}/></button>
  </div>
  <p className="onece-video-hint"><Move size={14}/> On the preview, drag any element, the {coverIsVideo?'video':'cover'} or the background to move it. Drag the corner, scroll, or use Size to resize.</p>

  <div className="onece-video-section">
   <span className="onece-video-label">Element</span>
   <div className="onece-video-elements" role="radiogroup" aria-label="Element to edit">
    {videoElementIds.map(id=><button key={id} type="button" role="radio" aria-checked={selected===id}
     disabled={unavailable(id)} onClick={()=>onSelect(selected===id?null:id)}>{labelFor(id,coverIsVideo)}</button>)}
   </div>
   <div className="onece-video-show" role="group" aria-label="Show on the video">
    <span>Show</span>
    {optionalVideoElementIds.map(id=><label key={id}>
     <input type="checkbox" checked={isVideoElementShown(state,id)} onChange={event=>setShown(id,event.target.checked)}/>
     <span>{elementLabels[id]}</span>
    </label>)}
   </div>
   {sized?<label className="onece-video-size">
    <span>Size</span>
    <input type="range" min={scaleLimits[sized][0]} max={scaleLimits[sized][1]} step={0.01}
     value={placementOf(state.layout,sized).scale} onChange={event=>setScale(sized,Number(event.target.value))}
     aria-label={labelFor(sized,coverIsVideo)+' size'}/>
    <output>{Math.round(placementOf(state.layout,sized).scale*100)}%</output>
   </label>:<p className="onece-video-empty small">Select an element here or on the preview to resize it.</p>}
  </div>

  <div className="onece-video-section">
   <span className="onece-video-label">Front</span>
   <MediaPicker label="Front" file={cover} onFile={onFrontFile}/>
  </div>

  <div className="onece-video-section">
   <span className="onece-video-label">Template{artMeta?<small> {artMeta.name}{artMeta.animated?' · animated':''}</small>:artLogo?<small> {artLogo.name} · animated</small>:null}</span>
   <div className="onece-video-art-grid" role="radiogroup" aria-label="Template">
    <button type="button" role="radio" aria-checked={!art.template} className="onece-video-art-none"
     onClick={()=>{setArt({template:null});if(selected==='art')onSelect(null);}}>None</button>
    {VIDEO_LOGOS_V2.filter(entry=>canChooseTemplateV2(entry.id,allowed)).map(entry=><button key={entry.id} type="button" role="radio" aria-checked={art.template===entry.id}
     title={entry.name+' (animated)'} aria-label={entry.name+', animated'} className="onece-video-art-logo"
     onClick={()=>{setArt({template:entry.id});onSelect('art');}}>
     <VideoLogoV2 id={entry.id} animateOnHover/>
     <i className="onece-video-art-motion" aria-hidden="true"/>
    </button>)}
    {videoArtTemplatesV2.filter(entry=>canChooseTemplateV2(entry.id,allowed)).map(entry=><button key={entry.id} type="button" role="radio" aria-checked={art.template===entry.id}
     title={entry.name+(entry.animated?' (animated)':'')} aria-label={entry.name+(entry.animated?', animated':'')}
     onClick={()=>{setArt({template:entry.id});onSelect('art');}}>
     <CoverTemplateV2 kind={entry.kind} templateId={entry.id} color={artColor} title={state.beatName.trim()||'Beat'}
      author={artText.credit.replace(/@/g,'').trim()||null} showTitle={art.showTitle} fit="full" animateOnHover/>
     {entry.animated&&<i className="onece-video-art-motion" aria-hidden="true"/>}
    </button>)}
   </div>
   {VIDEO_LOGOS_V2.filter(entry=>canChooseTemplateV2(entry.id,allowed)).map(entry=><VideoLogoNoticeV2 key={entry.id} id={entry.id}/>)}
   {artMeta&&<>
    <div className="onece-video-art-colors" role="radiogroup" aria-label="Template colour">
     <button type="button" role="radio" aria-checked={art.color==='auto'} className="is-auto" onClick={()=>setArt({color:'auto'})}>Auto</button>
     {COVER_PALETTE_V2.map(entry=><button key={entry.id} type="button" role="radio" aria-checked={art.color===entry.id}
      title={entry.name} aria-label={entry.name} style={{background:coverColorCssV2(entry)}} onClick={()=>setArt({color:entry.id})}/>)}
    </div>
    {artMeta.title!=='none'&&<label className="onece-video-art-title">
     <input type="checkbox" checked={art.showTitle} onChange={event=>setArt({showTitle:event.target.checked})}/>
     <span>Title on the template</span>
    </label>}
   </>}
  </div>

  <div className="onece-video-section">
   <span className="onece-video-label">Background</span>
   <div className="onece-video-background">
    <div className="onece-video-elements" role="radiogroup" aria-label="Background">
     <button type="button" role="radio" aria-checked={state.background.mode==='color'} onClick={()=>setBackground({mode:'color'})}>Color</button>
     <button type="button" role="radio" aria-checked={state.background.mode==='blur'} disabled={!hasCover} onClick={()=>setBackground({mode:'blur'})}>Same as front</button>
     <button type="button" role="radio" aria-checked={state.background.mode==='media'} onClick={()=>setBackground({mode:'media'})}>Other media</button>
    </div>
    {state.background.mode==='color'&&<label className="onece-video-color">
     <input type="color" value={state.background.color} onChange={event=>setBackground({color:event.target.value})} aria-label="Background color"/>
     <span>{state.background.color.toUpperCase()}</span>
    </label>}
   </div>
   {state.background.mode==='media'&&<MediaPicker label="Background" file={backgroundFile} onFile={onBackgroundFile} onRemove={()=>onBackgroundFile(null)}/>}
   {state.background.mode!=='color'&&<>
    <label className="onece-video-size">
     <span>Left / right</span>
     <input type="range" min={-MAX_BACKGROUND_SHIFT} max={MAX_BACKGROUND_SHIFT} step={0.5} value={backgroundShift(state.background.x)}
      onChange={event=>setBackground({x:Number(event.target.value)})} aria-label="Background horizontal position"/>
     <output>{Math.round(backgroundShift(state.background.x))}</output>
    </label>
    <label className="onece-video-size">
     <span>Up / down</span>
     <input type="range" min={-MAX_BACKGROUND_SHIFT} max={MAX_BACKGROUND_SHIFT} step={0.5} value={backgroundShift(state.background.y)}
      onChange={event=>setBackground({y:Number(event.target.value)})} aria-label="Background vertical position"/>
     <output>{Math.round(backgroundShift(state.background.y))}</output>
    </label>
   </>}
   {state.background.mode!=='color'&&<label className="onece-video-size">
    <span>Blur</span>
    <input type="range" min={0} max={MAX_BLUR} step={1} value={state.background.blur}
     onChange={event=>setBackground({blur:Number(event.target.value)})} aria-label="Background blur"/>
    <output>{Math.round(state.background.blur/MAX_BLUR*100)}%</output>
   </label>}
   {hasCover&&<label className="onece-video-size">
    <span>{coverIsVideo?'Darken video':'Darken cover'}</span>
    <input type="range" min={0} max={80} step={1} value={state.background.dim}
     onChange={event=>setBackground({dim:Number(event.target.value)})} aria-label={coverIsVideo?'Darken video':'Darken cover'}/>
    <output>{state.background.dim}%</output>
   </label>}
  </div>
  <>
   <div className="onece-video-section">
    <span className="onece-video-label">Title font</span>
    <div className="onece-video-fonts" role="radiogroup" aria-label="Title font">
     {videoFonts.map(font=><button key={font.id} type="button" role="radio" aria-checked={state.font===font.id}
      onClick={()=>onChange({font:font.id})} style={{fontFamily:font.family}}>
      <span>{(state.beatName||'Title').slice(0,14)}</span><small>{font.label}</small>
     </button>)}
    </div>
   </div>
   <div className="onece-video-section onece-video-fields">
    <label className="wide">Title<input maxLength={40} value={state.beatName} onChange={e=>onChange({beatName:e.target.value})} placeholder="Title"/></label>
    <label>BPM<input inputMode="numeric" maxLength={3} value={state.bpm} onChange={e=>onChange({bpm:e.target.value.replace(/\D/g,'')})} placeholder="140"/></label>
    <label>Key<input maxLength={6} value={state.musicalKey} onChange={e=>onChange({musicalKey:e.target.value})} placeholder="F#"/></label>
    <label className="wide">Credits<input maxLength={60} value={state.credit} onChange={e=>onChange({credit:e.target.value})} placeholder="@producer"/></label>
   </div>
  </>

  <div className="onece-video-section">
   <div className="onece-video-trim-heading">
    <span className="onece-video-label">Segment</span>
    <div className="onece-video-durations" role="radiogroup" aria-label="Segment length">
     {durations.map(value=><button key={value} type="button" role="radio" aria-checked={Math.round(state.length)===value}
      disabled={!!current&&value>current.duration} onClick={()=>setLength(value)}>{value}s</button>)}
    </div>
   </div>
   {!audioFile?<p className="onece-video-empty">Choose audio to pick the segment.</p>:
    failed===audioFile?<p className="onece-video-empty">{audioIsVideo?'This video has no readable audio. Choose Replace audio and add an MP3 or WAV.':'Unable to read this audio.'}</p>:
    !current?<p className="onece-video-empty" role="status">Reading audio…</p>:
    <SegmentTrimmer analysis={current} audioUrl={audioUrl} start={state.start} length={state.length}
     onStart={start=>onChange({start})} onSuggest={suggest} onPlayback={onPlayback}/>}
  </div>

  <div className="onece-video-export">
   {recording&&!recording.error?<>
    <div className="onece-video-progress" role="progressbar" aria-label="Rendering video" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(recording.progress*100)}>
     <span style={{width:(recording.progress*100)+'%'}}/>
    </div>
    <div className="onece-video-export-row">
     <span role="status">Rendering… {Math.round(recording.progress*state.length)}s of {Math.round(state.length)}s</span>
     <button type="button" className="onece-video-suggest" onClick={()=>recordRequest.current?.abort()}>Cancel</button>
    </div>
   </>:<button type="button" className="onece-video-download" disabled={!audioFile||!current} onClick={()=>void download()}>
    <Download size={15}/> Download MP4
   </button>}
   {recording?.error&&<p role="alert">{recording.error}</p>}
   <small>Renders the {Math.round(state.length)} s segment in real time. Keep this tab open.</small>
  </div>
 </div>;
}

function SegmentTrimmer({analysis,audioUrl,start,length,onStart,onSuggest,onPlayback}:{
 analysis:Analysis;audioUrl:string;start:number;length:number;
 onStart:(start:number)=>void;onSuggest:()=>void;onPlayback:(position:number|null)=>void;
}){
 const track=useRef<HTMLDivElement|null>(null);
 const audio=useRef<HTMLAudioElement|null>(null);
 const drag=useRef<{x:number;start:number}|null>(null);
 const [position,setPosition]=useState<number|null>(null);
 const {duration,peaks}=analysis;
 const maxStart=Math.max(0,duration-length);
 const left=duration?start/duration*100:0,width=duration?Math.min(100,length/duration*100):100;
 const bars=useMemo(()=>peaks.filter((_,i)=>i%4===0),[peaks]);

 useEffect(()=>{
  const element=audio.current;
  if(!element||position===null)return;
  let frame=0;
  const tick=()=>{
   if(element.currentTime>=start+length){element.pause();element.currentTime=start;stop();return;}
   setPosition(element.currentTime);onPlayback(element.currentTime-start);
   frame=requestAnimationFrame(tick);
  };
  frame=requestAnimationFrame(tick);
  return()=>cancelAnimationFrame(frame);
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[position===null,start,length]);
 const stop=()=>{audio.current?.pause();setPosition(null);onPlayback(null);};
 const toggle=()=>{
  const element=audio.current;if(!element)return;
  if(position!==null){stop();return;}
  element.currentTime=start;void element.play().then(()=>setPosition(start)).catch(stop);
 };
 useEffect(()=>stop,[audioUrl]);// eslint-disable-line react-hooks/exhaustive-deps

 const move=(event:ReactPointerEvent<HTMLDivElement>)=>{
  if(!drag.current||!track.current)return;
  const delta=(event.clientX-drag.current.x)/track.current.clientWidth*duration;
  onStart(Math.max(0,Math.min(maxStart,drag.current.start+delta)));
 };

 return <div className="onece-video-trim">
  <audio ref={audio} src={audioUrl} preload="auto" onEnded={stop}/>
  <div ref={track} className="onece-video-track"
   onPointerDown={event=>{
    if(!track.current)return;
    const rect=track.current.getBoundingClientRect();
    const at=(event.clientX-rect.left)/rect.width*duration;
    if(at<start||at>start+length)onStart(Math.max(0,Math.min(maxStart,at-length/2)));
    drag.current={x:event.clientX,start:at<start||at>start+length?Math.max(0,Math.min(maxStart,at-length/2)):start};
    event.currentTarget.setPointerCapture(event.pointerId);
    if(position!==null)stop();
   }}
   onPointerMove={move} onPointerUp={()=>{drag.current=null}} onPointerCancel={()=>{drag.current=null}}>
   <div className="onece-video-bars" aria-hidden="true">
    {bars.map((peak,i)=><i key={i} style={{height:Math.max(6,peak*100)+'%'}}/>)}
   </div>
   <div className="onece-video-window" style={{left:left+'%',width:width+'%'}} aria-hidden="true">
    {position!==null&&<span className="onece-video-playhead" style={{left:((position-start)/length*100)+'%'}}/>}
   </div>
  </div>
  <input className="onece-video-range" type="range" min={0} max={maxStart||0} step={0.1} value={start}
   aria-label="Segment start" aria-valuetext={clock(start)+' to '+clock(start+length)}
   onChange={event=>{if(position!==null)stop();onStart(Number(event.target.value));}}/>
  <div className="onece-video-trim-footer">
   <button type="button" className="onece-video-play" onClick={toggle} aria-label={position!==null?'Pause segment':'Play segment'}>
    {position!==null?<Pause size={15}/>:<Play size={15}/>}
   </button>
   <span className="onece-video-time">{clock(start)} – {clock(start+length)}<small> of {clock(duration)}</small></span>
   <button type="button" className="onece-video-suggest" onClick={onSuggest}><Sparkles size={14}/> Suggest</button>
  </div>
 </div>;
}



const titleText=(state:VideoEditorState)=>{
 const name=state.beatName.trim()||'Title';
 return state.font==='script'?name.charAt(0).toUpperCase()+name.slice(1).toLowerCase():name;
};
const infoText=(state:VideoEditorState)=>[state.bpm&&state.bpm+' BPM',state.musicalKey].filter(Boolean).join('  ·  ');
const WAVE_BARS=48;
const waveBars=(peaks:number[])=>peaks.length?
 Array.from({length:WAVE_BARS},(_,i)=>peaks[Math.floor(i*peaks.length/WAVE_BARS)]||0.1):
 Array.from({length:WAVE_BARS},(_,i)=>0.35+0.25*Math.sin(i*0.9));
/** Nothing to draw yet: no media, no template, no element with content, plain black. */
export const isVideoFrameEmpty=(state:VideoEditorState,hasFront:boolean,hasBackground:boolean)=>
 !hasFront&&!(hasBackground&&state.background.mode==='media')&&state.background.color===defaultBackground.color&&
 !normalizeVideoArtV2(state.art).template&&!isVideoElementShown(state,'title')&&!isVideoElementShown(state,'wave')&&
 !(infoText(state)&&isVideoElementShown(state,'info'))&&!(state.credit&&isVideoElementShown(state,'credit'));
/** Width of the front media in % of the frame width. At 100% an image fills the frame
 * and a clip is shown whole (T209). */
const coverWidthPercent=(aspect:number,scale:number,video:boolean)=>
 (video?Math.min(100,aspect*16/9*100):Math.max(100,aspect*16/9*100))*scale;

type FrameDrawer={
 draw:(g:CanvasRenderingContext2D,levels:number[])=>void;
 /** Template layer; animated ones follow the recording clock. */
 art:VideoArtLayerV2|null;
 /** Set when the base layer is a video clip; the caller controls its time. */
 video:HTMLVideoElement|null;
 /** Own background clip (background mode "media"); loops from its start. */
 backgroundVideo:HTMLVideoElement|null;
 dispose:()=>void;
};
type BaseLayer={source:CanvasImageSource;width:number;height:number;video:HTMLVideoElement|null;dispose:()=>void};
async function loadBaseLayer(file:File):Promise<BaseLayer>{
 if(!isVideoFile(file)){
  const bitmap=await createImageBitmap(file);
  return {source:bitmap,width:bitmap.width,height:bitmap.height,video:null,dispose:()=>bitmap.close()};
 }
 const url=URL.createObjectURL(file);
 const video=document.createElement('video');
 video.muted=true;video.playsInline=true;video.preload='auto';video.src=url;
 const dispose=()=>{video.pause();video.removeAttribute('src');video.load();URL.revokeObjectURL(url);};
 try{
  await new Promise<void>((resolve,reject)=>{
   const unreadable=()=>reject(Error('Unable to read this video in the browser.'));
   // Only the sound was decoded when there is no picture size.
   video.onloadeddata=()=>video.videoWidth?resolve():unreadable();
   video.onerror=unreadable;
  });
 }catch(error){dispose();throw error;}
 return {source:video,width:video.videoWidth,height:video.videoHeight,video,dispose};
}
function seekVideo(video:HTMLVideoElement,time:number){
 return new Promise<void>(resolve=>{
  const target=clipTime(video.duration,time,0);
  if(Math.abs(video.currentTime-target)<0.01){resolve();return;}
  video.addEventListener('seeked',()=>resolve(),{once:true});
  video.currentTime=target;
 });
}
/** Loads fonts and the base layer once; returns a function that draws one 1080x1920 frame. */
async function prepareFrameDrawer(state:VideoEditorState,cover:File|null,backgroundFile:File|null=null):Promise<FrameDrawer>{
 const W=1080,H=1920;
 const font=videoFonts.find(item=>item.id===state.font)||videoFonts[0];
 const title=titleText(state);
 const titleFont=(size:number)=>(state.font==='inter'?'600 ':'400 ')+size+'px '+font.family;
 await document.fonts.load(titleFont(200));
 const base=cover?await loadBaseLayer(cover):null;
 const {layout,background}=state;
 const at=(id:VideoElementId)=>{const p=placementOf(layout,id);return {x:p.x/100*W,y:p.y/100*H,s:p.scale};};
 const info=infoText(state);
 let own:BaseLayer|null=null;
 if(background.mode==='media'&&backgroundFile){
  try{own=await loadBaseLayer(backgroundFile);}catch(error){base?.dispose();throw error;}
 }
 // Template art: drawn from its own HTML/CSS; a plain colour shape if the browser refuses.
 const artOptions=videoArtOptionsV2(state.art,state);
 const artLogo=getVideoLogoV2(normalizeVideoArtV2(state.art).template);
 const artSize=(artLogo?.width??VIDEO_ART_WIDTH_V2)/100*W*placementOf(layout,'art').scale;
 const artHeight=artSize/(artLogo?.aspect??1);
 let art:VideoArtLayerV2|null=null;
 if(artOptions){
  try{art=await prepareVideoArtV2(artOptions,artSize);}
  catch{art=fallbackVideoArtV2(artOptions,artSize);}
 }else if(artLogo){
  try{art=await prepareVideoLogoV2(artLogo.id,artSize);}
  catch{base?.dispose();own?.dispose();throw Error('Unable to load the template. Check your connection and try again.');}
 }
 const back=background.mode==='media'?own:background.mode==='blur'?base:null;
 const blur=Math.max(0,Math.min(MAX_BLUR,background.blur));
 // Video frames change every tick: blur a small copy instead of the full frame.
 const small=back?.video&&blur>0?document.createElement('canvas'):null;
 if(small){small.width=W/8;small.height=H/8;}
 const draw=(g:CanvasRenderingContext2D,levels:number[])=>{
  g.save();
  g.fillStyle=background.color;g.fillRect(0,0,W,H);
  if(back){
   // Cover the frame with a small margin so blurred edges stay filled.
   const {source,width,height}=back;
   const s=Math.max(W/width,H/height)*1.12;
   const dx=backgroundShift(background.x)/100*W,dy=backgroundShift(background.y)/100*H;
   const b=small?.getContext('2d');
   if(small&&b){
    b.filter='blur('+blur/8+'px) brightness(0.35)';b.clearRect(0,0,small.width,small.height);
    b.drawImage(source,(small.width-width*s/8)/2+dx/8,(small.height-height*s/8)/2+dy/8,width*s/8,height*s/8);
    g.drawImage(small,0,0,W,H);
   }else{
    g.save();g.filter=(blur>0?'blur('+blur+'px) ':'')+'brightness(0.35)';
    g.drawImage(source,(W-width*s)/2+dx,(H-height*s)/2+dy,width*s,height*s);g.restore();
   }
  }
  if(base){
   const {source,width,height,video}=base;
   const aspect=width/height;
   const w=coverWidthPercent(aspect,layout.cover.scale,!!video)/100*W,h=w/aspect;
   const x=layout.cover.x/100*W-w/2,y=layout.cover.y/100*H-h/2;
   g.drawImage(source,x,y,w,h);
   g.fillStyle='rgba(0,0,0,'+background.dim/100+')';g.fillRect(x,y,w,h);
  }
  if(art){
   const a=at('art');
   if(artLogo)g.imageSmoothingQuality='high';
   g.drawImage(art.current(),a.x-artSize/2,a.y-artHeight/2,artSize,artHeight);
   g.imageSmoothingQuality='low';
  }
  g.textAlign='center';g.textBaseline='middle';g.fillStyle='#fff';
  const shown=(id:VideoElementId)=>isVideoElementShown(state,id);
  const t=at('title');
  if(shown('title')){g.font=titleFont(Math.round((state.font==='inter'?119:205)*t.s));g.fillText(title,t.x,t.y);}
  const i=at('info');
  if(info&&shown('info')){g.font='300 '+Math.round(52*i.s)+'px Inter, ui-sans-serif, system-ui, sans-serif';g.fillStyle='#cdcdcd';g.fillText(info,i.x,i.y);}
  g.fillStyle='#fff';
  const wave=at('wave'),waveW=880*wave.s,waveH=200*wave.s,gap=waveW*0.012,barW=(waveW-gap*(WAVE_BARS-1))/WAVE_BARS;
  if(shown('wave'))levels.forEach((level,n)=>{
   const h=Math.max(8*wave.s,level*waveH);
   g.beginPath();g.roundRect(wave.x-waveW/2+n*(barW+gap),wave.y-h/2,barW,h,barW/2);g.fill();
  });
  const c=at('credit');
  if(state.credit&&shown('credit')){g.font='400 '+Math.round(44*c.s)+'px Inter, ui-sans-serif, system-ui, sans-serif';g.fillText(state.credit,c.x,c.y);}
  g.restore();
 };
 return {draw,art,video:base?.video||null,backgroundVideo:own?.video||null,dispose:()=>{art?.dispose();base?.dispose();own?.dispose();}};
}
const videoFileName=(state:VideoEditorState,extension:string)=>
 ((state.beatName.trim()||'beat').toLowerCase().replace(/[^\w-]+/g,'-').replace(/^-+|-+$/g,'')||'beat')+'-1ce-9x16.'+extension;

/** Still 1080x1920 frame, sent as the cover image of the publication. */
export async function renderTemplatePng(state:VideoEditorState,cover:File|null,peaks:number[],videoStart=0,backgroundFile:File|null=null):Promise<File>{
 const frame=await prepareFrameDrawer(state,cover,backgroundFile);
 const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1920;
 try{
  const g=canvas.getContext('2d');if(!g)throw Error('Unable to draw the video frame');
  if(frame.video)await seekVideo(frame.video,videoStart);
  if(frame.backgroundVideo)await seekVideo(frame.backgroundVideo,0);
  frame.draw(g,waveBars(peaks));
 }finally{frame.dispose();}
 const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'));
 if(!blob)throw Error('Unable to draw the video frame');
 return new File([blob],videoFileName(state,'png'),{type:'image/png'});
}

/** Records the selected segment as a 1080x1920 video in the browser (real time).
 * The bars follow the last ~1.2 s of audio, like the cuts made by bob's script. */
export async function recordTemplateVideo(state:VideoEditorState,cover:File|null,audio:File,
 onProgress:(fraction:number)=>void,signal?:AbortSignal,videoStart=0,backgroundFile:File|null=null):Promise<File>{
 if(typeof MediaRecorder==='undefined')throw Error('This browser cannot record video.');
 const frame=await prepareFrameDrawer(state,cover,backgroundFile);
 const {draw}=frame;
 const clips=([[frame.video,videoStart],[frame.backgroundVideo,0]] as const)
  .filter((entry):entry is readonly [HTMLVideoElement,number]=>!!entry[0]);
 const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1920;
 const g=canvas.getContext('2d');if(!g){frame.dispose();throw Error('Unable to draw the video frame');}
 const context=new AudioContext({sampleRate:48000});
 try{
  for(const [video,offset] of clips){video.loop=true;await seekVideo(video,offset);}
  // Keep each clip on the audio clock; seek only when it drifts noticeably.
  const followClock=(t:number)=>{
   for(const [video,offset] of clips){
    const expected=clipTime(video.duration,offset,t);
    let drift=Math.abs(video.currentTime-expected);
    if(Number.isFinite(video.duration))drift=Math.min(drift,video.duration-drift);
    if(drift>0.25)video.currentTime=expected;
    if(video.paused)void video.play().catch(()=>{});
   }
  };
  const decoded=await context.decodeAudioData(await audio.arrayBuffer());
  const start=Math.max(0,Math.min(state.start,decoded.duration-1));
  const length=Math.min(state.length,decoded.duration-start);
  const rate=decoded.sampleRate,data=decoded.getChannelData(0);
  const from=Math.floor(start*rate),to=Math.min(data.length,from+Math.floor(length*rate));
  let peak=1e-4;for(let i=from;i<to;i+=8)peak=Math.max(peak,Math.abs(data[i]));
  const per=Math.floor(rate*1.2/WAVE_BARS);
  const levelsAt=(seconds:number)=>{
   const end=from+Math.floor(seconds*rate);
   return Array.from({length:WAVE_BARS},(_,bar)=>{
    const s=end-(WAVE_BARS-bar)*per;let max=0;
    for(let i=Math.max(from,s);i<Math.min(to,s+per);i+=4)max=Math.max(max,Math.abs(data[i]));
    return Math.sqrt(max/peak);
   });
  };
  const source=context.createBufferSource();source.buffer=decoded;
  const gain=context.createGain(),destination=context.createMediaStreamDestination();
  source.connect(gain).connect(destination);
  const stream=new MediaStream([...canvas.captureStream(30).getVideoTracks(),...destination.stream.getAudioTracks()]);
  const mimeType=['video/mp4;codecs=avc1.640028,mp4a.40.2','video/mp4;codecs=avc1,mp4a.40.2','video/mp4',
   'video/webm;codecs=vp9,opus','video/webm'].find(type=>MediaRecorder.isTypeSupported(type));
  if(!mimeType)throw Error('This browser cannot record video.');
  const recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:10_000_000,audioBitsPerSecond:192_000});
  const chunks:Blob[]=[];
  recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data)};
  const stopped=new Promise<void>(resolve=>{recorder.onstop=()=>resolve()});
  draw(g,levelsAt(0));
  recorder.start(250);
  const t0=context.currentTime+0.1;
  frame.art?.follow(()=>Math.max(0,context.currentTime-t0));
  gain.gain.setValueAtTime(0,t0);gain.gain.linearRampToValueAtTime(1,t0+0.03);
  gain.gain.setValueAtTime(1,t0+Math.max(0.03,length-0.4));gain.gain.linearRampToValueAtTime(0,t0+length);
  source.start(t0,start,length);
  await new Promise<void>((resolve,reject)=>{
   // Fixed 30 fps cadence: the time spent drawing does not push the next frame back.
   let due=performance.now();
   const tick=()=>{
    if(signal?.aborted){reject(new DOMException('Cancelled','AbortError'));return;}
    const t=context.currentTime-t0;
    if(t>=length){resolve();return;}
    if(t>=0)followClock(t);
    draw(g,levelsAt(Math.max(0,t)));onProgress(Math.max(0,t)/length);
    const now=performance.now();
    due=Math.max(due+1000/30,now-100);
    setTimeout(tick,Math.max(0,due-now));
   };
   tick();
  }).finally(()=>{if(recorder.state!=='inactive')recorder.stop();});
  await stopped;
  stream.getTracks().forEach(track=>track.stop());
  const extension=mimeType.startsWith('video/mp4')?'mp4':'webm';
  return new File(chunks,videoFileName(state,extension),{type:mimeType.split(';')[0]});
 }finally{void context.close();frame.dispose();}
}

type Gesture={id:VideoElementId;kind:'move'|'resize';x:number;y:number;from:VideoPlacement;distance:number}|
 {id:'background';kind:'move';x:number;y:number;from:{x:number;y:number}};

/** Shown in place of a file this browser cannot decode, instead of an empty frame (T209). */
export const UnreadableMedia=()=><p className="onece-video-unreadable" role="alert">This browser cannot read this file. Try an MP4 (H.264) video, or a PNG, JPG or WEBP image.</p>;

/** Live 9:16 editor: drag to move, corner/scroll to resize, arrows and +/- from the keyboard. */
export function VideoTemplatePreview({state,coverUrl,peaks,progress,selected,onSelect,onLayout,onBackground,coverIsVideo=false,videoStart=0,backgroundUrl='',backgroundIsVideo=false}:{
 state:VideoEditorState;coverUrl:string;peaks:number[];progress:number|null;
 selected:VideoElementId|null;onSelect:(id:VideoElementId|null)=>void;onLayout:(layout:VideoLayout)=>void;
 /** Moves the background image or video (drag on the preview). */
 onBackground?:(background:VideoBackground)=>void;
 coverIsVideo?:boolean;videoStart?:number;backgroundUrl?:string;backgroundIsVideo?:boolean;
}){
 const frame=useRef<HTMLDivElement|null>(null);
 const clip=useRef<HTMLVideoElement|null>(null);
 const blurClip=useRef<HTMLVideoElement|null>(null);
 const {mode}=state.background;
 // Background layer: the front media again, its own media, or nothing (colour).
 const back=mode==='blur'?{url:coverUrl,video:coverIsVideo,start:videoStart,blur:state.background.blur}:
  mode==='media'?{url:backgroundUrl,video:backgroundIsVideo,start:0,blur:state.background.blur}:
  {url:'',video:false,start:0,blur:0};
 // Width/height ratio of the background media, so it is drawn whole like the export.
 const [backRatio,setBackRatio]=useState<{url:string;ratio:number}|null>(null);
 const ratio=backRatio&&backRatio.url===back.url?backRatio.ratio:0;
 const measureBack=(width:number,height:number)=>{if(width>0&&height>0)setBackRatio({url:back.url,ratio:width/height});};
 // Address of the file the browser could not decode; a new file clears it.
 const [unreadable,setUnreadable]=useState('');
 // Clips follow the segment player: still on the first frame, playing with the segment.
 useEffect(()=>{
  const clips:[HTMLVideoElement|null,number][]=[[coverIsVideo?clip.current:null,videoStart],[back.video?blurClip.current:null,back.start]];
  for(const [video,offset] of clips){
   if(!video)continue;
   const expected=clipTime(video.duration,offset,progress??0);
   if(progress===null){
    if(!video.paused)video.pause();
    if(Math.abs(video.currentTime-expected)>0.05)video.currentTime=expected;
    continue;
   }
   let drift=Math.abs(video.currentTime-expected);
   if(Number.isFinite(video.duration))drift=Math.min(drift,video.duration-drift);
   if(drift>0.3)video.currentTime=expected;
   if(video.paused)void video.play().catch(()=>{});
  }
 },[coverIsVideo,videoStart,progress,back.url,back.video,back.start]);
 const atStart=(event:SyntheticEvent<HTMLVideoElement>)=>{
  const video=event.currentTarget;
  video.currentTime=clipTime(video.duration,videoStart,0);
 };
 const gesture=useRef<Gesture|null>(null);
 const [snapped,setSnapped]=useState(false);
 const [aspect,setAspect]=useState(1);
 const font=videoFonts.find(item=>item.id===state.font)||videoFonts[0];
 const info=infoText(state);
 const bars=useMemo(()=>waveBars(peaks),[peaks]);
 const artOptions=videoArtOptionsV2(state.art,state);
 const artLogo=getVideoLogoV2(normalizeVideoArtV2(state.art).template);
 const latest=useRef({state,onLayout});latest.current={state,onLayout};
 const shown=(id:VideoElementId)=>isVideoElementShown(state,id);
 const update=(id:VideoElementId,patch:Partial<VideoPlacement>)=>{
  const {state:current,onLayout:apply}=latest.current;
  const next={...placementOf(current.layout,id),...patch};
  const layout={...current.layout,[id]:{x:clampPosition(id,next.x),y:clampPosition(id,next.y),scale:clampScale(id,next.scale)}};
  // Keep fast wheel bursts cumulative before React re-renders.
  latest.current={...latest.current,state:{...current,layout}};
  apply(layout);
 };
 // Scroll resizes the element under the pointer (needs a non-passive listener).
 useEffect(()=>{
  const node=frame.current;if(!node)return;
  const wheel=(event:WheelEvent)=>{
   const target=(event.target as HTMLElement).closest<HTMLElement>('[data-element]');
   const id=target?.dataset.element as VideoElementId|undefined;
   if(!id)return;
   event.preventDefault();
   const placement=placementOf(latest.current.state.layout,id);
   update(id,{scale:placement.scale*(1-Math.sign(event.deltaY)*0.06)});
  };
  node.addEventListener('wheel',wheel,{passive:false});
  return()=>node.removeEventListener('wheel',wheel);
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[]);
 const start=(id:VideoElementId,kind:Gesture['kind'])=>(event:ReactPointerEvent<HTMLElement>)=>{
  event.preventDefault();event.stopPropagation();
  const box=frame.current?.getBoundingClientRect();if(!box)return;
  try{frame.current?.setPointerCapture(event.pointerId);}catch{/* pointer already released */}
  const from=placementOf(state.layout,id);
  const cx=box.left+from.x/100*box.width,cy=box.top+from.y/100*box.height;
  gesture.current={id,kind,x:event.clientX,y:event.clientY,from,distance:Math.max(8,Math.hypot(event.clientX-cx,event.clientY-cy))};
  onSelect(id);
 };
 // The background layer moves with the pointer, like an element (T126).
 const startBackground=(event:ReactPointerEvent<HTMLElement>)=>{
  if(!onBackground)return;
  event.preventDefault();
  try{frame.current?.setPointerCapture(event.pointerId);}catch{/* pointer already released */}
  gesture.current={id:'background',kind:'move',x:event.clientX,y:event.clientY,
   from:{x:backgroundShift(state.background.x),y:backgroundShift(state.background.y)}};
  onSelect(null);
 };
 const move=(event:ReactPointerEvent<HTMLDivElement>)=>{
  const current=gesture.current,box=frame.current?.getBoundingClientRect();
  if(!current||!box)return;
  if(current.id==='background'){
   const background=latest.current.state.background;
   onBackground?.({...background,
    x:backgroundShift(current.from.x+(event.clientX-current.x)/box.width*100),
    y:backgroundShift(current.from.y+(event.clientY-current.y)/box.height*100)});
   return;
  }
  if(current.kind==='resize'){
   const cx=box.left+current.from.x/100*box.width,cy=box.top+current.from.y/100*box.height;
   update(current.id,{scale:current.from.scale*Math.hypot(event.clientX-cx,event.clientY-cy)/current.distance});
   return;
  }
  let x=current.from.x+(event.clientX-current.x)/box.width*100;
  const y=current.from.y+(event.clientY-current.y)/box.height*100;
  const snap=Math.abs(x-50)<1.5;if(snap)x=50;
  setSnapped(snap);
  update(current.id,{x:Math.round(x*10)/10,y:Math.round(y*10)/10});
 };
 const end=()=>{gesture.current=null;setSnapped(false);};
 const keys=(id:VideoElementId)=>(event:ReactKeyboardEvent<HTMLElement>)=>{
  const step=event.shiftKey?5:1,p=placementOf(state.layout,id);
  const moves:Record<string,Partial<VideoPlacement>>={
   ArrowLeft:{x:p.x-step},ArrowRight:{x:p.x+step},ArrowUp:{y:p.y-step},ArrowDown:{y:p.y+step},
   '+':{scale:p.scale*1.05},'=':{scale:p.scale*1.05},'-':{scale:p.scale/1.05}
  };
  if(!moves[event.key])return;
  event.preventDefault();update(id,moves[event.key]);
 };
 const element=(id:VideoElementId,content:ReactNode,style:CSSProperties={})=><div key={id} data-element={id}
  className={'onece-video-el onece-video-el-'+id+(selected===id?' selected':'')}
  style={{left:placementOf(state.layout,id).x+'%',top:placementOf(state.layout,id).y+'%',['--s' as string]:placementOf(state.layout,id).scale,...style}}
  role="button" tabIndex={0} aria-pressed={selected===id}
  aria-label={labelFor(id,coverIsVideo)+' — drag to move; arrow keys move, plus and minus resize'}
  onPointerDown={start(id,'move')} onKeyDown={keys(id)} onFocus={()=>onSelect(id)}>
  {content}
  {selected===id&&<span className="onece-video-handle" aria-hidden="true" onPointerDown={start(id,'resize')}/>}
 </div>;
 // Blur is stored in px of the 1080 px frame: 10.8 px = 1cqw.
 // x/y are in % of the frame: 1cqw is 1% of its width, and the frame is 16/9 as tall.
 // Same size as the export (cover of the frame, 112%), not clipped to the frame box,
 // so a moved background shows the same part of the media as the PNG and MP4.
 const backWidth=ratio?112*Math.max(1,16/9*ratio):0;
 const shiftX=backgroundShift(state.background.x)+'cqw',shiftY=(backgroundShift(state.background.y)*16/9)+'cqw';
 const backStyle:CSSProperties={filter:(back.blur>0?'blur('+(back.blur/10.8)+'cqw) ':'')+'brightness(.35)',
  ...(ratio?{inset:'auto',left:'50%',top:'50%',width:backWidth+'cqw',height:backWidth/ratio+'cqw',maxWidth:'none',
   translate:'calc(-50% + '+shiftX+') calc(-50% + '+shiftY+')'}:{translate:shiftX+' '+shiftY}),
  ...(onBackground?{pointerEvents:'auto',cursor:'grab'}:{})};
 return <div ref={frame} className={'onece-video-frame'+(progress!==null?' playing':'')}
  style={{background:state.background.color}} aria-label="Video editor preview"
  onPointerDown={event=>{if(event.target===event.currentTarget)onSelect(null);}}
  onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
  {back.url&&unreadable!==back.url&&(back.video?
   <video key={back.url} ref={blurClip} className="onece-video-blur" style={backStyle} src={back.url} muted playsInline loop preload="auto"
    onPointerDown={startBackground} onError={()=>setUnreadable(back.url)}
    onLoadedMetadata={event=>{const media=event.currentTarget;if(!media.videoWidth)setUnreadable(back.url);measureBack(media.videoWidth,media.videoHeight);media.currentTime=clipTime(media.duration,back.start,0);}}/>:
   <img key={back.url} className="onece-video-blur" style={backStyle} src={back.url} alt="" draggable={false} onPointerDown={startBackground} onError={()=>setUnreadable(back.url)}
    onLoad={event=>measureBack(event.currentTarget.naturalWidth,event.currentTarget.naturalHeight)}/>)}
  {coverUrl&&unreadable!==coverUrl&&element('cover',<>
   {coverIsVideo?<video ref={clip} src={coverUrl} muted playsInline loop preload="auto" onError={()=>setUnreadable(coverUrl)} onLoadedMetadata={event=>{
    const video=event.currentTarget;if(video.videoHeight)setAspect(video.videoWidth/video.videoHeight);else setUnreadable(coverUrl);
    atStart(event);
   }}/>:
   <img src={coverUrl} alt="" draggable={false} onError={()=>setUnreadable(coverUrl)} onLoad={event=>{
    const image=event.currentTarget;if(image.naturalHeight)setAspect(image.naturalWidth/image.naturalHeight);
   }}/>}
   <span className="onece-video-dim" style={{opacity:state.background.dim/100}}/>
  </>,{width:coverWidthPercent(aspect,state.layout.cover.scale,coverIsVideo)+'%'})}
  {artOptions&&element('art',<CoverTemplateV2 {...artOptions} playing={progress!==null}/>,
   {width:VIDEO_ART_WIDTH_V2*placementOf(state.layout,'art').scale+'%'})}
  {artLogo&&element('art',<VideoLogoV2 id={artLogo.id} seconds={progress}/>,
   {width:artLogo.width*placementOf(state.layout,'art').scale+'%',aspectRatio:artLogo.aspect})}
  {snapped&&<span className="onece-video-guide" aria-hidden="true"/>}
  {shown('title')&&element('title',<strong style={{fontFamily:font.family}} data-font={state.font}>{titleText(state)}</strong>)}
  {info&&shown('info')&&element('info',<span>{info}</span>)}
  {shown('wave')&&element('wave',<span className="onece-video-wave" aria-hidden="true">
   {bars.map((peak,n)=><i key={n} style={{
    height:Math.max(4,peak*100)+'%',
    animationDelay:(-(n%7)*0.11)+'s',
    opacity:progress===null||n/WAVE_BARS<=progress/state.length?1:0.45
   }}/>)}
  </span>)}
  {state.credit&&shown('credit')&&element('credit',<span>{state.credit}</span>)}
  {unreadable&&(unreadable===coverUrl||unreadable===back.url)&&<UnreadableMedia/>}
 </div>;
}
