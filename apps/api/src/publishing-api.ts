import type {IncomingMessage,ServerResponse} from 'node:http';
import {sendJson,readBodyBytes} from './http.js';
import {r2Storage} from './storage.js';
import {wakePublicationWorker} from './publication-worker.js';
import {publishingConfig,openPublishing,type PublishingConfig} from './publishing-secrets.js';
import {beginYouTubeConnection,startYouTubeConnection,finishYouTubeConnection,disconnectYouTube,PublishingError} from './youtube-connection.js';
import {publicationRendererAvailable} from './publication-renderer.js';
import {instagramConfig,instagramCallbackPath,beginInstagramConnection,startInstagramConnection,startInstagramFromDesktop,
 finishInstagramConnection,instagramConnectionStatus,disconnectInstagram,type InstagramConfig} from './instagram-connection.js';
import {instagramMessagesAllowed} from './instagram-inbox.js';
import {serveInstagramReelMedia,serveTikTokMedia} from './instagram-reel-media.js';
import {instagramReelsServerEnabled} from './instagram-reels-worker.js';
import {handleInstagramMetaCompliance,instagramMetaConfig} from './instagram-meta-compliance.js';
import {serveInstagramDataDeletionStatus} from './instagram-data-deletion.js';
import {enqueuePublication,listPublications,retryPublication,type PublishingPool} from './publishing-jobs.js';
import {deliveryEndpoint,mediaPath} from './tiktok-draft-upload.js';
import {tiktokConfig,tiktokCallbackPath,beginTikTokConnection,startTikTokConnection,
 finishTikTokConnection,tiktokConnectionStatus,disconnectTikTok,type TikTokConfig} from './tiktok-connection.js';
const send=(res:ServerResponse,status:number,value:unknown,headers:Record<string,string>={})=>sendJson(res,status,value,{'Cache-Control':'private, no-store',...headers});
async function body(req:IncomingMessage):Promise<unknown>{
 const raw=await readBodyBytes(req,16384);
 if(!raw)throw new PublishingError('request_too_large',413);
 try{return JSON.parse(raw.toString('utf8')||'{}')}catch{throw new PublishingError('invalid_json');}
}
type Options={config?:PublishingConfig|null;instagram?:InstagramConfig|null;metaInstagram?:ReturnType<typeof instagramMetaConfig>;tiktok?:TikTokConfig|null;renderer?:()=>boolean;http?:typeof fetch};
export async function handlePublishing(req:IncomingMessage,res:ServerResponse,pathname:string,db:PublishingPool,
 currentUser:(req:IncomingMessage)=>Promise<{id:number}|null>,{config=publishingConfig(),instagram=instagramConfig(),metaInstagram=instagramMetaConfig(),tiktok=tiktokConfig(),renderer=publicationRendererAvailable,http=fetch}:Options={}
):Promise<boolean>{
 const url=new URL(req.url||pathname,'https://api.invalid');
 const callback=!!config&&pathname===new URL(config.redirectUri).pathname&&(url.searchParams.get('state')||'').startsWith('pub_');
 const start=pathname==='/auth/youtube/start';
 const instagramCallback=!!instagram&&pathname===instagramCallbackPath(instagram);
 const instagramStart=pathname==='/auth/instagram/start';
 const tiktokCallback=!!tiktok&&pathname===tiktokCallbackPath(tiktok);
 const tiktokStart=pathname==='/auth/tiktok/start';
 const metaCompliance=pathname==='/api/instagram/meta-compliance';
 const deletionStatus=pathname==='/api/instagram/data-deletion-status';
 if(!callback&&!start&&!instagramCallback&&!instagramStart&&!tiktokCallback&&!tiktokStart&&!metaCompliance&&!deletionStatus&&!pathname.startsWith('/api/publishing/'))return false;
 try{
  if(deletionStatus){
   await serveInstagramDataDeletionStatus(req,res,url,db);return true;
  }
  if(metaCompliance){
   await handleInstagramMetaCompliance(req,res,url,db,metaInstagram);return true;
  }
  if(callback&&req.method==='GET'){
   const current=await currentUser(req);
   await finishYouTubeConnection(req,res,url,db,config!,current?.id??null,http);return true;
  }
  if(instagramCallback&&req.method==='GET'){
   const current=await currentUser(req);
   await finishInstagramConnection(req,res,url,db,instagram!,current?.id??null,http);return true;
  }
  if(tiktokCallback&&req.method==='GET'){
   const current=await currentUser(req);
   await finishTikTokConnection(req,res,url,db,tiktok!,current?.id??null,http);return true;
  }
  if(pathname===mediaPath){
   if(!deliveryEndpoint()){send(res,404,{error:'not_found'});return true;}
   await serveTikTokMedia(req,res,url,db);return true;
  }
  if(pathname==='/api/publishing/meta-media'){
   // Meta's video fetch cannot send a 1CE session cookie. It receives only
   // a short-lived hash-checked capability for one rendered output MP4.
   if(!instagram||!instagramReelsServerEnabled()){send(res,404,{error:'not_found'});return true;}
   await serveInstagramReelMedia(req,res,url,db);return true;
  }
  const user=await currentUser(req);
  if(instagramStart&&req.method==='GET'&&instagram&&
   await startInstagramFromDesktop(res,db,user?.id??null,url.searchParams.get('state')||'',instagram))return true;
  if(!user){send(res,401,{error:'not_authenticated'});return true;}
  if(start&&req.method==='GET'&&config){
   const result=await startYouTubeConnection(db,user.id,url.searchParams.get('state')||'',config);
   // SameSite=Lax cookies are set on top-level navigation, never cross-site fetch.
   res.writeHead(302,{'Location':result.url,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Set-Cookie':result.cookie});res.end();return true;
  }
  if(instagramStart&&req.method==='GET'&&instagram){
   const result=await startInstagramConnection(db,user.id,url.searchParams.get('state')||'',instagram);
   res.writeHead(302,{'Location':result.url,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Set-Cookie':result.cookie});res.end();return true;
  }
  if(tiktokStart&&req.method==='GET'&&tiktok){
   const result=await startTikTokConnection(db,user.id,url.searchParams.get('state')||'',tiktok);
   res.writeHead(302,{'Location':result.url,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Set-Cookie':result.cookie});res.end();return true;
  }
  if(!['GET','POST'].includes(req.method||'')){send(res,405,{error:'method_not_allowed'});return true;}
  // Cookie-authenticated publishing mutations require the exact web origin,
  // even when called outside the global router in request-level tests.
  if(req.method==='POST'&&(!config&&!instagram&&!tiktok||req.headers.origin!==(config?.webOrigin||instagram?.webOrigin||tiktok?.webOrigin))){
   send(res,config||instagram||tiktok?403:503,{error:config||instagram||tiktok?'origin_not_allowed':'publishing_unavailable'});return true;
  }

  if(pathname==='/api/publishing/status'&&req.method==='GET'){
   if(!config&&!instagram&&!tiktok){send(res,200,{available:false,connected:false,jobs:[]});return true;}
   let connection:Record<string,unknown>|undefined;
   if(config){
    connection=(await db.query('SELECT channel_title,refresh_cipher FROM v2_youtube_connections WHERE user_id=$1',[user.id])).rows[0];
    if(connection){try{openPublishing(String(connection.refresh_cipher),'youtube-refresh:'+user.id,config.encryptionSecret)}catch{connection=undefined;}}
   }
   const storage=!!r2Storage();
   const instagramStatus=await instagramConnectionStatus(db,user.id,instagram);
   const tt=await tiktokConnectionStatus(db,user.id,tiktok);
   const reelsEnabled=instagramStatus.connected&&storage&&renderer()&&instagramReelsServerEnabled();
   send(res,200,{available:!!config&&storage&&renderer(),connected:!!connection,
    channelTitle:connection?String(connection.channel_title):null,
    instagram:{...instagramStatus,publishingEnabled:!!reelsEnabled},
    tiktok:{...tt,publishingEnabled:!!(tt.connected&&storage&&renderer()&&deliveryEndpoint())},jobs:await listPublications(db,user.id)});return true;
  }
  if(req.method==='POST'&&pathname==='/api/publishing/instagram/connect'){
   if(!instagram)throw new PublishingError('instagram_not_configured',503);
   // {messages:true} also asks for the DM permission (instagram-inbox.ts).
   const input=await body(req),messages=!!input&&typeof input==='object'&&(input as {messages?:unknown}).messages===true;
   if(messages&&!instagramMessagesAllowed(user.id))throw new PublishingError('instagram_messages_unavailable',403);
   send(res,200,await beginInstagramConnection(db,user.id,instagram,messages));return true;
  }
  if(req.method==='POST'&&pathname==='/api/publishing/instagram/disconnect'){
   if(!instagram)throw new PublishingError('instagram_not_configured',503);
   await body(req);
   await disconnectInstagram(db,user.id);send(res,200,{ok:true});return true;
  }
  if(req.method==='POST'&&pathname==='/api/publishing/tiktok/connect'){
   if(!tiktok)throw new PublishingError('tiktok_not_configured',503);
   await body(req);
   send(res,200,await beginTikTokConnection(db,user.id,tiktok));return true;
  }
  if(req.method==='POST'&&pathname==='/api/publishing/tiktok/disconnect'){
   if(!tiktok)throw new PublishingError('tiktok_not_configured',503);
   await body(req);
   send(res,200,await disconnectTikTok(db,user.id,tiktok,http));return true;
  }
  if(req.method==='POST'&&pathname==='/api/publishing/youtube/connect'){
   if(!config)throw new PublishingError('youtube_not_configured',503);
   await body(req);
   const result=await beginYouTubeConnection(db,user.id,config);
   send(res,200,{url:result.url});return true;
  }
  if(req.method==='POST'&&pathname==='/api/publishing/youtube/disconnect'){
   if(!config)throw new PublishingError('youtube_not_configured',503);
   await body(req);await disconnectYouTube(db,user.id,config,http);send(res,200,{ok:true});return true;
  }
  if(req.method==='POST'&&pathname==='/api/publishing/jobs'){
   if(!r2Storage())throw new PublishingError('publishing_storage_unavailable',503);
   if(!renderer()){send(res,503,{error:'renderer_unavailable'});return true;}
   const value=await body(req),parsed=await enqueuePublication(db,user.id,value,tiktok??undefined);
   wakePublicationWorker();send(res,202,parsed);return true;
  }
  const retry=/^\/api\/publishing\/targets\/([1-9]\d*)\/retry$/.exec(pathname);
  if(req.method==='POST'&&retry){
   await body(req);
   if(!await retryPublication(db,user.id,retry[1]))throw new PublishingError('target_not_retryable',409);
   wakePublicationWorker();send(res,200,{ok:true});return true;
  }
  send(res,404,{error:'publishing_route_not_found'});
 }catch(error){
  send(res,error instanceof PublishingError?error.status:503,{error:error instanceof PublishingError?error.code:'publishing_temporarily_unavailable'});
 }
 return true;
}
