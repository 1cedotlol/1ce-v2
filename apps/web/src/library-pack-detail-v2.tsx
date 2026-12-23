// The opened pack page: sleeve, metadata, play/shuffle, add tracks, drop hint,
// track list and its order/remove/import status. All state comes from useLibraryPackV2.
import React,{useState} from 'react';
import {ChevronLeft,Bookmark,Pause,Play,Shuffle} from 'lucide-react';
import CopyLinkIconV2 from './copy-link-icon-v2';
import PackTrackListV2 from './pack-track-list-v2';
import ProjectCoverV2 from './project-cover-v2';
import {savedProjectKeyV2} from './project-identity-v2';
import type {LibraryBeatV2,LibraryPackV2} from './project-read-v2';
import {isAudioFileDrag} from './pack-drop-upload-v2';
import type {useHomeMultiSelectionV2} from './home-multi-selection-v2';
import type {useLibraryPackV2} from './use-library-pack-v2';
import type {useLibraryPlayerV2} from './use-library-player-v2';

type BeatItem=LibraryBeatV2;
type PackItem=LibraryPackV2;

export default function LibraryPackDetailV2({pack,player,multi,detailOrigin,userId,flagsStatus,saved,onBack,onEdit,onShare,onSave,onOpenTrack,onTrackMenu}:{
 pack:ReturnType<typeof useLibraryPackV2>;
 player:ReturnType<typeof useLibraryPlayerV2>;
 multi:ReturnType<typeof useHomeMultiSelectionV2>;
 detailOrigin:'home'|'profile'|null;
 userId?:number;
 flagsStatus:'loading'|'ready'|'error';
 saved:ReadonlySet<string>;
 onBack:()=>void;
 onEdit:(pack:PackItem)=>void;
 onShare:(pack:PackItem)=>void;
 onSave:(pack:PackItem)=>void;
 onOpenTrack:(beat:BeatItem)=>void;
 onTrackMenu:(event:React.MouseEvent,beat:BeatItem,packId:string)=>void;
}){
 const [packDragging,setPackDragging]=useState(false);
 const openedPack=pack.openedPack;
 const canEditOpenedPack=pack.canEditOpenedPack;
 const packBusy=pack.packBusy;
 if(!openedPack)return null;
 const savedPack=saved.has(savedProjectKeyV2(openedPack.owner_id,'pack',openedPack.id));
 const {current,playing,activePackId}=player;
 return <div className={"library-pack-detail v2-pack-detail"+(packDragging?" v2-pack-dragging":"")} {...multi.handlers}
  onDragEnter={event=>{if(canEditOpenedPack&&!packBusy&&isAudioFileDrag(event)){event.preventDefault();setPackDragging(true)}}}
  onDragOver={event=>{if(isAudioFileDrag(event)){event.preventDefault();event.dataTransfer.dropEffect=canEditOpenedPack&&!packBusy?'copy':'none'}}}
  onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))setPackDragging(false)}}
  onDrop={event=>{if(!isAudioFileDrag(event))return;event.preventDefault();setPackDragging(false);if(canEditOpenedPack&&!packBusy)void pack.addPackFiles(Array.from(event.dataTransfer.files))}}>
      <button type="button" className="library-pack-back" aria-label={detailOrigin==='profile'?'Back to Profile':'Back to Home'} onClick={onBack}><ChevronLeft size={20}/></button>
       <div className="v2-pack-copy-link">
        {userId&&openedPack.owner_id!==userId&&<button type="button" className="library-settings onece-profile-nav-copy" aria-label={savedPack?'Unsave pack':'Save pack'} title={savedPack?'Unsave pack':'Save pack'} disabled={flagsStatus!=='ready'} onClick={()=>onSave(openedPack)}><Bookmark size={22} fill={savedPack?'currentColor':'none'}/></button>}
        <button type="button" className="library-settings onece-profile-nav-copy" aria-label="Copy pack link" title="Copy pack link" onClick={()=>onShare(openedPack)}><CopyLinkIconV2 size={22}/></button>
        {pack.packCopyStatus?.packId===openedPack.id&&<span className="onece-profile-copy-status" role="status">{pack.packCopyStatus.message}</span>}
       </div>
       <div className={'library-pack-cover beat-art-0 v2-pack-sleeve'+(activePackId===openedPack.id&&current?.owner_id===openedPack.owner_id?' is-current':'')+(activePackId===openedPack.id&&current?.owner_id===openedPack.owner_id&&playing?' is-playing':'')+(canEditOpenedPack?' is-editable':'')}>
        <span className="v2-pack-sleeve-record" aria-hidden="true"><span className="v2-pack-sleeve-vinyl"/></span>
        <ProjectCoverV2 ownerId={openedPack.owner_id} fileId={openedPack.cover_file_id} title={openedPack.title} className="v2-item-cover" fallbackPackLogo coverStyle={openedPack.cover_style} kind="pack" projectId={openedPack.id}/>
        {canEditOpenedPack&&<button type="button" className="v2-pack-cover-edit" aria-label={'Edit pack: '+openedPack.title} title="Edit pack" onClick={()=>onEdit(openedPack)}/>}
       </div>
       <div className="v2-pack-right" role="region" aria-label="Pack tracks" tabIndex={0}>
       <header className="library-pack-info"><div className="library-pack-title-row"><div className="library-pack-title-block"><h2>{canEditOpenedPack?<button type="button" className="v2-pack-title-edit" aria-label={'Edit pack: '+openedPack.title} title="Edit pack" onClick={()=>onEdit(openedPack)}>{openedPack.title}</button>:openedPack.title}</h2><p className="v2-pack-metadata">{pack.packMetadata.author&&<><span>{pack.packMetadata.author}</span><span aria-hidden="true"> · </span></>}<span>{pack.packLoading?openedPack.track_count:pack.openedTracks.length} {(pack.packLoading?openedPack.track_count:pack.openedTracks.length)===1?'track':'tracks'}</span><span aria-hidden="true"> · </span><span title={pack.packMetadata.duration===null?'Total duration unavailable':'Total duration'}>{pack.packMetadata.duration??'—:—'}</span>{multi.count>0&&<span className="v2-pack-selected" role="status"> · <strong>{multi.count}</strong> <span>selected</span></span>}</p></div><div className="library-pack-play-controls"><button type="button" className="library-pack-shuffle" aria-label="Shuffle pack" onClick={()=>{if(pack.openedTracks.length){const mixed=[...pack.openedTracks].sort(()=>Math.random()-.5);player.choose(mixed[0],mixed,openedPack.id,openedPack.cover_file_id)}}}><Shuffle size={19}/></button><button type="button" className="library-pack-play" aria-label={(activePackId===openedPack.id&&playing?'Pause ':'Play ')+openedPack.title} onClick={()=>player.playPack(openedPack)}>{activePackId===openedPack.id&&playing?<Pause/>:<Play/>}</button></div></div><button type="button" className="library-pack-add" aria-label="Add tracks to pack" disabled={!canEditOpenedPack||Boolean(packBusy)} onClick={()=>pack.packFileInput.current?.click()}><span>+</span><span>Add tracks</span></button>
        {pack.packOrderPending&&<p className="v2-library-status" role="status">Saving track order…</p>}
        {pack.packOrderError?.packId===openedPack.id&&<p className="v2-library-status" role="alert">{pack.packOrderError.message}</p>}
        {pack.packRemoveError?.packId===openedPack.id&&<p className="v2-library-status" role="alert">{pack.packRemoveError.message}</p>}
        {pack.visibleImport?.pending&&<p className="v2-library-status" role="status">{pack.visibleImport.progress}</p>}
        {!!pack.visibleImport?.errors.length&&<p className="v2-library-status" role="alert">{pack.visibleImport.errors.join(' | ')}</p>}
        {!!pack.visibleImport?.notices.length&&<p className="v2-library-status" role="status">{pack.visibleImport.notices.join(' | ')}</p>}
        {pack.visibleImport?.retry&&<button type="button" className="library-pack-add" disabled={Boolean(packBusy)} onClick={pack.visibleImport.retry}>Retry failed beats</button>}
       </header>
       {canEditOpenedPack&&<input ref={pack.packFileInput} type="file" accept=".mp3,.wav,audio/mpeg,audio/wav" multiple hidden onChange={event=>{const files=Array.from(event.target.files||[]);event.target.value='';void pack.addPackFiles(files)}}/>}
       {packDragging&&canEditOpenedPack&&<div className="v2-pack-drop-hint" role="status">Drop MP3 or WAV files to add tracks</div>}
       {pack.packUploading&&<p className="v2-library-status" role="status">{pack.packUploadProgress||'Adding tracks…'}</p>}
       {pack.packUploadError&&<p className="v2-library-status" role="alert">{pack.packUploadError}</p>}
       {pack.packLoading?<p className="v2-library-status">Loading beats…</p>:pack.packError?<p role="alert">{pack.packError}</p>:
        <PackTrackListV2 key={openedPack.id} tracks={pack.openedTracks} current={current} playing={playing}
         reorderDisabled={Boolean(packBusy)} onReorder={canEditOpenedPack?pack.reorderOpenedPack:undefined}
         onPlay={beat=>player.choose(beat,pack.openedTracks,openedPack.id,openedPack.cover_file_id,openedPack.cover_style)} onOpen={onOpenTrack}
         selected={multi.selected} onSelect={canEditOpenedPack?(event,beat)=>multi.pressRow(event,'beat:'+beat.id):undefined}
         onMenu={(event,beat)=>{if(!multi.menuRow(event,'beat:'+beat.id))onTrackMenu(event,beat,openedPack.id)}}/>}
       </div>
      </div>;
}
