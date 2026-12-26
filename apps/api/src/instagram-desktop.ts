// T196: connect Instagram from 1CE Desktop (Pitch tab), with permission to read messages.
//  POST /api/desktop/instagram/connect {port,state} -> {authorizeUrl,expiresIn}
// 1CE Desktop opens authorizeUrl in the default browser: the website's own sign-in at Instagram
// (instagram-connection.ts), which ends at http://127.0.0.1:<port>/instagram with the Desktop's
// one-time state and a result. The browser must be signed in to the same 1CE account.
// For a 1CE Desktop session only (server.ts).
import type {IncomingMessage,ServerResponse} from 'node:http';
import {rateLimitExceeded} from './api-rate-limits.js';
import {DESKTOP_ROUTE_FORBIDDEN_V2,DESKTOP_SESSION_EXPIRED_V2} from './desktop-login.js';
import {sendJson as send,readJsonObject} from './http.js';
import {beginInstagramConnection,instagramConfig,type InstagramConfig} from './instagram-connection.js';
import {instagramMessagesAllowed} from './instagram-inbox.js';
import type {PublishingPool} from './publishing-jobs.js';
import {PublishingError} from './youtube-connection.js';

const ROUTE='/api/desktop/instagram/connect';
const STATE=/^[A-Za-z0-9_-]{43}$/;

export async function handleInstagramDesktop(req:IncomingMessage,res:ServerResponse,pathname:string,db:PublishingPool,owner:number|null,
 {config=instagramConfig(),accounts=process.env.INSTAGRAM_MESSAGES_ACCOUNTS}:{config?:InstagramConfig|null;accounts?:string}={}):Promise<boolean>{
 if(pathname!==ROUTE)return false;
 if(req.headers.cookie||req.headers.origin){send(res,403,DESKTOP_ROUTE_FORBIDDEN_V2);return true;}
 if(!owner){send(res,401,DESKTOP_SESSION_EXPIRED_V2);return true;}
 if(req.method!=='POST'){send(res,405,{error:'method_not_allowed'},{Allow:'POST'});return true;}
 const input=await readJsonObject(req,1024),port=input?.port,state=input?.state;
 if(typeof port!=='number'||!Number.isInteger(port)||port<1024||port>65535||typeof state!=='string'||!STATE.test(state)){
  send(res,400,{error:'invalid_request'});return true;
 }
 if(!config){send(res,503,{error:'instagram_not_configured'});return true;}
 if(!instagramMessagesAllowed(owner,accounts)){send(res,403,{error:'instagram_messages_unavailable'});return true;}
 if(await rateLimitExceeded(db,'instagram-desktop',owner,10,10)){send(res,429,{error:'instagram_rate_limited'},{'Retry-After':'600'});return true;}
 try{
  const {url}=await beginInstagramConnection(db,owner,config,true,`http://127.0.0.1:${port}/instagram?state=${state}`);
  send(res,200,{authorizeUrl:url,expiresIn:600});
 }catch(error){
  if(!(error instanceof PublishingError))throw error;
  send(res,error.status,{error:error.code});
 }
 return true;
}
