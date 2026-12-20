import React,{useEffect,useId,useRef,useState} from 'react';
import {ImagePlus,FileArchive,Music} from 'lucide-react';
import './glass-dialog-v2.css';

type SurfaceProps=React.HTMLAttributes<HTMLElement>&{as?:'section'|'form';onDismiss?:()=>void;busy?:boolean};
export function GlassDialogSurfaceV2({as='section',onDismiss,busy=false,onKeyDown,...props}:SurfaceProps){
 const ref=useRef<HTMLElement|null>(null);
 useEffect(()=>{
  const surface=ref.current;
  const previous=document.activeElement;
  if(surface&&!surface.contains(previous)){
   surface.querySelector<HTMLElement>('[autofocus],input:not([type="file"]):not([type="radio"]):not([type="checkbox"]),button:not(:disabled)')?.focus();
  }
  return()=>{if(previous instanceof HTMLElement&&previous.isConnected&&!surface?.contains(previous))previous.focus();};
 },[]);
 const keyDown=(event:React.KeyboardEvent<HTMLElement>)=>{
  onKeyDown?.(event);
  if(event.defaultPrevented)return;
  if(event.key==='Escape'&&onDismiss&&!busy){event.preventDefault();event.stopPropagation();onDismiss();return;}
  if(event.key!=='Tab')return;
  const nodes=Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])')||[]).filter(node=>node.getClientRects().length>0);
  if(!nodes.length){event.preventDefault();return;}
  const first=nodes[0],last=nodes[nodes.length-1],active=document.activeElement;
  if(event.shiftKey&&(active===first||!nodes.includes(active as HTMLElement))){event.preventDefault();last.focus();}
  else if(!event.shiftKey&&(active===last||!nodes.includes(active as HTMLElement))){event.preventDefault();first.focus();}
 };
 if(as==='form')return <form {...props} ref={node=>{ref.current=node}} data-glass-dialog="" onKeyDown={keyDown}/>;
 return <section {...props} ref={node=>{ref.current=node}} data-glass-dialog="" onKeyDown={keyDown}/>;
}
export function GlassDialogOverlayV2(props:React.HTMLAttributes<HTMLDivElement>){
 return <div {...props} data-glass-overlay=""/>;
}
export function GlassFileInputV2({kind,file,disabled,onChange}:{kind:'cover'|'stems'|'audio';file:File|null;disabled:boolean;onChange:(file:File|null)=>void}){
 const id=useId();
 const [preview,setPreview]=useState('');
 const [dragging,setDragging]=useState(false);
 useEffect(()=>{
  if(kind!=='cover'||!file||!file.type.startsWith('image/')){setPreview('');return;}
  const url=URL.createObjectURL(file);setPreview(url);
  return()=>URL.revokeObjectURL(url);
 },[file,kind]);
 const label=kind==='cover'?'New cover image':kind==='stems'?'Stems ZIP':'Audio file';
 const accept=kind==='cover'?'.jpg,.jpeg,.png,.webp':kind==='stems'?'.zip,application/zip':'.mp3,.wav,audio/mpeg,audio/wav';
 return <div className={'v2-glass-file'+(dragging?' is-dragging':'')} aria-disabled={disabled}
  onDragOver={event=>{event.preventDefault();if(!disabled)setDragging(true)}}
  onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setDragging(false)}}
  onDrop={event=>{event.preventDefault();setDragging(false);if(!disabled&&event.dataTransfer.files.length)onChange(event.dataTransfer.files[0]);}}>
  <input id={id} type="file" aria-label={label} accept={accept} disabled={disabled} onChange={event=>{onChange(event.target.files?.[0]||null);event.target.value='';}}/>
  <label htmlFor={id}>
   {preview?<img src={preview} alt="Selected cover preview"/>:kind==='cover'?<ImagePlus size={24}/>:kind==='stems'?<FileArchive size={24}/>:<Music size={24}/>}
   <strong>{file?file.name:kind==='cover'?'Drop an image or browse':kind==='stems'?'Drop a ZIP or browse':'Drop an MP3 or WAV or browse'}</strong>
   <small>{kind==='cover'?'JPG, PNG, WebP · up to 15 MB':kind==='stems'?'ZIP · up to 250 MB':'MP3, WAV · up to 150 MB'}</small>
  </label>
 </div>;
}
