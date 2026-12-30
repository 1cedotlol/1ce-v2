// A single, source-backed playback queue for Home, Catalog and Saves.
// Only the API grants access. Queueing never duplicates R2 media.
import {normalizeLibraryProjectsV2,type LibraryBeatV2} from './project-read-v2.ts';
import type {PlayableProjectV2} from './playable-manifest-v2';

export type PlaybackQueueTrackV2=LibraryBeatV2&{queue_pack_id?:string|null;queue_pack_cover_file_id?:number|null;queue_pack_cover_style?:unknown};
type QueueIdentity=Pick<LibraryBeatV2,'owner_id'|'id'>;
type QueueRepeatV2='off'|'all'|'one';
export const queueTrackKeyV2=(track:QueueIdentity)=>track.owner_id+':'+track.id;

export function appendDistinctQueueV2<T extends QueueIdentity>(current:readonly T[],incoming:readonly T[]):T[]{
 const ids=new Set<string>();
 const result:T[]=[];
 for(const item of [...current,...incoming]){
  const key=queueTrackKeyV2(item);
  if(ids.has(key))continue;
  ids.add(key);
  result.push(item);
 }
 return result;
}

export function upcomingQueueV2<T extends QueueIdentity>(queue:readonly T[],now:QueueIdentity|null):T[]{
 if(!now)return [...queue];
 const at=queue.findIndex(track=>queueTrackKeyV2(track)===queueTrackKeyV2(now));
 if(at===-1)return queue.filter(track=>queueTrackKeyV2(track)!==queueTrackKeyV2(now));
 return queue.slice(at+1);
}

export function nextQueueTrackV2<T extends QueueIdentity>(
 queue:readonly T[],current:T,repeat:QueueRepeatV2,shuffle:boolean,random=Math.random
):T|null{
 if(repeat==='one')return current;
 const key=queueTrackKeyV2(current);
 if(shuffle&&queue.length>1){
  const others=queue.filter(track=>queueTrackKeyV2(track)!==key);
  return others[Math.floor(random()*others.length)]??null;
 }
 const index=queue.findIndex(track=>queueTrackKeyV2(track)===key);
 return queue[index+1]??(repeat==='all'?queue[0]??null:null);
}

export function nextPreviewQueueTrackV2<T extends QueueIdentity>(
 queue:readonly T[],current:T,repeat:QueueRepeatV2,shuffle:boolean
):T|null{
 return nextQueueTrackV2(queue,current,repeat==='one'?'off':repeat,shuffle);
}

// T162: the track worth downloading ahead. Shuffle picks at random and a preview
// moves on after a few seconds, so neither downloads ahead.
export function upcomingTrackToPreloadV2<T extends QueueIdentity>(
 queue:readonly T[],current:T,repeat:QueueRepeatV2,shuffle:boolean,preview:boolean
):T|null{
 if(shuffle||preview||repeat==='one')return null;
 const next=nextQueueTrackV2(queue,current,repeat,false);
 return next&&queueTrackKeyV2(next)!==queueTrackKeyV2(current)?next:null;
}

export function tracksFromPlayableProjectV2(project:PlayableProjectV2):PlaybackQueueTrackV2[]{
 const beats=normalizeLibraryProjectsV2({beats:project.tracks},project.owner_id).beats;
 if(!beats.length||beats.length!==project.tracks.length)throw Error('Invalid playable project tracks');
 return beats.map((beat,index)=>({...beat,cover_file_id:beat.cover_file_id??project.cover_file_id,...(project.tracks[index].download===false?{download:false as const}:{}),...(project.owner?{owner:project.owner}:{})}));
}

// T145: the listener edits what plays next. Both only touch the named track,
// so the current track and its position stay as they are.
export function removeQueueTrackV2<T extends QueueIdentity>(queue:readonly T[],key:string):T[]{
 return queue.filter(track=>queueTrackKeyV2(track)!==key);
}

export function moveQueueTrackV2<T extends QueueIdentity>(queue:readonly T[],fromKey:string,toKey:string):T[]{
 const from=queue.findIndex(track=>queueTrackKeyV2(track)===fromKey),to=queue.findIndex(track=>queueTrackKeyV2(track)===toKey);
 if(from===-1||to===-1||from===to)return [...queue];
 const next=[...queue];
 const [track]=next.splice(from,1);
 next.splice(to,0,track);
 return next;
}
