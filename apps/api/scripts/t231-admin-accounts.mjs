// T231 admin accounts (active and stopped, sign-in alerts, storage, the sheet of one
// account and its lists): the real compiled API over HTTP on a disposable PostgreSQL.
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t231_ci is created.
//  - Local: T231_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import pg from 'pg';
import {runMigrations} from '../dist/migrations.js';
import {totpAtV2} from '../dist/admin-two-factor.js';

const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl=process.env.T231_LOCAL_DATABASE_URL;
if(databaseUrl){if(!isLocalHost(new URL(databaseUrl)))throw Error('Refusing non-local T231 database');}
else{
 const ci=process.env.S2_TEST_DATABASE_URL,url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')throw Error('Refusing non-disposable PostgreSQL T231 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t231_ci');
 await admin.query('CREATE DATABASE onece_t231_ci');
 await admin.end();
 url.pathname='/onece_t231_ci';databaseUrl=url.toString();
}
const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T231 needs an empty database');
await runMigrations(db,{log(){}});

// ---------- Fixtures. Whatever the admin must never see is marked PRIVATE or is a 64-digit hash ----------
const MIB=1024*1024,hash=()=>randomBytes(32).toString('hex');
const one=async(sql,values)=>(await db.query(sql,values)).rows[0];
const ago=age=>`now()-interval '${age}'`;
const account=async(name,username=null)=>{
 const email=name.toLowerCase()+'@t231.invalid';
 return {id:(await one(`INSERT INTO account_users(email,email_verified,name,username,password_hash,created_at) VALUES($1,true,$2,$3,'PRIVATE-password',${ago('400 days')}) RETURNING id`,[email,name,username])).id,name,username,email};
};
const person=who=>({userId:who.id,name:who.name,username:who.username,email:who.email});
const signIn=async(who,age='0 days')=>{const token=hash();await db.query(`INSERT INTO account_sessions(user_id,token_hash,created_at,expires_at) VALUES($1,$2,${ago(age)},now()+interval '1 day')`,[who.id,sha(token)]);return {...who,token};};
const desktop=(who,signedIn,used)=>db.query(`INSERT INTO account_desktop_sessions(id,user_id,device_name,created_at,last_used_at,expires_at) VALUES($1,$2,'PRIVATE-device',${ago(signedIn)},${ago(used)},now()+interval '1 day')`,[randomUUID(),who.id]);
const apiKey=(who,used)=>db.query(`INSERT INTO account_api_keys(user_id,name,scope,token_hash,token_hint,created_at,last_used_at) VALUES($1,'PRIVATE-key','read',$2,'abcd',${ago('300 days')},${ago(used)})`,[who.id,hash()]);
const connection=async(who,used)=>{
 const client='mcp_c_'+randomBytes(32).toString('base64url');
 await db.query("INSERT INTO account_mcp_clients(client_id,client_name,redirect_uris) VALUES($1,'App','[\"https://app.t231.invalid\"]')",[client]);
 await db.query(`INSERT INTO account_mcp_connections(id,user_id,client_id,app_name,scope,created_at,last_used_at) VALUES($1,$2,$3,'App','read',${ago('300 days')},${ago(used)})`,[randomUUID(),who.id,client]);
};
const appUse=(who,age)=>db.query(`INSERT INTO account_mcp_activity(user_id,app_name,tool,summary,created_at) VALUES($1,'Claude','PRIVATE-tool','PRIVATE-summary',${ago(age)})`,[who.id]);
const file=async(who,kind,bytes,status='ready',age='0 days')=>(await one(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,created_at) VALUES($1,$2,$3,'PRIVATE-file.wav','audio/wav',$4,$5,${ago(age)}) RETURNING id`,[who.id,kind,'PRIVATE-object/'+randomUUID(),bytes,status])).id;
const beat=async(who,title,age,{trash=false,stems=null,bytes=MIB,type='beat'}={})=>{
 const id=randomUUID(),audio=await file(who,'audio',bytes),stemsFile=stems?await file(who,'stems',stems):null;
 await db.query(`INSERT INTO library_beats(id,user_id,title,audio_file_id,stems_file_id,track_type,created_at,deleted_at) VALUES($1,$2,$3,$4,$5,$6,${ago(age)},${trash?'now()':'NULL'})`,[id,who.id,title,audio,stemsFile,type]);
 return {id,audio};
};
const pack=async(who,title,age,beats=[],trash=false)=>{
 const id=randomUUID();
 await db.query(`INSERT INTO library_packs(id,user_id,title,created_at,deleted_at) VALUES($1,$2,$3,${ago(age)},${trash?'now()':'NULL'})`,[id,who.id,title]);
 for(const [position,item] of beats.entries())await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,$3)',[id,item.id,position]);
 return {id};
};
const share=(who,kind,project,age)=>db.query(`INSERT INTO v2_project_share_links(token_hash,owner_id,kind,project_id,recipient,created_at) VALUES($1,$2,$3,$4,'PRIVATE-recipient',${ago(age)})`,[hash(),who.id,kind,project]);
const event=(who,kind,project,type,viewer=null,age='0 days')=>db.query(`INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event,token_hash,created_at) VALUES($1,$2,$3,$4,$5,$6,${ago(age)})`,[who.id,kind,project,viewer?.id??null,type,hash()]);
const post=(who,title,age)=>db.query(`INSERT INTO v2_publication_jobs(user_id,request_id,request_hash,title,description,created_at) VALUES($1,$2,$3,$4,'PRIVATE-description',${ago(age)})`,[who.id,randomUUID(),hash(),title]);
const portal=async(who,kind,project,beats)=>{
 const id=randomUUID();
 await db.query("INSERT INTO v2_portal_submissions(id,owner_id,ticket_hash,sender_name,sender_email,title,declared_files,declared_bytes,kind,project_id,status) VALUES($1,$2,$3,'PRIVATE-sender','private-sender@t231.invalid','x',1,1,$4,$5,'done')",[id,who.id,hash(),kind,project]);
 for(const [position,item] of beats.entries())await db.query("INSERT INTO v2_portal_submission_files(submission_id,file_id,position,title,byte_size,beat_id,outcome) VALUES($1,$2,$3,'x',1,$4,'added')",[id,item.audio,position,item.id]);
};
const invite=(name,email,status,by,decided)=>db.query(`INSERT INTO v2_beta_invites(email,name,about,status,invited_by,decided_at,created_at) VALUES($1,$2,'PRIVATE-about',$3,$4,${decided?ago(decided):'NULL'},${ago('20 days')})`,[email,name,status,by?.id??null]);

const owner=await signIn(await account('Owner'));
const lia=await signIn(await account('Lia','liabeats')),eva=await account('Eva'),max=await account('Max'),bia=await account('Bia'),ana=await account('Ana'),rui=await account('Rui'),leo=await account('Leo'),ivo=await account('Ivo');

// max stopped: signed in and made a beat in the previous 30 days, nothing since.
await signIn(max,'45 days');await beat(max,'Old one','40 days');await desktop(max,'300 days','41 days');
// ivo stopped too, more recently. Its trashed beat is still something ivo did.
await beat(ivo,'Trashed later','33 days',{trash:true});
// bia and ana would have stopped, but the Desktop or an API key was used in the period.
await signIn(bia,'45 days');await desktop(bia,'200 days','2 days');
await appUse(ana,'50 days');await apiKey(ana,'3 days');
// rui stopped and has no access: not a person to win back.
await signIn(rui,'45 days');await db.query('INSERT INTO v2_beta_revocations(user_id) VALUES($1)',[rui.id]);
// leo only received uploads from someone else, in both periods: no use of 1CE.
const sent=[await beat(leo,'Sent to leo','5 days'),await beat(leo,'Sent before','45 days')],sentPack=await pack(leo,'Sent pack','5 days',sent);
await portal(leo,'pack',sentPack.id,sent);await connection(leo,'100 days');

// lia has some of everything.
const night=await beat(lia,'Night','3 days',{stems:5*MIB,bytes:2*MIB}),song=await beat(lia,'Song','2 days',{type:'song'}),gone=await beat(lia,'Gone','9 days',{trash:true}),received=await beat(lia,'Received','1 days');
await portal(lia,'beat',received.id,[received]);
const summer=await pack(lia,'Summer','2 days',[night,song,gone]);await pack(lia,'Old pack','8 days',[],true);
await share(lia,'beat',night.id,'2 days');await share(lia,'beat',night.id,'1 days');await share(lia,'pack',summer.id,'4 days');
await db.query("INSERT INTO v2_project_share_settings(owner_id,kind,project_id,link_active,password_hash) VALUES($1,'pack',$2,false,'PRIVATE-link-password')",[lia.id,summer.id]);
for(const [type,viewer] of [['open',null],['open',max],['play',null],['play',max],['play',lia],['download',null],['download',lia],['comment',max]])await event(lia,'beat',night.id,type,viewer);
await post(lia,'My post','6 days');await appUse(lia,'5 days');
await desktop(lia,'7 days','1 hour');
await file(lia,'cover',100,'pending');await file(lia,'cover',1000,'pending','2 hours');await file(lia,'cover',10000,'failed');
await db.query("INSERT INTO library_public_mp3s(audio_file_id,user_id,object_key,byte_size) VALUES($1,$2,'PRIVATE-mp3',777)",[night.audio,lia.id]);
await db.query("INSERT INTO v2_storage_plans(code,storage_limit_bytes) VALUES('t231',$1)",[20*MIB]);
await db.query("INSERT INTO v2_account_storage_plans(user_id,plan_code) VALUES($1,'t231')",[lia.id]);
await invite('Lia',lia.email,'approved',max,'300 days');
await invite('Max',max.email,'approved',lia,'12 days');await invite('Friend','private-friend@t231.invalid','approved',lia,'11 days');await invite('Former','private-former@t231.invalid','declined',lia,null);
await db.query("INSERT INTO v2_invite_codes(user_id,code,max_uses,used) VALUES($1,'ABCDEFGH',5,2)",[lia.id]);
const alert=(action,target,age)=>db.query(`INSERT INTO v2_admin_audit(admin_id,action,target_type,target_id,details,at) VALUES(0,$1,$2,$3,$4,${ago(age)})`,[action,target?'account':null,target,{moreThan:target?50:200,minutes:60}]);
await alert('login.account_failures',max.id,'40 days');await alert('login.account_failures',max.id,'2 days');await alert('login.account_failures',999999,'1 days');await alert('login.total_failures',null,'1 hour');
await db.query(`INSERT INTO v2_admin_audit(admin_id,action) VALUES($1,'two_factor.failed')`,[owner.id]);

const WEB='https://web.t231.invalid',ADMIN='https://admin.t231.invalid';
Object.assign(process.env,{DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_ORIGIN:ADMIN,ADMIN_USER_IDS:String(owner.id),ADMIN_EMAILS:'',ADMIN_2FA_REQUIRED:'',
 GOOGLE_CLIENT_ID:'t231-client',GOOGLE_CLIENT_SECRET:'t231-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t231.invalid/auth/google/callback'});
const {apiServer,apiPool}=await import('../dist/server.js');
await new Promise((ok,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',ok);});
const base='http://127.0.0.1:'+apiServer.address().port;
let queries=0;const runQuery=apiPool.query.bind(apiPool);apiPool.query=(...args)=>{queries++;return runQuery(...args);};
let seenText='';
async function call(who,path,{method='GET',body,origin=ADMIN}={}){
 const headers=who?{Cookie:'onece_v2_session='+who.token}:{};
 if(origin)headers.Origin=origin;
 if(body!==undefined)headers['Content-Type']='application/json';
 queries=0;
 const response=await fetch(base+'/api/admin/'+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),text=await response.text();
 seenText+=text;
 return {status:response.status,json:JSON.parse(text),queries};
}
const ok=async path=>{const out=await call(owner,path);assert.equal(out.status,200,path+' '+JSON.stringify(out.json));return out.json;};
let checks=0;const eq=(...args)=>{assert.deepEqual(...args);checks++;};
const NOT_FOUND={error:'Not found'},MISSING={error:'Account not found',code:'account_not_found'};
const day=value=>Math.round((Date.now()-new Date(value))/864e5);

// ---------- Barriers: the account code exists only for a confirmed admin ----------
const routes=['stats','users','users?status=stopped','users?sort=last_use','users?sort=storage','users/'+lia.id,'users/999999','users/'+lia.id+'/beats','users/999999/beats','users/'+lia.id+'/activity?before=x'];
for(const path of routes)for(const who of [lia,null]){const out=await call(who,path);eq([out.status,out.json],[404,NOT_FOUND],path);}
process.env.ADMIN_2FA_REQUIRED='true';
for(const path of routes){const out=await call(owner,path);eq([out.status,out.json.code],[403,'two_factor_setup_required'],path);}
process.env.ADMIN_2FA_REQUIRED='';
for(const path of routes)eq((await call(owner,path,{origin:'https://other.invalid'})).status,403,'another site: '+path);
for(const path of ['users/'+lia.id+'/files','users/'+lia.id+'/constructor','users/'+lia.id+'/beats/1','users/x','users/-1','users/1234567890','stats/1','audit/1']){const out=await call(owner,path);eq([out.status,out.json],[404,NOT_FOUND],path);}
for(const method of ['POST','PATCH','DELETE'])for(const path of ['users/'+lia.id,'users/'+lia.id+'/beats']){const out=await call(owner,path,{method,body:{}});eq([out.status,out.json],[404,NOT_FOUND],method);}

// ---------- Missing account ----------
for(const path of ['users/999999','users/0','users/999999/beats','users/999999/activity']){const out=await call(owner,path);eq([out.status,out.json],[404,MISSING],path);}

// ---------- Empty account ----------
const empty=await ok('users/'+eva.id),none=limit=>({total:0,limit,next:null,items:[]});
eq(empty,{generatedAt:empty.generatedAt,timeZone:'America/Sao_Paulo',
 user:{...person(eva),createdAt:empty.user.createdAt,status:'active',revokedAt:null,admin:false,invites:{maxUses:3,used:0},beats:0,packs:0,sends:0,opens:0,usedBytes:0,lastActiveAt:null},
 invitedBy:null,lastUse:{at:null,webSignIn:null,desktop:null,apiKey:null,connectedApp:null,action:null},
 storage:{usedBytes:0,quotaBytes:10*1024*MIB,files:0,publicMp3Bytes:0},
 totals:{sharedProjects:0,plays:0,downloads:0,comments:0,posts:0,invited:0,trash:{beats:0,packs:0}},
 beats:none(10),packs:none(10),links:none(10),invited:none(10),activity:{...none(10),total:null}});
for(const list of ['beats','packs','links','invited'])eq(await ok('users/'+eva.id+'/'+list),none(50));
eq(await ok('users/'+eva.id+'/activity?limit=5'),{...none(5),total:null});
eq((await one('SELECT count(*)::int AS n FROM v2_invite_codes WHERE user_id=$1',[eva.id])).n,0,'reading creates no invite code');

// ---------- The sheet ----------
const full=await ok('users/'+lia.id),listed=(await ok('users?q=liabeats')).users[0];
eq(full.user,listed,'the same row as the list');
eq(full.user,{...person(lia),createdAt:full.user.createdAt,status:'active',revokedAt:null,admin:false,invites:{maxUses:5,used:2},beats:3,packs:1,sends:3,opens:2,usedBytes:full.storage.usedBytes,lastActiveAt:full.lastUse.at});
eq(full.invitedBy,person(max));
eq(full.lastUse.at,full.lastUse.webSignIn,'signed in just now');
eq([day(full.lastUse.desktop),full.lastUse.apiKey,day(full.lastUse.connectedApp),day(full.lastUse.action)],[0,null,5,1],'the last action is the link, not the upload somebody sent');
eq(full.storage,{usedBytes:2*MIB+5*MIB+3*MIB+100,quotaBytes:20*MIB,files:6,publicMp3Bytes:777},'trash and started uploads count; stale and failed ones do not');
eq(full.totals,{sharedProjects:2,plays:2,downloads:1,comments:1,posts:1,invited:3,trash:{beats:1,packs:1}},"the owner's own plays and downloads do not count");
const dated=(items,key)=>items.map(({[key]:at,...rest})=>({...rest,days:day(at)}));
eq(dated(full.beats.items,'createdAt'),[
 {id:received.id,title:'Received',type:'beat',fromPortal:true,audioBytes:MIB,stemsBytes:null,days:1},
 {id:song.id,title:'Song',type:'song',fromPortal:false,audioBytes:MIB,stemsBytes:null,days:2},
 {id:night.id,title:'Night',type:'beat',fromPortal:false,audioBytes:2*MIB,stemsBytes:5*MIB,days:3}]);
eq(dated(full.packs.items,'createdAt'),[{id:summer.id,title:'Summer',fromPortal:false,beats:2,days:2}]);
eq(dated(full.links.items,'lastLinkAt'),[
 {kind:'beat',projectId:night.id,title:'Night',links:2,active:true,opens:2,days:1},
 {kind:'pack',projectId:summer.id,title:'Summer',links:1,active:false,opens:0,days:4}]);
eq(full.invited.items.map(item=>({...item,invitedAt:item.invitedAt&&day(item.invitedAt)})),[
 {name:'Friend',invitedAt:11,status:'approved',joined:false,userId:null},{name:'Max',invitedAt:12,status:'approved',joined:true,userId:max.id},
 {name:'Former',invitedAt:null,status:'declined',joined:false,userId:null}]);
eq([full.beats,full.packs,full.links,full.invited,full.activity].map(page=>[page.total,page.limit,page.next===null]),[[3,10,true],[1,10,true],[2,10,true],[3,10,true],[null,10,false]]);
const actions=await ok('users/'+lia.id+'/activity');
eq(dated(actions.items,'at'),[
 {type:'web_sign_in',title:null,kind:null,projectId:null,days:0},
 {type:'link_created',title:'Night',kind:'beat',projectId:night.id,days:1},
 {type:'link_created',title:'Night',kind:'beat',projectId:night.id,days:2},
 {type:'pack_created',title:'Summer',kind:'pack',projectId:summer.id,days:2},
 {type:'beat_added',title:'Song',kind:'beat',projectId:song.id,days:2},
 {type:'beat_added',title:'Night',kind:'beat',projectId:night.id,days:3},
 {type:'link_created',title:'Summer',kind:'pack',projectId:summer.id,days:4},
 {type:'app_used',title:'Claude',kind:null,projectId:null,days:5},
 {type:'post_created',title:'My post',kind:null,projectId:null,days:6},
 {type:'desktop_sign_in',title:null,kind:null,projectId:null,days:7},
 {type:'pack_created',title:'Old pack',kind:'pack',projectId:actions.items[10].projectId,days:8},
 {type:'beat_added',title:'Gone',kind:'beat',projectId:gone.id,days:9}].sort((a,b)=>a.days-b.days||actions.items.findIndex(item=>item.type===a.type&&item.projectId===a.projectId)-actions.items.findIndex(item=>item.type===b.type&&item.projectId===b.projectId)));
eq([...full.activity.items,...(await ok('users/'+lia.id+'/activity?before='+full.activity.next)).items],actions.items,'goes on from the sheet');
const only=await ok('users/'+leo.id);
eq([only.beats.items.every(item=>item.fromPortal),only.packs.items[0].fromPortal,only.activity.items,only.lastUse.action,day(only.lastUse.connectedApp)],[true,true,[],null,100]);

// ---------- Active, stopped, alerts, storage ----------
const month=await ok('stats?days=30');
eq(month.active,{inPeriod:2,previousPeriod:5,lastUseOnly:2},'owner and lia now; max, ivo, bia, ana and rui before; bia and ana by last use only');
eq(month.stopped.total,2);
eq(month.stopped.users.map(({lastActiveAt,...who})=>({...who,days:day(lastActiveAt)})),[{...person(ivo),days:33},{...person(max),days:40}]);
eq(month.loginAlerts,{inPeriod:3,previousPeriod:1,recent:month.loginAlerts.recent});
eq(month.loginAlerts.recent.map(({id,at,...rest})=>[typeof id,day(at),rest]),[
 ['string',0,{reason:'total',moreThan:200,minutes:60,account:null}],['string',1,{reason:'account',moreThan:50,minutes:60,account:null}],['string',2,{reason:'account',moreThan:50,minutes:60,account:person(max)}]]);
eq(month.storage,{usedBytes:full.storage.usedBytes+4*MIB,files:10,publicMp3Bytes:777,topUsers:[
 {...person(lia),usedBytes:full.storage.usedBytes,quotaBytes:20*MIB},{...person(leo),usedBytes:2*MIB,quotaBytes:10*1024*MIB},
 {...person(max),usedBytes:MIB,quotaBytes:10*1024*MIB},{...person(ivo),usedBytes:MIB,quotaBytes:10*1024*MIB}]});
eq([month.users.total,month.users.pendingRequests,month.series.length],[9,0,30],'the earlier fields are still there');
const week=await ok('stats?days=7'),quarter=await ok('stats?days=90');
eq([week.stopped,week.active.inPeriod],[null,2],'a sign-in lasts 7 days, so 7 silent days prove nothing');
eq([quarter.stopped,quarter.active.inPeriod],[{total:0,users:[]},7]);

// ---------- The list: last use, and the people who stopped ----------
const all=await ok('users');
eq(all.users.find(row=>row.userId===eva.id).lastActiveAt,null);
eq(all.users.map(row=>row.userId),all.users.map(row=>row.userId).sort((a,b)=>b-a));
for(const days of [30,90]){
 const list=await ok('users?status=stopped&days='+days),panel=(await ok('stats?days='+days)).stopped;
 eq([list.total,list.users.map(row=>row.userId).sort()],[panel.total,panel.users.map(row=>row.userId).sort()],'the list opens exactly the people of the number');
 for(const row of list.users)eq(row.lastActiveAt,panel.users.find(who=>who.userId===row.userId).lastActiveAt);
}
eq((await ok('users?status=stopped')).total,2,'30 days unless asked');
eq((await ok('users?status=stopped&q=max')).users.map(row=>row.userId),[max.id]);
const firstStopped=await ok('users?status=stopped&limit=1'),lastStopped=await ok('users?status=stopped&limit=1&before='+firstStopped.next);
eq([firstStopped.total,firstStopped.users[0].userId,lastStopped.users[0].userId,lastStopped.next],[2,ivo.id,max.id,null]);
for(const days of ['7','8','x','']){const out=await call(owner,'users?status=stopped&days='+days);eq([out.status,out.json.error],[400,'Days must be 30 or 90.'],days);}
eq((await ok('users?status=active&days=7')).total,8,'days means nothing to the other filters');

// ---------- T235: other orders of the list ----------
const ids=list=>list.users.map(row=>row.userId),names=list=>list.users.map(row=>row.name);
eq(await ok('users?sort=newest'),all,'newest is the order without "sort"');
const used=await ok('users?sort=last_use'),held=await ok('users?sort=storage');
eq([used.total,ids(used).sort(),held.total,ids(held).sort()],[9,ids(all).sort(),9,ids(all).sort()],'the same people in another order');
eq(names(used).slice(2),['Bia','Ana','Ivo','Max','Rui','Leo','Eva'],'most recent use first, no stored use last');
eq(names(used).slice(0,2).sort(),['Lia','Owner'],'both signed in just now');
eq(held.users.map(row=>[row.name,row.usedBytes]),[['Lia',full.storage.usedBytes],['Leo',2*MIB],['Ivo',MIB],['Max',MIB],['Rui',0],['Ana',0],['Bia',0],['Eva',0],['Owner',0]].sort((a,b)=>b[1]-a[1]||all.users.findIndex(row=>row.name===a[0])-all.users.findIndex(row=>row.name===b[0])),'most space first, then the newest account');
for(const list of [used,held])for(const row of list.users)eq(row,all.users.find(other=>other.userId===row.userId),'the row does not change with the order');
eq([names(await ok('users?sort=last_use&status=stopped')),names(await ok('users?sort=storage&status=revoked')),names(await ok('users?sort=storage&q=liabeats'))],[['Ivo','Max'],['Rui'],['Lia']],'filters and search still apply');
for(const sort of ['newest','last_use','storage'])for(const filter of ['','&status=active','&status=stopped','&q=a']){
 const whole=await ok('users?sort='+sort+filter);
 for(const limit of [1,2,4]){
  const walked=[];let before='';
  for(let turn=0;turn<20;turn++){
   const page=await ok(`users?sort=${sort}${filter}&limit=${limit}${before&&'&before='+before}`);
   eq(page.total,whole.total);walked.push(...ids(page));before=page.next;
   if(!before)break;
   assert.match(before,sort==='newest'?/^\d+$/:/^\d+\.\d+$/);
  }
  eq([before,walked],[null,ids(whole)],`${sort}${filter} by ${limit}: nothing repeated or lost, equal keys included`);
 }
}
for(const [query,error] of [['sort=x','Invalid sort'],['sort=constructor','Invalid sort'],['sort=NEWEST','Invalid sort'],['sort=last_use&before=5','Invalid page'],['sort=storage&before=1.2.3','Invalid page'],['sort=storage&before=-1.2','Invalid page'],['sort=storage&before=1.1234567890','Invalid page'],['sort=newest&before=1.2','Invalid page'],['before=1.2','Invalid page'],['sort=storage&limit=0','Invalid page']]){
 const out=await call(owner,'users?'+query);eq([out.status,out.json],[400,{error}],query);}

// ---------- Paging: nothing repeated or lost, also when rows share their date ----------
const many=await account('Many');
await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status) SELECT $1,'audio','PRIVATE-many/'||n,'PRIVATE-many','audio/wav',1,'ready' FROM generate_series(1,60) n`,[many.id]);
await db.query(`INSERT INTO library_beats(id,user_id,title,audio_file_id,created_at) SELECT gen_random_uuid(),$1,'Beat '||id,id,CASE WHEN id%3=0 THEN now()-id*interval '1 minute' ELSE now()-interval '1 hour' END FROM library_files WHERE user_id=$1`,[many.id]);
await db.query(`INSERT INTO library_packs(id,user_id,title) SELECT gen_random_uuid(),$1,'Pack '||n FROM generate_series(1,25) n`,[many.id]);
await db.query(`INSERT INTO v2_project_share_links(token_hash,owner_id,kind,project_id,recipient) SELECT encode(sha256((id||':'||n)::text::bytea),'hex'),$1,'beat',id,'PRIVATE-recipient' FROM library_beats,generate_series(1,2) n WHERE user_id=$1`,[many.id]);
await db.query(`INSERT INTO v2_beta_invites(email,name,about,status,invited_by,decided_at) SELECT 'private-'||n||'@t231.invalid','Guest '||n,'x','approved',$1,now() FROM generate_series(1,25) n`,[many.id]);
const expected={beats:60,packs:25,links:60,invited:25,activity:205};
const identity={beats:item=>item.id,packs:item=>item.id,links:item=>item.projectId,invited:item=>item.name,activity:item=>[item.type,item.at,item.projectId].join()};
await Promise.all(Object.entries(expected).map(async([list,count])=>{
 const walk=async limit=>{
  const items=[];let before='';
  for(let turn=0;turn<300;turn++){
   const out=await call(owner,`users/${many.id}/${list}?limit=${limit}${before&&'&before='+before}`);
   eq([out.status,out.json.limit,out.json.total],[200,limit,list==='activity'?null:count]);
   assert.ok(out.json.items.length<=limit);items.push(...out.json.items);before=out.json.next;
   if(!before)return items;
   assert.match(before,/^\d{16}\.\d{1,3}$/,'the cursor carries a date and a count, nothing else');
  }
  throw Error('endless '+list);
 };
 const whole=await walk(100);
 eq(whole.length,count,list);eq(new Set(whole.map(identity[list])).size,list==='activity'?145:count,list+': no repeats');
 const dates=whole.map(item=>Date.parse(item.at??item.createdAt??item.lastLinkAt??item.invitedAt));
 eq(dates,[...dates].sort((a,b)=>b-a),list+': newest first');
 for(const limit of [7,13])eq(await walk(limit),whole,list+' by '+limit);
}));
eq((await ok(`users/${many.id}/beats?before=1000000.0`)).items,[],'older than everything');
for(const bad of ['limit=0','limit=101','limit=x','limit=','before=x','before=5','before=1.2.3','before=-1.0','before='+'9'.repeat(17)+'.0','before=1.123456','before=%00'])for(const list of ['beats','activity']){
 const out=await call(owner,`users/${many.id}/${list}?${bad}`);eq([out.status,out.json],[400,{error:'Invalid page'}],bad);}

// ---------- The number of queries does not grow with the data ----------
const cost=async path=>(await call(owner,path)).queries;
eq(await cost('users/'+many.id),await cost('users/'+eva.id),'sheet');
for(const sort of ['newest','last_use','storage'])eq(await cost('users?limit=100&sort='+sort),await cost('users?limit=1'),'list by '+sort);
eq(await cost(`users/${many.id}/activity?limit=100`),await cost(`users/${many.id}/activity?limit=1`),'activity');
const before=await cost('stats?days=30');
await db.query(`INSERT INTO account_users(email,name) SELECT 'extra'||n||'@t231.invalid','Extra '||n FROM generate_series(1,40) n`);
await db.query(`INSERT INTO account_sessions(user_id,token_hash,created_at,expires_at) SELECT id,'extra'||id,now()-interval '40 days'-id*interval '1 minute',now() FROM account_users WHERE email LIKE 'extra%'`);
const crowd=await call(owner,'stats?days=30');
eq(crowd.queries,before,'panel');
eq([crowd.json.stopped.total,crowd.json.stopped.users.length,crowd.json.storage.topUsers.length],[42,10,5],'the lists of the panel are short, the totals are whole');
eq((await ok('users?status=stopped&limit=100')).users.length,42);

// ---------- Second step on, this session without it ----------
const secret=(await call(owner,'two-factor/setup',{method:'POST',body:{}})).json.secret,quiet=seenText.replaceAll(secret,'');
eq((await call(owner,'two-factor/confirm',{method:'POST',body:{code:totpAtV2(secret,Math.floor(Date.now()/30000))}})).status,200);
eq((await call(owner,'users/'+lia.id)).status,200);
const phone=await signIn(owner);
for(const path of routes){const out=await call(phone,path);eq([out.status,out.json.code],[403,'two_factor_required'],path);}

// ---------- Nothing private in any answer above ----------
for(const hidden of [/private/i,/[a-f0-9]{64}/i,/ABCDEFGH/,/token|password|recipient|object_?key|https?:/i])eq(hidden.exec(quiet)?.[0]??null,null,String(hidden));
assert.ok(quiet.length>50000);

apiServer.close();await apiPool.end();await db.end();
console.log('T231 admin accounts ok: '+checks+' checks (barriers, sheet, lists and paging, orders of the list, active and stopped, alerts, storage, privacy, query count)');
