// What the Google connections of 1CE Desktop share: Google Drive
// (google-drive-connection.ts) and Gmail (gmail-connection.ts).
import {createHash,randomBytes} from 'node:crypto';
import type {IncomingMessage} from 'node:http';

export const TOKEN_URL='https://oauth2.googleapis.com/token',REVOKE_URL='https://oauth2.googleapis.com/revoke';
/** How long the browser has to finish, and how long its result can be read after that. */
export const FLOW_SECONDS=600;
export const OPAQUE=/^[A-Za-z0-9_-]{43}$/;

export const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
export const randomToken=()=>randomBytes(32).toString('base64url');
export const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
export const credential=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=8192&&!/\s/.test(value)?value:null;
export const form=(fields:Record<string,string>):RequestInit=>({method:'POST',
 headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields)});
export const cookieOf=(header:string|undefined,name:string)=>
 (header||'').split(';').map(part=>part.trim()).find(part=>part.startsWith(name+'='))?.slice(name.length+1)||'';

/** The 1CE account signed in to the browser that made the request (its session cookie, server.ts). */
export type SessionUserV2=(req:IncomingMessage)=>Promise<{id:number|string}|null>;
export type BrowserRefusalV2='session_missing'|'other_account';
export const browserAccount=async(req:IncomingMessage,sessionUser:SessionUserV2)=>Number((await sessionUser(req))?.id)||null;
/**
 * Null when the browser is signed in to the account that asked for the link. Otherwise a link
 * sent to somebody else would connect THEIR Google account to the 1CE account of the sender.
 */
export const browserRefusal=(account:number|null,owner:number):BrowserRefusalV2|null=>
 !account?'session_missing':account===owner?null:'other_account';

/** An HTTPS address on exactly this path, as registered in the Google client. */
export function callbackUriOk(uri:string,path:string):boolean{
 try{
  const callback=new URL(uri);
  return callback.protocol==='https:'&&callback.pathname===path&&!callback.search&&!callback.hash;
 }catch{return false;}
}

/** A Google JSON call; null when Google cannot be reached in 15 seconds. */
export async function googleJson(http:typeof fetch,url:string,init:RequestInit):Promise<{status:number;ok:boolean;body:unknown}|null>{
 try{
  const response=await http(url,{...init,redirect:'error',signal:AbortSignal.timeout(15000)});
  return {status:response.status,ok:response.ok,body:await response.json().catch(()=>null)};
 }catch{return null;}
}

/** Google's 403 for quotas and rate limits is temporary; any other 403 is a refusal. */
export function rateLimited(body:unknown):boolean{
 const errors=record(body)&&record(body.error)&&Array.isArray(body.error.errors)?body.error.errors:[];
 return errors.some(item=>record(item)&&typeof item.reason==='string'&&/limit|quota/i.test(item.reason));
}
