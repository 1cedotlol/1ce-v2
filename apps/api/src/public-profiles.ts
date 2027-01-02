import {randomBytes,createHash} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
import {GetObjectCommand} from '@aws-sdk/client-s3';
import {resolveAuthorizedMediaFile,resolvePlayableProject} from './project-media.js';
import {streamAuthorizedAudio} from './audio-stream.js';
import {readProfileLinksV2} from './profile-links.js';
import {visibleAccountSqlV2} from './profile-visibility.js';
import {isR2ReadableBody,sendR2Body} from './r2-body.js';
import {appDownloadsV2,downloadableTracksV2,recordShareOpenV2,resolveShareTokenV2,type ShareAccessV2} from './project-sharing.js';
import {shareRecipientV2} from './share-listens.js';
import {deleteOwnShareContactV2} from './share-download-access.js';
import {sendJson as send,readJsonObject} from './http.js';
import {checkPublishSongs} from './song-tracks.js';
import {r2Storage} from './storage.js';
import {publicMp3,sendMp3Unavailable,warmPublicMp3s} from './public-audio.js';
import {sendShareCard} from './share-card.js';
// 1CE v2 public profile catalog and public saves. Metadata only; R2 objects are never duplicated.
// HTTP routing narrows the kind before calling the typed playback resolver.
const isProjectKindV2=(value:string):value is ProjectKindV2=>value==='beat'||value==='pack';
type DatabaseClientV2=QueryableV2&{release():void};
type DatabasePoolV2=QueryableV2&{connect():Promise<DatabaseClientV2>};
type AccountV2={id:number};
type SessionLookupV2=(req:IncomingMessage)=>Promise<AccountV2|null>;
type PublicMutationV2={status:number;data:unknown};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ownerResult=(status:number,data:unknown):PublicMutationV2=>({status,data});
// Serialize publication/save/share writes with move-to-Trash, restore and permanent purge.
// Mutations must re-check live project state *after* acquiring this lock.
async function ownerMutation(pool:DatabasePoolV2,owner:number,work:(db:DatabaseClientV2)=>Promise<PublicMutationV2>):Promise<PublicMutationV2>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
  const result=await work(db);
  await db.query(result.status>=400?'ROLLBACK':'COMMIT');
  return result;
 }catch(error){try{await db.query('ROLLBACK');}catch{}throw error;}
 finally{db.release();}
}
// Coverless artwork choices for a shared project and its tracks. The web
// validates and resolves unknown values to the default template and color.
async function coverStylesFor(pool:QueryableV2,owner:number,kind:ProjectKindV2,projectId:string,trackIds:string[]):Promise<{project:unknown;tracks:Map<string,unknown>}>{
 const tracks=new Map<string,unknown>();
 if(trackIds.length){
  const q=await pool.query('SELECT id,cover_style FROM library_beats WHERE user_id=$1 AND id=ANY($2::uuid[])',[owner,trackIds]);
  for(const row of q.rows)tracks.set(String(row.id),row.cover_style??null);
 }
 if(kind==='beat')return {project:tracks.get(projectId)??null,tracks};
 const pack=await pool.query('SELECT cover_style FROM library_packs WHERE user_id=$1 AND id=$2',[owner,projectId]);
 return {project:pack.rows[0]?.cover_style??null,tracks};
}
const selectProjects=`SELECT pub.kind,pub.project_id AS id,pub.user_id AS owner_id,
 CASE WHEN pub.kind='beat' THEN b.title ELSE p.title END AS title,
 CASE WHEN pub.kind='beat' THEN b.cover_file_id ELSE p.cover_file_id END AS cover_file_id,
 CASE WHEN pub.kind='beat' THEN b.cover_style ELSE p.cover_style END AS cover_style,
 CASE WHEN pub.kind='pack' THEN (SELECT count(*)::int FROM library_pack_beats pb WHERE pb.pack_id=p.id) ELSE NULL END AS track_count,
 pub.published_at
 FROM v2_public_projects pub
 LEFT JOIN library_beats b ON pub.kind='beat' AND b.id=pub.project_id AND b.user_id=pub.user_id AND b.deleted_at IS NULL
 LEFT JOIN library_packs p ON pub.kind='pack' AND p.id=pub.project_id AND p.user_id=pub.user_id AND p.deleted_at IS NULL
 WHERE (b.id IS NOT NULL OR p.id IS NOT NULL)`;
// Link tokens are the only credential for a shared preview. Removing the row,
// turning the project's link off or changing its password revokes the page and
// every media request made with the same token (see project-sharing.ts).
// The name the public profile page shows. An account name that is itself an
// e-mail address is never exposed.
const shownName=(value:unknown):string|null=>{
 const name=typeof value==='string'?value.trim():'';
 return name&&!/\S@\S/.test(name)?name:null;
};
const publicAuthorName=(row:Record<string,unknown>|undefined):string|null=>shownName(row?.name)??shownName(row?.username);
const unlockKeyOf=(req:IncomingMessage)=>new URL(req.url||'/','http://localhost').searchParams.get('k');
const sendLocked=(res:ServerResponse,status:'missing'|'locked',missing:string)=>
 status==='locked'?send(res,401,{error:'Password required',passwordRequired:true}):send(res,404,{error:missing});
export async function handlePublicProfiles(req:IncomingMessage,res:ServerResponse,pathname:string,pool:DatabasePoolV2,currentUser:SessionLookupV2):Promise<boolean>{
 if(!pathname.startsWith('/api/public/'))return false;
 if(!['GET','POST','DELETE'].includes(req.method||'')){send(res,405,{error:'Method not allowed'});return true;}
 const parts=pathname.split('/').filter(Boolean);
 const user=await currentUser(req);

 // The original media stays private in R2. These are the minimal missing
 // cross-owner playback adapters; all access is checked in project-media.js.
 if(parts.length===5&&parts[2]==='audio'&&/^\d+$/.test(parts[3])&&/^\d+$/.test(parts[4])&&req.method==='GET'){
  const owner=parts[3],fileId=parts[4];
  const file=await resolveAuthorizedMediaFile(pool,{ownerId:owner,viewerId:user?.id,fileId,kind:'audio'});
  if(!file){send(res,404,{error:'Audio not found'});return true;}
  const cfg=r2Storage();
  if(!cfg){send(res,503,{error:'Storage unavailable'});return true;}
  // T206: only the owner hears the original; everyone else gets MP3.
  const playable=String(user?.id)===owner?file:await publicMp3(pool,cfg,Number(owner),Number(fileId),file);
  if(!playable){sendMp3Unavailable(res);return true;}
  await streamAuthorizedAudio(req,res,{file:playable,s3:cfg.s3,bucket:cfg.bucket});return true;
 }
 if(parts.length===6&&parts[2]==='play'&&/^\d+$/.test(parts[3])&&isProjectKindV2(parts[4])&&uuid.test(parts[5])&&req.method==='GET'){
  const project=await resolvePlayableProject(pool,{ownerId:parts[3],viewerId:user?.id,kind:parts[4],projectId:parts[5]});
  if(!project){send(res,404,{error:'Project not available for playback'});return true;}
  const trackIds=project.tracks.map(track=>track.id);
  const [styles,rule,author]=await Promise.all([
   coverStylesFor(pool,project.owner_id,project.kind,project.id,trackIds),
   user?appDownloadsV2(pool,{ownerId:project.owner_id,kind:project.kind,projectId:project.id},user.id,trackIds):null,
   pool.query('SELECT name,username FROM account_users WHERE id=$1',[project.owner_id])
  ]);
  // T224: who may open the project may read who made it, also when the account is
  // not public (profile-visibility.ts). Names only, no photo.
  const owner={name:shownName(author.rows[0]?.name),username:shownName(author.rows[0]?.username)};
  // T200: null = download as before (own, published or saved). Otherwise the rules of the link or invite hold on /api/public/download too.
  const downloads=rule&&!rule.published?{access:rule.access}:null;
  if(user?.id!==project.owner_id)void warmPublicMp3s(pool,r2Storage(),project.owner_id,project.tracks.map(track=>track.audio_file_id));
  send(res,200,{project:{...project,owner,downloads,cover_style:styles.project,tracks:project.tracks.map(track=>({...track,...(downloads?{download:rule?.tracks[track.id]===true}:{}),cover_style:styles.tracks.get(track.id)??null}))}});return true;
 }
 if(parts.length===5&&parts[2]==='cover'&&/^\d+$/.test(parts[3])&&/^\d+$/.test(parts[4])&&req.method==='GET'){
  const owner=parts[3],fileId=parts[4];
  const file=await resolveAuthorizedMediaFile(pool,{ownerId:owner,viewerId:user?.id,fileId,kind:'cover'});
  if(!file){send(res,404,{error:'Cover not found'});return true;}
  const cfg=r2Storage();
  if(!cfg){send(res,503,{error:'Storage unavailable'});return true;}
  const {s3}=cfg;
  const obj=await s3.send(new GetObjectCommand({Bucket:cfg.bucket,Key:file.object_key}));
  if(!isR2ReadableBody(obj.Body)){send(res,503,{error:'Storage unavailable'});return true;}
  res.writeHead(200,{'Content-Type':file.content_type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
  await sendR2Body(res,obj.Body);return true;
 }
 // T200: a visitor deletes the name and e-mail they left. No account, and the
 // link may be off or gone: the key itself is the only proof.
 if(parts.length===4&&parts[2]==='share-contact'&&parts[3]==='delete'&&req.method==='POST'){
  const out=await deleteOwnShareContactV2(pool,await readJsonObject(req,2048));
  send(res,out.status,out.data);return true;
 }
 // Anonymous preview of a pack or beat shared by link. Only the linked project
 // and its member audio/covers are reachable; the owner's library is never listed.
 if(parts.length===4&&parts[2]==='shared'&&req.method==='GET'){
  const share=await resolveShareTokenV2(pool,parts[3],unlockKeyOf(req));
  if(share.status!=='ok'){sendLocked(res,share.status,'Shared project not found');return true;}
  const access=share.access;
  const project=await resolvePlayableProject(pool,{ownerId:access.ownerId,viewerId:user?.id??null,kind:access.kind,projectId:access.projectId,shareTokenHash:access.tokenHash});
  if(!project){send(res,404,{error:'Shared project not found'});return true;}
  const [styles,downloads,author]=await Promise.all([
   coverStylesFor(pool,access.ownerId,access.kind,access.projectId,project.tracks.map(track=>track.id)),
   downloadableTracksV2(pool,access,project.tracks.map(track=>track.id)),
   pool.query('SELECT name,username FROM account_users WHERE id=$1',[access.ownerId])
  ]);
  await recordShareOpenV2(pool,access,user?.id??null,req);
  void warmPublicMp3s(pool,r2Storage(),access.ownerId,project.tracks.map(track=>track.audio_file_id));
  send(res,200,{
   project:{...project,cover_style:styles.project,tracks:project.tracks.map(track=>({...track,cover_style:styles.tracks.get(track.id)??null,download:downloads[track.id]===true}))},
   link:{downloads:access.settings.downloads,downloadAccess:access.settings.downloadAccess,comments:access.settings.comments,protected:!!access.settings.passwordHash,
    owner:{name:publicAuthorName(author.rows[0])}}
  });return true;
 }
 // T188: title and cover for link-preview robots (Instagram, WhatsApp...). Same
 // gate as the manifest above, but it never records an open: a robot is not a
 // visitor and must not notify the owner.
 if(parts.length===5&&parts[2]==='shared'&&parts[4]==='preview'&&req.method==='GET'){
  const share=await resolveShareTokenV2(pool,parts[3],unlockKeyOf(req));
  if(share.status!=='ok'){sendLocked(res,share.status,'Shared project not found');return true;}
  const {ownerId,kind,projectId,tokenHash}=share.access;
  const project=await resolvePlayableProject(pool,{ownerId,viewerId:null,kind,projectId,shareTokenHash:tokenHash});
  if(!project){send(res,404,{error:'Shared project not found'});return true;}
  const [styles,owner]=await Promise.all([
   coverStylesFor(pool,ownerId,kind,projectId,kind==='beat'?[projectId]:[]),
   pool.query('SELECT name,username FROM account_users WHERE id=$1',[ownerId])
  ]);
  send(res,200,{preview:{
   id:project.id,owner_id:ownerId,kind,title:project.title,
   author:publicAuthorName(owner.rows[0]),
   // Beats have no stored BPM yet; the field is part of the contract for when they do.
   bpm:null,
   track_count:kind==='pack'?project.tracks.length:null,
   cover_file_id:project.cover_file_id,cover_style:styles.project
  }});return true;
 }
 // T241: the finished picture for the same robots, drawn from the cover.
 if(parts.length===5&&parts[2]==='shared'&&parts[4]==='card.jpg'&&req.method==='GET'){await sendShareCard(res,pool,parts[3]);return true;}
 if(parts.length===6&&parts[2]==='shared'&&req.method==='GET'&&(parts[4]==='audio'||parts[4]==='cover')&&/^\d+$/.test(parts[5])){
  const share=await resolveShareTokenV2(pool,parts[3],unlockKeyOf(req));
  if(share.status!=='ok'){sendLocked(res,share.status,'Media not found');return true;}
  const kind=parts[4]==='audio'?'audio' as const:'cover' as const;
  const fileId=parts[5];
  const file=await resolveAuthorizedMediaFile(pool,{ownerId:share.access.ownerId,viewerId:user?.id??null,fileId,kind,shareTokenHash:share.access.tokenHash});
  if(!file){send(res,404,{error:'Media not found'});return true;}
  const cfg=r2Storage();
  if(!cfg){send(res,503,{error:'Storage unavailable'});return true;}
  const {s3}=cfg;
  if(kind==='audio'){
   const mp3=await publicMp3(pool,cfg,share.access.ownerId,Number(fileId),file);
   if(!mp3){sendMp3Unavailable(res);return true;}
   await streamAuthorizedAudio(req,res,{file:mp3,s3,bucket:cfg.bucket});return true;
  }
  const obj=await s3.send(new GetObjectCommand({Bucket:cfg.bucket,Key:file.object_key}));
  if(!isR2ReadableBody(obj.Body)){send(res,503,{error:'Storage unavailable'});return true;}
  res.writeHead(200,{'Content-Type':file.content_type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
  await sendR2Body(res,obj.Body);return true;
 }
 if(parts.length===4&&parts[2]==='profile'&&req.method==='GET'){
  const slug=parts[3].toLowerCase();
  const byId=/^[0-9]+$/.test(slug);
  if(!byId&&!/^[a-z0-9][a-z0-9._]{1,22}[a-z0-9]$/.test(slug)){send(res,404,{error:'Profile not found'});return true;}
  const numericId=Number(slug);
  if(byId&&(!Number.isSafeInteger(numericId)||numericId>2147483647)){send(res,404,{error:'Profile not found'});return true;}
  const profile=await pool.query(
   'SELECT id,name,picture,username,(avatar_key IS NOT NULL) AS has_avatar,avatar_updated_at FROM account_users WHERE '+(byId?'id=$1 AND '+visibleAccountSqlV2('$2'):'username=$1'),
   byId?[numericId,user?.id??null]:[slug]
  );
  if(!profile.rowCount){send(res,404,{error:'Profile not found'});return true;}
  const profileId=profile.rows[0].id as number;
  const [catalog,saves,links]=await Promise.all([
   
   pool.query(selectProjects+' AND pub.user_id=$1 ORDER BY pub.published_at DESC LIMIT 200',[profileId]),
   pool.query(`SELECT s.kind,s.project_id AS id,s.owner_id,COALESCE(b.title,p.title) AS title,COALESCE(b.cover_file_id,p.cover_file_id) AS cover_file_id,COALESCE(b.cover_style,p.cover_style) AS cover_style,
    CASE WHEN s.kind='pack' THEN (SELECT count(*)::int FROM library_pack_beats pb WHERE pb.pack_id=p.id) ELSE NULL END AS track_count,s.saved_at AS published_at
    FROM v2_public_saves s
    LEFT JOIN library_beats b ON s.kind='beat' AND b.id=s.project_id AND b.user_id=s.owner_id AND b.deleted_at IS NULL
    LEFT JOIN library_packs p ON s.kind='pack' AND p.id=s.project_id AND p.user_id=s.owner_id AND p.deleted_at IS NULL
    WHERE s.user_id=$1 AND (b.id IS NOT NULL OR p.id IS NOT NULL)
    -- A saved private project belongs to the saver's personal Saves view.
    -- A project owner or a separately granted viewer must not discover
    -- private saves on someone else's profile. Publication alone makes
    -- the saved entry eligible for public display.
    AND (s.user_id=$2 OR EXISTS(SELECT 1 FROM v2_public_projects pub WHERE pub.user_id=s.owner_id AND pub.kind=s.kind AND pub.project_id=s.project_id))
    ORDER BY s.saved_at DESC LIMIT 200`,[profileId,user?.id||null]),
   readProfileLinksV2(pool,profileId)
  ]);
  send(res,200,{profile:{...profile.rows[0],links},catalog:catalog.rows,saves:saves.rows});return true;
 }
 if(!user){send(res,401,{error:'Not authenticated'});return true;}
 if(parts.length===5&&parts[2]==='share'&&['beat','pack'].includes(parts[3])&&uuid.test(parts[4])&&req.method==='POST'){
  const kind=parts[3],id=parts[4],table=kind==='beat'?'library_beats':'library_packs';
  // T198: optional person this link is for. Fixed at creation, shown to the owner only.
  const body=await readJsonObject(req,2048),recipient=body?shareRecipientV2(body.recipient):undefined;
  if(recipient===undefined){send(res,400,{error:'Enter a name with up to 80 characters'});return true;}
  // T203: an app that saved its token first can repeat the call after a lost answer.
  if(body?.token!=null&&(typeof body.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.token))){send(res,400,{error:'Invalid link token'});return true;}
  const token=typeof body?.token==='string'?body.token:randomBytes(32).toString('base64url'),hash=createHash('sha256').update(token).digest('hex');
  const response=await ownerMutation(pool,user.id,async db=>{
   const owned=await db.query('SELECT 1 FROM '+table+' WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[id,user.id]);
   if(!owned.rowCount)return ownerResult(404,{error:'Project not found'});
   const created=await db.query('INSERT INTO v2_project_share_links(token_hash,owner_id,kind,project_id,recipient) VALUES($1,$2,$3,$4,$5) ON CONFLICT(token_hash) DO NOTHING RETURNING token_hash',[hash,user.id,kind,id,recipient]);
   if(!created.rowCount){
    const same=await db.query('SELECT 1 FROM v2_project_share_links WHERE token_hash=$1 AND owner_id=$2 AND kind=$3 AND project_id=$4',[hash,user.id,kind,id]);
    if(!same.rowCount)return ownerResult(409,{error:'This link token is already in use'});
   }
   return ownerResult(200,{token});
  });
  send(res,response.status,response.data);return true;
 }
 if(parts.length===4&&parts[2]==='redeem'&&req.method==='POST'&&/^[A-Za-z0-9_-]{43}$/.test(parts[3])){
  const hash=createHash('sha256').update(parts[3]).digest('hex');
  // Read owner only to choose advisory lock; re-read the link inside the lock.
  const candidate=await pool.query('SELECT owner_id FROM v2_project_share_links WHERE token_hash=$1',[hash]);
  if(!candidate.rowCount){send(res,404,{error:'Invalid share link'});return true;}
  const key=unlockKeyOf(req);
  let opened:ShareAccessV2|null=null;
  const response=await ownerMutation(pool,candidate.rows[0].owner_id as number,async db=>{
   // Same gate as the guest page: an inactive link or a missing password
   // unlock never turns into a durable grant. Checked under the owner lock
   // so it cannot race the owner turning the link off.
   const share=await resolveShareTokenV2(db,parts[3],key);
   if(share.status==='locked')return ownerResult(401,{error:'Password required',passwordRequired:true});
   if(share.status!=='ok')return ownerResult(404,{error:'Invalid share link'});
   const {ownerId:owner_id,kind,projectId:project_id}=share.access;
   const table=kind==='beat'?'library_beats':'library_packs';
   const exists=await db.query('SELECT 1 FROM '+table+' WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL',[owner_id,project_id]);
   if(!exists.rowCount)return ownerResult(404,{error:'Project not found'});
   await db.query('INSERT INTO v2_project_access(owner_id,viewer_id,kind,project_id,token_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,viewer_id,kind,project_id) DO UPDATE SET token_hash=EXCLUDED.token_hash',[owner_id,user.id,kind,project_id,hash]);
   opened=share.access;
   return ownerResult(200,{ok:true,owner_id,kind,id:project_id});
  });
  if(opened)await recordShareOpenV2(pool,opened,user.id,req);
  send(res,response.status,response.data);return true;
 }
 if(parts.length===3&&parts[2]==='mine'&&req.method==='GET'){
  const [published,saved]=await Promise.all([
   pool.query('SELECT kind,project_id AS id FROM v2_public_projects WHERE user_id=$1',[user.id]),
   pool.query('SELECT owner_id,kind,project_id AS id FROM v2_public_saves WHERE user_id=$1',[user.id])
  ]);
  send(res,200,{published:published.rows,saved:saved.rows});return true;
 }
 if(parts.length===5&&parts[2]==='publish'&&['beat','pack'].includes(parts[3])&&uuid.test(parts[4])&&['POST','DELETE'].includes(req.method||'')){
  const kind=parts[3],id=parts[4],table=kind==='beat'?'library_beats':'library_packs';
  const response=await ownerMutation(pool,user.id,async db=>{
   const owned=await db.query('SELECT id FROM '+table+' WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[id,user.id]);
   if(!owned.rowCount)return ownerResult(404,{error:'Project not found'});
   // T167: songs with vocals, and packs that hold one, are not published in v1.
   const songs=req.method==='POST'?await checkPublishSongs(db,user.id,[{kind:kind as 'beat'|'pack',id}]):null;
   if(songs)return ownerResult(songs.status,songs.data);
   if(req.method==='POST')await db.query('INSERT INTO v2_public_projects(user_id,kind,project_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[user.id,kind,id]);
   else await db.query('DELETE FROM v2_public_projects WHERE user_id=$1 AND kind=$2 AND project_id=$3',[user.id,kind,id]);
   return ownerResult(200,{ok:true,published:req.method==='POST'});
  });
  send(res,response.status,response.data);return true;
 }
 if(parts.length===6&&parts[2]==='save'&&/^\d+$/.test(parts[3])&&['beat','pack'].includes(parts[4])&&uuid.test(parts[5])&&['POST','DELETE'].includes(req.method||'')){
  const [, , ,ownerText,kind,id]=parts;
  const owner=Number(ownerText);
  if(!Number.isSafeInteger(owner)||owner<1||owner>2147483647){send(res,404,{error:'Project not found'});return true;}
  const table=kind==='beat'?'library_beats':'library_packs';
  const response=await ownerMutation(pool,owner,async db=>{
   if(req.method==='POST'){
    const allowed=await db.query(`SELECT 1 FROM ${table} p WHERE p.user_id=$2::integer AND p.id=$4::uuid AND p.deleted_at IS NULL
     AND ($1::integer=$2::integer
      OR EXISTS(SELECT 1 FROM v2_public_projects WHERE user_id=$2 AND kind=$3 AND project_id=$4)
      OR EXISTS(SELECT 1 FROM v2_project_access WHERE viewer_id=$1 AND owner_id=$2 AND kind=$3 AND project_id=$4)
      OR EXISTS(SELECT 1 FROM v2_project_collaborators WHERE user_id=$1 AND owner_id=$2 AND kind=$3 AND project_id=$4))`,[user.id,owner,kind,id]);
    if(!allowed.rowCount)return ownerResult(403,{error:'Access required'});
    await db.query('INSERT INTO v2_public_saves(user_id,owner_id,kind,project_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[user.id,owner,kind,id]);
   }else{
    await db.query('DELETE FROM v2_public_saves WHERE user_id=$1 AND owner_id=$2 AND kind=$3 AND project_id=$4',[user.id,owner,kind,id]);
   }
   return ownerResult(200,{ok:true,saved:req.method==='POST'});
  });
  send(res,response.status,response.data);return true;
 }
 send(res,404,{error:'Not found'});return true;
}
