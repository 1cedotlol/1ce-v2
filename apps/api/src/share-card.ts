// T241: GET /api/public/shared/:token/card.jpg, the picture a chat shows for a
// link with an uploaded cover. The link is checked before anything is read, and
// a password always means the plain 1CE picture. The card is made once per
// cover, kept in R2, and every failure is the plain picture, never an error.
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import type {ServerResponse} from 'node:http';
import {fileURLToPath} from 'node:url';
import {DeleteObjectCommand,GetObjectCommand,PutObjectCommand,type S3Client} from '@aws-sdk/client-s3';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {resolveAuthorizedMediaFile,resolvePlayableProject} from './project-media.js';
import {resolveShareTokenV2} from './project-sharing.js';
import {isR2ReadableBody} from './r2-body.js';
import {redactSensitiveLogText} from './safe-logs.js';
import {r2Storage} from './storage.js';

type Pool=QueryableV2&{connect():Promise<QueryableV2&{release():void}>};
type Storage={s3:Pick<S3Client,'send'>;bucket:string};
type Cover={owner:number;fileId:string;kind:ProjectKindV2;objectKey:string};

/** Same limit as the card in apps/web/api/share.ts. */
const MAX_COVER=16*1024*1024,MAX_CARD=4*1024*1024;
const READ_MS=8_000,DRAW_MS=10_000,ANSWER_MS=12_000;
/** Pictures waiting for their turn; one is drawn at a time. */
const MAX_WAITING=8;
const attempts={scope:'share-card',limit:3,minutes:15};
const composer=fileURLToPath(new URL('./share-card-process.js',import.meta.url));

const running=new Map<string,Promise<Buffer|null>>();
let last:Promise<unknown>=Promise.resolve();

const logFailure=(what:string,error:unknown)=>console.error(what,redactSensitiveLogText(error instanceof Error?error.message:String(error)));

async function readObject(storage:Storage,key:string,max:number):Promise<Buffer>{
 const signal=AbortSignal.timeout(READ_MS);
 const body=(await storage.s3.send(new GetObjectCommand({Bucket:storage.bucket,Key:key}),{abortSignal:signal})).Body;
 if(!isR2ReadableBody(body))throw Error('Storage unavailable');
 signal.addEventListener('abort',()=>body.destroy?.(Error('Storage took too long')),{once:true});
 const parts:Uint8Array[]=[];let size=0;
 for await(const part of body){
  size+=part.length;
  if(size>max){body.destroy?.();throw Error('The image is too large');}
  parts.push(part);
 }
 return Buffer.concat(parts);
}

/** Draws in a short process that gets no secret of the API: covers come from people. */
function draw(cover:Buffer,kind:ProjectKindV2):Promise<Buffer>{
 return new Promise((resolve,reject)=>{
  const {PATH,SystemRoot,TEMP}=process.env;
  const child=spawn(process.execPath,[composer,kind],{env:{PATH,SystemRoot,TEMP},windowsHide:true,stdio:['pipe','pipe','ignore'],shell:false});
  const timer=setTimeout(()=>child.kill('SIGKILL'),DRAW_MS),parts:Buffer[]=[];let size=0;
  child.stdout.on('data',(part:Buffer)=>{size+=part.length;if(size>MAX_CARD)child.kill('SIGKILL');else parts.push(part);});
  child.stdin.on('error',()=>{}); // It ended before reading everything; its exit code tells.
  child.once('error',error=>{clearTimeout(timer);reject(error);});
  child.once('close',code=>{
   clearTimeout(timer);
   if(code===0&&size>0&&size<=MAX_CARD)resolve(Buffer.concat(parts));else reject(Error('The picture could not be drawn'));
  });
  child.stdin.end(cover);
 });
}

const savedKey=async(db:QueryableV2,cover:Cover):Promise<string|null>=>
 (await db.query('SELECT object_key FROM library_share_cards WHERE cover_file_id=$1 AND kind=$2 AND user_id=$3',[cover.fileId,cover.kind,cover.owner])).rows[0]?.object_key as string|undefined??null;

/** Keeps the card; false when the cover was removed meanwhile. */
async function save(pool:Pool,storage:Storage,cover:Cover,card:Buffer):Promise<boolean>{
 const key=`users/${cover.owner}/assets/cover/verified/${randomUUID()}.jpg`;
 await storage.s3.send(new PutObjectCommand({Bucket:storage.bucket,Key:key,Body:card,ContentLength:card.length,ContentType:'image/jpeg'}),{abortSignal:AbortSignal.timeout(READ_MS)});
 const db=await pool.connect();
 try{
  // Same lock as Trash, so a card is never left without its cover.
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[cover.owner]);
  await db.query("INSERT INTO library_share_cards(cover_file_id,kind,user_id,object_key,byte_size) SELECT id,$3,user_id,$4,$5 FROM library_files WHERE id=$1 AND user_id=$2 AND kind='cover' AND status='ready' ON CONFLICT(cover_file_id,kind) DO NOTHING",[cover.fileId,cover.owner,cover.kind,key,card.length]);
  await db.query('COMMIT');
 }catch(error){logFailure('Share card was not saved:',error);try{await db.query('ROLLBACK');}catch{}}
 finally{db.release();}
 // The table decides which object stays: another process may have saved first.
 // Without an answer from the database nothing is deleted.
 const saved=await savedKey(pool,cover);
 if(saved!==key)await storage.s3.send(new DeleteObjectCommand({Bucket:storage.bucket,Key:key})).catch(()=>{});
 return saved!==null;
}

async function make(pool:Pool,storage:Storage,cover:Cover):Promise<Buffer|null>{
 if(await rateLimitExceeded(pool,attempts.scope,cover.fileId+':'+cover.kind,attempts.limit,attempts.minutes))return null;
 const card=await draw(await readObject(storage,cover.objectKey,MAX_COVER),cover.kind);
 const kept=await save(pool,storage,cover,card).catch(error=>{logFailure('Share card was not saved:',error);return true;});
 return kept?card:null;
}

/** The kept card, or a new one when there is room in the queue. */
async function cardOf(pool:Pool,storage:Storage,cover:Cover):Promise<Buffer|null>{
 const saved=await savedKey(pool,cover);
 if(saved)return readObject(storage,saved,MAX_CARD);
 const id=cover.fileId+':'+cover.kind;
 let work=running.get(id);
 if(!work){
  if(running.size>MAX_WAITING)return null;
  work=last.then(()=>make(pool,storage,cover)).catch(error=>{logFailure('Share card failed:',error);return null;}).finally(()=>running.delete(id));
  running.set(id,work);last=work;
 }
 let timer:NodeJS.Timeout|undefined;
 const late=new Promise<null>(done=>{timer=setTimeout(done,ANSWER_MS,null);});
 return Promise.race([work,late]).finally(()=>clearTimeout(timer));
}

/** Same rules as the robot preview: the link is on, has no password and shows this cover. */
async function openCover(pool:Pool,token:string):Promise<Cover|null>{
 const share=await resolveShareTokenV2(pool,token,null);
 if(share.status!=='ok')return null;
 const {ownerId,kind,projectId,tokenHash}=share.access;
 const project=await resolvePlayableProject(pool,{ownerId,viewerId:null,kind,projectId,shareTokenHash:tokenHash});
 if(!project?.cover_file_id)return null;
 const fileId=String(project.cover_file_id);
 const file=await resolveAuthorizedMediaFile(pool,{ownerId,viewerId:null,fileId,kind:'cover',shareTokenHash:tokenHash});
 return file?{owner:ownerId,fileId,kind,objectKey:file.object_key}:null;
}

export async function sendShareCard(res:ServerResponse,pool:Pool,token:string):Promise<void>{
 let card:Buffer|null=null;
 try{
  const cover=await openCover(pool,token),storage=cover&&r2Storage();
  if(cover&&storage)card=await cardOf(pool,storage,cover);
 }catch(error){logFailure('Share card failed:',error);}
 const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
 if(card)res.writeHead(200,{...headers,'Content-Type':'image/jpeg','Content-Length':card.length});
 else res.writeHead(302,{...headers,Location:(process.env.WEB_ORIGIN||'http://localhost:5173')+'/landing/og-1200x630.jpg'});
 res.end(card??undefined);
}
