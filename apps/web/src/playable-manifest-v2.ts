// Validate the playable API manifest, not just the TypeScript shape.
// Authorization for every byte-stream remains on the API.
import type {ProjectKindV2} from '../../../packages/shared/contracts.js';
import type {DownloadAccessV2} from './share-contact-v2';
import type {ProjectOwnerV2} from './project-read-v2';

export type PlayableTrackV2={
 id:string;owner_id:number;title:string;audio_file_id:number;
 cover_file_id:number|null;stems_file_id:null;
 cover_style?:unknown;track_type?:'beat'|'song';artist_name?:string|null;
 /** Set only when the link does not offer this track for download. */
 download?:false;
};
export type PlayableProjectV2={
 id:string;owner_id:number;kind:ProjectKindV2;title:string;
 cover_file_id:number|null;cover_style?:unknown;tracks:PlayableTrackV2[];
 /** The person came through a share link: its own download rules apply. */
 link_downloads?:DownloadAccessV2;
 /** T224: missing when the API does not name the author. */
 owner?:ProjectOwnerV2;
};
type ExpectedProjectV2={ownerId:number;kind:ProjectKindV2;id:string};
const record=(value:unknown):Record<string,unknown>|null=>
 value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const positiveId=(value:unknown):value is number=>
 typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const uuid=(value:unknown):value is string=>
 typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const optionalFileId=(value:unknown):value is number|null=>
 value===null||positiveId(value);
const validTitle=(value:unknown):value is string=>
 typeof value==='string'&&value.trim().length>0;

const nameOrNull=(value:unknown):string|null=>typeof value==='string'&&value.trim()?value.trim():null;

export function parsePlayableProjectV2(payload:unknown,expected:ExpectedProjectV2):PlayableProjectV2{
 const root=record(payload),project=record(root?.project);
 if(!project||project.id!==expected.id||project.kind!==expected.kind||
    project.owner_id!==expected.ownerId||!validTitle(project.title)||
    !optionalFileId(project.cover_file_id)||!Array.isArray(project.tracks)){
  throw Error('Invalid project manifest');
 }
 const tracks:PlayableTrackV2[]=[],downloads=record(project.downloads);
 for(const candidate of project.tracks){
  const track=record(candidate);
  if(!track||!uuid(track.id)||track.owner_id!==expected.ownerId||
     !validTitle(track.title)||!positiveId(track.audio_file_id)||
     !optionalFileId(track.cover_file_id)){
   throw Error('Invalid project track');
  }
  tracks.push({
   id:track.id,owner_id:expected.ownerId,title:track.title,
   audio_file_id:track.audio_file_id,cover_file_id:track.cover_file_id,cover_style:record(track.cover_style),
   stems_file_id:null, // Public playback/download never exposes stems.
   track_type:track.track_type==='song'?'song':'beat',
   artist_name:typeof track.artist_name==='string'&&track.artist_name.trim()?track.artist_name:null,
   ...(downloads&&track.download===false?{download:false as const}:{})
  });
 }
 if(!tracks.length)throw Error('No playable tracks');
 const coverStyle=record(project.cover_style),owner=record(project.owner);
 return {id:expected.id,kind:expected.kind,owner_id:expected.ownerId,
  title:project.title,cover_file_id:project.cover_file_id,
  cover_style:coverStyle??null,tracks,...(owner?{owner:{name:nameOrNull(owner.name),username:nameOrNull(owner.username)}}:{}),...(downloads?{link_downloads:downloads.access==='contact'||downloads.access==='account'?downloads.access:'free' as const}:{})};
}

// A share token endpoint returns its own canonical owner/kind/id, so the
// response is validated once to derive the expected identity.
export function parseSharedPlayableProjectV2(payload:unknown):PlayableProjectV2{
 const root=record(payload),project=record(root?.project);
 if(!project||typeof project.id!=='string'||!uuid(project.id)||
    (project.kind!=='beat'&&project.kind!=='pack')||
    typeof project.owner_id!=='number'||!positiveId(project.owner_id)){
  throw Error('Invalid shared project manifest');
 }
 return parsePlayableProjectV2(payload,{ownerId:project.owner_id,kind:project.kind,id:project.id});
}
