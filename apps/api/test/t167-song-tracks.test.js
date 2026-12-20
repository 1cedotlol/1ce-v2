// T167 songs with vocals: a song is its own item linked to one beat. The beat's
// stems never go to a song by accident, songs are not published in v1, and the
// API names every refusal with a stable code. Fake database; migration 037 runs
// in the PostgreSQL smoke (scripts/s2-migration-smoke.mjs and migrations-pg-smoke.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {handleProjectActions} from '../dist/project-actions.js';
import {handleLibraryFiles} from '../dist/library-files.js';
import {handlePublicProfiles} from '../dist/public-profiles.js';
import {enqueuePublication} from '../dist/publishing-jobs.js';
import {cleanArtistName,parseTrackType,trackTypeOf} from '../dist/song-tracks.js';

const OWNER=1;
const BEAT='11111111-1111-4111-8111-111111111111';
const SONG='22222222-2222-4222-8222-222222222222';
const OTHER='33333333-3333-4333-8333-333333333333';
const PACK='44444444-4444-4444-8444-444444444444';

function fakeDb({beats=[],published=[],members=[],files=[]}={}){
 const state={
  beats:new Map(beats.map(b=>[b.id,{user_id:OWNER,track_type:'beat',base_beat_id:null,artist_name:null,stems_file_id:null,deleted_at:null,...b}])),
  published:new Set(published),members,
  files:new Map(files.map(f=>[f.id,{user_id:OWNER,status:'ready',...f}])),
  calls:[],inserted:[]
 };
 const live=(id,owner)=>{const b=state.beats.get(id);return b&&b.user_id===owner&&!b.deleted_at?b:null;};
 const one=row=>({rowCount:row?1:0,rows:row?[row]:[]});
 const isSong=id=>state.beats.get(id)?.track_type==='song';
 async function query(sql,args=[]){
  state.calls.push({sql,args});
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)||sql.startsWith('SELECT pg_advisory_xact_lock'))return {rowCount:0,rows:[]};
  if(sql.includes('FOR UPDATE')&&sql.includes('FROM library_beats')){
   const b=live(args[0],args[1]);return one(b&&{id:args[0],title:'Track',cover_file_id:null,track_type:b.track_type});
  }
  if(sql.includes('FOR UPDATE')&&sql.includes('FROM library_packs'))return one(args[0]===PACK&&{id:PACK,title:'Pack',cover_file_id:null});
  if(sql.includes('AS has_songs')){
   const [owner,id]=args;
   return one({has_songs:[...state.beats.values()].some(b=>b.user_id===owner&&b.base_beat_id===id),
    published:state.published.has('beat:'+id),
    in_published_pack:state.members.some(m=>m.beat_id===id&&state.published.has('pack:'+m.pack_id))});
  }
  if(sql.startsWith('SELECT track_type FROM library_beats')){const b=live(args[0],args[1]);return one(b&&{track_type:b.track_type});}
  if(sql.includes('AS pack_song'))return one({song:args[1].some(isSong),
   pack_song:state.members.some(m=>args[2].includes(m.pack_id)&&isSong(m.beat_id))});
  if(sql.includes('AS blocked'))return one({blocked:state.published.has('pack:'+args[1])&&args[2].some(isSong)});
  if(sql.includes('library_beat_versions')&&sql.includes('AS song'))
   return one({song:[...state.beats.values()].some(b=>b.track_type==='song'&&b.audio_file_id===args[1])});
  if(sql.startsWith("SELECT id FROM library_files WHERE id=$1 AND user_id=$2 AND kind='stems'")){
   const f=state.files.get(Number(args[0]));return one(f&&f.kind==='stems'&&f.user_id===args[1]&&{id:f.id});
  }
  if(sql.startsWith('UPDATE library_beats SET stems_file_id=$1 WHERE id=$2 AND user_id=$3 AND stems_file_id IS NULL')){
   const b=live(args[1],args[2]);if(!b||b.stems_file_id!=null)return one(null);
   b.stems_file_id=args[0];return one({id:args[1]});
  }
  if(sql.startsWith('UPDATE library_beats SET stems_file_id=$1 WHERE id=$2 AND user_id=$3 RETURNING')){
   const b=live(args[1],args[2]);b.stems_file_id=args[0];return one({id:args[1],...b});
  }
  if(sql.startsWith("UPDATE library_beats SET track_type='beat'")){
   const b=live(args[0],args[1]);Object.assign(b,{track_type:'beat',base_beat_id:null,artist_name:null});return one({id:args[0],...b});
  }
  if(sql.startsWith("UPDATE library_beats SET track_type='song'")){
   const [hasBase,base,hasArtist,artist,id,owner]=args,b=live(id,owner);
   b.track_type='song';if(hasBase)b.base_beat_id=base;if(hasArtist)b.artist_name=artist;
   return one({id,...b});
  }
  if(sql.startsWith("SELECT id,kind FROM library_files WHERE user_id=$1 AND status='ready'")){
   const rows=args[1].map(id=>state.files.get(Number(id))).filter(f=>f&&f.user_id===args[0]).map(f=>({id:f.id,kind:f.kind}));
   return {rowCount:rows.length,rows};
  }
  if(sql.startsWith('SELECT id,deleted_at,track_type FROM library_beats')||sql.startsWith('SELECT b.id,b.deleted_at,b.stems_file_id,b.track_type')){
   const [id,b]=[...state.beats.entries()].find(([,x])=>x.user_id===args[0]&&x.audio_file_id===args[1])||[];
   return one(b&&{id,deleted_at:b.deleted_at,track_type:b.track_type,stems_file_id:b.stems_file_id,published:state.published.has('beat:'+id)});
  }
  if(sql.startsWith('INSERT INTO library_beats(')){
   const [id,user_id,title,audio_file_id,cover_file_id,stems_file_id,track_type,base_beat_id,artist_name]=args;
   state.inserted.push({id,user_id,title,audio_file_id,cover_file_id,stems_file_id,track_type,base_beat_id,artist_name});
   return one({id});
  }
  if(sql.startsWith('SELECT id FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL')){const b=live(args[0],args[1]);return one(b&&{id:args[0]});}
  if(sql.startsWith('INSERT INTO v2_public_projects')){state.published.add(args[1]+':'+args[2]);return one({});}
  if(sql.startsWith('SELECT beat_id FROM library_pack_beats'))return {rowCount:0,rows:[]};
  throw Error('Unexpected SQL in T167 fake: '+sql.slice(0,90));
 }
 return {state,query,connect:async()=>({query,release(){}})};
}
const writes=db=>db.state.calls.filter(c=>/^(UPDATE|INSERT|DELETE)/.test(c.sql));
function request(method,body,headers={}){
 const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);
 req.method=method;req.headers={'content-type':'application/json',...headers};
 return req;
}
const response=()=>({status:0,body:null,writeHead(status){this.status=status;},end(raw){this.body=raw?JSON.parse(raw):null;}});
async function project(db,method,path,body){
 const res=response();
 assert.equal(await handleProjectActions(request(method,body),res,'/api/library/projects/'+path,db,async()=>({id:OWNER})),true);
 return res;
}
const storage={storageFactory:()=>({s3:{async send(){throw Error('No storage in T167 tests');}},bucket:'none'})};
async function createBeat(db,body,{desktop=false}={}){
 const res=response();
 const req=request('POST',body,desktop?{authorization:'Bearer upload-token-for-tests'}:{});
 assert.equal(await handleLibraryFiles(req,res,'/api/library/files/beats',db,async()=>({id:OWNER}),
  {...storage,desktopUser:async()=>({id:OWNER})}),true);
 return res;
}
async function publishWorld(db,kind,id){
 const res=response();
 assert.equal(await handlePublicProfiles(request('POST'),res,'/api/public/publish/'+kind+'/'+id,db,async()=>({id:OWNER})),true);
 return res;
}
const library=()=>fakeDb({
 beats:[{id:BEAT,audio_file_id:10},{id:SONG,audio_file_id:20,track_type:'song',base_beat_id:BEAT,artist_name:'Lia'},{id:OTHER,audio_file_id:30}],
 files:[{id:10,kind:'audio'},{id:20,kind:'audio'},{id:30,kind:'audio'},{id:40,kind:'audio'},{id:50,kind:'stems'},{id:51,kind:'stems'}]
});

test('track type and artist values are read strictly',()=>{
 assert.equal(parseTrackType('song'),'song');assert.equal(parseTrackType('beat'),'beat');
 for(const bad of ['Song','vocals','',null,1])assert.equal(parseTrackType(bad),null);
 assert.equal(trackTypeOf('song'),'song');assert.equal(trackTypeOf(null),'beat');assert.equal(trackTypeOf('other'),'beat');
 assert.equal(cleanArtistName('  Lia \n  Santos\t'),'Lia Santos');
 assert.equal(cleanArtistName('   '),null);assert.equal(cleanArtistName(null),null);
 assert.equal(cleanArtistName('x'.repeat(80)),'x'.repeat(80));
 assert.equal(cleanArtistName('x'.repeat(81)),undefined);assert.equal(cleanArtistName(7),undefined);
});

test('stems-attach keeps beat stems off a song unless the caller expects a song',async()=>{
 const db=library();
 const refused=await project(db,'POST','beat/'+SONG+'/stems-attach',{stemsFileId:50});
 assert.equal(refused.status,409);
 assert.deepEqual(refused.body,{code:'track_type_mismatch',error:'This track is a song with vocals, not a beat',trackType:'song'});
 const desktop=await project(db,'POST','beat/'+SONG+'/stems-attach',{stemsFileId:50,expectedTrackType:'beat'});
 assert.equal(desktop.status,409);assert.equal(desktop.body.code,'track_type_mismatch');
 assert.equal(writes(db).length,0,'nothing is written on a refusal');
 assert.deepEqual((await project(db,'POST','beat/'+SONG+'/stems-attach',{stemsFileId:50,expectedTrackType:'nope'})).body,
  {code:'invalid_track_type',error:'Invalid track type'});
 const own=await project(db,'POST','beat/'+SONG+'/stems-attach',{stemsFileId:50,expectedTrackType:'song'});
 assert.equal(own.status,200);assert.deepEqual(own.body,{stemsFileId:50});
 assert.equal(db.state.beats.get(SONG).stems_file_id,50);
 const again=await project(db,'POST','beat/'+SONG+'/stems-attach',{stemsFileId:51,expectedTrackType:'song'});
 assert.equal(again.status,409);assert.match(again.body.error,/This song already has stems; existing stems were kept/);
 // A beat asked for as a song is refused the same way.
 const wrong=await project(db,'POST','beat/'+BEAT+'/stems-attach',{stemsFileId:51,expectedTrackType:'song'});
 assert.deepEqual(wrong.body,{code:'track_type_mismatch',error:'This track is a beat, not a song with vocals',trackType:'beat'});
 assert.equal((await project(db,'POST','beat/'+BEAT+'/stems-attach',{stemsFileId:51})).status,200);
});

test('PATCH stems names the track type to add stems; removing them stays free',async()=>{
 const db=library();
 assert.equal((await project(db,'PATCH','beat/'+SONG,{stemsFileId:50})).body.code,'track_type_mismatch');
 assert.equal((await project(db,'PATCH','beat/'+SONG,{stemsFileId:50,expectedTrackType:'song'})).status,200);
 assert.equal((await project(db,'PATCH','beat/'+SONG,{stemsFileId:null})).status,200);
 assert.equal(db.state.beats.get(SONG).stems_file_id,null);
 // expectedTrackType only qualifies a stems change.
 assert.equal((await project(db,'PATCH','beat/'+SONG,{title:'X',expectedTrackType:'song'})).status,400);
});

test('marking a beat as a song links one beat and an optional artist',async()=>{
 const db=library();
 const marked=await project(db,'PATCH','beat/'+OTHER,{trackType:'song',baseBeatId:BEAT.toUpperCase(),artistName:'  Ana  '});
 assert.equal(marked.status,200);
 assert.equal(marked.body.project.track_type,'song');
 assert.equal(marked.body.project.base_beat_id,BEAT);
 assert.equal(marked.body.project.artist_name,'Ana');
 // Change beat later: no trackType needed for a song.
 const unlinked=await project(db,'PATCH','beat/'+OTHER,{baseBeatId:null});
 assert.equal(unlinked.status,200);assert.equal(unlinked.body.project.base_beat_id,null);assert.equal(unlinked.body.project.artist_name,'Ana');
 // Mark as beat clears the song fields.
 const back=await project(db,'PATCH','beat/'+OTHER,{trackType:'beat'});
 assert.deepEqual([back.body.project.track_type,back.body.project.base_beat_id,back.body.project.artist_name],['beat',null,null]);
});

test('song links refuse a song as base, itself, a beat with songs, and published tracks',async()=>{
 const db=library();
 const cases=[
  [{trackType:'song',baseBeatId:SONG},OTHER,409,'base_is_song'],
  [{trackType:'song',baseBeatId:OTHER},OTHER,400,'base_beat_unavailable'],
  [{trackType:'song',baseBeatId:'55555555-5555-4555-8555-555555555555'},OTHER,400,'base_beat_unavailable'],
  [{trackType:'song'},BEAT,409,'beat_has_songs'],
  [{trackType:'beat',artistName:'Lia'},SONG,400,'invalid_song_fields'],
  [{trackType:'song',baseBeatId:'not-a-uuid'},OTHER,400,'invalid_song_fields'],
  [{trackType:'song',artistName:'x'.repeat(81)},OTHER,400,'invalid_song_fields'],
  [{trackType:'vocal'},OTHER,400,'invalid_track_type'],
  // A beat that is not a song cannot take song fields without trackType.
  [{artistName:'Lia'},OTHER,409,'track_type_mismatch']
 ];
 for(const [body,id,status,code] of cases){
  const out=await project(db,'PATCH','beat/'+id,body);
  assert.equal(out.status,status,JSON.stringify(body));assert.equal(out.body.code,code,JSON.stringify(body));
 }
 assert.equal((await project(db,'PATCH','pack/'+PACK,{trackType:'song'})).status,400,'packs are never songs');
 assert.equal(writes(db).length,0);
 const published=fakeDb({beats:[{id:OTHER,audio_file_id:30}],published:['beat:'+OTHER]});
 const blocked=await project(published,'PATCH','beat/'+OTHER,{trackType:'song'});
 assert.equal(blocked.status,409);assert.equal(blocked.body.code,'song_publish_unavailable');
 const inPack=fakeDb({beats:[{id:OTHER,audio_file_id:30}],published:['pack:'+PACK],members:[{pack_id:PACK,beat_id:OTHER}]});
 assert.equal((await project(inPack,'PATCH','beat/'+OTHER,{trackType:'song'})).body.code,'song_publish_unavailable');
});

test('songs are not published to World, alone or inside a pack',async()=>{
 const db=fakeDb({beats:[{id:BEAT,audio_file_id:10},{id:SONG,audio_file_id:20,track_type:'song'}],members:[{pack_id:PACK,beat_id:SONG}]});
 const world=await publishWorld(db,'beat',SONG);
 assert.equal(world.status,409);
 assert.deepEqual(world.body,{code:'song_publish_unavailable',error:'Publishing songs with vocals is not available yet'});
 const batch=await project(db,'POST','batch',{action:'publish',projects:[{kind:'beat',id:BEAT},{kind:'beat',id:SONG}]});
 assert.equal(batch.status,409);assert.equal(batch.body.code,'song_publish_unavailable');
 const pack=await project(db,'POST','batch',{action:'publish',projects:[{kind:'pack',id:PACK}]});
 assert.equal(pack.body.error,'Packs with songs with vocals cannot be published yet');
 assert.equal(db.state.published.size,0,'nothing was published');
 assert.equal((await publishWorld(db,'beat',BEAT)).status,200,'a beat still publishes');
});

test('a published pack cannot take a song',async()=>{
 const db=fakeDb({beats:[{id:SONG,audio_file_id:20,track_type:'song'}],published:['pack:'+PACK]});
 const add=await project(db,'POST','batch',{action:'add',targetPackId:PACK,projects:[{kind:'beat',id:SONG}]});
 assert.equal(add.status,409);assert.equal(add.body.error,'Songs with vocals cannot be added to a published pack yet');
 const direct=await project(db,'POST','pack/'+PACK+'/add',{sourceKind:'beat',sourceId:SONG});
 assert.equal(direct.status,409);assert.equal(direct.body.code,'song_publish_unavailable');
});

test('POST files/beats creates songs and never hands a song to a beat upload',async()=>{
 const db=library();
 const song=await createBeat(db,{title:'Night (feat. Ana)',audioFileId:40,trackType:'song',baseBeatId:BEAT,artistName:'Ana'});
 assert.equal(song.status,201);assert.equal(song.body.trackType,'song');
 assert.deepEqual(db.state.inserted.map(x=>[x.track_type,x.base_beat_id,x.artist_name]),[['song',BEAT,'Ana']]);
 // Reuse: the type must match; a stems upload never lands on an existing song.
 const reuse=await createBeat(db,{title:'Again',audioFileId:20});
 assert.deepEqual(reuse.body,{id:SONG,reused:true,trackType:'song'});
 const stems=await createBeat(db,{title:'Again',audioFileId:20,stemsFileId:50});
 assert.equal(stems.status,409);
 assert.deepEqual(stems.body,{code:'track_type_mismatch',error:'This audio is already a song with vocals in your library',trackType:'song',id:SONG});
 const desktop=await createBeat(db,{title:'Again',audioFileId:20,expectedTrackType:'beat'},{desktop:true});
 assert.equal(desktop.status,409);assert.equal(desktop.body.code,'track_type_mismatch');
 assert.equal((await createBeat(db,{title:'Again',audioFileId:10,trackType:'song'})).body.code,'track_type_mismatch');
 assert.deepEqual((await createBeat(db,{title:'Again',audioFileId:10,expectedTrackType:'beat'})).body,{id:BEAT,reused:true,trackType:'beat'});
 // Validation happens before any database work.
 const before=db.state.calls.length;
 for(const [body,code] of [
  [{trackType:'Song'},'invalid_track_type'],
  [{trackType:'song',expectedTrackType:'beat'},'invalid_track_type'],
  [{artistName:'Ana'},'invalid_song_fields'],
  [{trackType:'beat',baseBeatId:BEAT},'invalid_song_fields'],
  [{trackType:'song',baseBeatId:'nope'},'invalid_song_fields']
 ]){
  const out=await createBeat(db,{title:'X',audioFileId:30,...body});
  assert.equal(out.status,400);assert.equal(out.body.code,code,JSON.stringify(body));
 }
 assert.equal(db.state.calls.length,before);
 const onSong=await createBeat(fakeDb({beats:[{id:SONG,audio_file_id:20,track_type:'song'}],files:[{id:40,kind:'audio'}]}),
  {title:'Remix',audioFileId:40,trackType:'song',baseBeatId:SONG});
 assert.equal(onSong.status,409);assert.equal(onSong.body.code,'base_is_song');
});

test('YouTube, Instagram and TikTok jobs refuse a song audio before any job is saved',async()=>{
 const calls=[];
 const db={async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT user_id,generation FROM v2_youtube_connections'))return {rowCount:1,rows:[{user_id:OWNER,generation:'00000000-0000-4000-8000-000000000001'}]};
  if(sql.startsWith('SELECT count(*)::int AS total FROM v2_publication_jobs'))return {rowCount:1,rows:[{total:0}]};
  if(sql.startsWith('SELECT id,kind,byte_size FROM library_files'))return {rowCount:2,rows:[{id:20,kind:'audio',byte_size:100},{id:21,kind:'cover',byte_size:100}]};
  if(sql.includes('library_beat_versions')&&sql.includes('AS song'))return {rowCount:1,rows:[{song:true}]};
  return {rowCount:0,rows:[]};
 }};
 const pool={...db,connect:async()=>({query:db.query,release(){}})};
 await assert.rejects(enqueuePublication(pool,OWNER,{requestId:'6c4f1f7e-4a8e-4a59-9f43-1d4c51f2c001',title:'Night',
  targets:[{platform:'youtube',variant:'standard'}],privacy:'private',audioFileId:20,coverFileId:21}),
 error=>error.code==='song_publish_unavailable'&&error.status===409);
 assert.equal(calls.some(sql=>sql.startsWith('INSERT')),false);
 assert.equal(calls.at(-1),'ROLLBACK');
});
