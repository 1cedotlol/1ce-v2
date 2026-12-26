// T198 share listens: the real compiled API over HTTP and a disposable
// PostgreSQL. A guest, a signed-in visitor, the owner, a robot and an unrelated
// account use the same share links; the owner reads who listened and for how long.
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t198_ci is created.
//  - Local: T198_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import pg from 'pg';

const local=process.env.T198_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T198 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T198 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t198_ci');
 await admin.query('CREATE DATABASE onece_t198_ci');
 await admin.end();
 url.pathname='/onece_t198_ci';
 databaseUrl=url.toString();
}

const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T198 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
const migration=name=>db.query(readFileSync(resolve(migrations,name),'utf8'));
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())await migration(file);
await migration('044_share_listens.sql'); // running it again changes nothing

const WEB='https://web.t198.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_EMAILS:'',ADMIN_USER_IDS:'',
 GOOGLE_CLIENT_ID:'t198-client',GOOGLE_CLIENT_SECRET:'t198-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t198.invalid/auth/google/callback',
 R2_ACCOUNT_ID:'t198-fake-account',R2_ACCESS_KEY_ID:'t198-fake-key',R2_SECRET_ACCESS_KEY:'t198-fake-secret',R2_BUCKET_NAME:'t198-never-used'
});
const {apiServer,apiPool}=await import('../dist/server.js');
const {handleProjectSharing}=await import('../dist/project-sharing.js');
const {anonymizeOldVisitsV2}=await import('../dist/share-listens.js');

let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};
const ok=(value,message)=>{checks++;assert.ok(value,message);};

// ---------- Seed ----------
async function account(username,name){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,username) VALUES($1,true,$2,$3) RETURNING id',[username+'@t198.invalid',name,username])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,token};
}
const owner=await account('alice_t198','Alice'),nina=await account('nina_t198','Nina'),stranger=await account('bob_t198','Bob');
async function beat(user,title){
 const file=(await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,'audio',$2,$3,'audio/mpeg',4,'ready',$4) RETURNING id`,[user.id,'users/'+user.id+'/t198/'+randomUUID()+'.mp3',title+'.mp3',sha(randomUUID())])).rows[0].id;
 const id=randomUUID();
 await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[id,user.id,title,file]);
 return id;
}
const first=await beat(owner,'First'),second=await beat(owner,'Second'),outside=await beat(owner,'Outside'),pack=randomUUID();
await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[pack,owner.id,'The pack']);
await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,0),($1,$3,1)',[pack,first,second]);

await new Promise((done,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',done);});
const base='http://127.0.0.1:'+apiServer.address().port;
const PHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Instagram 350.0.0';
async function call(method,path,{who,body,agent=PHONE,type='application/json',at=base}={}){
 const headers={Origin:WEB,'User-Agent':agent,...(who?{Cookie:'onece_v2_session='+who.token}:{}),...(body===undefined?{}:{'Content-Type':type})};
 const response=await fetch(at+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const text=await response.text();let json=null;try{json=JSON.parse(text);}catch{}
 return {status:response.status,text,json};
}
const share=async body=>{const out=await call('POST','/api/public/share/pack/'+pack,{who:owner,body});return out;};
const rows=async(where,args=[])=>(await db.query('SELECT * FROM v2_share_events WHERE '+where+' ORDER BY id',args)).rows;
const read=async(who=owner)=>call('GET',`/api/sharing/pack/${pack}/listens`,{who});
const play=(playId,beatId,listened,heard=listened,duration=100)=>({playId,beatId,listened,heard,duration});
/** Moves a play into the past, as if the person had been listening that long. */
const age=(playId,seconds)=>db.query("UPDATE v2_share_events SET created_at=created_at-$2::int*interval '1 second' WHERE play_id=$1",[playId,seconds]);

// ---------- Links: with and without a person ----------
const plainShare=await share(),plain=plainShare.json.token;
eq(plainShare.status,200,'no body works as before');
const forBen=(await share({recipient:'  DJ   Ben '})).json.token;
for(const recipient of ['',' ','x'.repeat(81),42,{}])eq((await share({recipient})).status,400);
eq((await db.query('SELECT recipient FROM v2_project_share_links WHERE token_hash=$1',[sha(forBen)])).rows[0].recipient,'DJ Ben');

// ---------- Guest, no account ----------
const guest=randomUUID(),p1=randomUUID(),p2=randomUUID();
eq((await call('GET',`/api/public/shared/${plain}?v=${guest}`)).status,200,'no sign-in to open');
const send=(token,visitId,items,extra={})=>call('POST',`/api/public/shared/${token}/listens${extra.key?'?k='+extra.key:''}`,{body:{visitId,items},type:'text/plain;charset=UTF-8',...extra});
const sent=await send(plain,guest,[play(p1,first,20)]);
eq(sent.status,200,'sendBeacon text/plain, no session');same(sent.json,{ok:true,recorded:1});
await send(plain,guest,[play(p1,first,40)]);
await send(plain,guest,[play(p1,first,40)]);   // repeated
await send(plain,guest,[play(p1,first,25)]);   // out of order
let saved=await rows('play_id=$1',[p1]);
eq(saved.length,1,'one row per play');eq(saved[0].listened,40);eq(saved[0].seconds,40);eq(saved[0].visit_id,guest);
await send(plain,guest,[play(p1,first,3000,100)]);
ok((await rows('play_id=$1',[p1]))[0].listened<=65,'listened time cannot outrun the clock');
await age(p1,200);
await send(plain,guest,[play(p1,first,130,100)]);
saved=await rows('play_id=$1',[p1]);eq(saved[0].listened,130);eq(saved[0].seconds,100);
// A second track, one below a second, one outside the pack.
const tiny=randomUUID(),wrong=randomUUID();
same((await send(plain,guest,[play(p2,second,30),play(tiny,first,0.4),play(wrong,outside,30)])).json,{ok:true,recorded:1});
eq((await rows('play_id=ANY($1::uuid[])',[[tiny,wrong]])).length,0);
// Another visit cannot change this play.
await send(plain,randomUUID(),[play(p2,second,55)]);
eq((await rows('play_id=$1',[p2]))[0].listened,30);
eq((await rows('play_id=$1',[p2])).length,1);
for(const body of [{visitId:guest,items:[]},{visitId:'x',items:[play(p1,first,1)]},{visitId:guest,items:[play(p1,first,-1)]},{visitId:guest,items:[play(p1,first,'9')]},
 {visitId:guest,items:[play(p1,first,1),play(p1,first,2)]},{visitId:guest,items:Array.from({length:11},()=>play(randomUUID(),first,1))}])
 eq((await call('POST',`/api/public/shared/${plain}/listens`,{body})).status,400,JSON.stringify(body).slice(0,60));
eq((await send('z'.repeat(43),guest,[play(p1,first,1)])).status,404);

// ---------- Download (the only step that needs storage: a small server with a fake one) ----------
const storageFactory=()=>({bucket:'t198',s3:{async send(){return {Body:Readable.from([Buffer.from('ID3!')])};}}});
const files=createServer((req,res)=>{void handleProjectSharing(req,res,new URL(req.url,'http://x').pathname,db,async()=>null,{storageFactory});});
await new Promise(done=>files.listen(0,'127.0.0.1',done));
const filesAt='http://127.0.0.1:'+files.address().port;
const got=await call('GET',`/api/public/shared/${plain}/download/${first}?v=${guest}`,{at:filesAt});
eq(got.status,200,'no sign-in to download');eq(got.text,'ID3!');
eq((await call('GET',`/api/public/shared/${plain}/download/${first}`,{at:filesAt,agent:'WhatsApp/2.23'})).status,200,'a robot still gets the file');
eq((await rows("event='download'")).length,1,'but it is not a download');

// ---------- Person of the link, robot, owner ----------
const benVisit=randomUUID(),benPlay=randomUUID();
const benOpen=await call('GET',`/api/public/shared/${forBen}?v=${benVisit}`);
eq(benOpen.status,200);ok(!benOpen.text.includes('DJ Ben'),'the visitor page never gets the name');
await send(forBen,benVisit,[play(benPlay,first,10)]);
const before=(await rows('true')).length;
const bot='Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)';
eq((await call('GET',`/api/public/shared/${plain}?v=${randomUUID()}`,{agent:bot})).status,200);
same((await send(plain,randomUUID(),[play(randomUUID(),first,20)],{agent:bot})).json,{ok:true,recorded:0});
eq((await call('GET',`/api/public/shared/${plain}?v=${randomUUID()}`,{who:owner})).status,200);
same((await send(plain,randomUUID(),[play(randomUUID(),first,20)],{who:owner})).json,{ok:true,recorded:0});
eq((await rows('true')).length,before,'the owner and robots are not counted');

// ---------- Signed-in visitor in the app player ----------
const ninaVisit=randomUUID(),n1=randomUUID(),n2=randomUUID(),downloadId=randomUUID();
const app=(who,body)=>call('POST','/api/activity/listens',{who,body});
const at=row=>({ownerId:owner.id,kind:'pack',projectId:pack,...row});
eq((await app(undefined,{visitId:ninaVisit,items:[at(play(n1,first,20))]})).status,401);
same((await app(nina,{visitId:ninaVisit,items:[at(play(n1,first,20))]})).json,{ok:true,recorded:0},'nothing before she has access');
eq((await call('POST',`/api/public/redeem/${forBen}?v=${ninaVisit}`,{who:nina})).status,200);
const batch={visitId:ninaVisit,items:[at(play(n1,first,50)),at(play(n2,first,20))],downloads:[at({beatId:first,downloadId})]};
same((await app(nina,batch)).json,{ok:true,recorded:3});
await app(nina,batch);
eq((await rows("event='download' AND viewer_id=$1",[nina.id])).length,1,'a retry is one download');
same((await app(stranger,{...batch,visitId:randomUUID(),items:[at(play(randomUUID(),first,50))],downloads:[at({beatId:first,downloadId:randomUUID()})]})).json,{ok:true,recorded:0},'no access, nothing recorded');
same((await app(owner,{...batch,items:[at(play(randomUUID(),first,50))],downloads:[]})).json,{ok:true,recorded:0});
for(const body of [{visitId:ninaVisit},{visitId:ninaVisit,items:[play(n1,first,1)]},{visitId:ninaVisit,items:[],downloads:[at({beatId:first,downloadId:'x'})]}])eq((await app(nina,body)).status,400);
// @username access without a link.
await db.query("INSERT INTO v2_project_collaborators(owner_id,kind,project_id,user_id,permission) VALUES($1,'pack',$2,$3,'listen')",[owner.id,pack,stranger.id]);
const bobVisit=randomUUID();
same((await app(stranger,{visitId:bobVisit,items:[at(play(randomUUID(),second,12))]})).json,{ok:true,recorded:1});

// ---------- What the owner reads, and nobody else ----------
const report=await read();
eq(report.status,200);eq(report.json.retentionDays,90);eq(report.json.truncated,false);
const visit=id=>report.json.visits.find(item=>item.id.startsWith(id));
const g=visit(guest);
same(g.visitor,{type:'anonymous'});same(g.link,{recipient:null});eq(g.opened,true);
const track=g.tracks.find(item=>item.beatId===first);
same([track.title,track.plays,track.listenedSeconds,track.heardSeconds,track.durationSeconds,track.percent,track.repeated,track.downloads],['First',1,130,100,100,100,true,1]);
const other=g.tracks.find(item=>item.beatId===second);
same([other.percent,other.repeated,other.downloads],[30,false,0]);
same(visit(benVisit).visitor,{type:'recipient',name:'DJ Ben'});
same(visit(ninaVisit).visitor,{type:'profile',userId:nina.id,username:'nina_t198',name:'Nina',hasAvatar:false},'an account is never shown as the person of the link');
same(visit(ninaVisit).link,{recipient:'DJ Ben'});eq(visit(ninaVisit).opened,true);
same([visit(ninaVisit).tracks[0].plays,visit(ninaVisit).tracks[0].repeated,visit(ninaVisit).tracks[0].percent,visit(ninaVisit).tracks[0].downloads],[2,true,50,1]);
eq(visit(bobVisit).link,null);eq(visit(bobVisit).opened,false);eq(visit(bobVisit).visitor.username,'bob_t198');
const total=report.json.tracks.find(item=>item.beatId===first);
same([total.visits,total.plays,total.listenedSeconds,total.downloads],[3,4,210,2]);
eq((await read(nina)).status,404);eq((await read(stranger)).status,404);eq((await call('GET',`/api/sharing/pack/${pack}/listens`)).status,401);
for(const path of [`/api/sharing/pack/${pack}/activity`,'/api/notifications']){
 const out=await call('GET',path,{who:owner});eq(out.status,200,path);
 const item=out.json.items.find(row=>row.event==='play'&&row.recipient==='DJ Ben'&&!row.viewer);ok(item,path);eq(item.listenedSeconds,10);
}

// ---------- Password link ----------
eq((await call('PATCH',`/api/sharing/pack/${pack}`,{who:owner,body:{password:'open sesame'}})).status,200);
const locked=randomUUID(),lockedPlay=[play(randomUUID(),first,15)];
eq((await send(plain,locked,lockedPlay)).status,401);
const key=(await call('POST',`/api/public/shared/${plain}/unlock`,{body:{password:'open sesame'}})).json.key;
same((await send(plain,locked,lockedPlay,{key})).json,{ok:true,recorded:1});

// ---------- Retention: only detailed events older than the limit ----------
await db.query("INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event,created_at) VALUES($1,'pack',$2,$3,'open',now()-interval '400 days')",[owner.id,pack,nina.id]);
await db.query("UPDATE v2_share_events SET created_at=now()-interval '91 days' WHERE visit_id=$1",[ninaVisit]);
await db.query("UPDATE v2_share_events SET created_at=now()-interval '89 days' WHERE visit_id=$1",[bobVisit]);
const count=(await rows('true')).length,ninaRows=(await rows('visit_id=$1',[ninaVisit])).map(row=>row.id);
eq(ninaRows.length,4);
eq((await read()).json.visits.some(item=>item.id.startsWith(ninaVisit)),false,'hidden at the limit, before the job');
eq(await anonymizeOldVisitsV2(db,2),4,'works in batches');
eq((await rows('true')).length,count,'counts do not go down');
ok((await rows('id=ANY($1::bigint[])',[ninaRows])).every(row=>row.viewer_id===null&&row.visit_id===null));
eq((await rows("viewer_id=$1 AND created_at<now()-interval '300 days'",[nina.id])).length,1,'events from before T198 are not touched');
eq((await rows('visit_id=$1',[bobVisit])).length,1);
eq(await anonymizeOldVisitsV2(db),0);

// ---------- Abuse limit, and what is stored ----------
await db.query("UPDATE v2_api_rate_limits SET hits=5000 WHERE scope='share-listens'");
eq((await send(plain,locked,lockedPlay,{key})).status,429);
const stored=JSON.stringify(await rows('true'));
ok(!stored.includes('127.0.0.1')&&!stored.includes('iPhone')&&!stored.includes(plain),'no IP, device or raw link is stored');

files.close();files.closeAllConnections();apiServer.close();apiServer.closeAllConnections();await apiPool.end();await db.end();
console.log('T198 share listens ok: '+checks+' checks (guest, link for a person, signed-in visitor, robots and owner not counted, repeated and late batches, clock limit, downloads, owner-only report, password link, retention, abuse limit)');
