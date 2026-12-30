// Pure, typed read adapters for the existing 1CE v2 Library and Profile APIs.
// These project references never authorize media or copy underlying assets.
import type {ProjectIdentityV2,ProjectKindV2} from './project-identity-v2';

/** T224: who made a project, for anyone who may open it; an e-mail is never a name. */
export type ProjectOwnerV2={name:string|null;username:string|null};
export type LibraryBeatV2=ProjectIdentityV2 & {
 id:string;owner_id:number;title:string;audio_file_id:number;cover_file_id:number|null;
 stems_file_id:number|null;pack_count:number;created_at:string;library_visible:boolean;
 cover_style?:unknown;version?:number|null;folder_ids?:string[];submitted_by?:string|null;
 /** T167: a song with vocals is its own item linked to at most one beat. */
 track_type?:'beat'|'song';base_beat_id?:string|null;artist_name?:string|null;
 base_beat_title?:string|null;base_beat_in_trash?:boolean;song_count?:number;
 /** T203: the WAV master kept next to the MP3; only the owner's own reads have it. */
 wav_file_id?:number|null;
 /** T201: a shared track that its link does not offer for download. */
 download?:false;
 /** Set on a project read from the play route. */
 owner?:ProjectOwnerV2;
};
export type LibraryPackV2=ProjectIdentityV2 & {
 id:string;owner_id:number;title:string;cover_file_id:number|null;track_count:number;created_at:string;
 cover_style?:unknown;folder_ids?:string[];submitted_by?:string|null;
 owner?:ProjectOwnerV2;
};
export type LibraryFolderV2={id:string;title:string;created_at:string;item_count:number};
export type LibraryProjectsV2={beats:LibraryBeatV2[];packs:LibraryPackV2[];folders?:LibraryFolderV2[]};
export type ProfileProjectV2=ProjectIdentityV2 & {
 id:string;kind:ProjectKindV2;owner_id:number;title:string;
 cover_file_id:number|null;track_count:number|null;published_at:string;cover_style?:unknown;
};
export type ProfileProjectsV2={catalog:ProfileProjectV2[];saves:ProfileProjectV2[]};

const rows=(value:unknown):unknown[]=>Array.isArray(value)?value:[];
const record=(value:unknown):Record<string,unknown>|null=>
 value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const positiveInteger=(value:unknown):number|null=>{
 // PostgreSQL integer fields are numbers; accept numeric strings for driver compatibility.
 if(typeof value!=='number'&&typeof value!=='string')return null;
 if(typeof value==='string'&&!/^\d+$/.test(value))return null;
 const n=Number(value);
 return Number.isSafeInteger(n)&&n>0?n:null;
};
const zeroOrPositiveInteger=(value:unknown)=>value===0?0:positiveInteger(value)??0;
const nonEmptyString=(value:unknown)=>typeof value==='string'&&value.length>0?value:null;
const nullableFileId=(value:unknown)=>positiveInteger(value);
const dateString=(value:unknown)=>typeof value==='string'?value:'';
const titleString=(value:unknown)=>typeof value==='string'&&value.trim()?value:'Untitled';
const coverStyleValue=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const folderIdsValue=(value:unknown)=>Array.isArray(value)?value.filter((id):id is string=>typeof id==='string'):null;
const optionalVersion=(value:unknown)=>positiveInteger(value);
// Upload portal (T123): the name a sender without an account gave.
const submittedByValue=(value:unknown)=>typeof value==='string'&&value.trim()?value.trim().slice(0,60):null;
const trackTypeValue=(value:unknown):'beat'|'song'=>value==='song'?'song':'beat';
const artistNameValue=(value:unknown)=>typeof value==='string'&&value.trim()?value.trim().slice(0,80):null;
const optionalId=(value:unknown)=>typeof value==='string'&&value?value:null;

export function normalizeLibraryProjectsV2(payload:unknown,viewerId:number):LibraryProjectsV2{
 const raw=record(payload)||{};
 const owner=positiveInteger(viewerId);
 if(!owner)return {beats:[],packs:[]};
 const beats:LibraryBeatV2[]=[];
 for(const value of rows(raw.beats)){
  const row=record(value);
  if(!row)continue;
  const id=nonEmptyString(row.id),audioFileId=positiveInteger(row.audio_file_id);
  if(!id||!audioFileId)continue;
  const beat:LibraryBeatV2={
   ownerId:owner,kind:'beat',projectId:id,id,owner_id:owner,
   title:titleString(row.title),audio_file_id:audioFileId,
   cover_file_id:nullableFileId(row.cover_file_id),
   stems_file_id:nullableFileId(row.stems_file_id),
   pack_count:zeroOrPositiveInteger(row.pack_count),
   created_at:dateString(row.created_at),
   library_visible:row.library_visible!==false,
   track_type:trackTypeValue(row.track_type),
   base_beat_id:optionalId(row.base_beat_id),
   artist_name:artistNameValue(row.artist_name),
   base_beat_title:optionalId(row.base_beat_title),
   base_beat_in_trash:row.base_beat_in_trash===true,
   song_count:zeroOrPositiveInteger(row.song_count)
  };
  if(row.cover_style!==undefined)beat.cover_style=coverStyleValue(row.cover_style);
  const wavFileId=nullableFileId(row.wav_file_id);if(wavFileId!==null)beat.wav_file_id=wavFileId;
  const version=optionalVersion(row.version);if(version!==null)beat.version=version;
  const folderIds=folderIdsValue(row.folder_ids);if(folderIds)beat.folder_ids=folderIds;
  const submittedBy=submittedByValue(row.submitted_by);if(submittedBy)beat.submitted_by=submittedBy;
  beats.push(beat);
 }
 const packs:LibraryPackV2[]=[];
 for(const value of rows(raw.packs)){
  const row=record(value);
  if(!row)continue;
  const id=nonEmptyString(row.id);
  if(!id)continue;
  const pack:LibraryPackV2={
   ownerId:owner,kind:'pack',projectId:id,id,owner_id:owner,
   title:titleString(row.title),cover_file_id:nullableFileId(row.cover_file_id),
   track_count:zeroOrPositiveInteger(row.track_count),created_at:dateString(row.created_at)
  };
  if(row.cover_style!==undefined)pack.cover_style=coverStyleValue(row.cover_style);
  const folderIds=folderIdsValue(row.folder_ids);if(folderIds)pack.folder_ids=folderIds;
  const submittedBy=submittedByValue(row.submitted_by);if(submittedBy)pack.submitted_by=submittedBy;
  packs.push(pack);
 }
 const folders:LibraryFolderV2[]=[];
 for(const value of rows(raw.folders)){
  const row=record(value);
  if(!row)continue;
  const id=nonEmptyString(row.id);
  if(!id)continue;
  folders.push({id,title:titleString(row.title),created_at:dateString(row.created_at),item_count:zeroOrPositiveInteger(row.item_count)});
 }
 return raw.folders!==undefined?{beats,packs,folders}:{beats,packs};
}

export function normalizeProfileProjectsV2(payload:unknown):ProfileProjectsV2{
 const raw=record(payload)||{};
 const normalize=(value:unknown):ProfileProjectV2|null=>{
  const row=record(value);
  if(!row)return null;
  const id=nonEmptyString(row.id),owner=positiveInteger(row.owner_id);
  const kind=row.kind;
  if(!id||!owner||(kind!=='beat'&&kind!=='pack'))return null;
  const project:ProfileProjectV2={
   ownerId:owner,kind,projectId:id,id,owner_id:owner,title:titleString(row.title),
   cover_file_id:nullableFileId(row.cover_file_id),
   track_count:kind==='pack'?zeroOrPositiveInteger(row.track_count):null,
   published_at:dateString(row.published_at)
  };
  if(row.cover_style!==undefined)project.cover_style=coverStyleValue(row.cover_style);
  return project;
 };
 return {catalog:rows(raw.catalog).map(normalize).filter((row):row is ProfileProjectV2=>row!==null),
  saves:rows(raw.saves).map(normalize).filter((row):row is ProfileProjectV2=>row!==null)};
}

// Do not sort: backend already orders pack member IDs by library_pack_beats.position.
// A pack's cover may fill a missing beat cover without creating a second asset.
export function normalizePackTracksV2(payload:unknown,pack:Pick<LibraryPackV2,'cover_file_id'|'owner_id'>):LibraryBeatV2[]{
 return normalizeLibraryProjectsV2({beats:record(payload)?.beats},pack.owner_id).beats.map(beat=>({
  ...beat,cover_file_id:beat.cover_file_id??pack.cover_file_id
 }));
}

export const sameProjectV2=(left:ProjectIdentityV2,right:ProjectIdentityV2)=>
 left.ownerId===right.ownerId&&left.kind===right.kind&&left.projectId===right.projectId;
