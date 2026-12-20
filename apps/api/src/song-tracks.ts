// T167 songs with vocals. A song is a library_beats row with track_type 'song'
// that may point at the beat it was made on (base_beat_id, same owner) and may
// name a featured artist. The beat's stems never move to a song: attaching
// stems names the type the caller expects, and a mismatch is a 409. Songs are
// not published in v1 (World, packs on World, YouTube, Instagram, TikTok); a
// share link stays available. Every check runs inside the owner's advisory
// lock, like Trash and the other project actions.
import type {QueryableV2} from '../../../packages/shared/contracts.js';

export type TrackTypeV2='beat'|'song';
type CheckV2={status:number;data:Record<string,unknown>}|null;
export const SONG_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Rows created before T167 (or test fixtures without the column) are beats. */
export const trackTypeOf=(value:unknown):TrackTypeV2=>value==='song'?'song':'beat';
export const parseTrackType=(value:unknown):TrackTypeV2|null=>value==='beat'||value==='song'?value:null;

/** null or blank clears it; undefined means invalid. Control characters become spaces. */
export function cleanArtistName(value:unknown):string|null|undefined{
 if(value===null)return null;
 if(typeof value!=='string')return undefined;
 const clean=value.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim();
 if(!clean)return null;
 return clean.length<=80?clean:undefined;
}

/** The track exists with the other type. */
export const trackTypeMismatch=(actual:TrackTypeV2)=>({code:'track_type_mismatch',
 error:actual==='song'?'This track is a song with vocals, not a beat':'This track is a beat, not a song with vocals',trackType:actual});

/** POST /api/library/files/beats found the same audio with the other type. */
export const audioTrackTypeMismatch=(actual:TrackTypeV2,id:string)=>({code:'track_type_mismatch',
 error:actual==='song'?'This audio is already a song with vocals in your library':'This audio is already a beat in your library',trackType:actual,id});

export const songPublishUnavailable=(error='Publishing songs with vocals is not available yet')=>({code:'song_publish_unavailable',error});

/** A song may point only at a live beat of the same owner, never at itself or at a song. */
export async function checkBaseBeat(db:QueryableV2,owner:number,baseBeatId:string,selfId?:string):Promise<CheckV2>{
 if(selfId&&baseBeatId.toLowerCase()===selfId.toLowerCase())
  return {status:400,data:{code:'base_beat_unavailable',error:'A track cannot be its own beat'}};
 const row=(await db.query('SELECT track_type FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[baseBeatId,owner])).rows[0];
 if(!row)return {status:400,data:{code:'base_beat_unavailable',error:'Choose a beat from your library'}};
 if(trackTypeOf(row.track_type)==='song')
  return {status:409,data:{code:'base_is_song',error:'A song with vocals cannot be the beat of another song'}};
 return null;
}

/** A beat becomes a song only when no song points at it and nothing public shows it. */
export async function checkMarkAsSong(db:QueryableV2,owner:number,beatId:string):Promise<CheckV2>{
 const row=(await db.query(`SELECT
  EXISTS(SELECT 1 FROM library_beats s WHERE s.user_id=$1 AND s.base_beat_id=$2) AS has_songs,
  EXISTS(SELECT 1 FROM v2_public_projects p WHERE p.user_id=$1 AND p.kind='beat' AND p.project_id=$2) AS published,
  EXISTS(SELECT 1 FROM library_pack_beats pb
   JOIN library_packs k ON k.id=pb.pack_id AND k.user_id=$1 AND k.deleted_at IS NULL
   JOIN v2_public_projects p ON p.user_id=$1 AND p.kind='pack' AND p.project_id=k.id
   WHERE pb.beat_id=$2) AS in_published_pack`,[owner,beatId])).rows[0];
 if(row?.has_songs===true)
  return {status:409,data:{code:'beat_has_songs',error:'Songs with vocals are linked to this beat. Link them to another beat first'}};
 if(row?.published===true)
  return {status:409,data:songPublishUnavailable('Unpublish this track before marking it as a song with vocals')};
 if(row?.in_published_pack===true)
  return {status:409,data:songPublishUnavailable('Remove this track from published packs before marking it as a song with vocals')};
 return null;
}

/** Publishing a song, or a pack that holds a song, waits for a later phase.
 * A song in Trash keeps its pack slot and could be restored, so it counts. */
export async function checkPublishSongs(db:QueryableV2,owner:number,projects:{kind:'beat'|'pack';id:string}[]):Promise<CheckV2>{
 const beats=projects.filter(p=>p.kind==='beat').map(p=>p.id),packs=projects.filter(p=>p.kind==='pack').map(p=>p.id);
 const row=(await db.query(`SELECT
  EXISTS(SELECT 1 FROM library_beats b WHERE b.user_id=$1 AND b.id=ANY($2::uuid[]) AND b.track_type='song') AS song,
  EXISTS(SELECT 1 FROM library_pack_beats pb
   JOIN library_beats b ON b.id=pb.beat_id AND b.user_id=$1 AND b.track_type='song'
   WHERE pb.pack_id=ANY($3::uuid[])) AS pack_song`,[owner,beats,packs])).rows[0];
 if(row?.song===true)return {status:409,data:songPublishUnavailable()};
 if(row?.pack_song===true)return {status:409,data:songPublishUnavailable('Packs with songs with vocals cannot be published yet')};
 return null;
}

/** A published pack cannot take a song. */
export async function checkSongsIntoPack(db:QueryableV2,owner:number,packId:string,beatIds:string[]):Promise<CheckV2>{
 if(!beatIds.length)return null;
 const row=(await db.query(`SELECT EXISTS(SELECT 1 FROM library_beats b
  WHERE b.user_id=$1 AND b.id=ANY($3::uuid[]) AND b.track_type='song'
   AND EXISTS(SELECT 1 FROM v2_public_projects p WHERE p.user_id=$1 AND p.kind='pack' AND p.project_id=$2)) AS blocked`,[owner,packId,beatIds])).rows[0];
 return row?.blocked===true?{status:409,data:songPublishUnavailable('Songs with vocals cannot be added to a published pack yet')}:null;
}

/** Social publishing takes an audio file; refuse the audio of a song or of one of its versions. */
export async function isSongAudio(db:QueryableV2,owner:number,audioFileId:number):Promise<boolean>{
 const row=(await db.query(`SELECT EXISTS(SELECT 1 FROM library_beats b WHERE b.user_id=$1 AND b.track_type='song'
  AND (b.audio_file_id=$2 OR EXISTS(SELECT 1 FROM library_beat_versions v WHERE v.beat_id=b.id AND v.user_id=b.user_id AND v.audio_file_id=$2))) AS song`,[owner,audioFileId])).rows[0];
 return row?.song===true;
}
