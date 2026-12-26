// T206: a WAV becomes one MP3 copy with the real converter; a failure never
// gives the WAV. Routes, Trash and Trim: scripts/t206-public-mp3.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {publicMp3} from '../dist/public-audio.js';
import {publicationRendererAvailable} from '../dist/publication-renderer.js';

const OWNER=7;
/** Two seconds of a 440 Hz tone, 48 kHz, 24-bit, stereo. */
function wav(){
 const rate=48000,frames=rate*2,data=Buffer.alloc(frames*6),head=Buffer.alloc(44);
 for(let i=0;i<frames;i++){const v=Math.round(Math.sin(i*2*Math.PI*440/rate)*4e6);data.writeIntLE(v,i*6,3);data.writeIntLE(v,i*6+3,3);}
 head.write('RIFF',0);head.writeUInt32LE(36+data.length,4);head.write('WAVEfmt ',8);head.writeUInt32LE(16,16);head.writeUInt16LE(1,20);head.writeUInt16LE(2,22);
 head.writeUInt32LE(rate,24);head.writeUInt32LE(rate*6,28);head.writeUInt16LE(6,32);head.writeUInt16LE(24,34);head.write('data',36);head.writeUInt32LE(data.length,40);
 return Buffer.concat([head,data]);
}
function setup(fileId,{sha}={}){
 const original=wav(),key=`users/${OWNER}/original-${fileId}.wav`,store=new Map([[key,original]]),sent=[];let copy=null;
 const db={
  async query(sql,args=[]){
   if(sql.startsWith('SELECT object_key,byte_size FROM library_public_mp3s'))return {rowCount:copy?1:0,rows:copy?[copy]:[]};
   if(sql.startsWith('SELECT sha256 FROM library_files'))return {rowCount:1,rows:[{sha256:sha??createHash('sha256').update(original).digest('hex')}]};
   if(sql.startsWith('INSERT INTO library_public_mp3s'))copy={object_key:args[2],byte_size:String(args[3])};
   return {rowCount:0,rows:[]};
  },
  async connect(){return {query:db.query,release(){}};}
 };
 const storage={bucket:'test',s3:{async send(command){
  const {Key,Body}=command.input;sent.push(command.constructor.name);
  if(command.constructor.name==='GetObjectCommand')return {Body:Readable.from([store.get(Key)])};
  if(command.constructor.name==='PutObjectCommand')store.set(Key,Body);else store.delete(Key);
  return {};
 }}};
 return {db,storage,store,sent,file:{object_key:key,content_type:'audio/wav',byte_size:String(original.length)},original};
}
const get=(at,id)=>publicMp3(at.db,at.storage,OWNER,id,at.file);

test('a WAV is converted once, however many people ask at the same time',{skip:!publicationRendererAvailable()&&'ffmpeg is not installed'},async()=>{
 const at=setup(1),files=await Promise.all([1,1,1,1].map(id=>get(at,id)));
 for(const file of files)assert.deepEqual(file,files[0]);
 assert.match(files[0].object_key,/^users\/7\/assets\/audio\/verified\/[0-9a-f-]{36}\.mp3$/);
 assert.equal(files[0].content_type,'audio/mpeg');
 const bytes=at.store.get(files[0].object_key);
 assert.equal(Number(files[0].byte_size),bytes.length);
 assert.equal(bytes.toString('latin1',0,3),'ID3','a real MP3');
 assert.ok(bytes.length>60000&&bytes.length<110000,'about 2 s at 320 kbps: '+bytes.length);
 assert.deepEqual(await get(at,1),files[0]);
 assert.deepEqual(at.sent,['GetObjectCommand','PutObjectCommand'],'the saved copy is reused');
 assert.deepEqual(at.store.get(at.file.object_key),at.original,'the original stays as it was');
});

test('an MP3 is sent as it is, without touching the database or storage',async()=>{
 const file={object_key:'users/7/a.mp3',content_type:'audio/mpeg',byte_size:10};
 assert.equal(await publicMp3(null,null,OWNER,2,file),file);
});

test('no converter or a damaged file: nothing is sent, nothing is saved, and it is not retried at once',async t=>{
 t.mock.method(console,'error',()=>{});
 const before=process.env.FFMPEG_PATH;process.env.FFMPEG_PATH='/nonexistent/ffmpeg';
 try{
  const at=setup(3);
  assert.equal(await get(at,3),null);assert.equal(await get(at,3),null);
  assert.deepEqual(at.sent,['GetObjectCommand']);assert.equal(at.store.size,1);
 }finally{if(before===undefined)delete process.env.FFMPEG_PATH;else process.env.FFMPEG_PATH=before;}
 const damaged=setup(4,{sha:'0'.repeat(64)});
 assert.equal(await get(damaged,4),null);assert.equal(damaged.store.size,1);
});
