// T231: the admin's sheet of one account, and the rest of each of its lists.
//  GET /api/admin/users/:id
//  GET /api/admin/users/:id/beats | /packs | /links | /invited | /activity  ?limit=&before=
// Contract: docs/admin-api.md. The caller has already checked admin and second step.
// Read-only: names, dates, counts and sizes. Never a file, a link address or its hash,
// an invite code, an IP, or anything about the people who received a link.
import type {ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {ADMIN_TIME_ZONE_V2,accountColumnsV2,accountFromV2,accountRowsSqlV2,accountRowV2,beatFromPortalV2,countedFileSqlV2,packFromPortalV2,personV2,quotaSqlV2,type IsAdminV2} from './admin-accounts.js';
import {sendJson as send} from './http.js';

type RowV2=Record<string,unknown>;
type CursorV2={micros:string;skip:number};
const SHEET_ITEMS=10;

/**
 * `next` is "<microseconds>.<rows already shown with that date>". Rows saved together
 * share their date, and the only other key of a share link is the hash of its token,
 * which must not leave the server; counting the rows needs neither.
 */
export function adminCursorV2(text:string):CursorV2|null{
 const found=/^(\d{1,16})\.(\d{1,5})$/.exec(text);
 return found?{micros:found[1],skip:Number(found[2])}:null;
}
export function adminNextV2(rows:RowV2[],limit:number,cursor:CursorV2|null):string|null{
 if(rows.length<=limit)return null;
 const shown=rows.slice(0,limit),micros=String(shown[limit-1].micros);
 return micros+'.'+(shown.filter(row=>String(row.micros)===micros).length+(cursor?.micros===micros?cursor.skip:0));
}

// $1 account, $2 date of the cursor, $3 rows to skip, $4 rows to read.
const until=(at:string)=>`($2::bigint IS NULL OR ${at}<=timestamptz 'epoch'+$2::bigint*interval '1 microsecond')`;
const cut=(rows:string)=>`page AS (SELECT *,(extract(epoch FROM at)*1000000)::bigint AS micros FROM (${rows}) listed
  WHERE ${until('at')} ORDER BY at DESC,key DESC OFFSET $3::int LIMIT $4::int)`;
const title=(kind:string,id:string)=>`CASE ${kind} WHEN 'beat' THEN (SELECT t.title FROM library_beats t WHERE t.id=${id} AND t.user_id=$1) WHEN 'pack' THEN (SELECT t.title FROM library_packs t WHERE t.id=${id} AND t.user_id=$1) END`;
// Each source is cut to what the page can need before they are merged.
const action=(rank:number,type:string,from:string,at:string,key:string,label='NULL::text',kind='NULL::text',project='NULL::uuid')=>
 `(SELECT '${type}' AS type,${at} AS at,(${rank}||':'||${key}) COLLATE "C" AS key,${label} AS title,${kind} AS kind,${project} AS project_id FROM ${from} AND ${until(at)} ORDER BY ${at} DESC,${key} COLLATE "C" DESC LIMIT $3::int+$4::int)`;
const actions=[
 action(1,'web_sign_in','account_sessions x WHERE x.user_id=$1','x.created_at','x.id::text'),
 action(2,'desktop_sign_in','account_desktop_sessions x WHERE x.user_id=$1','x.created_at','x.id::text'),
 action(3,'beat_added',`library_beats x WHERE x.user_id=$1 AND NOT ${beatFromPortalV2('x')}`,'x.created_at','x.id::text','x.title',"'beat'",'x.id'),
 action(4,'pack_created',`library_packs x WHERE x.user_id=$1 AND NOT ${packFromPortalV2('x')}`,'x.created_at','x.id::text','x.title',"'pack'",'x.id'),
 action(5,'link_created','v2_project_share_links x WHERE x.owner_id=$1','x.created_at','x.token_hash','NULL::text','x.kind','x.project_id'),
 action(6,'post_created','v2_publication_jobs x WHERE x.user_id=$1','x.created_at','x.id::text','x.title'),
 action(7,'app_used','account_mcp_activity x WHERE x.user_id=$1','x.created_at','x.id::text','x.app_name')
].join(' UNION ALL ');

type ListV2={count:string|null;rows:string;item:(row:RowV2)=>unknown};
const size=(value:unknown)=>value==null?null:Number(value);
const lists:Record<string,ListV2>={
 beats:{count:'SELECT count(*) FROM library_beats WHERE user_id=$1 AND deleted_at IS NULL',
  rows:`WITH ${cut('SELECT id,title,track_type,audio_file_id,stems_file_id,created_at AS at,id AS key FROM library_beats WHERE user_id=$1 AND deleted_at IS NULL')}
   SELECT p.id,p.title,p.track_type,p.at,p.micros,${beatFromPortalV2('p')} AS from_portal,
    (SELECT byte_size FROM library_files WHERE id=p.audio_file_id) AS audio_bytes,(SELECT byte_size FROM library_files WHERE id=p.stems_file_id) AS stems_bytes
   FROM page p ORDER BY p.at DESC,p.key DESC`,
  item:row=>({id:row.id,title:row.title,type:row.track_type,createdAt:row.at,fromPortal:row.from_portal,audioBytes:size(row.audio_bytes),stemsBytes:size(row.stems_bytes)})},
 packs:{count:'SELECT count(*) FROM library_packs WHERE user_id=$1 AND deleted_at IS NULL',
  rows:`WITH ${cut('SELECT id,user_id,title,created_at AS at,id AS key FROM library_packs WHERE user_id=$1 AND deleted_at IS NULL')}
   SELECT p.id,p.title,p.at,p.micros,${packFromPortalV2('p')} AS from_portal,
    (SELECT count(*) FROM library_pack_beats pb JOIN library_beats b ON b.id=pb.beat_id AND b.deleted_at IS NULL WHERE pb.pack_id=p.id)::int AS beats
   FROM page p ORDER BY p.at DESC,p.key DESC`,
  item:row=>({id:row.id,title:row.title,createdAt:row.at,fromPortal:row.from_portal,beats:row.beats})},
 links:{count:'SELECT count(*) FROM (SELECT 1 FROM v2_project_share_links WHERE owner_id=$1 GROUP BY kind,project_id) shared',
  rows:`WITH ${cut("SELECT kind,project_id,count(*)::int AS links,max(created_at) AS at,kind||':'||project_id AS key FROM v2_project_share_links WHERE owner_id=$1 GROUP BY kind,project_id")}
   SELECT p.kind,p.project_id,p.links,p.at,p.micros,${title('p.kind','p.project_id')} AS title,
    COALESCE((SELECT s.link_active FROM v2_project_share_settings s WHERE s.owner_id=$1 AND s.kind=p.kind AND s.project_id=p.project_id),true) AS active,
    (SELECT count(*) FROM v2_share_events e WHERE e.owner_id=$1 AND e.kind=p.kind AND e.project_id=p.project_id AND e.event='open')::int AS opens
   FROM page p ORDER BY p.at DESC,p.key DESC`,
  item:row=>({kind:row.kind,projectId:row.project_id,title:row.title??null,links:row.links,lastLinkAt:row.at,active:row.active,opens:row.opens})},
 invited:{count:'SELECT count(*) FROM v2_beta_invites WHERE invited_by=$1',
  rows:`WITH ${cut('SELECT name,email,status,decided_at,COALESCE(decided_at,created_at) AS at,id AS key FROM v2_beta_invites WHERE invited_by=$1')}
   SELECT p.name,p.status,p.decided_at,p.at,p.micros,u.id AS user_id FROM page p LEFT JOIN account_users u ON lower(u.email)=p.email ORDER BY p.at DESC,p.key DESC`,
  item:row=>({name:row.name,invitedAt:row.decided_at??null,status:row.status,joined:row.user_id!=null,userId:size(row.user_id)})},
 activity:{count:null,
  rows:`WITH ${cut(actions)}
   SELECT p.type,p.at,p.micros,CASE p.type WHEN 'link_created' THEN ${title('p.kind','p.project_id')} ELSE p.title END AS title,p.kind,p.project_id
   FROM page p ORDER BY p.at DESC,p.key DESC`,
  item:row=>({type:row.type,at:row.at,title:row.title??null,kind:row.kind??null,projectId:row.project_id??null})}
};

async function listPage(db:QueryableV2,id:number,list:ListV2,total:unknown,limit:number,cursor:CursorV2|null){
 const rows=(await db.query(list.rows,[id,cursor?.micros??null,cursor?.skip??0,limit+1])).rows;
 return {total:size(total),limit,next:adminNextV2(rows,limit,cursor),items:rows.slice(0,limit).map(list.item)};
}

async function sheet(db:QueryableV2,id:number,isAdmin:IsAdminV2){
 const row=(await db.query(`WITH ${accountRowsSqlV2(`SELECT ${accountColumnsV2} ${accountFromV2} WHERE u.id=$1`)}`,[id])).rows[0];
 if(!row)return null;
 const others=(event:string)=>`(SELECT count(*) FROM v2_share_events WHERE owner_id=$1 AND event='${event}' AND viewer_id IS DISTINCT FROM owner_id)::int`;
 const counts=Object.entries(lists).filter(([,list])=>list.count).map(([name,list])=>`(${list.count})::int AS total_${name}`).join(',');
 const more=(await db.query(`SELECT files.bytes,files.n AS files,(SELECT COALESCE(sum(byte_size),0) FROM library_public_mp3s WHERE user_id=$1)::text AS mp3_bytes,${quotaSqlV2('$1')}::text AS quota,
   ${others('play')} AS plays,${others('download')} AS downloads,${others('comment')} AS comments,
   (SELECT count(*) FROM v2_publication_jobs WHERE user_id=$1)::int AS posts,
   (SELECT count(*) FROM library_beats WHERE user_id=$1 AND deleted_at IS NOT NULL)::int AS trash_beats,
   (SELECT count(*) FROM library_packs WHERE user_id=$1 AND deleted_at IS NOT NULL)::int AS trash_packs,
   ${counts},inviter.id AS user_id,inviter.name,inviter.username,inviter.email
  FROM (SELECT COALESCE(sum(byte_size),0)::text AS bytes,count(*)::int AS n FROM library_files WHERE user_id=$1 AND ${countedFileSqlV2}) files
  LEFT JOIN account_users inviter ON inviter.id=(SELECT i.invited_by FROM v2_beta_invites i JOIN account_users me ON me.id=$1 AND lower(me.email)=i.email)`,[id])).rows[0];
 const pages:Record<string,unknown>={};
 for(const [name,list] of Object.entries(lists))pages[name]=await listPage(db,id,list,more['total_'+name],SHEET_ITEMS,null);
 return {generatedAt:new Date().toISOString(),timeZone:ADMIN_TIME_ZONE_V2,user:accountRowV2(row,isAdmin),invitedBy:personV2(more),
  lastUse:{at:row.last_active_at??null,webSignIn:row.web_sign_in??null,desktop:row.desktop??null,apiKey:row.api_key??null,connectedApp:row.connected_app??null,action:row.action??null},
  storage:{usedBytes:Number(more.bytes),quotaBytes:size(more.quota),files:more.files,publicMp3Bytes:Number(more.mp3_bytes)},
  totals:{sharedProjects:more.total_links,plays:more.plays,downloads:more.downloads,comments:more.comments,posts:more.posts,invited:more.total_invited,
   trash:{beats:more.trash_beats,packs:more.trash_packs}},...pages};
}

/** `route` is what follows /users/. False when it is not one of these routes: the caller's plain 404. */
export async function handleAdminUserV2(res:ServerResponse,route:string[],params:URLSearchParams,db:QueryableV2,isAdmin:IsAdminV2):Promise<boolean>{
 const [userId,name]=route,list=name!==undefined&&Object.hasOwn(lists,name)?lists[name]:null;
 if(route.length>2||!/^\d{1,9}$/.test(userId)||(route.length===2&&!list))return false;
 const id=Number(userId),missing=()=>send(res,404,{error:'Account not found',code:'account_not_found'});
 if(!list){
  const out=await sheet(db,id,isAdmin);
  if(out)send(res,200,out);else missing();
  return true;
 }
 const limit=params.get('limit')??'50',before=params.get('before')||null,cursor=before?adminCursorV2(before):null;
 if(!/^\d{1,3}$/.test(limit)||Number(limit)<1||Number(limit)>100||(before&&!cursor)){send(res,400,{error:'Invalid page'});return true;}
 const account=(await db.query(`SELECT ${list.count?`(${list.count})::int`:'NULL'} AS total FROM account_users WHERE id=$1`,[id])).rows[0];
 if(!account)missing();
 else send(res,200,await listPage(db,id,list,account.total,Number(limit),cursor));
 return true;
}
