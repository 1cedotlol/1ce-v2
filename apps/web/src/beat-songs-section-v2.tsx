// T167: songs with vocals linked to a beat, listed on the beat page.
import React,{useEffect,useState} from 'react';
import {Pause,Play} from 'lucide-react';
import {apiFetch} from './api-client-v2';
import {subscribeV2DataChanges} from './data-refresh-v2';
import type {LibraryBeatV2} from './project-read-v2';

type SongRow={id?:unknown;title?:unknown;artist_name?:unknown;audio_file_id?:unknown;cover_file_id?:unknown;cover_style?:unknown;created_at?:unknown};
type State={beatId:string;songs:LibraryBeatV2[]};

const positiveId=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0?value:null;

export default function BeatSongsSectionV2({beatId,beatTitle,ownerId,playingSongId,onPlay,onOpen}:{
 beatId:string;beatTitle:string;ownerId:number;playingSongId:string|null;
 onPlay:(song:LibraryBeatV2)=>void;onOpen:(song:LibraryBeatV2)=>void;
}){
 const [version,setVersion]=useState(0);
 const [state,setState]=useState<State|null>(null);
 useEffect(()=>subscribeV2DataChanges(['library'],()=>setVersion(value=>value+1),ownerId),[ownerId]);
 useEffect(()=>{
  const controller=new AbortController();
  apiFetch('/api/library/beats/'+beatId+'/songs',{cache:'no-store',signal:controller.signal,error:'Unable to load songs on this beat'})
   .then(payload=>{
    if(controller.signal.aborted)return;
    const rows=Array.isArray(payload?.songs)?payload.songs as SongRow[]:[];
    const songs:LibraryBeatV2[]=[];
    for(const row of rows){
     const id=typeof row.id==='string'&&row.id?row.id:null;
     const audioFileId=positiveId(row.audio_file_id);
     if(!id||!audioFileId)continue;
     const artist=typeof row.artist_name==='string'&&row.artist_name.trim()?row.artist_name.trim().slice(0,80):null;
     songs.push({
      ownerId,kind:'beat',projectId:id,id,owner_id:ownerId,
      title:typeof row.title==='string'&&row.title.trim()?row.title:'Untitled',
      audio_file_id:audioFileId,
      cover_file_id:positiveId(row.cover_file_id),
      stems_file_id:null,pack_count:0,
      created_at:typeof row.created_at==='string'?row.created_at:'',
      library_visible:true,
      cover_style:row.cover_style&&typeof row.cover_style==='object'&&!Array.isArray(row.cover_style)?row.cover_style:null,
      track_type:'song',base_beat_id:beatId,artist_name:artist,
      base_beat_title:beatTitle,base_beat_in_trash:false,song_count:0
     });
    }
    setState({beatId,songs});
   })
   .catch(()=>{if(!controller.signal.aborted)setState({beatId,songs:[]})});
  return()=>controller.abort();
  // A reload keeps the current rows on screen until the new list arrives.
 },[beatId,beatTitle,ownerId,version]);
 const current=state&&state.beatId===beatId?state.songs:[];
 if(!current.length)return null;
 return <section className="v2-beat-songs" aria-label="Songs on this beat">
  <h3>Songs on this beat</h3>
  <ul>
   {current.map(song=>{
    const active=playingSongId===song.id;
    return <li key={song.id}>
     <button type="button" className="v2-beat-song-play" aria-label={(active?'Pause ':'Play ')+song.title} title={active?'Pause':'Play'} onClick={()=>onPlay(song)}>{active?<Pause size={13} aria-hidden="true"/>:<Play size={13} aria-hidden="true"/>}</button>
     <button type="button" className="v2-beat-song-open" aria-label={'Open song '+song.title} onClick={()=>onOpen(song)}>{song.title}</button>
     {song.artist_name&&<span className="v2-beat-song-artist">{song.artist_name}</span>}
    </li>;
   })}
  </ul>
 </section>;
}
