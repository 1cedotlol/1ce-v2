// T188: title and cover for link-preview robots. Mock database only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {handlePublicProfiles} from '../dist/public-profiles.js';
import {handleProjectSharing} from '../dist/project-sharing.js';

const OWNER=7;
const token='P'.repeat(43);
const packId='e2c0e2e6-2e40-4cdf-a207-1ba6cc66cc2a';
const beatOne='bbf80bde-7b6a-4b18-8b1f-4e52eb98f776';
const beatTwo='aa01aa01-7b6a-4b18-8b1f-4e52eb98f776';
const style={template:'edu-cd-ficha',palette:'gold'};
const beat=(id,title,cover=null)=>({id,title,owner_id:OWNER,audio_file_id:11,cover_file_id:cover,stems_file_id:null});

function shareDb({kind='pack',link=true,settings=null,project=true,unlocked=false,account={name:'Tof',username:'tofdidthat',email:'private@example.test'}}={}){
 const calls=[];
 const rowsFor=sql=>{
  if(sql.startsWith('SELECT owner_id,kind,project_id FROM v2_project_share_links'))return link?[{owner_id:OWNER,kind,project_id:kind==='pack'?packId:beatOne}]:[];
  if(sql.startsWith('SELECT link_active,password_hash'))return settings?[settings]:[];
  if(sql.startsWith('SELECT 1 FROM v2_share_unlocks'))return unlocked?[{ok:1}]:[];
  if(sql.startsWith('SELECT name,username FROM account_users'))return [account];
  if(sql.startsWith('SELECT id,cover_style FROM library_beats'))return [{id:beatOne,cover_style:style}];
  if(sql.startsWith('SELECT cover_style FROM library_packs'))return [{cover_style:style}];
  if(sql.includes('FROM library_pack_beats pb\n JOIN'))return [beat(beatOne,'First'),beat(beatTwo,'Second')];
  if(sql.includes('FROM library_packs p\n WHERE p.user_id='))return project?[{id:packId,title:'Private pack',owner_id:OWNER,cover_file_id:'30'}]:[];
  if(sql.includes('FROM library_beats b\n JOIN'))return project?[beat(beatOne,'Night Drive',12)]:[];
  return [];
 };
 return {calls,async query(sql,args=[]){calls.push({sql,args});const rows=rowsFor(sql);return {rows,rowCount:rows.length};}};
}
async function get(db,path,viewer=null){
 const req=Readable.from([]);req.method='GET';req.headers={};req.url='/api/public/shared/'+path;
 const res={writeHead(status,headers){this.status=status;this.headers=headers;},end(value){this.text=value;this.body=JSON.parse(value);}};
 const pathname=req.url.split('?')[0],user=async()=>viewer===null?null:{id:viewer};
 // Same order as server.ts, so the sharing router must let this path through.
 if(!await handleProjectSharing(req,res,pathname,db,user))assert.equal(await handlePublicProfiles(req,res,pathname,db,user),true);
 return res;
}
const writes=db=>db.calls.filter(c=>!c.sql.trimStart().startsWith('SELECT')).map(c=>c.sql);

test('a shared pack preview has the title, cover, author and live beat count only',async()=>{
 const db=shareDb();
 const res=await get(db,token+'/preview');
 assert.equal(res.status,200);
 assert.equal(res.headers['Cache-Control'],'no-store');
 assert.deepEqual(res.body,{preview:{id:packId,owner_id:OWNER,kind:'pack',title:'Private pack',author:'Tof',bpm:null,track_count:2,cover_file_id:30,cover_style:style}});
});

test('a shared beat preview has no track count',async()=>{
 const res=await get(shareDb({kind:'beat'}),token+'/preview');
 assert.equal(res.status,200);
 assert.deepEqual(res.body,{preview:{id:beatOne,owner_id:OWNER,kind:'beat',title:'Night Drive',author:'Tof',bpm:null,track_count:null,cover_file_id:12,cover_style:style}});
});

test('a preview writes nothing, while the page itself still records an open',async()=>{
 for(const viewer of [null,9]){
  const db=shareDb();
  assert.equal((await get(db,token+'/preview',viewer)).status,200);
  assert.deepEqual(writes(db),[],'no event, notification or rate-limit row');
 }
 const page=shareDb();
 assert.equal((await get(page,token)).status,200);
 assert.ok(writes(page).some(sql=>sql.startsWith('INSERT INTO v2_share_events')));
});

test('missing, malformed, turned-off and deleted links are 404',async()=>{
 const off={link_active:false,password_hash:null,password_version:0,downloads:'all',comments_enabled:true,notify:true};
 for(const [options,value] of [[{link:false},token],[{},'short'],[{settings:off},token],[{project:false},token]]){
  const db=shareDb(options),res=await get(db,value+'/preview');
  assert.equal(res.status,404);
  assert.deepEqual(res.body,{error:'Shared project not found'});
  assert.deepEqual(writes(db),[]);
 }
});

test('a password-protected link is 401 and leaks no title, cover or author',async()=>{
 const settings={link_active:true,password_hash:'scrypt$x$y',password_version:1,downloads:'all',comments_enabled:true,notify:true};
 const db=shareDb({settings}),res=await get(db,token+'/preview');
 assert.equal(res.status,401);
 assert.deepEqual(res.body,{error:'Password required',passwordRequired:true});
 assert.equal(db.calls.some(c=>/library_|account_users/.test(c.sql)),false,'project data is never read');
 assert.deepEqual(writes(db),[]);
 assert.equal((await get(shareDb({settings,unlocked:true}),token+'/preview?k='+'K'.repeat(43))).status,200);
});

test('the author is never an e-mail address',async()=>{
 const author=async account=>(await get(shareDb({account}),token+'/preview')).body.preview.author;
 assert.equal(await author({name:'me@example.test',username:'tofdidthat'}),'tofdidthat');
 assert.equal(await author({name:null,username:'tofdidthat'}),'tofdidthat');
 assert.equal(await author({name:null,username:null}),null);
});
