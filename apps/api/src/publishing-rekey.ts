// T228: once PUBLISH_TOKEN_KEY is set, seals again with it everything that was
// sealed with an app secret before (publishing-secrets.ts still opens both), so
// the Google secret can change later without disconnecting anyone.
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {olderSecretsV2,openPublishing,openWithV2,sealPublishing} from './publishing-secrets.js';

type StoredV2={table:string;id:string;column:string;context:(owner:string,id:string)=>string;rows?:string};
const byOwner=(table:string,column:string,label:string):StoredV2=>({table,id:'user_id',column,context:owner=>label+owner});
// Sign-in attempts are sealed too, but live 10 minutes: opening them is enough.
const STORED:readonly StoredV2[]=[
 byOwner('v2_youtube_connections','refresh_cipher','youtube-refresh:'),
 byOwner('gmail_connections','refresh_cipher','gmail-refresh:'),
 byOwner('google_drive_connections','refresh_cipher','gdrive-refresh:'),
 byOwner('v2_instagram_connections','access_cipher','instagram-access:'),
 byOwner('v2_tiktok_connections','access_cipher','tiktok-access:'),
 byOwner('v2_tiktok_connections','refresh_cipher','tiktok-refresh:'),
 byOwner('v2_admin_two_factor','secret_cipher','admin-two-factor:'),
 {table:'v2_youtube_checkpoints',id:'target_id',column:'session_cipher',context:(owner,id)=>'youtube-session:'+owner+':'+id,
  rows:`SELECT c.target_id AS id,j.user_id AS owner,c.session_cipher AS cipher FROM v2_youtube_checkpoints c
   JOIN v2_publication_targets t ON t.id=c.target_id JOIN v2_publication_jobs j ON j.id=t.job_id WHERE c.session_cipher IS NOT NULL`}
];

/** `unreadable`: no key we have opens it; left as it is, and its owner is asked to connect again as today. */
export async function sealAgainV2(db:QueryableV2,secret:string):Promise<{sealed:number;unreadable:number}>{
 const total={sealed:0,unreadable:0};
 if(!olderSecretsV2(secret).length)return total;
 for(const {table,id,column,context,rows} of STORED){
  const stored=await db.query(rows??`SELECT ${id} AS id,${id} AS owner,${column} AS cipher FROM ${table}`);
  for(const row of stored.rows){
   const cipher=String(row.cipher),label=context(String(row.owner),String(row.id));
   try{openWithV2(cipher,label,secret);continue;}catch{}
   let value:string;
   try{value=openPublishing(cipher,label,secret);}catch{total.unreadable++;continue;}
   // Only if nobody changed it meanwhile; whoever did sealed it with the new key.
   const saved=await db.query(`UPDATE ${table} SET ${column}=$1 WHERE ${id}=$2 AND ${column}=$3`,[sealPublishing(value,label,secret),row.id,cipher]);
   total.sealed+=Number(saved.rowCount||0);
  }
 }
 return total;
}

// While a deploy replaces the server, the old one may still run without the new
// variable, and would drop a connection it cannot open.
const FIRST_MS=10*60_000,RETRY_MS=60*60_000;
/** One pass per start, tried again each hour until it finishes. */
export function startSealAgainV2(db:QueryableV2):()=>void{
 const secret=process.env.PUBLISH_TOKEN_KEY||'';
 if(!olderSecretsV2(secret).length)return()=>{};
 let timer:NodeJS.Timeout;
 const plan=(wait:number)=>{timer=setTimeout(()=>void sealAgainV2(db,secret).then(
  ({sealed,unreadable})=>console.log(`v2 stored credentials: ${sealed} sealed again with PUBLISH_TOKEN_KEY, ${unreadable} unreadable`),
  ()=>{console.error('v2 stored credentials were not sealed again');plan(RETRY_MS);}),wait);timer.unref();};
 plan(FIRST_MS);
 return()=>clearTimeout(timer);
}
