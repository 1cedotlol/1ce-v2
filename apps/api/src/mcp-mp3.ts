// T215: a connected app (such as Muse) attaches the MP3 of a beat to an e-mail
// its owner approves there. The app gets the MP3 guests get (T206: never the WAV),
// only when all of it fits in one e-mail (T205), at a private address that ends
// after an hour, or when the app is disconnected or loses "Share and download"
// (T228). Nothing is shared or sent here.
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {EmailFailure} from './gmail-connection.js';
import {sendJson as send} from './http.js';
import {MCP_CONNECTION_REQUESTS_PER_MINUTE_V2} from './mcp-oauth.js';
import {emailMp3s,fail,type TxPoolV2} from './pitch-email-review.js';
import {sendTrack} from './project-sharing.js';
import {sendMp3Unavailable} from './public-audio.js';
import {openPublishing,sealPublishing} from './publishing-secrets.js';
import {r2Storage} from './storage.js';

const ROUTE='/mcp/mp3/',CONTEXT='mcp-mp3',LINK_MS=60*60_000;
type GrantV2={connectionId:string;beatId:string;until:number};

/** Seals the MP3 addresses and derives the connector's share links. */
export function mcpSecretV2():string{
 const secret=process.env.PUBLISH_TOKEN_KEY||process.env.GOOGLE_CLIENT_SECRET||'';
 if(secret.length<16)throw Error('MCP secret is not configured');
 return secret;
}

export async function mcpMp3FilesV2(pool:QueryableV2,connection:{connectionId:string;userId:number},issuer:string,items:readonly {kind:ProjectKindV2;id:string}[]){
 const mp3s=await emailMp3s(pool as TxPoolV2,r2Storage(),connection.userId,items);
 if(!('tracks' in mp3s))return {status:'preparing',...mp3s,hint:'1CE is making the missing MP3s. Ask again in a few seconds.'};
 const {tracks,leftOut}=mp3s;
 if(!mp3s.attachable)throw fail(409,'mcp_mp3_too_big','Too big for one e-mail (about 14 MB of MP3 fits): '+
  tracks.map(track=>`"${track.title}" ${(track.bytes/1e6).toFixed(1)} MB`).join(', ')+'. Ask for fewer beats at a time. Do not use Google Drive.');
 const until=Date.now()+LINK_MS;
 const downloadUrl=(beatId:string)=>issuer+ROUTE+sealPublishing(JSON.stringify({connectionId:connection.connectionId,beatId,until} satisfies GrantV2),CONTEXT,mcpSecretV2());
 return {status:'ready',files:tracks.map(({beatId,title,fileName,bytes})=>({beatId,title,fileName,contentType:'audio/mpeg',bytes,downloadUrl:downloadUrl(beatId)})),
  totalBytes:tracks.reduce((total,track)=>total+track.bytes,0),expiresAt:new Date(until).toISOString(),withoutAudio:leftOut};
}

/** GET /mcp/mp3/:grant. The address is the permission, so the app can hand it to its own downloader. */
export async function handleMcpMp3V2(req:IncomingMessage,res:ServerResponse,pathname:string,pool:QueryableV2):Promise<boolean>{
 if(!pathname.startsWith(ROUTE))return false;
 if(req.method!=='GET'){send(res,405,{error:'Method not allowed'},{Allow:'GET'});return true;}
 let grant:GrantV2|null=null;
 try{grant=JSON.parse(openPublishing(pathname.slice(ROUTE.length),CONTEXT,mcpSecretV2())) as GrantV2;}catch{}
 const connection=grant&&grant.until>Date.now()?(await pool.query(`SELECT c.user_id FROM account_mcp_connections c
  WHERE c.id=$1 AND c.scope='read_write' AND c.share AND c.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=c.user_id)`,[grant.connectionId])).rows[0]:null;
 if(!grant||!connection){send(res,404,{error:'This file address has expired. Ask 1CE for it again.'});return true;}
 if(await rateLimitExceeded(pool,'mcp-connection',grant.connectionId,MCP_CONNECTION_REQUESTS_PER_MINUTE_V2,1)){
  send(res,429,{error:'Too many requests. Wait a minute.'},{'Retry-After':'60'});return true;
 }
 const storage=r2Storage();
 try{
  const mp3s=await emailMp3s(pool as TxPoolV2,storage,Number(connection.user_id),[{kind:'beat',id:grant.beatId}]);
  if(!storage||!('tracks' in mp3s)){sendMp3Unavailable(res);return true;}
  const [track]=mp3s.tracks;
  await sendTrack(res,storage,{object_key:track.objectKey,content_type:'audio/mpeg',byte_size:track.bytes},track.title);
 }catch(error){
  if(!(error instanceof EmailFailure))throw error;
  send(res,error.status,error.body);
 }
 return true;
}
