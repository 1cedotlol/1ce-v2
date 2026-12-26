// T206: only the owner ever receives a WAV. Everyone else (share link, public
// profile, saved or invited project) gets MP3: a stored WAV is converted once,
// the copy is kept in R2 and the original is never changed. When the copy
// cannot be made the request fails; it never falls back to the WAV.
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import type {ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DeleteObjectCommand,PutObjectCommand,type S3Client} from '@aws-sdk/client-s3';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {sendJson} from './http.js';
import {runFfmpeg} from './publication-renderer.js';
import {downloadPublishingAsset} from './publishing-storage.js';
import {redactSensitiveLogText} from './safe-logs.js';

type Pool=QueryableV2&{connect():Promise<QueryableV2&{release():void}>};
type Storage={s3:Pick<S3Client,'send'>;bucket:string};
type AudioFile={object_key:string;content_type:string;byte_size:number|string};

const RETRY_SECONDS=60,CONVERT_MS=120_000,MAX_CONVERSIONS=2;
const running=new Map<number,Promise<AudioFile|null>>(),failedUntil=new Map<number,number>();
const waiting:(()=>void)[]=[];
let active=0,warming:Promise<void>=Promise.resolve();

const logFailure=(what:string,error:unknown)=>console.error(what,redactSensitiveLogText(error instanceof Error?error.message:String(error)));
const isMp3=(file:AudioFile)=>/^audio\/(mpeg|mp3)$/i.test(file.content_type)&&/\.mp3$/i.test(file.object_key);

async function limited<T>(work:()=>Promise<T>):Promise<T>{
 if(active>=MAX_CONVERSIONS)await new Promise<void>(next=>waiting.push(next));else active++;
 try{return await work();}
 finally{const next=waiting.shift();if(next)next();else active--;}
}

async function savedCopy(db:QueryableV2,owner:number,fileId:number):Promise<AudioFile|null>{
 const row=(await db.query('SELECT object_key,byte_size FROM library_public_mp3s WHERE audio_file_id=$1 AND user_id=$2',[fileId,owner])).rows[0];
 return row?{object_key:String(row.object_key),content_type:'audio/mpeg',byte_size:String(row.byte_size)}:null;
}

async function encodeMp3(pool:Pool,storage:Storage,owner:number,fileId:number,file:AudioFile):Promise<Buffer>{
 const row=(await pool.query("SELECT sha256 FROM library_files WHERE id=$1 AND user_id=$2 AND kind='audio' AND status='ready'",[fileId,owner])).rows[0];
 if(!row)throw Error('The audio is gone');
 const dir=await mkdtemp(join(tmpdir(),'onece-mp3-'));
 try{
  const wav=join(dir,'in.wav'),mp3=join(dir,'out.mp3'),signal=AbortSignal.timeout(CONVERT_MS*3);
  await downloadPublishingAsset({s3:storage.s3 as S3Client,bucket:storage.bucket},file.object_key,wav,Number(file.byte_size),typeof row.sha256==='string'?row.sha256:null,signal);
  const out=await runFfmpeg(['-hide_banner','-nostdin','-loglevel','error','-y','-max_alloc','67108864','-protocol_whitelist','file,pipe','-i',wav,
   '-map','0:a:0','-vn','-map_metadata','-1','-c:a','libmp3lame','-b:a','320k','-ac','2','-ar','44100',mp3],{signal,output:mp3,timeout:CONVERT_MS});
  const bytes=out.code===0?await readFile(mp3):null;
  if(!bytes?.length)throw Error('The MP3 copy could not be made');
  return bytes;
 }finally{await rm(dir,{recursive:true,force:true}).catch(()=>{});}
}

async function makeCopy(pool:Pool,storage:Storage,owner:number,fileId:number,file:AudioFile):Promise<AudioFile|null>{
 const bytes=await encodeMp3(pool,storage,owner,fileId,file);
 const key=`users/${owner}/assets/audio/verified/${randomUUID()}.mp3`;
 await storage.s3.send(new PutObjectCommand({Bucket:storage.bucket,Key:key,Body:bytes,ContentLength:bytes.length,ContentType:'audio/mpeg'}));
 const db=await pool.connect();
 try{
  // Same lock as Trash and Trim, so a copy is never left without its original.
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
  await db.query("INSERT INTO library_public_mp3s(audio_file_id,user_id,object_key,byte_size) SELECT id,user_id,$3,$4 FROM library_files WHERE id=$1 AND user_id=$2 AND status='ready' ON CONFLICT(audio_file_id) DO NOTHING",[fileId,owner,key,bytes.length]);
  await db.query('COMMIT');
 }catch(error){logFailure('Public MP3 copy was not saved:',error);try{await db.query('ROLLBACK');}catch{}}
 finally{db.release();}
 // The table decides which copy stays: another process may have saved first, or
 // the audio may be gone. Without an answer from the database nothing is deleted.
 const saved=await savedCopy(pool,owner,fileId);
 if(saved?.object_key!==key)await storage.s3.send(new DeleteObjectCommand({Bucket:storage.bucket,Key:key})).catch(()=>{});
 return saved;
}

/** The file a person who is not the owner receives: always MP3, or null when it cannot be made now. */
export async function publicMp3(pool:Pool,storage:Storage,owner:number,fileId:number,file:AudioFile):Promise<AudioFile|null>{
 if(isMp3(file))return file;
 const saved=await savedCopy(pool,owner,fileId);
 if(saved)return saved;
 const current=running.get(fileId);
 if(current)return current;
 if((failedUntil.get(fileId)??0)>Date.now())return null;
 failedUntil.delete(fileId);
 const work=limited(()=>makeCopy(pool,storage,owner,fileId,file)).catch(error=>{
  logFailure('Public MP3 copy failed:',error);return null;
 }).then(copy=>{
  if(!copy)failedUntil.set(fileId,Date.now()+RETRY_SECONDS*1000);
  running.delete(fileId);return copy;
 });
 running.set(fileId,work);
 return work;
}

export function sendMp3Unavailable(res:ServerResponse):void{
 sendJson(res,503,{error:'This track is being prepared. Try again in a minute.'},{'Retry-After':String(RETRY_SECONDS)});
}

/** Makes missing copies in the background, one at a time, when a page with the tracks opens. */
export async function warmPublicMp3s(pool:Pool,storage:Storage|null,owner:number,fileIds:readonly number[]):Promise<void>{
 if(!storage||!fileIds.length)return;
 try{
  const missing=(await pool.query(`SELECT f.id,f.object_key,f.content_type,f.byte_size FROM library_files f
   WHERE f.user_id=$1 AND f.id=ANY($2::bigint[]) AND f.kind='audio' AND f.status='ready' AND f.content_type NOT IN ('audio/mpeg','audio/mp3')
    AND NOT EXISTS(SELECT 1 FROM library_public_mp3s m WHERE m.audio_file_id=f.id)`,[owner,fileIds])).rows;
  for(const row of missing){
   const file={object_key:String(row.object_key),content_type:String(row.content_type),byte_size:String(row.byte_size)};
   warming=warming.then(async()=>{await publicMp3(pool,storage,owner,Number(row.id),file);}).catch(()=>{});
  }
 }catch(error){logFailure('Public MP3 warm-up failed:',error);}
}
