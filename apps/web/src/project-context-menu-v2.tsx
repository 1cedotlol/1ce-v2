import React from 'react';
import {ShoppingBag,Bookmark,Eye,EyeOff,ListPlus,FolderPlus,Folder,Pencil,Share2,History,Download,Layers,FolderMinus,Trash2,ChevronRight,Check,Mic,MicVocal,Music} from 'lucide-react';
import type {ContextProject,ProjectAction} from './project-action-dialog-v2';
import './project-context-menu-v2.css';
import CopyLinkIconV2 from './copy-link-icon-v2';
import {useOwnedStemsV2} from './use-owned-stems-v2';
import {placeMenuV2} from './place-menu-v2';
export default function ProjectContextMenuV2({project,x,y,owner,published,saved,onPublish,onSave,onShare,onQueue,onDownload,onDownloadWav,onDeleteDetails,onRemoveFromPack,onHomeVisibility,homeVisible,onRemoveFromFolder,onSelect,songActions,onAction}:{project:ContextProject;onSelect?:()=>void;x?:number;y?:number;owner:boolean;published:boolean;saved:boolean;onPublish?:()=>void;onSave?:()=>void;onShare?:()=>void;onQueue?:()=>void;onDownload?:()=>void;onDownloadWav?:()=>void;onDeleteDetails?:()=>void;onRemoveFromPack?:()=>void;onHomeVisibility?:()=>void;homeVisible?:boolean;onRemoveFromFolder?:()=>void;songActions?:boolean;onAction:(action:ProjectAction)=>void}){
 const inline=x===undefined||y===undefined;
 const ownsBeat=owner&&project.kind==='beat';
 const {state:stems,refresh}=useOwnedStemsV2(ownsBeat?project.id:undefined);
 // The row already knows about the WAV, so the item does not appear late; the fresh read decides.
 const hasWav=ownsBeat&&(stems.status==='ready'?stems.wavFileId:project.wav_file_id??null)!==null;
 const item=(label:string,icon:React.ReactNode,click?:()=>void,disabled=false,danger=false,trailingIcon?:React.ReactNode)=><button type="button" role={inline?undefined:'menuitem'} className={'v2-context-action'+(danger?' v2-context-danger':'')} disabled={disabled} onClick={click}>{icon}<span>{label}</span>{trailingIcon}</button>;
 // The ref runs after every render, so the menu is placed again when its items change.
 return <div ref={inline?undefined:node=>placeMenuV2(node,x,y)} className={'v2-context-menu'+(inline?' v2-context-inline':'')} role={inline?'group':'menu'} aria-label={'Actions for '+project.title} style={inline?undefined:{position:'fixed',left:x,top:y,zIndex:1000}} onPointerDown={e=>e.stopPropagation()} onContextMenu={e=>e.preventDefault()}>
  {onSelect&&<>{item('Select',<Check size={17}/>,onSelect)}<div className="v2-context-separator" role="separator"/></>}
  {!owner&&project.kind==='beat'&&<>{item('Buy',<ShoppingBag size={17}/>,undefined,true)}<div className="v2-context-separator" role="separator"/></>}
  {owner&&<>{item(published?'Unpublish':'Publish',published?<EyeOff size={17}/>:<Eye size={17}/>,onPublish,!onPublish)}<div className="v2-context-separator"/></>}
  {item(saved?'Unsave':'Save',<Bookmark size={17} fill={saved?'currentColor':'none'}/>,onSave,!onSave)}
  {item('Copy link',<CopyLinkIconV2 size={17}/>,onShare,!onShare)}
  {item('Add to queue',<ListPlus size={17}/>,onQueue,!onQueue)}
  {!owner&&<><div className="v2-context-separator"/>{item('Download MP3',<Download size={17}/>,onDownload,!onDownload)}
   {onDeleteDetails&&item('Delete my details',<Trash2 size={17}/>,onDeleteDetails)}</>}
  {owner&&<>{item('Add to...',<FolderPlus size={17}/>,()=>onAction('add'),false,false,<ChevronRight className="v2-context-chevron" size={15}/>)}
   {item('Add to folder',<Folder size={17}/>,()=>onAction('folder'))}
   {onRemoveFromFolder&&item('Remove from folder',<FolderMinus size={17}/>,onRemoveFromFolder)}
   <div className="v2-context-separator"/>
   {item('Share settings',<Share2 size={17}/>,()=>onAction('share'))}
   {ownsBeat&&item('Versions',<History size={17}/>,()=>onAction('versions'))}
   {item('Edit',<Pencil size={17}/>,()=>onAction('edit'))}
   {ownsBeat&&songActions&&(project.track_type==='song'?<>
    {item('Change beat…',<Mic size={17}/>,()=>onAction('change-beat'))}
    {item('Mark as beat',<Music size={17}/>,()=>onAction('mark-beat'))}
   </>:<>
    {item('Add song with vocals',<MicVocal size={17}/>,()=>onAction('song-add'))}
    {item('Mark as song with vocals…',<Mic size={17}/>,()=>onAction('mark-song'))}
   </>)}
   {item(project.kind==='pack'?'Download':'Download MP3',<Download size={17}/>,onDownload,!onDownload)}
   {hasWav&&item('Download WAV',<Download size={17}/>,onDownloadWav,!onDownloadWav)}
   {ownsBeat&&(stems.status==='ready'
    ?item(stems.fileId===null?'Upload Stems':'Download Stems',<Layers size={17}/>,()=>onAction('stems'))
    :stems.status==='error'
     ?item('Retry loading stems',<Layers size={17}/>,refresh)
     :item('Checking stems…',<Layers size={17}/>,undefined,true))}
   {ownsBeat&&onRemoveFromPack&&item('Remove from pack',<FolderMinus size={17}/>,onRemoveFromPack)}
   <div className="v2-context-separator"/>
   {ownsBeat&&onHomeVisibility&&item(homeVisible===false?'Add to Home':'Remove from Home',homeVisible===false?<Eye size={17}/>:<EyeOff size={17}/>,onHomeVisibility)}
   {item('Delete',<Trash2 size={17}/>,()=>onAction('delete'),false,true)}</>}
 </div>;
}
