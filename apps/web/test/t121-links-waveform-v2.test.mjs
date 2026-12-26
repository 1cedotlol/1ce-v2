import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {encodeWavV2,normalizeRegionV2,cutTitleV2} from '../src/audio-cut-v2.ts';

const bundle=async name=>{
 const compiled=await build({entryPoints:[new URL('../src/'+name,import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,define:{'import.meta.env.VITE_API_URL':JSON.stringify('https://api.invalid')}});
 return import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
};
const token='A'.repeat(43),key='k'.repeat(43);
const pack='eae8d6c1-88b3-4c84-a605-b56e2982bd0a',beatA='bbf80bde-7b6a-4b18-8b1f-4e52eb98f776',beatB='3f0c1f8e-6c55-4b39-9a4e-0d6c4f1a2b3c';
const reply=(status,body)=>({status,ok:status>=200&&status<300,json:async()=>body});

test('cut copy writes a valid 16-bit WAV of exactly the selected part',()=>{
 const rate=8000,left=new Float32Array(rate*4).fill(.5),right=new Float32Array(rate*4).fill(-.5);
 const wav=encodeWavV2([left,right],rate,1,3);
 const view=new DataView(wav),text=(o,n)=>String.fromCharCode(...new Uint8Array(wav,o,n));
 assert.equal(text(0,4),'RIFF');assert.equal(text(8,4),'WAVE');assert.equal(text(36,4),'data');
 assert.equal(view.getUint16(22,true),2);assert.equal(view.getUint32(24,true),rate);assert.equal(view.getUint16(34,true),16);
 assert.equal(view.getUint32(40,true),2*rate*2*2,'2 s, 2 channels, 2 bytes');
 assert.equal(wav.byteLength,44+view.getUint32(40,true));
 assert.equal(view.getInt16(44,true),0,'fade-in starts silent (no click)');
 const middle=44+rate*2*2;
 assert.equal(view.getInt16(middle,true),Math.trunc(.5*0x7fff));
 assert.equal(view.getInt16(middle+2,true),Math.trunc(-.5*0x8000));
 assert.throws(()=>encodeWavV2([left],rate,1,1.2),/half a second/);
 assert.throws(()=>encodeWavV2([],rate,0,1),/Unsupported/);
});

test('loop selection is clamped, ordered and stops before the end of the track',()=>{
 assert.deepEqual(normalizeRegionV2(30,10,60),{start:10,end:30});
 assert.deepEqual(normalizeRegionV2(-4,90,60),{start:0,end:59.95});
 assert.equal(normalizeRegionV2(5,5.2,60),null);
 assert.equal(normalizeRegionV2(1,2,0),null);
 assert.equal(cutTitleV2('Night drive',65,95),'Night drive (cut 1.05-1.35)');
 assert.ok(cutTitleV2('x'.repeat(300),0,10).length<=180);
});

test('guest link reads per-track downloads, unlocks with a tab-scoped key and sends it on every request',async()=>{
 const store=new Map();
 const previous={fetch:globalThis.fetch,sessionStorage:globalThis.sessionStorage};
 globalThis.sessionStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 const calls=[];
 let locked=true;
 globalThis.fetch=async(url,options={})=>{
  calls.push({url:String(url),method:options.method||'GET',body:options.body});
  if(String(url).endsWith('/unlock'))return JSON.parse(options.body).password==='right'?reply(200,{key}):reply(403,{error:'Wrong password'});
  if(locked&&!String(url).includes('k='+key))return reply(401,{error:'Password required',passwordRequired:true});
  return reply(200,{project:{owner_id:7,kind:'pack',id:pack,title:'Pack',cover_file_id:null,
   tracks:[{id:beatA,owner_id:7,title:'A',audio_file_id:11,cover_file_id:null,download:true},{id:beatB,owner_id:7,title:'B',audio_file_id:12,cover_file_id:null,download:false}]},
   link:{downloads:'custom',comments:false,protected:true}});
 };
 try{
  const shared=await bundle('shared-link-v2.ts');
  await assert.rejects(shared.fetchSharedLinkV2(token),error=>error instanceof shared.SharedLinkLockedErrorV2);
  await assert.rejects(shared.unlockSharedLinkV2(token,'wrong'),/Wrong password/);
  assert.equal(shared.readShareKeyV2(token),null);
  await shared.unlockSharedLinkV2(token,'right');
  assert.equal(shared.readShareKeyV2(token),key);
  const link=await shared.fetchSharedLinkV2(token);
  assert.deepEqual([...link.downloadable],[beatA]);
  assert.deepEqual(link.link,{downloads:'custom',downloadAccess:'free',ownerName:null,comments:false,protected:true});
  assert.match(shared.sharedMediaUrlV2(token,'audio',11),new RegExp('/api/public/shared/'+token+'/audio/11\\?k='+key+'$'));
  const project={ownerId:7,kind:'pack',projectId:pack};
  assert.match(shared.sharedDownloadUrlV2(token,beatA,project),new RegExp('/download/'+beatA+'\\?k='+key+'&v=[0-9a-f-]{36}$'));
  assert.match(shared.sharedDownloadUrlV2(token,null,project),new RegExp('/shared/'+token+'/download\\?k='+key+'&v=[0-9a-f-]{36}$'),'whole pack');
  assert.equal(new Set(calls.filter(call=>call.method==='GET').map(call=>new URL(call.url).searchParams.get('v'))).size,1,'one visit id per tab');
  assert.throws(()=>shared.sharedDownloadUrlV2(token,'../x'),/Invalid track/);
  // A changed password revokes the key: the next 401 forgets it.
  locked=true;store.set('onece:share-key:'+token,'z'.repeat(43));
  await assert.rejects(shared.fetchSharedLinkV2(token),error=>error instanceof shared.SharedLinkLockedErrorV2);
  assert.equal(shared.readShareKeyV2(token),null);
 }finally{globalThis.fetch=previous.fetch;globalThis.sessionStorage=previous.sessionStorage;}
});

test('time comments: parse/sort, post with name and time, listening reports stay token-scoped',async()=>{
 const previous=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,options={})=>{
  calls.push({url:String(url),method:options.method||'GET',body:options.body?JSON.parse(options.body):null});
  if((options.method||'GET')==='POST'&&String(url).includes('/comments/'))return reply(201,{comment:{id:'9',name:'Ana',at:12.5,body:'Nice drop',createdAt:'2026-12-05T10:00:00Z'}});
  if(String(url).includes('/comments/'))return reply(200,{enabled:true,comments:[{id:'2',name:'B',at:40,body:'late'},{id:'1',name:'A',at:3,body:'early'},{id:'x',name:'bad',at:-1,body:'no'}]});
  return reply(200,{ok:true});
 };
 try{
  const shared=await bundle('shared-link-v2.ts');
  const listed=await shared.listSharedCommentsV2(token,beatA);
  assert.deepEqual(listed.comments.map(c=>c.id),['1','2']);
  const posted=await shared.postSharedCommentV2(token,beatA,{name:'Ana',body:'Nice drop',at:12.5});
  assert.equal(posted.at,12.5);
  assert.deepEqual(calls.at(-1).body,{name:'Ana',body:'Nice drop',at:12.5});
  assert.equal(shared.sharedListensPathV2(token),'/api/public/shared/'+token+'/listens');
  assert.equal(shared.formatCommentTimeV2(125.9),'2:05');
 }finally{globalThis.fetch=previous;}
});
