// T226: the Piropo templates belong to the accounts in PIROPO_USER_IDS only.
// The real router over HTTP with a mocked database and R2; no PostgreSQL or users.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';

const WEB='https://web.t226.invalid';
Object.assign(process.env,{DATABASE_URL:'postgresql://test:test@127.0.0.1:1/test',WEB_ORIGIN:WEB,
 R2_ACCOUNT_ID:'test',R2_ACCESS_KEY_ID:'test',R2_SECRET_ACCESS_KEY:'test',R2_BUCKET_NAME:'test'});
const {apiServer,apiPool}=await import('../dist/server.js');
const {r2Storage}=await import('../dist/storage.js');
const {PIROPO_TEMPLATE_IDS_V2}=await import('../dist/private-templates.js');
const {COVER_CD_TEMPLATE_IDS_V2}=await import('../dist/cover-style.js');
apiServer.listen(0,'127.0.0.1');await once(apiServer,'listening');
const base='http://127.0.0.1:'+apiServer.address().port;
test.after(async()=>{apiServer.closeAllConnections();await new Promise(done=>apiServer.close(done));});

const PIROPO=42,COMMON=7,ADMIN=9;
const allowed=['edu-cd-piropo','piropo-logo'],refused={error:'This template is not available for your account'};
const piropoCover={color:'plum',template:'edu-cd-piropo',showTitle:false},commonCover={color:'plum',template:'edu-cd-radar',showTitle:false};
const beat='bbf80bde-7b6a-4b18-8b1f-4e52eb98f776',shareToken='P'.repeat(43);
const sha=value=>createHash('sha256').update(value).digest('hex');
const session=id=>String(id).padStart(64,'0');
const sessions=new Map([PIROPO,COMMON,ADMIN].map(id=>[sha(session(id)),id]));

// Every account owns `beat` and may edit it for the others: only the template rule can refuse.
let queries=[],saved;
const writes=()=>queries.filter(sql=>/^\s*(UPDATE|INSERT|DELETE)/.test(sql));
async function query(sql,args=[]){
 queries.push(sql);
 const rows=(()=>{
  if(sql.includes('FROM account_sessions s JOIN account_users u')){const id=sessions.get(args[0]);return id?[{id,email:'u'+id+'@t226.invalid',name:'User',username:'user'+id}]:[];}
  if(sql.startsWith('SELECT avatar_key FROM account_users'))return [{avatar_key:null}];
  if(sql.startsWith('SELECT 1 FROM v2_project_collaborators'))return [{ok:1}];
  if(sql.includes('FOR UPDATE'))return [{id:beat,title:'Night Drive',track_type:'beat'}];
  if(sql.startsWith("SELECT cover_style->>'template'"))return [{template:saved?.template??null}];
  if(/^UPDATE library_beats SET cover_style=\$1/.test(sql)){saved=JSON.parse(args[0]);return [{id:beat,title:'Night Drive',cover_style:saved}];}
  // The public link of a beat of the Piropo account.
  if(sql.startsWith('SELECT owner_id,kind,project_id FROM v2_project_share_links'))return [{owner_id:PIROPO,kind:'beat',project_id:beat}];
  if(sql.startsWith('SELECT name,username FROM account_users'))return [{name:'Piropo',username:'piropo'}];
  if(sql.startsWith('SELECT id,cover_style FROM library_beats'))return [{id:beat,cover_style:saved}];
  if(sql.includes('FROM library_beats b\n JOIN'))return [{id:beat,title:'Night Drive',owner_id:PIROPO,audio_file_id:11,cover_file_id:null,stems_file_id:null}];
  // The public profile of the Piropo account.
  if(sql.startsWith('SELECT id,name,picture,username'))return [{id:PIROPO,name:'Piropo',username:'piropo'}];
  if(sql.startsWith('SELECT pub.kind'))return [{kind:'beat',id:beat,owner_id:PIROPO,title:'Night Drive',cover_file_id:null,cover_style:saved,track_count:null}];
  return [];
 })();
 return {rows,rowCount:rows.length};
}
test.beforeEach(t=>{
 queries=[];saved=null;
 Object.assign(process.env,{PIROPO_USER_IDS:' 1, '+PIROPO+' ,',ADMIN_USER_IDS:String(ADMIN)});
 t.mock.method(apiPool,'query',query);
 t.mock.method(apiPool,'connect',async()=>({query,release(){}}));
 t.mock.method(r2Storage().s3,'send',async()=>({}));
});
async function call(method,path,who,body,type='application/json'){
 const response=await fetch(base+path,{method,headers:{Origin:WEB,...(who?{Cookie:'onece_v2_session='+session(who)}:{}),...(body?{'Content-Type':type}:{})},
  body:body&&(Buffer.isBuffer(body)?body:JSON.stringify(body))});
 return {status:response.status,json:await response.json()};
}
const save=(who,coverStyle,path='/api/library/projects/beat/'+beat)=>call('PATCH',path,who,{coverStyle});
const png=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0,0,0,0,0]);

test('the private ids are the ones of the web app',async()=>{
 assert.deepEqual([...PIROPO_TEMPLATE_IDS_V2],allowed);
 assert.ok(COVER_CD_TEMPLATE_IDS_V2.includes('edu-cd-piropo'));
 assert.match(await readFile(new URL('../../web/src/video-art-v2.ts',import.meta.url),'utf8'),/id:'piropo-logo'/);
});

test('/auth/me and every profile edit name the private templates of the account',async()=>{
 for(const [who,expected] of [[PIROPO,allowed],[COMMON,[]],[ADMIN,[]]]){
  for(const [method,path,body,type] of [
   ['GET','/auth/me'],['PATCH','/auth/me',{username:'new.name'}],['PATCH','/auth/me',{links:[]}],
   ['POST','/auth/me/avatar',png,'image/png'],['DELETE','/auth/me/avatar']
  ]){
   const {status,json}=await call(method,path,who,body,type);
   assert.equal(status,200,method+' '+path);
   assert.equal(json.user.id,who);
   assert.deepEqual(json.user.privateTemplates,expected,method+' '+path+' as '+who);
  }
 }
 assert.equal((await call('GET','/auth/me')).status,401);
});

test('an empty or missing list gives access to nobody',async()=>{
 for(const value of ['',' , ',undefined]){
  if(value===undefined)delete process.env.PIROPO_USER_IDS;else process.env.PIROPO_USER_IDS=value;
  for(const who of [PIROPO,COMMON,ADMIN]){
   assert.deepEqual((await call('GET','/auth/me',who)).json.user.privateTemplates,[]);
   assert.equal((await save(who,piropoCover)).status,403);
  }
 }
 assert.deepEqual(writes(),[]);
});

test('an id must match whole: part of an id or a username is not enough',async()=>{
 for(const value of ['4','2','142','421','user'+PIROPO,'@user'+PIROPO]){
  process.env.PIROPO_USER_IDS=value;
  assert.deepEqual((await call('GET','/auth/me',PIROPO)).json.user.privateTemplates,[],value);
 }
});

test('only a listed account saves the Piropo cover, on its projects and on shared ones',async()=>{
 for(const path of ['/api/library/projects/beat/'+beat,'/api/collab/'+COMMON+'/beat/'+beat,'/api/collab/'+PIROPO+'/beat/'+beat]){
  for(const who of [COMMON,ADMIN]){
   queries=[];
   const answer=await save(who,piropoCover,path);
   assert.equal(answer.status,403,path);
   assert.deepEqual(answer.json,refused);
   assert.deepEqual(writes(),[],'nothing is written');
   assert.equal(saved,null);
  }
  const done=await save(PIROPO,piropoCover,path);
  assert.equal(done.status,200,path);
  assert.deepEqual(done.json.project.cover_style,piropoCover);
  saved=null;
 }
});

test('a project that already has the Piropo cover keeps it when another account edits it',async()=>{
 for(const path of ['/api/library/projects/beat/'+beat,'/api/collab/'+PIROPO+'/beat/'+beat]){
  for(const who of [COMMON,ADMIN]){
   saved=piropoCover;
   for(const change of [{color:'navy'},{showTitle:true}]){
    const answer=await save(who,{...piropoCover,...change},path);
    assert.equal(answer.status,200,path);
    assert.deepEqual(saved,{...piropoCover,...change});
   }
   // Once the cover is another one, or none, the way back is closed.
   for(const other of [commonCover,null]){
    saved=piropoCover;
    assert.equal((await save(who,other,path)).status,200);
    queries=[];
    const back=await save(who,piropoCover,path);
    assert.equal(back.status,403,path);
    assert.deepEqual(back.json,refused);
    assert.deepEqual(writes(),[]);
    assert.deepEqual(saved,other);
   }
  }
 }
});

test('the other templates, the reset and bad styles answer as before',async()=>{
 for(const path of ['/api/library/projects/beat/'+beat,'/api/collab/'+PIROPO+'/beat/'+beat]){
  assert.equal((await save(COMMON,commonCover,path)).status,200);
  assert.deepEqual(saved,commonCover);
  assert.equal((await save(COMMON,{...commonCover,template:null},path)).status,200);
  assert.equal((await save(COMMON,null,path)).status,200);
  assert.equal(saved,null);
  // The logo exists only in the video editor: it is not a cover for anyone.
  assert.equal((await save(PIROPO,{...piropoCover,template:'piropo-logo'},path)).status,400);
  assert.equal((await save(COMMON,{...piropoCover,extra:1},path)).status,400);
 }
});

test('everyone still sees the Piropo cover, by link and on the profile',async()=>{
 saved=piropoCover;
 for(const who of [null,COMMON,ADMIN,PIROPO]){
  const link=await call('GET','/api/public/shared/'+shareToken,who);
  assert.equal(link.status,200);
  assert.deepEqual(link.json.project.cover_style,piropoCover);
  assert.deepEqual(link.json.project.tracks[0].cover_style,piropoCover);
  assert.deepEqual((await call('GET','/api/public/shared/'+shareToken+'/preview',who)).json.preview.cover_style,piropoCover);
  assert.deepEqual((await call('GET','/api/public/profile/piropo',who)).json.catalog[0].cover_style,piropoCover);
 }
});
