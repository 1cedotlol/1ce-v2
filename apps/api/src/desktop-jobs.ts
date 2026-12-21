// T169: a connected app (Claude, ChatGPT) asks 1CE Desktop to export FL Studio
// projects with its hidden export and upload them to the library, instead of
// driving FL Studio on screen.
//  Desktop routes (a Desktop access token dsk_a_ only; never a cookie or an Origin):
//   PUT  /api/desktop/agent             {acceptsExports,appVersion?,projects?} publishes what this Desktop can export
//   POST /api/desktop/jobs/next         -> {job|null,pollAfterSeconds}: the running job again (resumed) or the oldest queued one
//   POST /api/desktop/jobs/:id/progress {stage?,message?,done?,total?} -> {ok,cancelRequested}
//   POST /api/desktop/jobs/:id/finish   {status,results,error?} -> {ok}
//  MCP helpers (mcp-server.ts): list the projects, create, read and cancel a request.
// A project is an opaque key chosen by the Desktop, its name and folder name: never a local path.
import {createHash,randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {readJsonObject,sendJson as send} from './http.js';
import {DESKTOP_ROUTE_FORBIDDEN_V2,DESKTOP_SESSION_EXPIRED_V2} from './desktop-login.js';

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type RowV2=Record<string,unknown>;
type ProjectInV2={key:string;name:string;folder:string|null;bpm:number|null;modified_at:string|null;has_audio:boolean};
export type DesktopJobConnectionV2={userId:number;connectionId:string;appName:string};
export type DesktopExportFormatV2='wav'|'mp3'|'both';

/** A Desktop is open when it asked for work in the last 90 s (it polls about every 5 s). */
export const DESKTOP_ONLINE_SECONDS_V2=90;
export const DESKTOP_JOB_MAX_PROJECTS_V2=50;
export const DESKTOP_PROJECT_KEY_V2=/^[A-Za-z0-9_-]{8,64}$/;
const POLL_SECONDS=5;
const QUEUED_MINUTES=10;
const STALE_RUNNING_MINUTES=30;
const MAX_PROJECTS=2000;
const MAX_ACTIVE_JOBS=3;
const REQUESTS_PER_MINUTE=120;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCESS=/^dsk_a_[A-Za-z0-9_-]{43}$/;

const AGENT_REQUIRED={error:'Publish this 1CE Desktop first (PUT /api/desktop/agent).',code:'desktop_agent_required'};
const JOB_NOT_FOUND={error:'Export request not found or no longer running.',code:'desktop_job_not_found'};
const EXPORTS_OFF='1CE Desktop turned off exports from connected apps.';
const NOT_PICKED_UP='1CE Desktop did not pick up this request in time. Make sure 1CE Desktop is open and signed in.';
const STOPPED='1CE Desktop stopped reporting progress.';
const CANCELLED='Cancelled by the connected app.';
const NO_DESKTOP='1CE Desktop is not connected to this account yet. Ask the user to open 1CE Desktop on their computer, sign in and keep it open.';

/** Thrown by the MCP helpers with a message the connected app can show. */
export class DesktopJobErrorV2 extends Error {}

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const iso=(value:unknown)=>{
 if(value===null||value===undefined)return null;
 const date=value instanceof Date?value:new Date(String(value));
 return Number.isFinite(date.getTime())?date.toISOString():null;
};
const isRecord=(value:unknown):value is RowV2=>value!==null&&typeof value==='object'&&!Array.isArray(value);
/** One line of plain text, cut by code point (never half a character). */
function clean(value:string,max:number):string{
 return Array.from(value.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim()).slice(0,max).join('').trim();
}

function parseProjects(value:unknown):ProjectInV2[]|string{
 if(!Array.isArray(value)||value.length>MAX_PROJECTS)return `projects must be a list of at most ${MAX_PROJECTS} items.`;
 const out:ProjectInV2[]=[];const seen=new Set<string>();
 for(const item of value){
  if(!isRecord(item))return 'Each project needs a key and a name.';
  const key=item.key;
  if(typeof key!=='string'||!DESKTOP_PROJECT_KEY_V2.test(key))return 'Each project key must be 8-64 letters, digits, _ or -.';
  if(seen.has(key))return 'projects contains the same key twice.';
  seen.add(key);
  if(typeof item.name!=='string')return 'Each project needs a name.';
  const name=clean(item.name,180);
  if(!name)return 'Each project needs a name.';
  let folder:string|null=null;
  if(item.folder!==undefined&&item.folder!==null){
   if(typeof item.folder!=='string')return 'folder must be a string.';
   folder=clean(item.folder,180)||null;
  }
  // A name and a folder name, never a path.
  if(/[\\/]/.test(name)||(folder&&/[\\/]/.test(folder)))return 'Send project and folder names, never paths.';
  let bpm:number|null=null;
  if(item.bpm!==undefined&&item.bpm!==null){
   if(typeof item.bpm!=='number'||!Number.isFinite(item.bpm)||item.bpm<=0||item.bpm>=1000)return 'bpm must be a number between 0 and 1000.';
   bpm=Math.round(item.bpm*100)/100;
  }
  let modified:string|null=null;
  if(item.modifiedAt!==undefined&&item.modifiedAt!==null){
   modified=typeof item.modifiedAt==='string'?iso(item.modifiedAt):null;
   if(!modified)return 'modifiedAt must be an ISO date.';
  }
  if(item.hasAudio!==undefined&&typeof item.hasAudio!=='boolean')return 'hasAudio must be true or false.';
  out.push({key,name,folder,bpm,modified_at:modified,has_audio:item.hasAudio===true});
 }
 return out;
}

/** Requests nobody picked up in 10 minutes expire; running ones silent for 30 minutes fail. */
export async function expireStaleDesktopJobsV2(pool:QueryableV2,owner:number){
 await pool.query(`UPDATE account_desktop_jobs SET status=CASE WHEN status='queued' THEN 'expired' ELSE 'failed' END,
   error=CASE WHEN status='queued' THEN $2::text ELSE $3::text END,finished_at=now(),updated_at=now()
  WHERE user_id=$1 AND ((status='queued' AND created_at<now()-$4::int*interval '1 minute')
   OR (status='running' AND updated_at<now()-$5::int*interval '1 minute'))`,
 [owner,NOT_PICKED_UP,STOPPED,QUEUED_MINUTES,STALE_RUNNING_MINUTES]);
}

// ---------- Desktop routes ----------
const DESKTOP_JOB_COLUMNS='j.id,j.kind,j.app_name,j.projects,j.format,j.stems,j.cancel_requested,j.created_at';
function desktopJobJson(row:RowV2,resumed:boolean){
 const projects=(Array.isArray(row.projects)?row.projects:[]).filter(isRecord).map(item=>({key:String(item.key),name:String(item.name)}));
 return {id:String(row.id),kind:String(row.kind),appName:String(row.app_name),projects,
  format:row.format===null||row.format===undefined?null:String(row.format),stems:typeof row.stems==='boolean'?row.stems:null,
  createdAt:iso(row.created_at),cancelRequested:row.cancel_requested===true,resumed};
}

async function publishAgent(req:IncomingMessage,res:ServerResponse,pool:TxPoolV2,owner:number,sessionId:string){
 const body=await readJsonObject(req,1048576);
 if(!body){send(res,400,{error:'Invalid request body.'});return;}
 if(typeof body.acceptsExports!=='boolean'){send(res,400,{error:'acceptsExports must be true or false.'});return;}
 const acceptsExports=body.acceptsExports;
 let appVersion:string|null=null;
 if(body.appVersion!==undefined&&body.appVersion!==null){
  if(typeof body.appVersion!=='string'||!/^[0-9A-Za-z.+_-]{1,40}$/.test(body.appVersion)){send(res,400,{error:'appVersion is invalid.'});return;}
  appVersion=body.appVersion;
 }
 let projects:ProjectInV2[]|null=null;
 if(body.projects!==undefined){
  const parsed=parseProjects(body.projects);
  if(typeof parsed==='string'){send(res,400,{error:parsed});return;}
  projects=parsed;
 }
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query(`INSERT INTO account_desktop_agents(session_id,user_id,accepts_exports,app_version,projects_updated_at,last_seen_at)
   VALUES($1,$2,$3,$4,CASE WHEN $5::boolean THEN now() END,now())
   ON CONFLICT(session_id) DO UPDATE SET accepts_exports=EXCLUDED.accepts_exports,app_version=EXCLUDED.app_version,
    projects_updated_at=COALESCE(EXCLUDED.projects_updated_at,account_desktop_agents.projects_updated_at),last_seen_at=now()`,
  [sessionId,owner,acceptsExports,appVersion,projects!==null]);
  if(projects){
   await db.query('DELETE FROM account_desktop_projects WHERE session_id=$1',[sessionId]);
   if(projects.length)await db.query(`INSERT INTO account_desktop_projects(session_id,user_id,project_key,name,folder_name,bpm,modified_at,has_audio)
    SELECT $1,$2,p.key,p.name,p.folder,p.bpm,p.modified_at,p.has_audio
    FROM jsonb_to_recordset($3::jsonb) AS p(key text,name text,folder text,bpm numeric,modified_at timestamptz,has_audio boolean)`,
   [sessionId,owner,JSON.stringify(projects)]);
  }
  // Turning exports off cancels what is waiting and asks the running export to stop.
  if(!acceptsExports)await db.query(`UPDATE account_desktop_jobs SET cancel_requested=true,
    status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END,
    error=CASE WHEN status='queued' THEN $2::text ELSE error END,
    finished_at=CASE WHEN status='queued' THEN now() ELSE finished_at END,
    updated_at=CASE WHEN status='queued' THEN now() ELSE updated_at END
   WHERE session_id=$1 AND status IN ('queued','running')`,[sessionId,EXPORTS_OFF]);
  await db.query('COMMIT');
 }catch(error){try{await db.query('ROLLBACK');}catch{}throw error;}
 finally{db.release();}
 send(res,200,{ok:true,pollAfterSeconds:POLL_SECONDS});
}

async function nextJob(res:ServerResponse,pool:QueryableV2,owner:number,sessionId:string){
 const agent=(await pool.query('UPDATE account_desktop_agents SET last_seen_at=now() WHERE session_id=$1 AND user_id=$2 RETURNING accepts_exports',[sessionId,owner])).rows[0];
 if(!agent){send(res,409,AGENT_REQUIRED);return;}
 await expireStaleDesktopJobsV2(pool,owner);
 // A Desktop that restarts gets its running job again: it continues it or finishes it as failed.
 let resumed=true;
 let row=(await pool.query(`SELECT ${DESKTOP_JOB_COLUMNS} FROM account_desktop_jobs j WHERE j.session_id=$1 AND j.status='running' ORDER BY j.claimed_at LIMIT 1`,[sessionId])).rows[0];
 if(!row&&agent.accepts_exports===true){
  resumed=false;
  row=(await pool.query(`UPDATE account_desktop_jobs j SET status='running',claimed_at=now(),updated_at=now()
   WHERE j.id=(SELECT q.id FROM account_desktop_jobs q WHERE q.session_id=$1 AND q.status='queued' ORDER BY q.created_at,q.id LIMIT 1 FOR UPDATE SKIP LOCKED)
    AND j.status='queued'
   RETURNING ${DESKTOP_JOB_COLUMNS}`,[sessionId])).rows[0];
 }
 send(res,200,{job:row?desktopJobJson(row,resumed):null,pollAfterSeconds:POLL_SECONDS});
}

function countArg(value:unknown):number|null|string{
 if(value===undefined||value===null)return null;
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>100000)return 'done and total must be whole numbers.';
 return value;
}

async function progress(req:IncomingMessage,res:ServerResponse,pool:QueryableV2,sessionId:string,jobId:string){
 const body=await readJsonObject(req,8192);
 if(!body){send(res,400,{error:'Invalid request body.'});return;}
 if((body.stage!==undefined&&body.stage!==null&&typeof body.stage!=='string')||(body.message!==undefined&&body.message!==null&&typeof body.message!=='string')){
  send(res,400,{error:'stage and message must be text.'});return;
 }
 const stage=typeof body.stage==='string'?clean(body.stage,40)||null:null;
 const message=typeof body.message==='string'?clean(body.message,200)||null:null;
 const done=countArg(body.done),total=countArg(body.total);
 if(typeof done==='string'||typeof total==='string'){send(res,400,{error:'done and total must be whole numbers.'});return;}
 const row=(await pool.query(`UPDATE account_desktop_jobs SET stage=COALESCE($3::text,stage),message=COALESCE($4::text,message),
   done_count=COALESCE($5::int,done_count),total_count=COALESCE($6::int,total_count),updated_at=now()
  WHERE id=$1 AND session_id=$2 AND status='running' RETURNING cancel_requested`,[jobId,sessionId,stage,message,done,total])).rows[0];
 if(!row){send(res,404,JOB_NOT_FOUND);return;}
 send(res,200,{ok:true,cancelRequested:row.cancel_requested===true});
}

async function finish(req:IncomingMessage,res:ServerResponse,pool:QueryableV2,owner:number,sessionId:string,jobId:string){
 const body=await readJsonObject(req,262144);
 if(!body){send(res,400,{error:'Invalid request body.'});return;}
 const status=body.status;
 if(status!=='done'&&status!=='failed'&&status!=='cancelled'){send(res,400,{error:'status must be done, failed or cancelled.'});return;}
 if(body.error!==undefined&&body.error!==null&&typeof body.error!=='string'){send(res,400,{error:'error must be text.'});return;}
 const error=typeof body.error==='string'?clean(body.error,300)||null:null;
 const job=(await pool.query("SELECT projects FROM account_desktop_jobs WHERE id=$1 AND session_id=$2 AND status='running'",[jobId,sessionId])).rows[0];
 if(!job){send(res,404,JOB_NOT_FOUND);return;}
 const keys=new Set((Array.isArray(job.projects)?job.projects:[]).filter(isRecord).map(item=>String(item.key)));
 const rawResults=body.results===undefined||body.results===null?[]:body.results;
 if(!Array.isArray(rawResults)||rawResults.length>keys.size){send(res,400,{error:'results must list the projects of this request.'});return;}
 const results:Array<{key:string;status:string;beatId:string|null;error:string|null}>=[];const seen=new Set<string>();
 for(const item of rawResults){
  if(!isRecord(item)||typeof item.key!=='string'||!keys.has(item.key)||seen.has(item.key)){send(res,400,{error:'Each result needs a project key of this request, once.'});return;}
  if(item.status!=='uploaded'&&item.status!=='failed'&&item.status!=='skipped'){send(res,400,{error:'Each result status must be uploaded, failed or skipped.'});return;}
  const beatId=typeof item.beatId==='string'&&UUID.test(item.beatId)?item.beatId.toLowerCase():null;
  if(item.status==='uploaded'&&!beatId){send(res,400,{error:'An uploaded result needs the beatId.'});return;}
  if(item.beatId!==undefined&&item.beatId!==null&&!beatId){send(res,400,{error:'beatId must be a UUID.'});return;}
  if(item.error!==undefined&&item.error!==null&&typeof item.error!=='string'){send(res,400,{error:'error must be text.'});return;}
  seen.add(item.key);
  results.push({key:item.key,status:item.status,beatId,error:typeof item.error==='string'?clean(item.error,200)||null:null});
 }
 const beatIds=[...new Set(results.map(item=>item.beatId).filter((id):id is string=>id!==null))];
 if(beatIds.length){
  const found=Number((await pool.query('SELECT count(*)::int AS n FROM library_beats WHERE user_id=$1 AND deleted_at IS NULL AND id=ANY($2::uuid[])',[owner,beatIds])).rows[0]?.n||0);
  if(found!==beatIds.length){send(res,400,{error:'beatId must be a beat in this library.'});return;}
 }
 const uploaded=results.filter(item=>item.status==='uploaded').length;
 const row=(await pool.query(`UPDATE account_desktop_jobs SET status=$3,results=$4::jsonb,error=$5::text,done_count=GREATEST(done_count,$6::int),finished_at=now(),updated_at=now()
  WHERE id=$1 AND session_id=$2 AND status='running' RETURNING connection_id,app_name,total_count`,
 [jobId,sessionId,status,JSON.stringify(results),error,uploaded])).rows[0];
 if(!row){send(res,404,JOB_NOT_FOUND);return;}
 const total=Math.max(keys.size,Number(row.total_count)||0);
 const summary=status==='done'?`1CE Desktop uploaded ${uploaded} of ${total} project${total===1?'':'s'}`
  :status==='cancelled'?'1CE Desktop export cancelled':'1CE Desktop export failed';
 await pool.query('INSERT INTO account_mcp_activity(user_id,connection_id,app_name,tool,summary,item_count) VALUES($1,$2,$3,$4,$5,$6)',
  [owner,row.connection_id??null,String(row.app_name),'export_and_upload',summary,uploaded]);
 send(res,200,{ok:true});
}

/**
 * The Desktop routes. `desktopUserId` is the account of a live Desktop access
 * token (server.ts), else null; `desktopToken` is that token, which names the session.
 */
export async function handleDesktopJobsV2(
 req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,desktopUserId:number|null,desktopToken:string|null
):Promise<boolean>{
 const agentRoute=pathname==='/api/desktop/agent';
 const jobsRoute=pathname==='/api/desktop/jobs'||pathname.startsWith('/api/desktop/jobs/');
 if(!agentRoute&&!jobsRoute)return false;
 if(!desktopUserId||!desktopToken||!ACCESS.test(desktopToken)){
  const browser=Boolean(req.headers.cookie||req.headers.origin);
  send(res,browser?403:401,browser?DESKTOP_ROUTE_FORBIDDEN_V2:DESKTOP_SESSION_EXPIRED_V2);return true;
 }
 const owner=desktopUserId;
 const session=(await pool.query(`SELECT s.id FROM account_desktop_access_tokens a JOIN account_desktop_sessions s ON s.id=a.session_id
  WHERE a.token_hash=$1 AND a.expires_at>now() AND s.expires_at>now() AND s.user_id=$2`,[hash(desktopToken),owner])).rows[0];
 if(!session){send(res,401,DESKTOP_SESSION_EXPIRED_V2);return true;}
 const sessionId=String(session.id);
 if(await rateLimitExceeded(pool,'desktop-jobs',sessionId,REQUESTS_PER_MINUTE,1)){
  send(res,429,{error:'Too many requests. Wait a minute.'},{'Retry-After':'60'});return true;
 }
 const method=req.method||'GET';
 const only=(allowed:string)=>{if(method===allowed)return true;send(res,405,{error:'Method not allowed'});return false;};
 let match:RegExpExecArray|null;
 if(agentRoute){if(only('PUT'))await publishAgent(req,res,pool,owner,sessionId);}
 else if(pathname==='/api/desktop/jobs/next'){if(only('POST'))await nextJob(res,pool,owner,sessionId);}
 else if((match=/^\/api\/desktop\/jobs\/([^/]+)\/(progress|finish)$/.exec(pathname))){
  if(!only('POST'))return true;
  if(!UUID.test(match[1])){send(res,404,JOB_NOT_FOUND);return true;}
  const jobId=match[1].toLowerCase();
  if(match[2]==='progress')await progress(req,res,pool,sessionId,jobId);
  else await finish(req,res,pool,owner,sessionId,jobId);
 }
 else send(res,404,{error:'Not found'});
 return true;
}

// ---------- MCP helpers ----------
const NEXT_STEP:Record<string,string>={
 queued:'Waiting for 1CE Desktop to pick up the request. Check again in a few seconds with get_desktop_job.',
 running:'1CE Desktop is exporting in the background with its hidden export. Check again in about 15 seconds with get_desktop_job. Do not open FL Studio or control the screen.',
 done:'Finished. The uploaded beats are in the 1CE library (see results).',
 failed:'The export failed. Tell the user the error; they can retry or check 1CE Desktop.',
 cancelled:'The request was cancelled.',
 expired:'1CE Desktop did not pick up the request. Ask the user to open 1CE Desktop and keep it signed in, then try again.'
};
const MCP_JOB_SELECT=`SELECT j.id,j.session_id,s.device_name,j.app_name,j.projects,j.format,j.stems,j.status,j.cancel_requested,j.stage,j.message,
  j.done_count,j.total_count,j.results,j.error,j.created_at,j.claimed_at,j.finished_at
 FROM account_desktop_jobs j LEFT JOIN account_desktop_sessions s ON s.id=j.session_id`;

function mcpJobJson(row:RowV2,webOrigin:string){
 const base=webOrigin.replace(/\/+$/,'');
 const projects=(Array.isArray(row.projects)?row.projects:[]).filter(isRecord).map(item=>({key:String(item.key),name:String(item.name)}));
 const names=new Map(projects.map(item=>[item.key,item.name]));
 const results=(Array.isArray(row.results)?row.results:[]).filter(isRecord).map(item=>{
  const beatId=typeof item.beatId==='string'?item.beatId:null;
  return {key:String(item.key),name:names.get(String(item.key))??null,status:String(item.status),beatId,
   url:beatId?`${base}/app/library?item=beat:${beatId}`:null,error:typeof item.error==='string'?item.error:null};
 });
 const status=String(row.status);
 return {jobId:String(row.id),status,device:{id:String(row.session_id),name:row.device_name==null?null:String(row.device_name)},
  requestedBy:String(row.app_name),projects,format:row.format==null?'Desktop settings':String(row.format),
  stems:typeof row.stems==='boolean'?row.stems:'Desktop settings',cancelRequested:row.cancel_requested===true,
  progress:{stage:row.stage??null,message:row.message??null,done:Number(row.done_count)||0,total:Number(row.total_count)||0},
  results,error:row.error??null,createdAt:iso(row.created_at),startedAt:iso(row.claimed_at),finishedAt:iso(row.finished_at),
  next:NEXT_STEP[status]??''};
}

/** The user's signed-in Desktops and the projects they can export (newest first). */
export async function listDesktopProjectsV2(pool:QueryableV2,owner:number,{query,deviceId,limit}:{query?:string;deviceId?:string;limit:number}){
 const devices=(await pool.query(`SELECT a.session_id,s.device_name,a.accepts_exports,a.app_version,a.last_seen_at,a.projects_updated_at,
   (a.last_seen_at>now()-$2::int*interval '1 second') AS online,
   (SELECT count(*)::int FROM account_desktop_projects p WHERE p.session_id=a.session_id) AS project_count
  FROM account_desktop_agents a JOIN account_desktop_sessions s ON s.id=a.session_id AND s.user_id=a.user_id AND s.expires_at>now()
  WHERE a.user_id=$1 ORDER BY a.last_seen_at DESC LIMIT 10`,[owner,DESKTOP_ONLINE_SECONDS_V2])).rows;
 const pattern=query?'%'+query.toLowerCase().replace(/[\\%_]/g,'\\$&')+'%':null;
 const rows=(await pool.query(`SELECT p.session_id,p.project_key,p.name,p.folder_name,p.bpm,p.modified_at,p.has_audio
  FROM account_desktop_projects p JOIN account_desktop_sessions s ON s.id=p.session_id AND s.user_id=p.user_id AND s.expires_at>now()
  WHERE p.user_id=$1 AND ($2::uuid IS NULL OR p.session_id=$2::uuid)
   AND ($3::text IS NULL OR lower(p.name) LIKE $3 ESCAPE '\\' OR lower(COALESCE(p.folder_name,'')) LIKE $3 ESCAPE '\\')
  ORDER BY p.modified_at DESC NULLS LAST,lower(p.name),p.project_key LIMIT $4`,[owner,deviceId??null,pattern,limit+1])).rows;
 const online=devices.filter(row=>row.online===true);
 const hint=!devices.length?NO_DESKTOP
  :!online.length?'1CE Desktop is not open right now. Ask the user to open 1CE Desktop on their computer and keep it signed in.'
  :!online.some(row=>row.accepts_exports===true)?'Exports from connected apps are turned off in 1CE Desktop. The user can turn them on in 1CE Desktop settings.'
  :'Use export_and_upload with these project keys. 1CE Desktop exports in the background with its hidden export.';
 return {
  devices:devices.map(row=>({id:String(row.session_id),name:String(row.device_name),online:row.online===true,acceptsExports:row.accepts_exports===true,
   appVersion:row.app_version??null,lastSeenAt:iso(row.last_seen_at),projectsUpdatedAt:iso(row.projects_updated_at),projectCount:Number(row.project_count)||0})),
  projects:rows.slice(0,limit).map(row=>({key:String(row.project_key),name:String(row.name),folder:row.folder_name??null,
   bpm:row.bpm==null?null:Number(row.bpm),modifiedAt:iso(row.modified_at),hasAudio:row.has_audio===true,deviceId:String(row.session_id)})),
  truncated:rows.length>limit,hint
 };
}

/** Queues an export and upload on the open Desktop that has every project. */
export async function createDesktopExportJobV2(pool:QueryableV2,connection:DesktopJobConnectionV2,webOrigin:string,
 {projectKeys,format,stems,deviceId}:{projectKeys:string[];format:DesktopExportFormatV2|null;stems:boolean|null;deviceId?:string}){
 const owner=connection.userId;
 await expireStaleDesktopJobsV2(pool,owner);
 const devices=(await pool.query(`SELECT a.session_id,s.device_name,a.accepts_exports,(a.last_seen_at>now()-$4::int*interval '1 second') AS online,
   (SELECT count(*)::int FROM account_desktop_projects p WHERE p.session_id=a.session_id AND p.project_key=ANY($2::text[])) AS matched
  FROM account_desktop_agents a JOIN account_desktop_sessions s ON s.id=a.session_id AND s.user_id=a.user_id AND s.expires_at>now()
  WHERE a.user_id=$1 AND ($3::uuid IS NULL OR a.session_id=$3::uuid) ORDER BY a.last_seen_at DESC`,
 [owner,projectKeys,deviceId??null,DESKTOP_ONLINE_SECONDS_V2])).rows;
 if(!devices.length)throw new DesktopJobErrorV2(deviceId?'That 1CE Desktop was not found. Call list_desktop_projects.':NO_DESKTOP);
 const withAll=devices.filter(row=>Number(row.matched)===projectKeys.length);
 if(!withAll.length)throw new DesktopJobErrorV2('Some project keys were not found on 1CE Desktop. Call list_desktop_projects for the current keys.');
 const device=withAll.find(row=>row.online===true&&row.accepts_exports===true)??withAll.find(row=>row.online===true)??withAll[0];
 if(device.online!==true)throw new DesktopJobErrorV2(`1CE Desktop is not open on "${String(device.device_name)}". Ask the user to open 1CE Desktop and keep it signed in, then try again.`);
 if(device.accepts_exports!==true)throw new DesktopJobErrorV2('Exports from connected apps are turned off in 1CE Desktop. The user can turn them on in 1CE Desktop settings.');
 const active=Number((await pool.query("SELECT count(*)::int AS n FROM account_desktop_jobs WHERE user_id=$1 AND status IN ('queued','running')",[owner])).rows[0]?.n||0);
 if(active>=MAX_ACTIVE_JOBS)throw new DesktopJobErrorV2(`1CE Desktop already has ${active} export requests in progress. Wait for one to finish (check with get_desktop_job).`);
 const sessionId=String(device.session_id);
 const names=new Map((await pool.query('SELECT project_key,name FROM account_desktop_projects WHERE session_id=$1 AND project_key=ANY($2::text[])',
  [sessionId,projectKeys])).rows.map(row=>[String(row.project_key),String(row.name)]));
 const projects=projectKeys.map(key=>({key,name:names.get(key)??key}));
 const id=randomUUID();
 await pool.query(`INSERT INTO account_desktop_jobs(id,user_id,session_id,connection_id,app_name,projects,format,stems,total_count)
  VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)`,
 [id,owner,sessionId,connection.connectionId,connection.appName,JSON.stringify(projects),format,stems,projects.length]);
 const job=await desktopJobV2(pool,owner,id,webOrigin);
 if(!job)throw new DesktopJobErrorV2('Unable to create the export request.');
 return job;
}

/** One request of this account, or null. */
export async function desktopJobV2(pool:QueryableV2,owner:number,jobId:string,webOrigin:string){
 await expireStaleDesktopJobsV2(pool,owner);
 const row=(await pool.query(`${MCP_JOB_SELECT} WHERE j.id=$1 AND j.user_id=$2`,[jobId,owner])).rows[0];
 return row?mcpJobJson(row,webOrigin):null;
}

/** The 10 latest requests of this account. */
export async function recentDesktopJobsV2(pool:QueryableV2,owner:number,webOrigin:string){
 await expireStaleDesktopJobsV2(pool,owner);
 return (await pool.query(`${MCP_JOB_SELECT} WHERE j.user_id=$1 ORDER BY j.created_at DESC,j.id LIMIT 10`,[owner])).rows.map(row=>mcpJobJson(row,webOrigin));
}

/** A waiting request is cancelled at once; a running one is asked to stop. Null when not found. */
export async function cancelDesktopJobV2(pool:QueryableV2,owner:number,jobId:string,webOrigin:string){
 await pool.query(`UPDATE account_desktop_jobs SET cancel_requested=true,
   status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END,
   error=CASE WHEN status='queued' THEN $3::text ELSE error END,
   finished_at=CASE WHEN status='queued' THEN now() ELSE finished_at END,
   updated_at=CASE WHEN status='queued' THEN now() ELSE updated_at END
  WHERE id=$1 AND user_id=$2 AND status IN ('queued','running')`,[jobId,owner,CANCELLED]);
 return desktopJobV2(pool,owner,jobId,webOrigin);
}
