// 1CE v2 project metadata and pack membership actions.
// Existing projects and private R2 file references are never cloned or deleted.
// All writes are owner-scoped and transactional where multiple rows change.
import {randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
import {moveProjectToTrash} from './trash.js';
import {parseCoverStyleV2} from './cover-style.js';
import {coverStyleAllowedV2,TEMPLATE_NOT_AVAILABLE_V2} from './private-templates.js';
import {sendJson as send,readJsonObject} from './http.js';
import {checkBaseBeat,checkMarkAsSong,checkPublishSongs,checkSongsIntoPack,cleanArtistName,parseTrackType,trackTypeMismatch,trackTypeOf,type TrackTypeV2} from './song-tracks.js';

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type AccountV2={id:number};
type CurrentUserV2=(req:IncomingMessage)=>Promise<AccountV2|null>;
type ActionResultV2={status:number;data:unknown};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha256=/^[a-f0-9]{64}$/;
async function transaction(pool:TxPoolV2,owner:number,work:(db:TxClientV2)=>Promise<ActionResultV2>):Promise<ActionResultV2>{
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
  const result=await work(c);
  if(result.status>=400){await c.query('ROLLBACK');return result;}
  await c.query('COMMIT');return result;
 }catch(error){try{await c.query('ROLLBACK');}catch{}throw error;}
 finally{c.release();}
}
const result=(status:number,data:unknown):ActionResultV2=>({status,data});
async function readyOwnedStems(db:QueryableV2,fileId:number,owner:number){
 const checked=await db.query("SELECT id FROM library_files WHERE id=$1 AND user_id=$2 AND kind='stems' AND status='ready' AND content_type NOT LIKE 'video/%'",[fileId,owner]);
 return checked.rowCount===1;
}
async function readStemsBinding(db:QueryableV2,owner:number,beatId:string,lock=false){
 const found=await readStemsBindingRow(db,owner,beatId,lock);
 return found?found.binding:null;
}
async function readStemsBindingRow(db:QueryableV2,owner:number,beatId:string,lock=false){
 const row=(await db.query(`SELECT b.id,b.audio_file_id,a.sha256 AS audio_sha256,b.stems_file_id,
  s.sha256 AS stems_sha256,b.track_type FROM library_beats b
  JOIN library_files a ON a.id=b.audio_file_id AND a.user_id=b.user_id AND a.kind='audio' AND a.status='ready'
  LEFT JOIN library_files s ON s.id=b.stems_file_id AND s.user_id=b.user_id AND s.kind='stems' AND s.status='ready'
  WHERE b.id=$1 AND b.user_id=$2 AND b.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM v2_public_projects p WHERE p.user_id=b.user_id AND p.kind='beat' AND p.project_id=b.id)
  ${lock?'FOR UPDATE OF b':''}`,[beatId,owner])).rows[0];
 if(!row)return null;
 return {trackType:trackTypeOf(row.track_type),binding:{beatId:row.id,audioFileId:String(row.audio_file_id),audioSha256:row.audio_sha256,
  stemsFileId:row.stems_file_id==null?null:String(row.stems_file_id),stemsSha256:row.stems_sha256}};
}
/** T167: stems go to a song only when the caller says it expects a song ('beat' when absent). */
function expectedTrackType(body:Record<string,unknown>|null|undefined):TrackTypeV2|null{
 return body?.expectedTrackType==null?'beat':parseTrackType(body.expectedTrackType);
}
const invalidTrackType=()=>result(400,{code:'invalid_track_type',error:'Invalid track type'});

async function attachStemsBinding(pool:TxPoolV2,owner:number,beatId:string,body:Record<string,unknown>|null|undefined){
 const {audioFileId,audioSha256,stemsFileId,stemsSha256}=body||{};
 const validId=(id:unknown):id is string=>typeof id==='string'&&/^[1-9]\d{0,15}$/.test(id)&&Number.isSafeInteger(Number(id));
 if(!validId(audioFileId)||!validId(stemsFileId)||
  typeof audioSha256!=='string'||!sha256.test(audioSha256)||typeof stemsSha256!=='string'||!sha256.test(stemsSha256))
  return result(400,{error:'Provide the expected audio and stems file IDs and SHA-256 values'});
 const expected=expectedTrackType(body);
 if(!expected)return invalidTrackType();
 return transaction(pool,owner,async db=>{
  const found=await readStemsBindingRow(db,owner,beatId,true);
  if(!found)return result(404,{error:'Private beat not found'});
  if(found.trackType!==expected)return result(409,trackTypeMismatch(found.trackType));
  const current=found.binding;
  if(current.audioFileId!==audioFileId||current.audioSha256!==audioSha256)
   return result(409,{error:'Beat audio no longer matches the approved binding'});
  if(current.stemsFileId!==null){
   if(current.stemsFileId===stemsFileId&&current.stemsSha256===stemsSha256)
    return result(200,{...current,reused:true});
   return result(409,{error:'This beat already has stems; existing stems were kept'});
  }
  const zip=await db.query("SELECT id FROM library_files WHERE id=$1 AND user_id=$2 AND kind='stems' AND status='ready' AND content_type NOT LIKE 'video/%' AND sha256=$3",
   [stemsFileId,owner,stemsSha256]);
  if(zip.rowCount!==1)return result(400,{error:'Stems must be a ready ZIP owned by you with the approved SHA-256'});
  const update=await db.query('UPDATE library_beats SET stems_file_id=$1 WHERE id=$2 AND user_id=$3 AND stems_file_id IS NULL RETURNING id',
   [stemsFileId,beatId,owner]);
  if(update.rowCount!==1)return result(409,{error:'The beat binding changed; recheck before retrying'});
  return result(200,{...current,stemsFileId,stemsSha256,reused:false});
 });
}
async function ownerProject(c:QueryableV2,kind:ProjectKindV2,id:string,owner:number):Promise<Record<string,unknown>|null>{
 const table=kind==='beat'?'library_beats':'library_packs',columns=kind==='beat'?'id,title,cover_file_id,track_type':'id,title,cover_file_id';
 return (await c.query('SELECT '+columns+' FROM '+table+' WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE',[id,owner])).rows[0]||null;
}
async function sourceBeats(c:QueryableV2,kind:ProjectKindV2,id:string,owner:number):Promise<string[]>{
 if(kind==='beat'){
  const r=await c.query('SELECT id FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[id,owner]);
  return r.rows.map(x=>x.id as string);
 }
 const r=await c.query(`SELECT b.id FROM library_packs p JOIN library_pack_beats pb ON pb.pack_id=p.id
  JOIN library_beats b ON b.id=pb.beat_id AND b.user_id=$2
  WHERE p.id=$1 AND p.user_id=$2 AND p.deleted_at IS NULL AND b.deleted_at IS NULL ORDER BY pb.position ASC`,[id,owner]);
 return r.rows.map(x=>x.id as string);
}
async function attach(c:QueryableV2,targetId:string,beatIds:string[]):Promise<number>{
 const rows=await c.query('SELECT beat_id,position FROM library_pack_beats WHERE pack_id=$1 ORDER BY position ASC',[targetId]);
 const existing=new Set(rows.rows.map(x=>String(x.beat_id)));
 let next=Math.max(-1,...rows.rows.map(x=>Number(x.position)))+1,added=0;
 for(const id of beatIds){
  if(existing.has(String(id)))continue;
  await c.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,$3)',[targetId,id,next++]);
  existing.add(String(id));added++;
 }
 return added;
}
type BatchProjectV2={kind:ProjectKindV2;id:string};
function batchProjects(value:unknown):BatchProjectV2[]|null{
 if(!Array.isArray(value)||value.length<1||value.length>100)return null;
 const projects:BatchProjectV2[]=[];
 const seen=new Set<string>();
 for(const item of value){
  if(!item||typeof item!=='object'||!['beat','pack'].includes(item.kind)||typeof item.id!=='string'||!uuid.test(item.id))return null;
  const id=item.id.toLowerCase(),key=item.kind+':'+id;
  if(seen.has(key))return null;
  seen.add(key);projects.push({kind:item.kind,id});
 }
 return projects;
}
async function batchProjectAction(pool:TxPoolV2,owner:number,body:Record<string,unknown>|null|undefined){
 const projects=batchProjects(body?.projects),action=body?.action;
 const title=typeof body?.title==='string'?body.title.trim():'';
 const target=typeof body?.targetPackId==='string'?body.targetPackId.toLowerCase():'';
 if(!projects||!['create','add','publish','delete','hide-home','show-home'].includes(action as string)||
  ((action==='hide-home'||action==='show-home')&&projects.some(p=>p.kind!=='beat'))||
  (action==='create'&&(!title||title.length>180))||
  (action==='add'&&(!uuid.test(target)||projects.some(p=>p.kind==='pack'&&p.id===target))))
  return result(400,{error:'Invalid project selection or action'});
 return transaction(pool,owner,async c=>{
  for(const project of projects)if(!await ownerProject(c,project.kind,project.id,owner))return result(404,{error:'A selected project is unavailable'});
  if(action==='hide-home'||action==='show-home'){
   const ids=projects.map(p=>p.id);
   // Check every beat before writing anything. A hidden beat must retain
   // at least one active, owner-scoped pack; existing audio is never copied.
   if(action==='hide-home'){
    const eligible=await c.query(`SELECT b.id FROM library_beats b
     WHERE b.user_id=$1 AND b.id=ANY($2::uuid[]) AND b.deleted_at IS NULL
       AND EXISTS(SELECT 1 FROM library_pack_beats pb JOIN library_packs p ON p.id=pb.pack_id
        WHERE pb.beat_id=b.id AND p.user_id=b.user_id AND p.deleted_at IS NULL)`,[owner,ids]);
    if(eligible.rowCount!==ids.length)return result(409,{error:'Every selected beat must belong to an active pack.'});
   }
   const visible=action==='show-home';
   const changed=await c.query('UPDATE library_beats SET library_visible=$3 WHERE user_id=$1 AND id=ANY($2::uuid[]) AND deleted_at IS NULL RETURNING id',[owner,ids,visible]);
   if(changed.rowCount!==ids.length)return result(409,{error:'A selected beat changed. Try again.'});
   return result(200,{updated:ids.length,library_visible:visible});
  }
  if(action==='publish'){
   const blocked=await checkPublishSongs(c,owner,projects);
   if(blocked)return result(blocked.status,blocked.data);
   for(const p of projects)await c.query('INSERT INTO v2_public_projects(user_id,kind,project_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[owner,p.kind,p.id]);
   return result(200,{published:projects.length});
  }
  if(action==='delete'){
   // Explicit beats first, so a selected pack cannot implicitly trash a beat
   // that was also explicitly selected. All owner checks happen before writes.
   const candidates=new Set<string>();
   for(const p of projects)for(const id of await sourceBeats(c,p.kind,p.id,owner))candidates.add(id);
   for(const p of [...projects].sort((a,b)=>Number(a.kind==='pack')-Number(b.kind==='pack')))
    if(!await moveProjectToTrash(c,{owner,...p}))return result(409,{error:'A selected project changed; nothing was moved'});
   const removed=candidates.size?(await c.query('SELECT id FROM library_beats WHERE user_id=$1 AND id=ANY($2::uuid[]) AND deleted_at IS NOT NULL',[owner,[...candidates]])).rows.map(row=>String(row.id)):[];
   return result(200,{trashed:projects.length,trashedBeatIds:removed,restoreDays:30});
  }
  const beats=new Set<string>();
  for(const p of projects){
   const ids=await sourceBeats(c,p.kind,p.id,owner);
   if(!ids.length)return result(409,{error:'A selected project is empty or unavailable'});
   for(const id of ids)beats.add(id);
   if(beats.size>100)return result(400,{error:'A pack cannot contain more than 100 tracks'});
  }
  if(action==='create'){
   const id=randomUUID();
   await c.query('INSERT INTO library_packs(id,user_id,title,cover_file_id) VALUES($1,$2,$3,NULL)',[id,owner,title]);
   await attach(c,id,[...beats]);
   return result(201,{id,title,track_count:beats.size});
  }
  if(!await ownerProject(c,'pack',target,owner))return result(404,{error:'Target pack not found'});
  const members=await c.query('SELECT beat_id FROM library_pack_beats WHERE pack_id=$1',[target]);
  const unique=new Set([...members.rows.map(x=>String(x.beat_id)),...beats]);
  if(unique.size>100)return result(400,{error:'A pack cannot contain more than 100 tracks'});
  const songs=await checkSongsIntoPack(c,owner,target,[...beats]);
  if(songs)return result(songs.status,songs.data);
  const added=await attach(c,target,[...beats]);
  return result(200,{id:target,added,track_count:unique.size});
 });
}
function orderedBeatIds(value:unknown):string[]|null{
 if(!Array.isArray(value)||value.length<2||value.length>100||!value.every(id=>typeof id==='string'&&uuid.test(id)))return null;
 const ids=value.map(id=>id.toLowerCase());
 return new Set(ids).size===ids.length?ids:null;
}
async function reorderPackTracks(pool:TxPoolV2,owner:number,packId:string,previousIds:string[],beatIds:string[]){
 return transaction(pool,owner,async c=>{
  if(!await ownerProject(c,'pack',packId,owner))return result(404,{error:'Target pack not found'});
  const {rows}=await c.query(`SELECT pb.beat_id,pb.position FROM library_pack_beats pb
   JOIN library_beats b ON b.id=pb.beat_id AND b.user_id=$2 AND b.deleted_at IS NULL
   JOIN library_files audio ON audio.id=b.audio_file_id AND audio.user_id=$2 AND audio.kind='audio' AND audio.status='ready'
   WHERE pb.pack_id=$1 ORDER BY pb.position`,[packId,owner]);
  const currentIds=rows.map(row=>String(row.beat_id));
  const members=new Set(currentIds);
  const conflict=()=>result(409,{error:'The pack changed. Reload its tracks and try again.'});
  if(beatIds.length!==currentIds.length||!beatIds.every(id=>members.has(id)))return conflict();
  if(beatIds.every((id,index)=>id===currentIds[index]))return result(200,{beatIds});
  if(previousIds.length!==currentIds.length||!previousIds.every((id,index)=>id===currentIds[index]))return conflict();
  // Move active beats above all occupied positions before writing their final
  // slots. This avoids unique-key collisions and leaves hidden beats in place.
  const staged=await c.query(`UPDATE library_pack_beats SET position=position+(
   SELECT max(position)+1 FROM library_pack_beats WHERE pack_id=$1
  ) WHERE pack_id=$1 AND beat_id=ANY($2::uuid[])`,[packId,beatIds]);
  if(staged.rowCount!==beatIds.length)return conflict();
  const updated=await c.query(`UPDATE library_pack_beats pb SET position=next.position
   FROM unnest($2::uuid[],$3::int[]) AS next(beat_id,position)
   WHERE pb.pack_id=$1 AND pb.beat_id=next.beat_id`,[packId,beatIds,rows.map(row=>Number(row.position))]);
  return updated.rowCount===beatIds.length?result(200,{beatIds}):conflict();
 });
}
export async function handleProjectActions(req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,currentUser:CurrentUserV2):Promise<boolean>{
 if(!pathname.startsWith('/api/library/projects/'))return false;
 const binding=pathname.match(/^\/api\/library\/projects\/beat\/([^/]+)\/stems-binding$/);
 const stemsAttach=pathname.match(/^\/api\/library\/projects\/beat\/([^/]+)\/stems-attach$/);
 if(binding ? !['GET','POST'].includes(req.method||'') : !['PATCH','DELETE','POST'].includes(req.method||'')){
  send(res,405,{error:'Method not allowed'});return true;
 }
 const user=await currentUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return true;}
 const parts=pathname.split('/').filter(Boolean);
 const owner=Number(user.id);
 if(binding){
  const beatId=binding[1];
  if(!uuid.test(beatId)){send(res,404,{error:'Private beat not found'});return true;}
  if(req.method==='GET'){
   const current=await readStemsBinding(pool,owner,beatId);
   send(res,current?200:404,current??{error:'Private beat not found'});return true;
  }
  if(req.headers['content-type']?.split(';')[0]!=='application/json'){
   send(res,415,{error:'Expected application/json'});return true;
  }
  const body=await readJsonObject(req,8192);
  if(!body){send(res,400,{error:'Invalid JSON request'});return true;}
  const response=await attachStemsBinding(pool,owner,beatId,body);
  send(res,response.status,response.data);return true;
 }
 if(stemsAttach){
  const beatId=stemsAttach[1];
  if(req.method!=='POST'){send(res,405,{error:'Method not allowed'});return true;}
  if(!uuid.test(beatId)){send(res,404,{error:'Project not found'});return true;}
  if(req.headers['content-type']?.split(';')[0]!=='application/json'){
   send(res,415,{error:'Expected application/json'});return true;
  }
  const body=await readJsonObject(req,8192);
  if(!body){send(res,400,{error:'Invalid JSON request'});return true;}
  const stemsFileId=body?.stemsFileId;
  if(typeof stemsFileId!=='number'||!Number.isSafeInteger(stemsFileId)||stemsFileId<1){
   send(res,400,{error:'Specify a valid stems file ID'});return true;
  }
  const expected=expectedTrackType(body);
  if(!expected){send(res,400,invalidTrackType().data);return true;}
  const response=await transaction(pool,owner,async db=>{
   const project=await ownerProject(db,'beat',beatId,owner);
   if(!project)return result(404,{error:'Project not found'});
   const actual=trackTypeOf(project.track_type);
   if(actual!==expected)return result(409,trackTypeMismatch(actual));
   if(!await readyOwnedStems(db,stemsFileId,owner))return result(400,{error:'Stems must be a ready ZIP owned by you'});
   const changed=await db.query('UPDATE library_beats SET stems_file_id=$1 WHERE id=$2 AND user_id=$3 AND stems_file_id IS NULL RETURNING id',
    [stemsFileId,beatId,owner]);
   return changed.rowCount===1
    ?result(200,{stemsFileId})
    :result(409,{error:actual==='song'?'This song already has stems; existing stems were kept':'This beat already has stems; existing stems were kept'});
  });
  send(res,response.status,response.data);return true;
 }
 let body:Record<string,unknown>|null|undefined;
 if(req.method!=='DELETE'){
  body=await readJsonObject(req,8192);
  if(!body){send(res,400,{error:'Invalid JSON request'});return true;}
 }
 // POST /api/library/projects/batch — owner-scoped, bounded, atomic.
 if(req.method==='POST'&&parts.length===4&&parts[3]==='batch'){
  if(req.headers['content-type']?.split(';')[0]!=='application/json'){send(res,415,{error:'Expected application/json'});return true;}
  const response=await batchProjectAction(pool,owner,body);
  send(res,response.status,response.data);return true;
 }
 // DELETE /api/library/projects/pack/:packId/beat/:beatId
 // Unlink a member, never delete its audio/cover/stems or alter its other packs.
 // A formerly pack-only beat becomes visible in Home if this was its last live pack.
 if(req.method==='DELETE'&&parts.length===7&&parts[3]==='pack'&&uuid.test(parts[4])&&parts[5]==='beat'&&uuid.test(parts[6])){
  const response=await transaction(pool,owner,async c=>{
   if(!await ownerProject(c,'pack',parts[4],owner)||!await ownerProject(c,'beat',parts[6],owner))
    return result(404,{error:'Pack or beat not found'});
   const removed=await c.query('DELETE FROM library_pack_beats WHERE pack_id=$1 AND beat_id=$2 RETURNING beat_id',[parts[4],parts[6]]);
   if(removed.rowCount!==1)return result(404,{error:'Beat is not in this pack'});
   const madeStandalone=await c.query(`UPDATE library_beats b SET library_visible=TRUE
    WHERE b.id=$1 AND b.user_id=$2 AND b.deleted_at IS NULL AND b.library_visible=FALSE
      AND NOT EXISTS (
       SELECT 1 FROM library_pack_beats pb
       JOIN library_packs p ON p.id=pb.pack_id AND p.user_id=b.user_id AND p.deleted_at IS NULL
       WHERE pb.beat_id=b.id
      ) RETURNING b.id`,[parts[6],owner]);
   return result(200,{removed:true,madeStandalone:madeStandalone.rowCount===1});
  });
  send(res,response.status,response.data);return true;
 }
 // PATCH /api/library/projects/pack/:id/order {previousBeatIds,beatIds}
 if(req.method==='PATCH'&&parts.length===6&&parts[3]==='pack'&&uuid.test(parts[4])&&parts[5]==='order'){
  const previousIds=orderedBeatIds(body?.previousBeatIds);
  const beatIds=orderedBeatIds(body?.beatIds);
  if(!previousIds||!beatIds){send(res,400,{error:'Specify valid, distinct beat IDs for both orders'});return true;}
  const response=await reorderPackTracks(pool,owner,parts[4],previousIds,beatIds);
  send(res,response.status,response.data);return true;
 }
 // POST /api/library/projects/packs/pair {firstBeatId,secondBeatId,title}
 // Create the pack and both references atomically: neither beat is copied,
 // hidden or moved out of its original library entry.
 if(req.method==='POST'&&parts.length===5&&parts[3]==='packs'&&parts[4]==='pair'){
  const {firstBeatId,secondBeatId}=body||{};
  const title=typeof body?.title==='string'?body.title.trim():'';
  if(typeof firstBeatId!=='string'||!uuid.test(firstBeatId)||
   typeof secondBeatId!=='string'||!uuid.test(secondBeatId)||
   firstBeatId.toLowerCase()===secondBeatId.toLowerCase()||!title||title.length>180){
   send(res,400,{error:'Choose two distinct beats and a valid pack name'});return true;
  }
  const response=await transaction(pool,owner,async c=>{
   const first=await sourceBeats(c,'beat',firstBeatId,owner);
   const second=await sourceBeats(c,'beat',secondBeatId,owner);
   if(first.length!==1||second.length!==1)return result(404,{error:'One or both beats are unavailable'});
   const id=randomUUID();
   await c.query('INSERT INTO library_packs(id,user_id,title,cover_file_id) VALUES($1,$2,$3,NULL)',[id,owner,title]);
   await attach(c,id,[first[0],second[0]]);
   return result(201,{id,title,track_count:2});
  });
  send(res,response.status,response.data);return true;
 }
 // POST /api/library/projects/packs/from  {sourceKind,sourceId,title}
 if(req.method==='POST'&&parts.length===5&&parts[3]==='packs'&&parts[4]==='from'){
  const {sourceKind,sourceId}=body||{};
  const title=typeof body?.title==='string'?body.title.trim():'';
  if(!['beat','pack'].includes(sourceKind as string)||!uuid.test((sourceId||'') as string)||!title||title.length>180){
   send(res,400,{error:'Invalid new project'});return true;
  }
  const response=await transaction(pool,owner,async c=>{
   const beats=await sourceBeats(c,sourceKind as ProjectKindV2,sourceId as string,owner);
   if(!beats.length)return result(404,{error:'Source project is unavailable or empty'});
   if(beats.length>100)return result(400,{error:'A pack cannot contain more than 100 beats'});
   const id=randomUUID();
   await c.query('INSERT INTO library_packs(id,user_id,title,cover_file_id) VALUES($1,$2,$3,NULL)',[id,owner,title]);
   await attach(c,id,beats);
   return result(201,{id,title,track_count:beats.length});
  });
  send(res,response.status,response.data);return true;
 }
 // POST /api/library/projects/pack/:targetId/audio {audioFileId,title,stemsFileId?}
 // One owner-scoped transaction prevents orphan standalone beats if attachment fails.
 if(req.method==='POST'&&parts.length===6&&parts[3]==='pack'&&uuid.test(parts[4])&&parts[5]==='audio'){
  const audioId=body?.audioFileId;
  const stemsFileId=body?.stemsFileId;
  const title=typeof body?.title==='string'?body.title.trim():'';
  if(typeof audioId!=='number'||!Number.isSafeInteger(audioId)||audioId<1||!title||title.length>180||
   (stemsFileId!=null&&(typeof stemsFileId!=='number'||!Number.isSafeInteger(stemsFileId)||stemsFileId<1))){
   send(res,400,{error:'Invalid audio or title'});return true;
  }
  const response=await transaction(pool,owner,async c=>{
   if(!await ownerProject(c,'pack',parts[4],owner))return result(404,{error:'Target pack not found'});
   const file=await c.query("SELECT id FROM library_files WHERE id=$1 AND user_id=$2 AND kind='audio' AND status='ready'",[audioId,owner]);
   if(file.rowCount!==1)return result(400,{error:'Audio must be owned by you and ready'});
   const found=(await c.query('SELECT id,deleted_at FROM library_beats WHERE user_id=$1 AND audio_file_id=$2',[owner,audioId])).rows[0];
   if(found?.deleted_at)return result(409,{error:'Beat is in Trash. Restore it first.'});
   const songs=found?await checkSongsIntoPack(c,owner,parts[4],[String(found.id)]):null;
   if(songs)return result(songs.status,songs.data);
   if(stemsFileId!=null&&!await readyOwnedStems(c,stemsFileId as number,owner))return result(400,{error:'Stems must be a ready ZIP owned by you'});
   const existing=(await c.query('SELECT beat_id FROM library_pack_beats WHERE pack_id=$1',[parts[4]])).rows.map(row=>String(row.beat_id));
   if(existing.length>=100&&(!found||!existing.includes(String(found.id))))
    return result(400,{error:'A pack cannot contain more than 100 beats'});
   const beatId=found?String(found.id):randomUUID();
   if(!found)await c.query('INSERT INTO library_beats(id,user_id,title,audio_file_id,stems_file_id,library_visible) VALUES($1,$2,$3,$4,$5,FALSE)',
    [beatId,owner,title,audioId,stemsFileId??null]);
   const added=await attach(c,parts[4],[beatId]);
   return result(200,{id:parts[4],beatId,added,track_count:existing.length+added,reused:!!found});
  });
  send(res,response.status,response.data);return true;
 }
 // POST /api/library/projects/pack/:targetId/add {sourceKind,sourceId}
 if(req.method==='POST'&&parts.length===6&&parts[3]==='pack'&&uuid.test(parts[4])&&parts[5]==='add'){
  const {sourceKind,sourceId}=body||{};
  if(!['beat','pack'].includes(sourceKind as string)||!uuid.test((sourceId||'') as string)){
   send(res,400,{error:'Invalid source'});return true;
  }
  const response=await transaction(pool,owner,async c=>{
   if(!await ownerProject(c,'pack',parts[4],owner))return result(404,{error:'Target pack not found'});
   if(sourceKind==='pack'&&sourceId===parts[4])return result(400,{error:'Cannot add a pack to itself'});
   const beats=await sourceBeats(c,sourceKind as ProjectKindV2,sourceId as string,owner);
   if(!beats.length)return result(404,{error:'Source project is unavailable or empty'});
   const members=await c.query('SELECT beat_id FROM library_pack_beats WHERE pack_id=$1',[parts[4]]);
   const unique=new Set([...members.rows.map(x=>String(x.beat_id)),...beats.map(String)]);
   if(unique.size>100)return result(400,{error:'A pack cannot contain more than 100 beats'});
   const songs=await checkSongsIntoPack(c,owner,parts[4],beats);
   if(songs)return result(songs.status,songs.data);
   const added=await attach(c,parts[4],beats);
   return result(200,{id:parts[4],added,track_count:unique.size});
  });
  send(res,response.status,response.data);return true;
 }
 // PATCH/DELETE /api/library/projects/:kind/:projectId
 if(parts.length!==5||!['beat','pack'].includes(parts[3])||!uuid.test(parts[4])){
  send(res,404,{error:'Not found'});return true;
 }
 const kind=parts[3] as ProjectKindV2,id=parts[4],table=kind==='beat'?'library_beats':'library_packs';
 if(req.method==='PATCH'){
  const hasTitle=Object.hasOwn(body||{},'title');
  const hasCover=Object.hasOwn(body||{},'coverFileId');
  const hasStems=Object.hasOwn(body||{},'stemsFileId');
  const hasStyle=Object.hasOwn(body||{},'coverStyle');
  // T167: trackType, baseBeatId and artistName change together as one song update.
  const hasTrackType=Object.hasOwn(body||{},'trackType'),hasBase=Object.hasOwn(body||{},'baseBeatId'),hasArtist=Object.hasOwn(body||{},'artistName');
  const hasSong=hasTrackType||hasBase||hasArtist,hasExpected=Object.hasOwn(body||{},'expectedTrackType');
  const title=hasTitle&&typeof body?.title==='string'?body.title.trim():null;
  const cover=body?.coverFileId as number|null;
  const stems=body?.stemsFileId as number|null;
  // Coverless artwork (T121): null resets to the automatic look.
  const style=hasStyle&&body?.coverStyle!==null?parseCoverStyleV2(body?.coverStyle,kind):null;
  // Only a beat can reference stems. Each update modifies exactly one field;
  // expectedTrackType only qualifies a stems update.
  if(Number(hasTitle)+Number(hasCover)+Number(hasStems)+Number(hasStyle)+Number(hasSong)!==1||
   (hasExpected&&!hasStems)||(hasSong&&kind!=='beat')||
   (hasTitle&&(!title||title.length>180))||
   (hasCover&&cover!==null&&(!Number.isSafeInteger(cover)||cover<1))||
   (hasStems&&(kind!=='beat'||(stems!==null&&(!Number.isSafeInteger(stems)||stems<1))))||
   (hasStyle&&body?.coverStyle!==null&&!style)){
   send(res,400,{error:'Specify one valid title, coverFileId, coverStyle or beat stemsFileId'});return true;
  }
  const expected=expectedTrackType(body),trackType=hasTrackType?parseTrackType(body?.trackType):null;
  if(!expected||hasTrackType&&!trackType){send(res,400,invalidTrackType().data);return true;}
  const baseValue=body?.baseBeatId,baseBeatId=baseValue==null?null:typeof baseValue==='string'&&uuid.test(baseValue)?baseValue.toLowerCase():false;
  const artistName=hasArtist?cleanArtistName(body?.artistName):null;
  if(baseBeatId===false||artistName===undefined){send(res,400,{code:'invalid_song_fields',error:'Invalid song details'});return true;}
  if(trackType==='beat'&&(baseBeatId||artistName)){
   send(res,400,{code:'invalid_song_fields',error:'Only a song with vocals can name its beat or artist'});return true;
  }
  const response=await transaction(pool,owner,async c=>{
   const project=await ownerProject(c,kind,id,owner);
   if(!project)return result(404,{error:'Project not found'});
   const actual=trackTypeOf(project.track_type);
   if(!await coverStyleAllowedV2(c,user,style,{kind,id,ownerId:owner}))return result(403,TEMPLATE_NOT_AVAILABLE_V2);
   if(hasCover&&cover!==null){
    const check=await c.query("SELECT id FROM library_files WHERE id=$1 AND user_id=$2 AND kind='cover' AND status='ready'",[cover,owner]);
    if(!check.rowCount)return result(400,{error:'Cover must be a ready image owned by you'});
   }
   // Removing stems stays free; adding them must name the right track type.
   if(hasStems&&stems!==null&&actual!==expected)return result(409,trackTypeMismatch(actual));
   if(hasStems&&stems!==null&&!await readyOwnedStems(c,stems,owner))return result(400,{error:'Stems must be a ready ZIP owned by you'});
   const returning=kind==='beat'?'id,title,cover_file_id,stems_file_id,cover_style,track_type,base_beat_id,artist_name':'id,title,cover_file_id,cover_style';
   if(hasSong){
    const next=trackType??actual;
    if(next==='beat'){
     if(!hasTrackType)return result(409,trackTypeMismatch('beat'));
     const changed=await c.query("UPDATE library_beats SET track_type='beat',base_beat_id=NULL,artist_name=NULL WHERE id=$1 AND user_id=$2 RETURNING "+returning,[id,owner]);
     return result(200,{project:changed.rows[0],kind});
    }
    if(actual==='beat'){
     const blocked=await checkMarkAsSong(c,owner,id);
     if(blocked)return result(blocked.status,blocked.data);
    }
    if(baseBeatId){
     const base=await checkBaseBeat(c,owner,baseBeatId,id);
     if(base)return result(base.status,base.data);
    }
    const changed=await c.query(`UPDATE library_beats SET track_type='song',
     base_beat_id=CASE WHEN $1::boolean THEN $2::uuid ELSE base_beat_id END,
     artist_name=CASE WHEN $3::boolean THEN $4::text ELSE artist_name END
     WHERE id=$5 AND user_id=$6 RETURNING `+returning,[hasBase,baseBeatId,hasArtist,artistName,id,owner]);
    return result(200,{project:changed.rows[0],kind});
   }
   const field=hasTitle?'title':hasCover?'cover_file_id':hasStyle?'cover_style':'stems_file_id';
   const value=hasTitle?title:hasCover?cover:hasStyle?(style?JSON.stringify(style):null):stems;
   const changed=await c.query('UPDATE '+table+' SET '+field+'=$1'+(hasStyle?'::jsonb':'')+' WHERE id=$2 AND user_id=$3 RETURNING '+returning,[value,id,owner]);
   return result(200,{project:changed.rows[0],kind});
  });
  send(res,response.status,response.data);return true;
 }
 if(req.method==='DELETE'){
  const response=await transaction(pool,owner,async c=>{
   const moved=await moveProjectToTrash(c,{owner,kind,id});
   return moved?result(200,{trashed:true,id,kind,restoreDays:30}):result(404,{error:'Project not found'});
  });
  send(res,response.status,response.data);return true;
 }
 send(res,405,{error:'Method not allowed'});return true;
}
