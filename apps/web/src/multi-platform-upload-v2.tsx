import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import {ArrowLeft,Check,ChevronDown,ChevronUp,Globe2,ImagePlus,Instagram,MessageCircle,MoreHorizontal,Music2,Send,SlidersHorizontal,UploadCloud,Video,Youtube} from 'lucide-react';
import './multi-platform-upload-v2.css';
import {publishingRequest,publishingAuthorizationUrl,canRetryPublishingTarget,publishingErrorMessage,instagramInboxStatus,type PublishingStatus,type PublishingMedia,type PublishingPayload} from './publishing-api-v2';
import {apiBase} from './api-client-v2';
import {tiktokDraftForSubmission,tikTokMinDuration,tikTokMaxDuration} from './tiktok-draft-v2';
import {uploadPublishingFile} from './upload-file-v2';
import {originalVideoProblems,replaceAudioUnavailable} from './original-video-v2';
import {beginAnotherPublishingRequest,reconcilePublishingRequestIds,requestIdForPublishingIntent} from './publishing-idempotency-v2';
import {VideoEditorPanel,VideoTemplatePreview,isVideoFile,isVideoFrameEmpty,parseBeatFileName,renderTemplatePng,defaultSegmentLength,defaultLayout,beatVideoLook,emptyVideoLook,UnreadableMedia,type VideoEditorState,type VideoElementId} from './video-editor-v2';
import {deleteUploadDraftsV2} from './upload-draft-v2';
import {usePrivateTemplatesV2,withAllowedVideoArtV2} from './private-templates-v2';

type Platform='YouTube'|'TikTok'|'Instagram'|'Telegram'|'Discord';
type Format='vertical'|'horizontal';
const platforms:Platform[]=['YouTube','Instagram','TikTok','Telegram','Discord'];
const formats:{id:Format;label:string;ratio:string}[]=[
 {id:'vertical',label:'Vertical',ratio:'9:16'},
 {id:'horizontal',label:'Horizontal',ratio:'16:9'}
];
type DestinationPickerProps={
 selected:Platform[];
 disabled:boolean;
 status:PublishingStatus|null;
 selectedYouTubeFormats:Format[];
 /** T211: a video goes to YouTube once, so its formats are a single choice. */
 singleYouTubeFormat:boolean;
 onToggleYouTubeFormat:(format:Format)=>void;
 onToggle:(platform:Platform)=>void;
 onConnection:(platform:'YouTube'|'Instagram'|'TikTok',messages?:boolean)=>void;
};
// Same compact, anchored destination list used by the original 1CE upload.
// The popover lives outside the card overflow, with viewport-aware placement.
function DestinationSymbol({platform}:{platform:Platform}){
 if(platform==='YouTube')return <Youtube size={17}/>;
 if(platform==='Instagram')return <Instagram size={17}/>;
 if(platform==='TikTok')return <Music2 size={17}/>;
 if(platform==='Telegram')return <Send size={17}/>;
 return <MessageCircle size={17}/>;
}
function DestinationPicker({selected,disabled,status,selectedYouTubeFormats,singleYouTubeFormat,onToggleYouTubeFormat,onToggle,onConnection}:DestinationPickerProps){
 const [open,setOpen]=useState(false);
 const [youtubeFormatsOpen,setYoutubeFormatsOpen]=useState(false);
 // T197: null until Connect finds out that this account may also share its DMs with 1CE Desktop.
 const [shareMessages,setShareMessages]=useState<boolean|null>(null);
 const [checking,setChecking]=useState(false);
 const check=useRef<AbortController|null>(null);
 const [position,setPosition]=useState<CSSProperties>({});
 const trigger=useRef<HTMLButtonElement|null>(null);
 const panel=useRef<HTMLDivElement|null>(null);
 const panelId=useId();
 const formatsId=useId();
 const messagesId=useId();
 useEffect(()=>{if(!open)setYoutubeFormatsOpen(false)},[open]);
 useEffect(()=>()=>{check.current?.abort();check.current=null;setChecking(false);setShareMessages(null);},[open]);
 useEffect(()=>{if(disabled)setOpen(false)},[disabled]);
 useLayoutEffect(()=>{
  if(!open)return;
  const place=()=>{
   const rect=trigger.current?.getBoundingClientRect();
   if(!rect)return;
   const width=Math.min(398,window.innerWidth-24);
   const below=window.innerHeight-rect.bottom-16;
   const above=rect.top-16;
   const useAbove=below<260&&above>below;
   setPosition({
    position:'fixed',width,
    left:Math.max(12,Math.min(rect.right-width,window.innerWidth-width-12)),
    maxHeight:Math.max(140,Math.min(480,useAbove?above:below)),
    ...(useAbove?{bottom:window.innerHeight-rect.top+8,top:'auto'}:{top:rect.bottom+8,bottom:'auto'})
   });
  };
  place();
  window.addEventListener('resize',place);
  window.addEventListener('scroll',place,true);
  return()=>{
   window.removeEventListener('resize',place);
   window.removeEventListener('scroll',place,true);
  };
 },[open]);
 useEffect(()=>{
  if(!open)return;
  panel.current?.querySelector<HTMLButtonElement>('.onece-multi-destination-option:not(:disabled)')?.focus();
  const outside=(event:PointerEvent)=>{
   if(!panel.current?.contains(event.target as Node)&&!trigger.current?.contains(event.target as Node))setOpen(false);
  };
  const onEscape=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){event.preventDefault();setOpen(false);trigger.current?.focus();}
  };
  document.addEventListener('pointerdown',outside);
  document.addEventListener('keydown',onEscape);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',onEscape);};
 },[open]);
 // Most accounts go straight to Instagram; the extra choice only opens for the ones that have it.
 const connectInstagram=async()=>{
  if(shareMessages!==null){setShareMessages(null);return;}
  if(check.current)return;
  const controller=check.current=new AbortController();setChecking(true);
  const inbox=await instagramInboxStatus(apiBase,controller.signal);
  if(controller.signal.aborted)return;
  check.current=null;setChecking(false);
  if(inbox?.available)setShareMessages(false);else onConnection('Instagram');
 };
 return <div className="onece-multi-destination-picker">
  <button ref={trigger} type="button" className="onece-multi-destination-trigger"
   disabled={disabled} aria-expanded={open} aria-controls={panelId}
   aria-label={'Destinations, '+selected.length+' selected'}
   onClick={()=>setOpen(value=>!value)}>
   <span>Destinations</span>
   <span className="onece-multi-destination-summary" aria-hidden="true">
    {platforms.filter(platform=>selected.includes(platform)).map(platform=>
     <span key={platform} title={platform}><DestinationSymbol platform={platform}/></span>)}
    {!selected.length&&<small>Choose platforms</small>}
   </span>
   {open?<ChevronUp size={16}/>:<ChevronDown size={16}/>}
  </button>
  {open&&createPortal(
   <div ref={panel} id={panelId} className="onece-multi-destination-popover" style={position}
    role="region" aria-label="Destinations">
    <div className="onece-multi-destination-popover-heading">
     <strong>Destinations</strong><span>{selected.length} selected</span>
    </div>
    <div className="onece-multi-destination-list" role="group" aria-label="Destination platforms">
     {platforms.map(platform=>{
      const youtube=platform==='YouTube',instagram=platform==='Instagram',tiktok=platform==='TikTok';
      const connected=youtube?!!status?.connected:instagram?!!status?.instagram?.connected:
       tiktok?!!status?.tiktok?.connected:false;
      return <div className="onece-multi-destination-group" key={platform}>
       <div className="onece-multi-destination-row">
        <button type="button" className="onece-multi-destination-option"
         disabled={disabled} aria-pressed={selected.includes(platform)} onClick={()=>onToggle(platform)}>
         <span className="onece-multi-checkbox">{selected.includes(platform)&&<Check size={13}/>}</span>
         <DestinationSymbol platform={platform}/>
         <span className="onece-multi-destination-label"><strong>{platform}</strong>
          {youtube&&<small>{connected?'Connected':'Not connected'}</small>}
          {instagram&&<small>{!connected?'Not connected':
           status?.instagram?.username?'@'+status.instagram.username:'Connected'}</small>}
          {tiktok&&<small>{connected?(status?.tiktok?.nickname||'Connected'):
           status?.tiktok?.available?'Not connected':'Unavailable'}</small>}
         </span>
        </button>
        {youtube&&<button type="button" className="onece-multi-destination-more"
         disabled={disabled} title="YouTube formats" aria-label="YouTube formats"
         aria-controls={formatsId} aria-expanded={youtubeFormatsOpen}
         onClick={()=>setYoutubeFormatsOpen(value=>!value)}>
         <MoreHorizontal size={18}/>
        </button>}
        {(youtube||instagram||tiktok)&&<button type="button" className="onece-multi-destination-account"
         disabled={disabled||!status||(instagram&&(checking||!status.instagram?.available))||
          (tiktok&&!status.tiktok?.available)}
         {...(instagram&&!connected&&shareMessages!==null?{'aria-expanded':true,'aria-controls':messagesId}:{})}
         onClick={()=>{if(instagram&&!connected)void connectInstagram();else onConnection(platform);}}>
         {connected?'Disconnect':'Connect'}
        </button>}
       </div>
       {instagram&&!connected&&shareMessages!==null&&<div id={messagesId} className="onece-multi-destination-messages">
        <button type="button" role="checkbox" aria-checked={shareMessages} disabled={disabled}
         onClick={()=>setShareMessages(value=>!value)}>
         <span className="onece-multi-checkbox">{shareMessages&&<Check size={12}/>}</span>
         <span>Also read my DMs in 1CE Desktop<small>Optional, read only</small></span>
        </button>
        <button type="button" className="onece-multi-destination-account" disabled={disabled}
         onClick={()=>onConnection('Instagram',shareMessages)}>Continue</button>
       </div>}
       {youtube&&youtubeFormatsOpen&&<div id={formatsId} className="onece-multi-youtube-formats"
        role="group" aria-label="YouTube video formats">
        {formats.map(format=><button type="button" key={format.id}
         disabled={disabled} aria-pressed={selectedYouTubeFormats.includes(format.id)}
         onClick={()=>onToggleYouTubeFormat(format.id)}>
         <span className="onece-multi-checkbox">{selectedYouTubeFormats.includes(format.id)&&<Check size={12}/>}</span>
         <span>{format.id==='vertical'?'Shorts 9:16':'Standard 16:9'}</span>
        </button>)}
        {singleYouTubeFormat&&<p>One format per video. YouTube decides if it is a Short from its shape and length.</p>}
       </div>}
      </div>;
     })}
    </div>
   </div>,document.body)}
 </div>;
}

const publicationState=(state:string)=>({draft:'Draft',queued:'Queued',running:'Rendering or uploading',retryable:'Waiting to retry',succeeded:'Uploaded',failed:'Failed',needs_review:'Needs review',cancelled:'Cancelled'}[state]||'Updating');

type Props={
 userId?:number;
 active:boolean;
 initialAudio:File|null;
 initialTitle:string;
 /** T149: loop sent from an open beat; opens the editor on this segment. */
 initialSegment?:{start:number;length:number}|null;
 onBack:()=>void;
};

/** 16:9 preview of the chosen file: a clip is shown whole, an image fills the frame. */
function WidePreview({url,isVideo,muted}:{url:string;isVideo:boolean;muted:boolean}){
 const [unreadable,setUnreadable]=useState(false);
 if(unreadable)return <UnreadableMedia/>;
 return isVideo?<video src={url} controls playsInline preload="auto" muted={muted} onError={()=>setUnreadable(true)}
   onLoadedMetadata={event=>{if(!event.currentTarget.videoWidth)setUnreadable(true);}}/>:
  <img src={url} alt="Selected cover preview" onError={()=>setUnreadable(true)}/>;
}

export default function MultiPlatformUploadV2({userId,active,initialAudio,initialTitle,initialSegment=null,onBack}:Props){
 const [visual,setVisual]=useState<File|null>(null);
 const [video,setVideo]=useState<File|null>(null);
 const [audio,setAudio]=useState<File|null>(null);
 const [videoAudioMode,setVideoAudioMode]=useState<'original'|'replace'>('original');
 // Own background image or video of the 9:16 editor.
 const [backgroundFile,setBackgroundFile]=useState<File|null>(null);
 const [title,setTitle]=useState(initialTitle);
 const [description,setDescription]=useState('');
 const [hashtags,setHashtags]=useState('#shorts #music');
 const [selectedPlatforms,setSelectedPlatforms]=useState<Platform[]>([]);
 const [selectedYouTubeFormats,setSelectedYouTubeFormats]=useState<Format[]>(['vertical']);
 const visualInput=useRef<HTMLInputElement|null>(null);
 const audioInput=useRef<HTMLInputElement|null>(null);
 useEffect(()=>{if(initialTitle)setTitle(current=>current||initialTitle)},[initialTitle]);
 // T126: only media chosen here; the Home upload never fills it.
 const image=video?null:visual;
 const audioFile=audio||initialAudio;
 // T209: the page opens empty; only "Make video" on a beat brings audio, a segment and the beat look.
 const opening=initialSegment?beatVideoLook:emptyVideoLook;
 const [savedEditor,setEditor]=useState<VideoEditorState>({font:'script',beatName:'',bpm:'',musicalKey:'',credit:'',start:initialSegment?.start??0,length:initialSegment?.length??defaultSegmentLength,...opening});
 // T227: the panel, the preview, the PNG and the MP4 all read this one.
 const allowed=usePrivateTemplatesV2();
 const editor=useMemo(()=>withAllowedVideoArtV2(savedEditor,allowed),[savedEditor,allowed]);
 useEffect(()=>{deleteUploadDraftsV2();},[]);
 const [selectedElement,setSelectedElement]=useState<VideoElementId|null>(null);
 const [editorOpen,setEditorOpen]=useState(Boolean(initialSegment));
 const editorVisible=editorOpen;
 // With a video, the clip is the editor's base layer; its own sound is used unless replaced.
 const editorBase=video||image;
 const editorAudio=video&&videoAudioMode==='original'?video:audioFile;
 const videoStart=video&&videoAudioMode==='original'?editor.start:0;
 const editorPanelId=useId();
 // The editor column ends exactly where the preview column ends and scrolls inside.
 const previewColumn=useRef<HTMLElement|null>(null);
 const [previewHeight,setPreviewHeight]=useState<number|null>(null);
 useEffect(()=>{
  const node=previewColumn.current;
  if(!node||typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(()=>setPreviewHeight(node.offsetHeight));
  observer.observe(node);
  return()=>observer.disconnect();
 },[]);
 const patchEditor=(patch:Partial<VideoEditorState>)=>setEditor(current=>({...current,...patch}));
 const [segmentPosition,setSegmentPosition]=useState<number|null>(null);
 const [waveform,setWaveform]=useState<{peaks:number[];duration:number}|null>(null);
 const segmentPeaks=useMemo(()=>{
  if(!waveform?.duration)return [];
  const perSecond=waveform.peaks.length/waveform.duration;
  return waveform.peaks.slice(Math.floor(editor.start*perSecond),Math.ceil((editor.start+editor.length)*perSecond));
 },[waveform,editor.start,editor.length]);
 useEffect(()=>{
  setWaveform(null);setSegmentPosition(null);
  if(!editorAudio)return;
  // A clip's file name is rarely a beat name; only audio files fill the fields.
  // T149: a loop sent from a beat keeps its own start instead of the suggestion.
  const segment=initialSegment&&editorAudio===initialAudio?initialSegment:null;
  setEditor(current=>({...current,...(editorAudio===video?{}:parseBeatFileName(editorAudio.name)),start:segment?.start??0,...(segment?{length:segment.length}:{})}));
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[editorAudio]);
 const blackTemplate=!video;
 const emptyFrame=isVideoFrameEmpty(editor,!!editorBase,!!backgroundFile);
 type Details={title:string;description:string;hashtags:string};
 const [detailTab,setDetailTab]=useState<'all'|Platform>('all');
 const [detailOverrides,setDetailOverrides]=useState<Partial<Record<Platform,Details>>>({});
 const [privacy,setPrivacy]=useState<PublishingPayload['privacy']>('private');
 const [status,setStatus]=useState<{viewer:number;value:PublishingStatus}|null>(null);
 const currentStatus=status&&status.viewer===userId?status.value:null;
 const [busy,setBusy]=useState(false);
 const [accepted,setAccepted]=useState(false);
 const [notice,setNotice]=useState('');
 const [failure,setFailure]=useState('');
 const [revision,setRevision]=useState(0);
 const tiktokSelected=selectedPlatforms.includes('TikTok');
 const tiktokStatus=currentStatus?.tiktok;
 const tiktokConnectionId=tiktokStatus?.available&&tiktokStatus.connected&&tiktokStatus.publishingEnabled?
  tiktokStatus.connectionId:null;
 const [durationByFile,setDurationByFile]=useState<{file:File;seconds:number}|null>(null);
 // T211: with its own sound, the chosen video is published as it is and is also the file that is measured.
 const originalVideo=videoAudioMode==='original'?video:null;
 const measuredFile=originalVideo||audioFile;
 const duration=durationByFile&&durationByFile.file===measuredFile?durationByFile.seconds:null;
 useEffect(()=>{
  if(!originalVideo||duration!==null)return;
  // A browser that never answers must not hold the button: the server reads the length again.
  const timer=setTimeout(()=>setDurationByFile({file:originalVideo,seconds:NaN}),8000);
  return()=>clearTimeout(timer);
 },[originalVideo,duration]);
 const consentScope=useMemo(()=>({userId,tiktokConnectionId,audioFile,image,originalVideo}),[userId,tiktokConnectionId,audioFile,image,originalVideo]);
 const [consentedScope,setConsentedScope]=useState<typeof consentScope|null>(null);
 const tiktokConsent=consentedScope===consentScope;
 const tiktokDraft=tiktokDraftForSubmission(tiktokConnectionId,duration,tiktokConsent);
 const tiktokReady=!tiktokSelected||!!tiktokDraft;
 const operation=useRef<AbortController|null>(null);
 const pending=useRef<PublishingPayload|null>(null);
 const viewer=useRef(userId);viewer.current=userId;
 useEffect(()=>{pending.current=null;setAccepted(false);},[title,description,hashtags,privacy,audioFile,image,video,selectedPlatforms,selectedYouTubeFormats,editor]);
 useEffect(()=>{
  operation.current?.abort();operation.current=null;pending.current=null;
  setConsentedScope(null);
  setStatus(null);setBusy(false);setAccepted(false);setNotice('');setFailure('');
  setAudio(null);setVisual(null);setVideo(null);setBackgroundFile(null);setTitle(initialTitle);setDescription('');setHashtags('#shorts #music');setPrivacy('private');setSelectedPlatforms([]);setSelectedYouTubeFormats(['vertical']);
  return()=>{operation.current?.abort();};
 },[userId]);
 useEffect(()=>{
  const result=new URLSearchParams(window.location.search).get('publishing');
  if(result==='youtube-connected')setNotice('YouTube connected. Choose media and confirm a submission.');
  if(result==='youtube-error')setFailure('YouTube connection was not completed. Grant both requested permissions and confirm that the YouTube API is enabled for the app.');
  if(result==='instagram-connected')setNotice('Instagram account connected successfully.');
  if(result==='tiktok-connected')setNotice('TikTok account connected successfully.');
  if(result==='tiktok-error')setFailure(publishingErrorMessage(new URLSearchParams(window.location.search).get('reason')||'tiktok_authorization_failed'));
  if(result==='instagram-error'){
   const reason=new URLSearchParams(window.location.search).get('reason');
   setFailure(publishingErrorMessage(reason||'instagram_authorization_failed'));
  }
 },[userId]);
 useEffect(()=>{
  if(!active||!userId)return;
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
  const poll=async()=>{
   try{
    const value=await publishingRequest<PublishingStatus>(apiBase,'/status',controller.signal);
    if(!controller.signal.aborted){
     reconcilePublishingRequestIds(userId,value.jobs.flatMap(job=>job.requestId?[job.requestId]:[]));
     setStatus({viewer:userId,value});
    }
   }catch(error){if(!controller.signal.aborted){setStatus(null);setFailure(error instanceof Error?error.message:'Unable to load publishing status');}}
   finally{if(!controller.signal.aborted)timer=setTimeout(poll,5000);}
  };
  void poll();return()=>{controller.abort();clearTimeout(timer);};
 },[active,userId,revision]);
 useEffect(()=>{if(!active){operation.current?.abort();operation.current=null;setBusy(false);}},[active]);
 const youtubeSelected=selectedPlatforms.includes('YouTube');
 const instagramSelected=selectedPlatforms.includes('Instagram');
 const youtubeReady=!youtubeSelected||!!(currentStatus?.available&&currentStatus.connected);
 const instagramReady=!instagramSelected||!!(currentStatus?.instagram?.connected&&currentStatus.instagram.publishingEnabled);
 const destinationsValid=selectedPlatforms.length>0&&selectedPlatforms.every(p=>p==='YouTube'||p==='Instagram'||p==='TikTok');
 const videoProblems=originalVideo?originalVideoProblems(originalVideo,duration,{
  shorts:youtubeSelected&&selectedYouTubeFormats.includes('vertical'),
  standard:youtubeSelected&&selectedYouTubeFormats.includes('horizontal'),instagram:instagramSelected}):[];
 const mediaReady=video?!!originalVideo&&duration!==null&&!videoProblems.length:!!audioFile&&!emptyFrame;
 const act=async(task:(signal:AbortSignal)=>Promise<void>)=>{
  if(operation.current||!userId||!active)return;
  const controller=new AbortController(),account=userId;operation.current=controller;setBusy(true);setFailure('');setNotice('');
  try{await task(controller.signal);if(!controller.signal.aborted&&viewer.current===account)setRevision(v=>v+1);}
  catch(error){if(!controller.signal.aborted&&viewer.current===account)setFailure(error instanceof Error?error.message:'Publishing failed');}
  finally{if(operation.current===controller){operation.current=null;setBusy(false);}}
 };
 const submit=()=>void act(async signal=>{
  if(!userId||accepted||!mediaReady||!title.trim()||
   !destinationsValid||!youtubeReady||!instagramReady||!tiktokReady)return;
  if(pending.current?.tiktok?.connectionId!==tiktokDraft?.connectionId)pending.current=null;
  if(!pending.current){
   let media:PublishingMedia;
   if(originalVideo){
    setNotice('Uploading video…');
    media={videoFileId:await uploadPublishingFile(apiBase,originalVideo,'video',signal,setNotice),videoAudio:'original'};
   }else{
    if(!audioFile)throw Error('Choose audio');
    setNotice('Uploading audio…');const audioFileId=await uploadPublishingFile(apiBase,audioFile,'audio',signal,setNotice);
    signal.throwIfAborted();setNotice('Uploading image…');
    const cover=blackTemplate?await renderTemplatePng(editor,image,segmentPeaks,0,backgroundFile):image;
    if(!cover)throw Error('Choose an image');
    media={audioFileId,coverFileId:await uploadPublishingFile(apiBase,cover,'cover',signal,setNotice)};
   }
   signal.throwIfAborted();
   const targets:PublishingPayload['targets']=[];
   if(youtubeSelected)for(const format of selectedYouTubeFormats)
    targets.push({platform:'youtube',variant:format==='vertical'?'shorts':'standard'});
   if(instagramSelected)targets.push({platform:'instagram',variant:'default'});
   if(tiktokSelected&&tiktokDraft)targets.push({platform:'tiktok',variant:'default'});
   const intent={title:title.trim(),description,hashtags,privacy,...media,targets,
    ...(instagramSelected?{instagramPublicConsent:true}:{}),...(tiktokSelected&&tiktokDraft?{tiktok:tiktokDraft}:{})};
   const requestId=await requestIdForPublishingIntent(userId,intent);
   signal.throwIfAborted();
   pending.current={requestId,...intent};
  }
  setNotice('Submitting to queue…');
  const submission=pending.current;
  await publishingRequest<{id:string;state:string}>(apiBase,'/jobs',signal,submission);
  signal.throwIfAborted();
  reconcilePublishingRequestIds(userId,[submission.requestId]);
  setAccepted(true);setNotice('Accepted by the publishing queue. The server continues even if you close this page.');
 });
 const visualUrl=useMemo(()=>video?URL.createObjectURL(video):image?URL.createObjectURL(image):'',[video,image]);
 useEffect(()=>()=>{if(visualUrl)URL.revokeObjectURL(visualUrl)},[visualUrl]);
 const audioUrl=useMemo(()=>audioFile?URL.createObjectURL(audioFile):'',[audioFile]);
 useEffect(()=>()=>{if(audioUrl)URL.revokeObjectURL(audioUrl)},[audioUrl]);
 const editorAudioUrl=editorAudio&&editorAudio===video?visualUrl:audioUrl;
 const backgroundUrl=useMemo(()=>backgroundFile?URL.createObjectURL(backgroundFile):'',[backgroundFile]);
 useEffect(()=>()=>{if(backgroundUrl)URL.revokeObjectURL(backgroundUrl)},[backgroundUrl]);

 const selectVisual=(file:File|undefined)=>{
  if(!file)return;
  // T209: new media starts whole and centred, wherever the previous one was moved to.
  const placed=()=>setEditor(current=>({...current,layout:{...current.layout,cover:defaultLayout.cover}}));
  if(file.type.startsWith('image/')||/\.(png|jpg|jpeg|webp)$/i.test(file.name)){
   setVisual(file);setVideo(null);placed();
  }else if(file.type.startsWith('video/')||/\.(mp4|mov|webm)$/i.test(file.name)){
   setVideo(file);setVisual(null);setVideoAudioMode('original');placed();
   setSelectedYouTubeFormats(current=>current.slice(0,1));
  }
 };
 const togglePlatform=(platform:Platform)=>{
  if(platform==='TikTok')setConsentedScope(null);
  setSelectedPlatforms(current=>current.includes(platform)?current.filter(item=>item!==platform):[...current,platform]);
 };
 const manageDestination=(platform:'YouTube'|'Instagram'|'TikTok',messages=false)=>void act(async signal=>{
  if(platform==='YouTube'){
   if(currentStatus?.connected){
    await publishingRequest(apiBase,'/youtube/disconnect',signal,{});
    signal.throwIfAborted();setStatus(null);
   }else{
    const result=await publishingRequest<{url:string}>(apiBase,'/youtube/connect',signal,{});
    signal.throwIfAborted();window.location.assign(publishingAuthorizationUrl(apiBase,result.url));
   }
  }else if(platform==='Instagram'){
   if(currentStatus?.instagram?.connected){
    await publishingRequest(apiBase,'/instagram/disconnect',signal,{});
    signal.throwIfAborted();setStatus(null);
   }else{
    const result=await publishingRequest<{url:string}>(apiBase,'/instagram/connect',signal,messages?{messages:true}:{});
    signal.throwIfAborted();window.location.assign(publishingAuthorizationUrl(apiBase,result.url));
   }
  }else{
   if(currentStatus?.tiktok?.connected){
    const result=await publishingRequest<{providerRevoked:boolean}>(apiBase,'/tiktok/disconnect',signal,{});
    signal.throwIfAborted();setStatus(null);setConsentedScope(null);
    setSelectedPlatforms(current=>current.filter(item=>item!=='TikTok'));
    setNotice(result.providerRevoked?'TikTok disconnected.':
     'Disconnected locally. TikTok did not confirm revocation. Remove 1CE in TikTok connected apps as well.');
   }else{
    const result=await publishingRequest<{url:string}>(apiBase,'/tiktok/connect',signal,{});
    signal.throwIfAborted();window.location.assign(publishingAuthorizationUrl(apiBase,result.url));
   }
  }
 });
 const toggleYouTubeFormat=(format:Format)=>{
  if(video){setSelectedYouTubeFormats([format]);return;}
  setSelectedYouTubeFormats(current=>current.includes(format)
   ?(current.length===1?current:current.filter(item=>item!==format))
   :[...current,format]);
 };
 // Do not render previous jobs. Only show the request currently submitted
 // (or recovered by repeating the identical submission).
 const currentJob=accepted&&pending.current?currentStatus?.jobs.find(job=>job.requestId===pending.current?.requestId):undefined;
 const acceptedTikTokTarget=currentJob?.targets.find(target=>target.platform==='tiktok');
 const canStartAnother=!tiktokSelected||['succeeded','failed','cancelled'].includes(acceptedTikTokTarget?.state||'');
 const youtubePreviewFormats=youtubeSelected
  ? formats.filter(format=>selectedYouTubeFormats.includes(format.id)).reverse()
  : formats.filter(format=>format.id==='vertical');
 const activeDetailTab=detailTab!=='all'&&selectedPlatforms.includes(detailTab)?detailTab:'all';
 const activeOverride=activeDetailTab==='all'?undefined:detailOverrides[activeDetailTab];
 const shownDetails=activeOverride||{title,description,hashtags};
 const editDetails=(patch:Partial<Details>)=>{
  if(activeDetailTab==='all'){
   if(patch.title!==undefined)setTitle(patch.title);
   if(patch.description!==undefined)setDescription(patch.description);
   if(patch.hashtags!==undefined)setHashtags(patch.hashtags);
  }else setDetailOverrides(current=>({...current,[activeDetailTab]:{...(current[activeDetailTab]||{title,description,hashtags}),...patch}}));
 };
 const tiktokExtraPreview=tiktokSelected&&youtubeSelected&&!selectedYouTubeFormats.includes('vertical')&&!!image;
 const previewFormats=tiktokExtraPreview?[...youtubePreviewFormats,formats[0]]:youtubePreviewFormats;

 return (
  <section className={'onece-multi-upload'+(editorVisible?' editing':'')} aria-label="1CE Upload" hidden={!active}>
   <header className="onece-multi-heading">
    <button type="button" className="onece-multi-back" onClick={onBack}>
     <ArrowLeft size={18}/> Back to Home upload
    </button>
    <div className="onece-multi-title"><Globe2 size={22}/><h1>1CE Upload</h1></div>
    <p>Prepare one upload for multiple platforms. Inspired by the original 1CE workflow.</p>
    {!currentStatus?.connected&&!currentStatus?.instagram?.connected&&!currentStatus?.tiktok?.connected&&<p>Connect a destination to start publishing.</p>}
   </header>

   <div className="onece-multi-grid">
    <div className="onece-multi-fields">
     <fieldset disabled={busy} className="onece-multi-editable">
     <div className="onece-multi-panel">
      <h2>Media</h2>
      <div className="onece-multi-media-pickers">
       <button type="button" className="onece-multi-file-button" onClick={()=>visualInput.current?.click()}>
        {video?<Video size={21}/>:image?<ImagePlus size={21}/>:<UploadCloud size={21}/>}
        <strong>{video?.name||image?.name||'Choose image or video'}</strong>
        <span>PNG, JPG, WEBP, MP4, MOV, WEBM</span>
       </button>
       <input ref={visualInput} type="file" hidden accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm"
        onChange={event=>{selectVisual(event.target.files?.[0]);event.target.value=''}}/>
       <button type="button" className="onece-multi-file-button" onClick={()=>audioInput.current?.click()}>
        <Music2 size={21}/>
        <strong>{audioFile?.name||'Choose audio'}</strong>
        <span>MP3 or WAV</span>
       </button>
       <input ref={audioInput} type="file" hidden accept=".mp3,.wav,audio/mpeg,audio/wav"
        onChange={event=>{
         const file=event.target.files?.[0];
         event.target.value='';
         if(file&&/\.(mp3|wav)$/i.test(file.name))setAudio(file);
        }}/>
      </div>
      {video&&<div className="onece-multi-audio-mode" role="group" aria-label="Video audio">
       <button type="button" aria-pressed={videoAudioMode==='original'} onClick={()=>setVideoAudioMode('original')}>Original audio</button>
       <button type="button" aria-pressed={videoAudioMode==='replace'} onClick={()=>setVideoAudioMode('replace')}>Replace audio</button>
      </div>}
     </div>

     <div className="onece-multi-panel onece-multi-metadata">
      <h2>Details</h2>
      {selectedPlatforms.length>0&&<div className="onece-detail-tabs" role="tablist" aria-label="Details for">
       {(['all',...selectedPlatforms] as const).map(tab=><button key={tab} type="button" role="tab"
        aria-selected={activeDetailTab===tab} onClick={()=>setDetailTab(tab)}>
        {tab==='all'?'All destinations':<><DestinationSymbol platform={tab}/>{tab}{detailOverrides[tab]&&<i title="Custom details"/>}</>}
       </button>)}
      </div>}
      {activeDetailTab!=='all'&&!activeOverride?<div className="onece-detail-custom">
       <span>{activeDetailTab} uses the same details as all destinations.</span>
       <button type="button" onClick={()=>setDetailOverrides(current=>({...current,[activeDetailTab]:{title,description,hashtags}}))}>Customize for {activeDetailTab}</button>
      </div>:<>
       {activeDetailTab!=='all'&&<div className="onece-detail-custom">
        <span>Custom details for {activeDetailTab} only.</span>
        <button type="button" onClick={()=>setDetailOverrides(current=>{const next={...current};delete next[activeDetailTab];return next;})}>Use same as all</button>
       </div>}
       <label>Title<input maxLength={100} value={shownDetails.title} onChange={event=>editDetails({title:event.target.value})} placeholder="Title"/></label>
       <label>Description<textarea rows={3} maxLength={2000} value={shownDetails.description} onChange={event=>editDetails({description:event.target.value})} placeholder="Description shown on platforms"/></label>
       <label>Hashtags<input maxLength={500} value={shownDetails.hashtags} onChange={event=>editDetails({hashtags:event.target.value})} placeholder="#music #beats"/></label>
      </>}
      {youtubeSelected&&<label>YouTube visibility<select value={privacy} onChange={event=>setPrivacy(event.target.value as PublishingPayload['privacy'])}><option value="private">Private</option><option value="unlisted">Unlisted</option><option value="public">Public</option></select></label>}
     </div>

     <div className="onece-multi-panel onece-multi-destinations-panel">
      <DestinationPicker selected={selectedPlatforms} disabled={busy||!active}
       status={currentStatus} selectedYouTubeFormats={selectedYouTubeFormats} singleYouTubeFormat={!!video}
       onToggleYouTubeFormat={toggleYouTubeFormat}
       onToggle={togglePlatform} onConnection={manageDestination}/>
     </div>
     {tiktokSelected&&tiktokConnectionId&&<div className="onece-multi-panel onece-multi-metadata onece-multi-tiktok">
      <h2>TikTok draft</h2>
      {tiktokStatus?.nickname&&<p>Sending to {tiktokStatus.nickname}</p>}
      <p>Once the draft is sent, open the notification in your TikTok inbox to edit and publish the video.</p>
      {!originalVideo&&audioFile&&duration===null&&<p role="status">Checking audio length…</p>}
      {measuredFile&&duration!==null&&!Number.isFinite(duration)&&<p>{originalVideo?'TikTok needs a video length this browser can read. Export it as MP4 (H.264) and try again.':
       'Unable to read the audio length. Choose a supported MP3 or WAV.'}</p>}
      {duration!==null&&Number.isFinite(duration)&&(duration<tikTokMinDuration||duration>tikTokMaxDuration)&&
       <p>Choose {originalVideo?'a video':'audio'} between {tikTokMinDuration} and {tikTokMaxDuration} seconds for TikTok.</p>}
      <label className="onece-multi-tiktok-consent">
       <input type="checkbox" checked={tiktokConsent} onChange={event=>setConsentedScope(event.target.checked?consentScope:null)}/>
       I agree to send this video to TikTok as a draft.
      </label>
     </div>}
     </fieldset>
     <div className="onece-multi-publish">
      <button type="button" onClick={submit} disabled={accepted||busy||!active||!userId||!mediaReady||!title.trim()||!destinationsValid||!youtubeReady||!instagramReady||!tiktokReady}>{accepted?'Submitted':
       tiktokSelected&&!youtubeSelected&&!instagramSelected?'Send TikTok draft':
       (youtubeSelected&&instagramSelected?'Publish to YouTube + public Instagram Reel':
        instagramSelected?'Publish public Instagram Reel':'Publish to YouTube')+(tiktokSelected?' + send TikTok draft':'')}</button>
      {notice&&<p role="status">{notice}</p>}{failure&&<p role="alert">{failure}</p>}
      {video&&<p>{originalVideo?'The original video will be published. Edits from Edit video are only in Download MP4.':replaceAudioUnavailable}</p>}
      {originalVideo&&duration===null&&!videoProblems.length&&<p role="status">Checking video length…</p>}
      {originalVideo&&duration!==null&&!Number.isFinite(duration)&&!videoProblems.length&&<p>This browser cannot read the length of this video. The server checks it before publishing.</p>}
      {videoProblems.map(problem=><p key={problem}>{problem}</p>)}
      {!video&&audioFile&&emptyFrame&&<p>The video is still empty. Choose an image, or turn on an element in Edit video, before publishing.</p>}
      {instagramSelected&&!currentStatus?.instagram?.publishingEnabled&&<p>Instagram account connected, but public Reels publishing is not enabled on this server yet. You can submit YouTube-only jobs.</p>}
      {tiktokSelected&&!tiktokStatus?.available&&<p>TikTok connection is unavailable.</p>}
      {tiktokSelected&&tiktokStatus?.available&&!tiktokStatus.connected&&<p>Connect TikTok in Destinations before sending a draft.</p>}
      {tiktokSelected&&tiktokStatus?.available&&tiktokStatus.connected&&!tiktokConnectionId&&<p>TikTok draft uploads are currently unavailable.</p>}
      {selectedPlatforms.some(platform=>platform!=='YouTube'&&platform!=='Instagram'&&platform!=='TikTok')&&<p>Other destinations are previews only. Remove them before publishing.</p>}
      {accepted&&canStartAnother&&<button type="button" disabled={busy} onClick={()=>{
       if(!userId||!pending.current)return;
       try{beginAnotherPublishingRequest(userId,pending.current.requestId);pending.current=null;setAccepted(false);setConsentedScope(null);setNotice('Ready for another publication. Submitting again creates a new job.');}
       catch(error){setFailure(error instanceof Error?error.message:'Unable to start another publication');}
      }}>Start another publication</button>}
      <p>After an uncertain submit error or reload, submit the same media and details to recover the existing request. An accepted job is not yet a published video.</p>
      {currentJob&&[currentJob].map(job=><div className="onece-multi-current-job" key={job.id} aria-label="Current publication">
       <p role="status">{job.state==='succeeded'&&job.targets.some(target=>target.platform==='tiktok')?
        'Completed':publicationState(job.state)}</p>
       {job.targets.map(target=>{
        const tiktok=target.platform==='tiktok';
        const platform=tiktok?'TikTok':target.platform;
        const format=tiktok?'9:16':target.variant==='shorts'?'Shorts 9:16':
         target.variant==='standard'?'Standard 16:9':target.variant;
        const state=tiktok&&target.state==='succeeded'?'Draft sent':
         tiktok&&target.errorCode==='tiktok_processing'?'Processing on TikTok':publicationState(target.state);
        return <div key={target.id}>
         <span>{platform} · {format} · {state}
          {target.errorCode&&target.errorCode!=='tiktok_processing'?' · '+publishingErrorMessage(target.errorCode):''}</span>
         {tiktok&&target.state==='succeeded'&&<p>Open the notification in your TikTok inbox to edit and publish the video.</p>}
         {target.platform==='tiktok'&&target.state==='needs_review'&&<p>Check your TikTok inbox before sending this video again.</p>}
         {target.remoteId&&target.platform==='youtube'&&<a href={'https://www.youtube.com/watch?v='+encodeURIComponent(target.remoteId)}
          target="_blank" rel="noopener noreferrer">Review on YouTube</a>}
         {canRetryPublishingTarget(target)&&<button type="button"
          disabled={busy||(target.platform==='instagram'?!currentStatus?.instagram?.publishingEnabled:!currentStatus?.connected)}
          onClick={()=>void act(async signal=>{
           await publishingRequest(apiBase,'/targets/'+encodeURIComponent(target.id)+'/retry',signal,{});
          })}>Retry destination</button>}
        </div>;
       })}
      </div>)}
     </div>
    </div>

    <aside ref={previewColumn} className="onece-multi-preview" aria-label="Media preview">
     <div className="onece-multi-preview-heading">
      <h2>Preview</h2>
      <button type="button" className="onece-multi-edit-video" aria-expanded={editorVisible}
       aria-controls={editorPanelId} onClick={()=>setEditorOpen(open=>!open)}>
       <SlidersHorizontal size={14}/>{editorVisible?'Close editor':'Edit video'}
      </button>
     </div>
     <div className="onece-multi-preview-items">
      {previewFormats.map(format=>
       <div className="onece-multi-preview-item" key={format.id}>
        <div className={'onece-multi-preview-frame '+format.id}>
         {emptyFrame?<span><ImagePlus size={28}/>No media selected</span>:
          format.id==='vertical'?<VideoTemplatePreview state={editor} coverUrl={editorBase?visualUrl:''} progress={segmentPosition}
           selected={selectedElement} onSelect={setSelectedElement} onLayout={layout=>patchEditor({layout})}
           onBackground={background=>patchEditor({background})}
           peaks={segmentPeaks} coverIsVideo={!!video} videoStart={videoStart}
           backgroundUrl={backgroundUrl} backgroundIsVideo={isVideoFile(backgroundFile)}/>:
          editorBase&&visualUrl?<WidePreview key={visualUrl} url={visualUrl} isVideo={!!video} muted={videoAudioMode==='replace'}/>:
          <span><ImagePlus size={28}/>No media selected</span>}
        </div>
        <span>{youtubeSelected?((tiktokSelected&&format.id==='vertical'?(tiktokExtraPreview?'TikTok ':'YouTube + TikTok '):'YouTube ')+format.ratio+' preview'):
         tiktokSelected?'TikTok 9:16 preview':'Media preview'}</span>
       </div>)}
     </div>
     {audioFile&&<div className="onece-multi-audio-preview">
      <Music2 size={15}/><span>{audioFile.name}</span>
      {(!video||videoAudioMode==='replace')&&audioUrl&&<audio key={audioUrl} controls preload={tiktokSelected?'metadata':'none'} src={audioUrl}
       onLoadedMetadata={event=>{if(audioFile)setDurationByFile({file:audioFile,seconds:event.currentTarget.duration});}}
       onDurationChange={event=>{if(audioFile)setDurationByFile({file:audioFile,seconds:event.currentTarget.duration});}}
       onError={()=>{if(audioFile)setDurationByFile({file:audioFile,seconds:NaN});}} aria-label="Selected audio preview"/>}
     </div>}
     {originalVideo&&<video key={visualUrl} hidden muted playsInline preload="metadata" src={visualUrl} data-video-length
      onLoadedMetadata={event=>setDurationByFile({file:originalVideo,seconds:event.currentTarget.duration})}
      onDurationChange={event=>setDurationByFile({file:originalVideo,seconds:event.currentTarget.duration})}
      onError={()=>setDurationByFile({file:originalVideo,seconds:NaN})}/>}
     {video&&<p className="onece-multi-hint">Open Edit video to place the text over the clip, pick the segment and download the MP4.</p>}
     {!video&&<p className="onece-multi-preview-note">An image with an MP3 or WAV is turned into a video on the server. An original MP4, MOV or WebM is the file that gets published.</p>}
    </aside>

    <aside id={editorPanelId} className="onece-multi-video-column" aria-label="Video editor"
     aria-hidden={!editorVisible} inert={!editorVisible}
     style={previewHeight?{['--preview-height' as string]:previewHeight+'px'}:undefined}>
     <VideoEditorPanel audioFile={editorAudio} audioUrl={editorAudioUrl} state={editor} onChange={patchEditor}
      onPlayback={setSegmentPosition} onWaveform={setWaveform} onClose={()=>setEditorOpen(false)}
      hasCover={!!editorBase} selected={selectedElement} onSelect={setSelectedElement}
      cover={editorBase} keepSegment={!!initialSegment&&!!editorAudio&&editorAudio===initialAudio} videoStart={videoStart}
      backgroundFile={backgroundFile} onBackgroundFile={setBackgroundFile} onFrontFile={selectVisual} opening={opening}/>
    </aside>
   </div>
  </section>
 );
}
