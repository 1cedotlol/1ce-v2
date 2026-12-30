// T221: the dashboard of a signed-in person about their own links and projects.
// Contract: docs/user-dashboard-api.md. Session only, read only, own data only.
//   GET /api/dashboard?days=7|30|90       numbers, one row per day, busiest projects
//   GET /api/dashboard/activity           every event, newest first, with a cursor
//   GET /api/dashboard/activity/:id       one event, such as from a notification
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {sendJson as send} from './http.js';
import {decodeEvent,eventSql} from './project-sharing.js';

type SessionUserV2=(req:IncomingMessage)=>Promise<{id:number}|null>;
type RowV2=Record<string,unknown>;
// The same local day as the admin panel (admin-panel.ts).
const TIME_ZONE='America/Sao_Paulo';
const MAX_PROJECTS=20,PAGE=20,MAX_PAGE=50;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const eventId=/^[1-9]\d{0,17}$/;
const eventTypes=['open','play','download','comment','upload'];

/** Events of $1's projects by anyone else, as in the bell. */
const ownEvents='e.owner_id=$1 AND e.viewer_id IS DISTINCT FROM $1';
/** First moment of the local day that is `back` days before today. */
const dayStart=(back:string)=>`((now() AT TIME ZONE '${TIME_ZONE}')::date-(${back}))::timestamp AT TIME ZONE '${TIME_ZONE}'`;
const counts=`count(*) FILTER (WHERE e.event='open')::int AS opens,count(*) FILTER (WHERE e.event='play')::int AS plays,
   count(*) FILTER (WHERE e.event='download')::int AS downloads,count(*) FILTER (WHERE e.event='comment')::int AS comments,
   count(*) FILTER (WHERE e.event='upload')::int AS uploads`;
const number=(value:unknown):number=>Number(value??0);
const sum=(rows:RowV2[],field:string)=>rows.reduce((total,row)=>total+number(row[field]),0);

function totalsOf(rows:RowV2[],contacts:unknown){
 const plays=sum(rows,'plays');
 return {opens:sum(rows,'opens'),plays,
  // Null: there were plays, but none has a measured time (before T198).
  listenedSeconds:plays&&rows.every(row=>row.listened==null)?null:sum(rows,'listened'),
  downloads:sum(rows,'downloads'),comments:sum(rows,'comments'),uploads:sum(rows,'uploads'),contacts:number(contacts)};
}

async function dashboard(db:QueryableV2,owner:number,days:number){
 // Two periods of $2 local days, one row per day: the last $2 rows are the current one.
 const [byDay,contacts,projects]=[
  (await db.query(`WITH counted AS (SELECT (e.created_at AT TIME ZONE '${TIME_ZONE}')::date AS day,${counts},sum(e.listened) AS listened
    FROM v2_share_events e WHERE ${ownEvents} AND e.created_at>=${dayStart('2*$2::int-1')} GROUP BY 1)
   SELECT to_char(d.day,'YYYY-MM-DD') AS date,c.opens,c.plays,c.downloads,c.comments,c.uploads,c.listened
   FROM (SELECT (now() AT TIME ZONE '${TIME_ZONE}')::date-back AS day FROM generate_series(0,2*$2::int-1) AS back) d
   LEFT JOIN counted c ON c.day=d.day ORDER BY d.day`,[owner,days])).rows,
  (await db.query(`SELECT count(*) FILTER (WHERE created_at>=${dayStart('$2::int-1')})::int AS current,
    count(*) FILTER (WHERE created_at<${dayStart('$2::int-1')})::int AS previous
   FROM v2_share_contacts WHERE owner_id=$1 AND created_at>=${dayStart('2*$2::int-1')}`,[owner,days])).rows[0]??{},
  // Projects in the trash have no settings to change, so they are only in the totals.
  (await db.query(`SELECT a.*,COALESCE(pk.title,b.title) AS title,COALESCE(s.link_active,true) AS active,COALESCE(s.notify,true) AS notify
   FROM (SELECT e.kind,e.project_id,count(*) AS events,max(e.created_at) AS last_at,${counts}
    FROM v2_share_events e WHERE ${ownEvents} AND e.created_at>=${dayStart('$2::int-1')} GROUP BY e.kind,e.project_id) a
   LEFT JOIN library_packs pk ON a.kind='pack' AND pk.id=a.project_id AND pk.user_id=$1 AND pk.deleted_at IS NULL
   LEFT JOIN library_beats b ON a.kind='beat' AND b.id=a.project_id AND b.user_id=$1 AND b.deleted_at IS NULL
   LEFT JOIN v2_project_share_settings s ON s.owner_id=$1 AND s.kind=a.kind AND s.project_id=a.project_id
   WHERE COALESCE(pk.id,b.id) IS NOT NULL ORDER BY a.events DESC,a.last_at DESC,a.project_id LIMIT ${MAX_PROJECTS}`,[owner,days])).rows
 ];
 const current=byDay.slice(days);
 return {days,timeZone:TIME_ZONE,
  totals:totalsOf(current,contacts.current),previous:totalsOf(byDay.slice(0,days),contacts.previous),
  daily:current.map(row=>({date:String(row.date),opens:number(row.opens),plays:number(row.plays),downloads:number(row.downloads)})),
  projects:projects.map(row=>({kind:String(row.kind),id:String(row.project_id),title:String(row.title),active:row.active===true,notify:row.notify===true,
   opens:number(row.opens),plays:number(row.plays),downloads:number(row.downloads),comments:number(row.comments),uploads:number(row.uploads),lastAt:row.last_at}))};
}

type ActivityQueryV2={type:string|null;kind:string|null;projectId:string|null;before:[string,string]|null;limit:number};
/** The filters of a page, or the reason they are not valid. */
export function parseActivityQueryV2(search:URLSearchParams):ActivityQueryV2|string{
 const type=search.get('type')||null,kind=search.get('kind')||null,projectId=search.get('projectId')||null;
 const cursor=search.get('cursor')||null,limit=search.get('limit')||String(PAGE);
 if(type&&!eventTypes.includes(type))return 'type must be open, play, download, comment or upload';
 if(kind&&kind!=='beat'&&kind!=='pack')return 'kind must be beat or pack';
 if(projectId&&(!kind||!uuid.test(projectId)))return 'projectId must be a project id, together with kind';
 if(!/^\d{1,2}$/.test(limit)||Number(limit)<1||Number(limit)>MAX_PAGE)return `limit must be from 1 to ${MAX_PAGE}`;
 const place=cursor===null?null:/^(\d{1,16})\.([1-9]\d{0,17})$/.exec(cursor);
 if(cursor!==null&&!place)return 'Invalid cursor';
 return {type,kind,projectId:projectId?.toLowerCase()??null,before:place?[place[1],place[2]]:null,limit:Number(limit)};
}

async function activity(db:QueryableV2,owner:number,query:ActivityQueryV2){
 const args:unknown[]=[owner],where=[ownEvents];
 const arg=(value:unknown)=>'$'+args.push(value);
 if(query.type)where.push(`e.event=${arg(query.type)}`);
 if(query.kind)where.push(`e.kind=${arg(query.kind)}`);
 if(query.projectId)where.push(`e.project_id=${arg(query.projectId)}::uuid`);
 // The cursor is the last item's time in microseconds and its id: a JS Date would drop the microseconds.
 if(query.before)where.push(`(e.created_at,e.id)<(timestamptz 'epoch'+${arg(query.before[0])}::bigint*interval '1 microsecond',${arg(query.before[1])}::bigint)`);
 // The page is cut first, and LIMIT 1 keeps the lookup of titles and names per item: without
 // it the planner flattens the joins and reads the events of every account.
 const rows=(await db.query(`WITH page AS (SELECT e.id,(extract(epoch FROM e.created_at)*1000000)::bigint AS at FROM v2_share_events e
   WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC,e.id DESC LIMIT ${query.limit+1})
  SELECT item.*,page.at FROM page JOIN LATERAL (${eventSql} WHERE e.id=page.id LIMIT 1) item ON true ORDER BY page.at DESC,page.id DESC`,args)).rows;
 const shown=rows.slice(0,query.limit),last=shown[shown.length-1];
 return {items:shown.map(decodeEvent),nextCursor:rows.length>query.limit?`${last.at}.${last.id}`:null};
}

export async function handleUserDashboardV2(req:IncomingMessage,res:ServerResponse,pathname:string,pool:QueryableV2,sessionUser:SessionUserV2):Promise<boolean>{
 const parts=pathname.split('/').filter(Boolean);
 if(parts[0]!=='api'||parts[1]!=='dashboard')return false;
 const user=await sessionUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return true;}
 if(parts.length>4||parts.length>2&&parts[2]!=='activity'){send(res,404,{error:'Not found'});return true;}
 if(req.method!=='GET'){send(res,405,{error:'Method not allowed'});return true;}
 const owner=Number(user.id),search=new URL(req.url||'/','http://localhost').searchParams;
 if(parts.length===2){
  const days=search.get('days')||'30';
  if(!['7','30','90'].includes(days)){send(res,400,{error:'days must be 7, 30 or 90'});return true;}
  send(res,200,await dashboard(pool,owner,Number(days)));return true;
 }
 if(parts.length===3){
  const query=parseActivityQueryV2(search);
  if(typeof query==='string')send(res,400,{error:query});
  else send(res,200,await activity(pool,owner,query));
  return true;
 }
 // Missing, deleted and someone else's event answer the same.
 const row=eventId.test(parts[3])?(await pool.query(`${eventSql} WHERE e.id=$2::bigint AND ${ownEvents}`,[owner,parts[3]])).rows[0]:undefined;
 if(row)send(res,200,{item:decodeEvent(row)});
 else send(res,404,{error:'Activity not found'});
 return true;
}
