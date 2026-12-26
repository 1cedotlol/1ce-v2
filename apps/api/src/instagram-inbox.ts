// T191: reads the account's own Instagram DMs for the Pitch tab. Read only.
//  GET /api/instagram/inbox/status              -> {available,connected,username,messagesGranted,expired}
//  GET /api/instagram/inbox/conversations?after -> {username,conversations:[...],next}
//  GET /api/instagram/inbox/conversations/:id   -> {id,updatedAt,participant,messages:[...]} oldest first
//  GET /api/instagram/inbox/people/:id          -> {id,photo} (T194; photo is a Meta link that expires, or null)
// For a web session or 1CE Desktop; API keys are refused (api-keys.ts).
// Messages pass through: they are never stored, cached or logged.
// Only accounts in INSTAGRAM_MESSAGES_ACCOUNTS (1CE account ids, or "all") may
// use it: until Meta approves the app, only its own testers can grant this.
// Meta limits: details of the 20 newest messages of a conversation, no groups.
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {sendJson} from './http.js';
import {instagramConfig,type InstagramConfig} from './instagram-connection.js';
import {loadInstagramAccess} from './instagram-reels-worker.js';
import {PublishingError} from './youtube-connection.js';

const GRAPH='https://graph.instagram.com/v27.0';
const PREFIX='/api/instagram/inbox/';
const PAGE=25,MESSAGES=20,MAX_BYTES=2_000_000;
const CONVERSATION=/^[A-Za-z0-9_=-]{1,512}$/;
const PERSON=/^\d{1,32}$/;
const CURSOR=/^[A-Za-z0-9_=-]{1,1024}$/;
const MEDIA_HOST=/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net|fbsbx\.com)$/;
type Json=Record<string,unknown>;
type CurrentUser=(req:IncomingMessage)=>Promise<{id:number|string}|null>;
type Person={id:string;username:string|null};
type Attachment={kind:'image'|'video'|'file'|'share'|'story';url:string|null};
const record=(v:unknown):v is Json=>!!v&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown)=>typeof v==='string'?v:'';
/** Graph lists are {data:[...]}; some fields are documented as a plain array. */
const list=(v:unknown):Json[]=>(Array.isArray(v)?v:record(v)&&Array.isArray(v.data)?v.data:[]).filter(record);

export function instagramMessagesAllowed(owner:number,setting=process.env.INSTAGRAM_MESSAGES_ACCOUNTS):boolean{
 const ids=(setting||'').split(',').map(id=>id.trim());
 return ids.includes('all')||ids.includes(String(owner));
}

/** ISO date from Graph's "2022-07-12T19:11:07+0000" or a UNIX timestamp. */
function date(v:unknown):string|null{
 const at=/^\d+$/.test(String(v))?new Date(Number(v)*(Number(v)<1e11?1000:1))
  :new Date(text(v).replace(/([+-]\d{2})(\d{2})$/,'$1:$2'));
 return Number.isFinite(at.getTime())?at.toISOString():null;
}
function person(v:unknown):Person|null{
 return record(v)&&/^\d{1,32}$/.test(text(v.id))?{id:text(v.id),username:text(v.username)||null}:null;
}
/** Only Meta's own media servers; anything else is shown without a link. */
function mediaUrl(v:unknown):string|null{
 try{const url=new URL(text(v));return url.protocol==='https:'&&!url.username&&!url.port&&MEDIA_HOST.test(url.hostname)?url.href:null;}
 catch{return null;}
}
function attachments(m:Json):Attachment[]{
 const out:Attachment[]=list(m.attachments).map(a=>{
  if(record(a.image_data))return {kind:'image',url:mediaUrl(a.image_data.url)};
  if(record(a.video_data))return {kind:'video',url:mediaUrl(a.video_data.url)};
  return {kind:'file',url:mediaUrl(a.file_url)};
 });
 for(const s of list(m.shares))out.push({kind:'share',url:mediaUrl(s.url)??mediaUrl(s.link)});
 for(const s of record(m.story)&&!Array.isArray(m.story.data)?[m.story]:list(m.story))out.push({kind:'story',url:mediaUrl(s.link)});
 return out;
}
function message(m:Json,isMe:(p:Person|null)=>boolean){
 return {id:text(m.id),at:date(m.created_time),mine:isMe(person(m.from)),text:text(m.message),
  attachments:attachments(m),unsupported:m.is_unsupported===true};
}

/** GET on Graph. Errors keep only a fixed code: the reply may hold private messages. */
async function graph(path:string,params:Record<string,string>,token:string,http:typeof fetch,profile=false):Promise<Json>{
 const url=new URL(GRAPH+path);
 url.search=new URLSearchParams(params).toString();
 let response:Response,raw:string;
 try{
  response=await http(url.href,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(20000)});
  raw=await response.text();
 }catch{throw new PublishingError('instagram_unavailable',502);}
 let data:unknown=null;
 // Unquoted ids can exceed what a JS number holds: keep every digit.
 if(raw.length<=MAX_BYTES)try{data=JSON.parse(raw.replace(/("(?:id|user_id)"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"'));}catch{}
 if(response.ok&&record(data)&&!record(data.error))return data;
 const code=record(data)&&record(data.error)?Number(data.error.code):0;
 console.warn('Instagram inbox request refused',{status:response.status,code:Number.isSafeInteger(code)?code:0});
 if(code===190)throw new PublishingError('instagram_reconnect_required',409);
 // Meta shows a profile only after that person wrote to the account.
 if(code===230&&profile)throw new PublishingError('instagram_profile_private',404);
 if(code===10||(code>=200&&code<300))throw new PublishingError('instagram_messages_permission_required',409);
 if(response.status===429||[4,17,32,613].includes(code))throw new PublishingError('instagram_rate_limited',429);
 if(code===100&&path!=='/me/conversations')throw new PublishingError('instagram_conversation_not_found',404);
 throw new PublishingError('instagram_unavailable',502);
}

async function connection(db:QueryableV2,owner:number):Promise<Json|undefined>{
 return (await db.query(`SELECT generation,username,instagram_user_id,messages_granted,expires_at>clock_timestamp() AS live
  FROM v2_instagram_connections WHERE user_id=$1`,[owner])).rows[0];
}

export async function handleInstagramInbox(req:IncomingMessage,res:ServerResponse,pathname:string,db:QueryableV2,currentUser:CurrentUser,
 {config=instagramConfig(),accounts=process.env.INSTAGRAM_MESSAGES_ACCOUNTS,http=fetch}:
 {config?:InstagramConfig|null;accounts?:string;http?:typeof fetch}={}):Promise<boolean>{
 if(!pathname.startsWith(PREFIX))return false;
 const send=(status:number,value:unknown,headers:Record<string,string>={})=>sendJson(res,status,value,{'Cache-Control':'private, no-store',...headers});
 try{
  if(req.method!=='GET'){send(405,{error:'method_not_allowed'});return true;}
  const user=await currentUser(req);
  if(!user){send(401,{error:'not_authenticated'});return true;}
  const owner=Number(user.id),route=pathname.slice(PREFIX.length);
  const available=!!config&&instagramMessagesAllowed(owner,accounts);
  const row=available?await connection(db,owner):undefined;
  const connected=row?.live===true;
  if(route==='status'){
   send(200,{available,connected,username:connected?String(row!.username):null,messagesGranted:connected&&row!.messages_granted===true,
    expired:!!row&&!connected});
   return true;
  }
  const id=/^conversations\/([^/]+)$/.exec(route)?.[1];
  const who=/^people\/([^/]+)$/.exec(route)?.[1];
  if(route!=='conversations'&&(!id||!CONVERSATION.test(id))&&(!who||!PERSON.test(who))){send(404,{error:'not_found'});return true;}
  if(!available)throw new PublishingError('instagram_messages_unavailable',403);
  if(!row)throw new PublishingError('instagram_not_connected',409);
  if(!connected)throw new PublishingError('instagram_reconnect_required',409);
  if(row.messages_granted!==true)throw new PublishingError('instagram_messages_permission_required',409);
  const after=new URL(req.url||pathname,'https://api.invalid').searchParams.get('after');
  if(after!==null&&!CURSOR.test(after))throw new PublishingError('invalid_cursor',400);
  // Meta allows 2 calls a second per Instagram account; each request here is one call.
  if(await rateLimitExceeded(db,'instagram-inbox',owner,60,1)){send(429,{error:'instagram_rate_limited'},{'Retry-After':'60'});return true;}
  const {accessToken}=await loadInstagramAccess(db,owner,String(row.generation),config!,http);
  if(who){
   let photo:string|null=null;
   try{photo=mediaUrl((await graph('/'+who,{fields:'profile_pic'},accessToken,http,true)).profile_pic);}
   catch(error){
    if(!(error instanceof PublishingError)||!['instagram_profile_private','instagram_conversation_not_found'].includes(error.code))throw error;
   }
   send(200,{id:who,photo});return true;
  }
  const username=String(row.username),me=username.toLowerCase();
  const isMe=(p:Person|null)=>!!p&&(p.username?.toLowerCase()===me||p.id===String(row.instagram_user_id));
  const other=(c:Json)=>list(c.participants).map(person).find(p=>p&&!isMe(p))??null;
  if(id){
   const c=await graph('/'+encodeURIComponent(id),{fields:'id,updated_time,participants,'+
    `messages.limit(${MESSAGES}){id,created_time,from,message,attachments,shares,story,is_unsupported}`},accessToken,http);
   const messages=list(c.messages).slice(0,MESSAGES).map(m=>message(m,isMe))
    .sort((a,b)=>(a.at||'').localeCompare(b.at||''));
   send(200,{id,updatedAt:date(c.updated_time),participant:other(c),messages});return true;
  }
  const page=await graph('/me/conversations',{platform:'instagram',limit:String(PAGE),
   fields:'id,updated_time,participants,messages.limit(1){id,created_time,from,message,attachments,shares,story,is_unsupported}',
   ...(after?{after}:{})},accessToken,http);
  const conversations=list(page.data).filter(c=>CONVERSATION.test(text(c.id))).map(c=>{
   const last=list(c.messages)[0];
   return {id:text(c.id),updatedAt:date(c.updated_time),participant:other(c),last:last?message(last,isMe):null};
  });
  // paging.next holds the access token: only the cursor leaves the server.
  const paging=record(page.paging)?page.paging:{},cursor=record(paging.cursors)?text(paging.cursors.after):'';
  send(200,{username,conversations,next:paging.next&&CURSOR.test(cursor)?cursor:null});
 }catch(error){
  send(error instanceof PublishingError?error.status:503,{error:error instanceof PublishingError?error.code:'instagram_unavailable'});
 }
 return true;
}
