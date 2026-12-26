// T205 e-mails sent from Pitch: connect Gmail, review, send, retry and the links
// inside, over HTTP on a disposable PostgreSQL. Google, Gmail and R2 are fakes in
// this process: no message ever leaves it. (Sign-in itself: t165-desktop-login-drive.mjs.)
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t205m_ci is created.
//  - Local: T205_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import pg from 'pg';

const local=process.env.T205_LOCAL_DATABASE_URL,ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T205 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T205 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t205m_ci');
 await admin.query('CREATE DATABASE onece_t205m_ci');
 await admin.end();
 url.pathname='/onece_t205m_ci';
 databaseUrl=url.toString();
}
const WEB='https://web.t205.invalid',REDIRECT='https://api.t205.invalid/auth/gmail/callback',SCOPE='https://www.googleapis.com/auth/gmail.send';
process.env.WEB_ORIGIN=WEB;
process.env.FFMPEG_PATH='t205-no-converter'; // a WAV without a saved copy cannot be converted here
const {handleGmailV2}=await import('../dist/gmail-connection.js');
const {handlePitchEmailsV2}=await import('../dist/pitch-emails.js');
const {runPitchEmails,sweepPitchEmails}=await import('../dist/pitch-email-worker.js');
const {handleProjectSharing}=await import('../dist/project-sharing.js');

const db=new pg.Pool({connectionString:databaseUrl,max:8});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T205 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
const migration=name=>db.query(readFileSync(resolve(migrations,name),'utf8'));
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())await migration(file);
await migration('048_pitch_emails.sql'); // running it again changes nothing

let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};
const sha=value=>createHash('sha256').update(value).digest('hex');

// ---------- Fake Google and Gmail ----------
const google={account:{sub:'g-1',email:'me@gmail.t205.invalid',email_verified:true},scope:'openid email '+SCOPE,code:null,challenge:null,revoke:200,refresh:200};
const grants=new Map(),accessTokens=new Map(),revoked=[],unsafe=[],mail=[],plan=new Map();
let serial=0,refreshes=0,googleCalls=0,onSend=null;
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const gmailError=(status,reason)=>()=>reply(status,{error:{code:status,errors:[{reason}]}});
const cut=code=>()=>{throw Object.assign(new TypeError('fetch failed'),{cause:Object.assign(Error(code),{code})});};
async function http(input,init={}){
 googleCalls++;
 const url=String(input),headers=new Headers(init.headers);
 if(init.redirect!=='error')unsafe.push('redirect '+url);
 if(url==='https://oauth2.googleapis.com/token'){
  const form=new URLSearchParams(String(init.body));
  if(form.get('client_id')!=='t205-client'||form.get('client_secret')!=='t205-client-secret')return reply(401,{error:'invalid_client'});
  const access='ya29.t205-'+(++serial);
  if(form.get('grant_type')==='authorization_code'){
   const good=form.get('code')===google.code&&createHash('sha256').update(form.get('code_verifier')??'').digest('base64url')===google.challenge&&form.get('redirect_uri')===REDIRECT;
   google.code=null;
   if(!good)return reply(400,{error:'invalid_grant'});
   const refresh='1//t205-'+serial;
   grants.set(refresh,google.account.sub);accessTokens.set(access,google.account);
   return reply(200,{access_token:access,refresh_token:refresh,expires_in:3599,scope:google.scope});
  }
  refreshes++;
  if(google.refresh!==200)return reply(google.refresh,{error:'backend_error'});
  if(!grants.has(form.get('refresh_token')))return reply(400,{error:'invalid_grant'});
  accessTokens.set(access,google.account);
  return reply(200,{access_token:access,expires_in:3599,scope:google.scope});
 }
 if(url==='https://oauth2.googleapis.com/revoke'){
  if(google.revoke!==200)return reply(google.revoke,{error:'backend_error'});
  const token=new URLSearchParams(String(init.body)).get('token');revoked.push(token);grants.delete(token);return reply(200,{});
 }
 const who=accessTokens.get(/^Bearer (.+)$/.exec(headers.get('authorization')??'')?.[1]);
 if(!who)return reply(401,{error:{code:401}});
 if(url==='https://openidconnect.googleapis.com/v1/userinfo')return reply(200,who);
 if(url!=='https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media'||init.method!=='POST'||headers.get('content-type')!=='message/rfc822'){unsafe.push(url);return reply(404,{});}
 const raw=Buffer.from(init.body).toString('latin1'),to=/^To: <(.+)>\r$/m.exec(raw)?.[1];
 await onSend?.(to);
 const answer=plan.get(to)?.shift();
 if(answer)return answer(raw);
 mail.push({to,raw,sender:who.sub});
 return reply(200,{id:'gmail-'+mail.length,threadId:'t',labelIds:['SENT']});
}
const config={clientId:'t205-client',clientSecret:'t205-client-secret',redirectUri:REDIRECT,encryptionSecret:'t205-sealing-key-not-real',users:new Set()};

// ---------- Fake R2 ----------
const objects=new Map();let gate=null;
const storage={bucket:'t205',s3:{send:async command=>{
 const {Key}=command.input;
 if(command.constructor.name!=='GetObjectCommand'||!objects.has(Key))throw Error('NoSuchKey');
 if(gate?.key===Key)await gate.wait;
 return {Body:Readable.from([objects.get(Key)],{objectMode:false})};
}}};

// ---------- Seed ----------
const account=async(name,googleId=null)=>Number((await db.query('INSERT INTO account_users(email,email_verified,name,username,google_id) VALUES($1,true,$2,$3,$4) RETURNING id',[name.toLowerCase()+'@t205.invalid',name,name.toLowerCase()+'_t205',googleId])).rows[0].id);
const alice=await account('Alice','google-alice'),bob=await account('Bob'),closed=await account('Closed');
config.users.add(alice).add(bob);
async function audio(ext,bytes,user=alice){
 const key=`users/${user}/assets/audio/verified/${randomUUID()}.${ext}`;objects.set(key,bytes);
 const id=(await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256) VALUES($1,'audio',$2,$3,$4,$5,'ready',$6) RETURNING id`,
  [user,key,'Test.'+ext,ext==='wav'?'audio/wav':'audio/mpeg',bytes.length,sha(bytes)])).rows[0].id;
 return {id:Number(id),key,bytes};
}
async function beat(title,file,user=alice){
 const id=randomUUID();
 await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[id,user,title,file.id]);
 return {id,title,file};
}
async function pack(title,beats){
 const id=randomUUID();
 await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[id,alice,title]);
 for(const [position,item] of beats.entries())await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,$3)',[id,item.id,position]);
 return id;
}
const copyOf=async(wav,bytes)=>{
 const key=`users/${alice}/assets/audio/verified/${randomUUID()}.mp3`;objects.set(key,bytes);
 await db.query('INSERT INTO library_public_mp3s(audio_file_id,user_id,object_key,byte_size) VALUES($1,$2,$3,$4)',[wav.id,alice,key,bytes.length]);
};
const mp3=size=>Buffer.concat([Buffer.from('ID3'),randomBytes(size)]);
const night=await beat('Night Drive',await audio('mp3',mp3(90_000))),wav=await audio('wav',Buffer.from('RIFF-secret-master')),master=await beat('Coração 🌙',wav),masterMp3=mp3(50_000);
await copyOf(wav,masterMp3);
const twin=await beat('Night Drive',await audio('mp3',mp3(1000))),lost=await audio('mp3',mp3(10)),empty=await beat('Empty idea',lost);
await db.query("UPDATE library_files SET status='failed' WHERE id=$1",[lost.id]);
const winter=await pack('Winter',[night,master,empty,twin]);

// ---------- The API, signed in as `user` ----------
// The browser's own 1CE session (server.ts reads the real one: t165-desktop-login-drive.mjs).
const sessionUser=async req=>{const id=Number(/(?:^|; )t205_session=(\d+)/.exec(req.headers.cookie??'')?.[1]);return id?{id:String(id)}:null;};
const server=createServer((req,res)=>{
 const {pathname}=new URL(req.url,'http://localhost'),user=Number(req.headers['x-test-user'])||null;
 (async()=>{
  if(await handleGmailV2(req,res,pathname,db,user,WEB,sessionUser,{http,config}))return;
  if(await handlePitchEmailsV2(req,res,pathname,db,user,{config,storage:()=>storage,reviewWaitMs:250}))return;
  if(await handleProjectSharing(req,res,pathname,db,async()=>null,{storageFactory:()=>storage,mp3WaitMs:250}))return;
  res.writeHead(404);res.end('{}');
 })().catch(error=>{unsafe.push(String(error?.stack??error));if(!res.headersSent)res.writeHead(500);res.end('{}');});
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const base='http://127.0.0.1:'+server.address().port;
async function call(method,path,{user=alice,body,headers={}}={}){
 const response=await fetch(base+path,{method,redirect:'manual',headers:{...user?{'X-Test-User':String(user)}:{},...body===undefined?{}:{'Content-Type':'application/json'},...headers},body:body===undefined?undefined:JSON.stringify(body)});
 const bytes=Buffer.from(await response.arrayBuffer());let json=null;try{json=JSON.parse(bytes.toString());}catch{}
 return {status:response.status,headers:response.headers,bytes,json};
}
const says=async(promise,status,code,message)=>{const out=await promise;same([out.status,out.json?.code],[status,code],message??code);return out.json;};
const GMAIL='/api/desktop/gmail',EMAILS='/api/desktop/emails';
const worker=()=>runPitchEmails(db,{config,webOrigin:WEB,http,storage:()=>storage});
const quiet=async work=>{const log=console.error;console.error=()=>{};try{return await work();}finally{console.error=log;}};

// ---------- Who may use it ----------
for(const path of [GMAIL+'/status',EMAILS]){
 await says(call('GET',path,{user:null}),401,'desktop_session_expired');
 await says(call('GET',path,{user:null,headers:{Cookie:'onece_v2_session=x'}}),403,'desktop_route_forbidden');
}
const shut=await call('GET',GMAIL+'/status',{user:closed});
same([shut.json.available,shut.json.reason,shut.json.connected,shut.json.suggested],[false,'not_ready',false,null]);
await says(call('POST',GMAIL+'/connect',{user:closed,body:{}}),503,'email_not_ready');
await says(call('POST',EMAILS+'/review',{user:closed,body:{items:[{kind:'beat',id:night.id}],to:[]}}),503,'email_not_ready');

// ---------- Connect Gmail ----------
same((await call('GET',GMAIL+'/status')).json,{available:true,reason:null,connected:false,account:null,suggested:{email:'alice@t205.invalid'},
 limits:{recipients:10,items:20,tracks:100,subject:150,message:2000,perDay:50},remainingToday:50},'signs in with Google: that address is suggested');
eq((await call('GET',GMAIL+'/status',{user:bob})).json.suggested,null,'an address that is not known to be Google is not');
await says(call('POST',EMAILS+'/review',{body:{items:[{kind:'beat',id:night.id}],to:[]}}),409,'email_connect_required');
/** A browser with these cookies, signed in to 1CE as `as` (null: nobody). */
const browser=(path,cookie,as=alice)=>{
 const cookies=[cookie,as&&'t205_session='+as].filter(Boolean).join('; ');
 return call('GET',path,{user:null,headers:cookies?{Cookie:cookies}:{}});
};
async function connect({user=alice,other=false,query,begun}={}){
 begun??=(await call('POST',GMAIL+'/connect',{user,body:{other}})).json;const link=new URL(begun.authorizeUrl);
 same([link.origin+link.pathname,begun.expiresIn],['https://api.t205.invalid/auth/gmail/start',600]);
 const start=await browser(link.pathname+link.search,null,user),cookie=start.headers.get('set-cookie').split(';')[0],asked=new URL(start.headers.get('location')).searchParams;
 google.code='code-'+(++serial);google.challenge=asked.get('code_challenge');
 const back='/auth/gmail/callback?'+new URLSearchParams({state:asked.get('state'),...query??{code:google.code}});
 return {begun,link,asked,cookie,back,poll:async()=>(await call('GET',GMAIL+'/flows/'+begun.flowId,{user})).json};
}
const place=out=>[out.status,out.headers.get('location')];
const first=await connect();
same([first.asked.get('scope'),first.asked.get('login_hint'),first.asked.get('prompt'),first.asked.get('access_type'),first.asked.get('include_granted_scopes'),first.asked.get('redirect_uri')],
 ['openid email '+SCOPE,'alice@t205.invalid','consent','offline','false',REDIRECT],'only the permission to send');
same(place(await browser(first.link.pathname+first.link.search)),[302,WEB+'/app/desktop-gmail?status=error'],'the link opens once');
same(place(await browser(first.back,'onece_v2_gmail_state='+'x'.repeat(43))),[302,WEB+'/app/desktop-gmail?status=error'],'another browser cannot finish it');
eq((await first.poll()).status,'pending');
eq((await call('GET',GMAIL+'/flows/'+first.begun.flowId,{user:bob})).json.code,'gmail_flow_not_found');
same(place(await browser(first.back,first.cookie)),[302,WEB+'/app/desktop-gmail?status=connected']);
same([(await first.poll()).status,place(await browser(first.back,first.cookie))[1]],['connected',WEB+'/app/desktop-gmail?status=error'],'and it finishes once');
const status=(await call('GET',GMAIL+'/status')).json;
same([status.connected,status.account,status.suggested],[true,{email:'me@gmail.t205.invalid'},null]);
eq(JSON.stringify((await db.query('SELECT * FROM gmail_connections')).rows).includes('1//t205'),false,'the Google token is sealed');
for(const [setup,end,error] of [[{query:{error:'access_denied'}},'cancelled',null],[{query:{error:'server_error'}},'error','gmail_denied'],[{query:{code:'wrong'}},'error','gmail_unavailable']]){
 const tried=await connect({user:bob,...setup});await browser(tried.back,tried.cookie,bob);
 same(await tried.poll(),{flowId:tried.begun.flowId,status:end,error});
}
google.scope='openid email';
const unticked=await connect({user:bob,other:true});await browser(unticked.back,unticked.cookie,bob);
same([(await unticked.poll()).error,unticked.asked.get('prompt'),unticked.asked.get('login_hint')],['gmail_scope_missing','select_account consent',null]);
eq((await call('GET',GMAIL+'/status',{user:bob})).json.connected,false,'without the permission nothing is connected');
google.scope='openid email '+SCOPE;

// ---------- Only the browser of the same 1CE account ----------
const gmailRows=async()=>(await db.query('SELECT to_jsonb(c) AS row FROM gmail_connections c ORDER BY user_id')).rows;
const linkRow=async flowId=>(await db.query('SELECT browser_hash,status,completed_at FROM gmail_oauth_states WHERE flow_hash=$1',[sha(flowId)])).rows[0];
const gmailPage=reason=>[302,WEB+'/app/desktop-gmail?status='+reason],gmailBefore=await gmailRows(),callsBefore=googleCalls;
eq(gmailBefore.length,1);
// Refused at the start: Google is never opened and the link is not spent.
const bobs=(await call('POST',GMAIL+'/connect',{user:bob,body:{other:false}})).json,bobsLink=new URL(bobs.authorizeUrl);
for(const [as,reason] of [[null,'session_missing'],[alice,'other_account']]){
 const refused=await browser(bobsLink.pathname+bobsLink.search,null,as);
 same([place(refused),refused.headers.get('set-cookie')],[gmailPage(reason),null]);
 same(await linkRow(bobs.flowId),{browser_hash:'',status:'pending',completed_at:null});
}
eq((await call('GET',GMAIL+'/flows/'+bobs.flowId,{user:bob})).json.status,'pending');
// The session changed while Google was open: the code is never used and nothing is saved.
for(const [user,as,reason] of [[bob,null,'session_missing'],[bob,alice,'other_account'],[alice,null,'session_missing'],[alice,bob,'other_account']]){
 const swapped=await connect({user}),refused=await browser(swapped.back,swapped.cookie,as);
 same(place(refused),gmailPage(reason));
 eq(refused.headers.get('set-cookie').startsWith('onece_v2_gmail_state=;'),true);
 same(await swapped.poll(),{flowId:swapped.begun.flowId,status:'error',error:'gmail_'+reason});
 same(place(await browser(swapped.back,swapped.cookie,user)),gmailPage('error'),'the right account cannot finish a refused return later');
}
same([googleCalls,await gmailRows()],[callsBefore,gmailBefore],'the Gmail connected before is untouched');
// The link refused above still works for its own account, once.
const reused=await connect({user:bob,begun:bobs});
same(place(await browser(reused.back,reused.cookie,bob)),gmailPage('connected'));
same([(await reused.poll()).status,(await call('GET',GMAIL+'/status',{user:bob})).json.connected],['connected',true]);
same(place(await browser(bobsLink.pathname+bobsLink.search,null,bob)),gmailPage('error'));
same((await call('DELETE',GMAIL+'/connection',{user:bob})).json,{ok:true});
same(await gmailRows(),gmailBefore);

// ---------- Review ----------
const item=(kind,id)=>({kind,id:id.id??id}),A='artist@example.test',B='other@example.test';
const review=(items,to=[A],user=alice)=>call('POST',EMAILS+'/review',{user,body:{items,to}});
const seen=(await review([item('beat',night),item('pack',winter)],[' Artist@Example.test',B])).json;
same([seen.status,seen.from,seen.to,seen.mode,seen.leftOut,seen.recent,seen.remainingToday],
 ['ready',{name:'Alice',email:'me@gmail.t205.invalid'},[A,B],'attachments',[{title:'Empty idea',reason:'no_audio'}],[],50]);
same(seen.tracks.map(track=>[track.id,track.fileName,track.bytes]),[[night.id,'Night Drive.mp3',90_003],[master.id,'Coração 🌙.mp3',50_003],[twin.id,'Night Drive (2).mp3',1003]],'each beat once, the MP3 of the WAV, no repeated name');
eq(seen.bytes,141_009);
const only=(await review([item('pack',winter)],[])).json;
same([only.subject,only.message],['Winter','Hey, here is the pack "Winter" in MP3 (3 beats). Let me know what you think.\n\nAlice']);
eq(/^[0-9a-f]{64}$/.test(seen.revision)&&!JSON.stringify(seen).includes('users/'),true,'no storage key in the answer');
await says(review([item('beat',empty)]),409,'email_no_tracks');
await says(review([item('beat',randomUUID())]),404,'email_item_missing');
await says(review([item('beat',await beat('Not mine',await audio('mp3',mp3(10),bob),bob))]),404,'email_item_missing','a beat of someone else');
await says(review([item('beat',night)],['nope']),400,'email_invalid');
await says(call('POST',EMAILS+'/review',{user:bob,body:{items:[item('beat',night)],to:[A]}}),409,'email_connect_required');
// A WAV being converted, then ready; and one that cannot be.
const slowWav=await audio('wav',Buffer.from('RIFF-slow')),slow=await beat('Slow',slowWav);let open;
gate={key:slowWav.key,wait:new Promise(done=>{open=done;})};
same((await review([item('beat',night),item('beat',slow)])).json,{status:'preparing',ready:1,total:2});
await copyOf(slowWav,mp3(500));
eq((await review([item('beat',night),item('beat',slow)])).json.status,'ready');
await quiet(async()=>{
 open();gate=null;
 const broken=await says(review([item('beat',await beat('Broken',await audio('wav',Buffer.from('RIFF-broken'))))]),503,'email_track_unavailable');
 eq(broken.error.startsWith('"Broken"'),true);
});

// ---------- Send ----------
eq(mail.length,0,'nothing left before Send');
const items=[item('beat',night),item('beat',master)],reviewed=(await review(items,[A,B])).json;
const draft=(extra={})=>({id:randomUUID(),items,to:[A,B],subject:'Beats 🌙',message:'Oi!\nOuve aí.',revision:reviewed.revision,...extra});
const sendIt=(body,user=alice)=>call('POST',EMAILS,{user,body});
for(const bad of [{revision:undefined},{revision:'x'},{id:'x'},{to:[]},{subject:''},{subject:'a\r\nBcc: x@example.test'},{message:5}])await says(sendIt(draft(bad)),400,'email_invalid');
await says(sendIt(draft({revision:'0'.repeat(64)})),409,'review_changed');
await says(sendIt(draft({to:[A]})),409,'review_changed','an address changed after the review');
eq((await db.query('SELECT 1 FROM v2_pitch_emails')).rowCount,0);
const body=draft(),twice=await Promise.all([sendIt(body),sendIt(body),sendIt(body)]);
for(const out of twice)same([out.status,out.json.id,out.json.done,out.json.recipients.map(row=>[row.email,row.status,row.error])],[200,body.id,false,[[A,'queued',null],[B,'queued',null]]],'three clicks, one send');
same([twice[0].json.from,twice[0].json.subject,twice[0].json.mode,twice[0].json.titles],['me@gmail.t205.invalid','Beats 🌙','attachments',['Night Drive','Coração 🌙']]);
same((await Promise.all([worker(),worker(),worker()])).reduce((sum,n)=>sum+n,0),2,'three workers, one message per address');
same(mail.map(({to,sender})=>[to,sender]).sort(),[[A,'g-1'],[B,'g-1']]);
const get=async id=>(await call('GET',EMAILS+'/'+id)).json,results=out=>out.recipients.map(row=>[row.email,row.status,row.code]);
same([(await get(body.id)).done,results(await get(body.id))],[true,[[A,'sent',null],[B,'sent',null]]]);
for(const {to,raw} of mail){
 eq(raw.includes(to===A?B:A),false,'nobody sees the other addresses');
 const files=raw.split('Content-Transfer-Encoding: base64\r\n\r\n').slice(1).map(part=>Buffer.from(part.split('\r\n--')[0],'base64'));
 same(files.map(sha),[night.file.bytes,masterMp3].map(sha),'the MP3s, never the WAV');
}
const again=await sendIt(body);await worker();
same([again.json.done,mail.length],[true,2],'the same id never sends twice');
await says(sendIt({...body,subject:'Other'}),409,'email_id_used');
eq((await sendIt(draft({id:body.id}),bob)).status,409,'and it belongs to one account');
await says(call('GET',EMAILS+'/'+body.id,{user:bob}),404,'email_not_found');
await says(call('GET',EMAILS+'/'+randomUUID()),404,'email_not_found');
// The same beat to the same address needs a second confirmation.
const later=(await review([item('beat',night)],[B])).json;
same([later.recent.map(row=>[row.email,row.titles]),later.remainingToday],[[[B,['Night Drive']]],48]);
eq((await says(sendIt({...draft(),items:[item('beat',night)],to:[B],revision:later.revision}),409,'already_sent')).error,'You already sent "Night Drive" to other@example.test in the last 30 days.');
eq((await sendIt({...draft(),items:[item('beat',night)],to:[B],revision:later.revision,repeat:true})).status,200);
eq(await worker(),1);eq(mail.length,3);

// ---------- What Gmail can answer ----------
/** Sends Night Drive to each address and returns the results. */
async function outcome(answers,{before}={}){
 const to=Object.keys(answers);for(const [email,list] of Object.entries(answers))plan.set(email,list);
 const view=(await review([item('beat',night)],to)).json,id=randomUUID();
 const made=await sendIt({...draft(),id,items:[item('beat',night)],to,revision:view.revision,repeat:true});
 eq(made.status,200,JSON.stringify(made.json));
 await before?.(id);await quiet(worker);
 return {id,results:Object.fromEntries((await get(id)).recipients.map(row=>[row.email.split('@')[0],[row.status,row.code]]))};
}
const delivered=mail.length;
const mixed=await outcome({'bad@x.test':[gmailError(400,'invalidArgument')],'busy@x.test':[gmailError(429,'rateLimitExceeded')],'quota@x.test':[gmailError(403,'dailyLimitExceeded')],'crash@x.test':[gmailError(500,'backendError')],
 'cut@x.test':[cut('ECONNRESET')],'offline@x.test':[cut('ENOTFOUND')],'setup@x.test':[gmailError(400,'failedPrecondition')],'good@x.test':[]});
same(mixed.results,{bad:['failed','email_rejected'],busy:['failed','gmail_limit'],quota:['failed','gmail_limit'],crash:['unknown','email_unconfirmed'],cut:['unknown','email_unconfirmed'],
 offline:['failed','gmail_unavailable'],setup:['failed','gmail_unavailable'],good:['sent',null]});
eq(mail.length,delivered+1,'one bad address does not stop the others');
eq((await get(mixed.id)).recipients.every(row=>row.status==='sent'?row.error===null:row.error.length>10),true);
// Google ended the access token early: one new token, same message, one delivery.
refreshes=0;
same((await outcome({'token@x.test':[gmailError(401,'authError')]})).results,{token:['sent',null]});
eq(refreshes,1);
same((await outcome({'scope@x.test':[gmailError(403,'insufficientPermissions')]})).results,{scope:['failed','email_connect_required']});

// ---------- Retry ----------
const retry=(id,emails,confirm)=>call('POST',`${EMAILS}/${id}/retry`,{body:{emails,confirm}});
await says(retry(mixed.id,['crash@x.test']),409,'email_unconfirmed');
await says(retry(mixed.id,['nobody@x.test']),400,'email_invalid');
await says(retry(randomUUID(),['bad@x.test']),404,'email_not_found');
const sent=mail.length;
same((await retry(mixed.id,['bad@x.test','good@x.test'])).json.recipients.filter(row=>row.status==='queued').map(row=>row.email),['bad@x.test'],'a sent address stays out');
await Promise.all([retry(mixed.id,['bad@x.test']),retry(mixed.id,['crash@x.test'],true)]);
eq(await worker(),2);
same(mail.slice(sent).map(message=>message.to).sort(),['bad@x.test','crash@x.test'],'only the ones asked for, once');

// ---------- The beat, the account or the permission changed in between ----------
const trashed=await outcome({'late@x.test':[]},{before:()=>db.query('UPDATE library_beats SET deleted_at=now() WHERE id=$1',[night.id])});
same(trashed.results,{late:['failed','email_file_missing']});
await db.query('UPDATE library_beats SET deleted_at=NULL WHERE id=$1',[night.id]);
same((await outcome({'off@x.test':[]},{before:()=>{config.users.delete(alice);}})).results,{off:['failed','gmail_unavailable']},'closing the feature stops what is waiting');
config.users.add(alice);
const switched=await outcome({'swap@x.test':[]},{before:()=>db.query("UPDATE gmail_connections SET google_account_id='g-2',generation=gen_random_uuid() WHERE user_id=$1",[alice])});
same(switched.results,{swap:['failed','email_connect_required']},'another Gmail never sends in its place');
await says(retry(switched.id,['swap@x.test']),409,'review_changed');
await db.query("UPDATE gmail_connections SET google_account_id='g-1',generation=gen_random_uuid() WHERE user_id=$1",[alice]);
google.refresh=503;
same((await outcome({'down@x.test':[]})).results,{down:['failed','gmail_unavailable']});
google.refresh=200;
const kept=[...grants];grants.clear();
same((await outcome({'gone@x.test':[]})).results,{gone:['failed','email_connect_required']});
eq((await call('GET',GMAIL+'/status')).json.connected,false,'a permission Google ended is forgotten');
for(const entry of kept)grants.set(...entry);
const reconnect=await connect();await browser(reconnect.back,reconnect.cookie);

// ---------- Too big to attach: one link per track ----------
const bigFile=await audio('mp3',Buffer.from('ID3-big'));
await db.query('UPDATE library_files SET byte_size=16000000 WHERE id=$1',[bigFile.id]);
const big=await beat('Big one',bigFile),heavy=await pack('Heavy',[big,master]);
const share=values=>db.query(`INSERT INTO v2_project_share_settings(owner_id,kind,project_id,link_active,password_hash,downloads,download_access) VALUES($1,'pack',$2,$3,$4,$5,$6)
 ON CONFLICT(owner_id,kind,project_id) DO UPDATE SET link_active=EXCLUDED.link_active,password_hash=EXCLUDED.password_hash,downloads=EXCLUDED.downloads,download_access=EXCLUDED.download_access`,
 [alice,heavy,values.active??true,values.password??null,values.downloads??'all',values.access??'free']);
for(const [values,words] of [[{active:false},'turn on its share link'],[{password:'x'},'remove the password'],[{downloads:'none'},'turn on downloads'],[{access:'contact'},'let anyone']]){
 await share(values);
 const refused=await says(review([item('pack',heavy)],['links@x.test','more@x.test']),409,'email_links_blocked');
 eq(refused.error.includes('"Heavy"')&&refused.error.includes(words),true,refused.error);
}
await share({});
const linked=(await review([item('pack',heavy)],['links@x.test','more@x.test'])).json;
same([linked.mode,linked.tracks.length],['links',2]);
const linksOf=()=>db.query("SELECT recipient FROM v2_project_share_links WHERE project_id=$1 ORDER BY recipient",[heavy]);
eq((await linksOf()).rowCount,0,'a review makes no link');
const linkSend=draft({items:[item('pack',heavy)],to:['links@x.test','more@x.test'],revision:linked.revision});
plan.set('more@x.test',[gmailError(400,'invalidArgument')]);
eq((await sendIt(linkSend)).status,200);const beforeLinks=mail.length;await worker();
eq((await retry(linkSend.id,['more@x.test'])).status,200);await worker();
same([(await linksOf()).rows.map(row=>row.recipient),mail.length],[['links@x.test','more@x.test'],beforeLinks+2],'one link per address, and a retry adds none');
const text=mail[beforeLinks].raw.replace(/=\r\n/g,''),urls=[...new Set(text.match(/https:\/\/web\.t205\.invalid\/d\/[\w-]{43}\/[0-9a-f-]{36}/g))];
eq(urls.length,2);eq(text.includes('audio/mpeg'),false);
eq(urls.some(url=>mail[beforeLinks+1].raw.replace(/=\r\n/g,'').includes(url)),false,'each address has its own link');

// ---------- The links inside: straight from the server, MP3 only, no sign-in ----------
const file=url=>'/api/public/shared/'+url.slice((WEB+'/d/').length).replace('/','/download/'),BROWSER={Accept:'text/html','User-Agent':'Mozilla/5.0 (iPhone) Instagram 300.0'};
const track=urls.find(url=>url.endsWith(master.id)),visit=(url,query='',headers=BROWSER)=>call('GET',file(url)+query,{user:null,headers});
const count=async()=>(await db.query("SELECT 1 FROM v2_share_events WHERE event='download'")).rowCount;
same((await visit(track,'?check=1')).json,{ok:true,files:1,bytes:masterMp3.length});
eq(await count(),0,'asking first counts nothing');
const got=await visit(track);
same([got.status,got.headers.get('content-type'),got.bytes.equals(masterMp3),/^attachment;.*\.mp3$/.test(got.headers.get('content-disposition')),await count()],[200,'audio/mpeg',true,true,1]);
const page=[303,WEB+'/shared/'+track.split('/')[4]],refused=async(status,url,query='?check=1',headers=BROWSER)=>{const out=await visit(url,query,headers);same([out.status,typeof out.json?.error],[status,'string']);};
await share({downloads:'none'});
same(place(await visit(track)),page,'a person sees the page of the link, not an error in code');
await refused(403,track);await refused(403,track,'',{Accept:'*/*'});
await share({access:'contact'});await refused(403,track);same(place(await visit(track)),page);
await share({password:'x'});await refused(401,track);same(place(await visit(track)),page);
await share({active:false});same(place(await visit(track)),page);await refused(404,track);
await share({});await refused(404,track.replace(master.id,night.id));
await share({downloads:'none'});
await db.query("UPDATE v2_pitch_email_recipients SET status='failed',error_code='email_rejected' WHERE email_id=$1 AND email='more@x.test'",[linkSend.id]);
await says(retry(linkSend.id,['more@x.test']),409,'email_links_blocked','a retry also respects the share settings');

// ---------- Limits, waiting too long, a cut send and retention ----------
const used=50-(await call('GET',GMAIL+'/status')).json.remainingToday;
await db.query("UPDATE v2_pitch_email_recipients SET attempts=attempts+$2 WHERE owner_id=$1 AND email='good@x.test'",[alice,49-used]);
const last=(await review([item('beat',twin)],['one@x.test','two@x.test'])).json;
eq(last.remainingToday,1);
eq((await says(sendIt(draft({items:[item('beat',twin)],to:['one@x.test','two@x.test'],revision:last.revision})),429,'email_limit')).error,'You can send 1 more e-mail today.');
await db.query("UPDATE v2_pitch_email_recipients SET queued_at=now()-interval '25 hours' WHERE owner_id=$1",[alice]);
const old=draft({items:[item('beat',twin)],to:['one@x.test','two@x.test'],revision:last.revision});
eq((await sendIt(old)).status,200);
await db.query("UPDATE v2_pitch_email_recipients SET queued_at=now()-interval '16 minutes' WHERE email_id=$1 AND email='one@x.test'",[old.id]);
await db.query("UPDATE v2_pitch_email_recipients SET status='sending',status_at=now()-interval '11 minutes' WHERE email_id=$1 AND email='two@x.test'",[old.id]);
const quietCount=mail.length;
eq(await worker(),0,'nothing old leaves by itself');
await sweepPitchEmails(db);
same([results(await get(old.id)),mail.length],[[['one@x.test','failed','email_expired'],['two@x.test','unknown','email_unconfirmed']],quietCount]);
// The server is replaced in the middle of a send: the next one does not send it again.
const midway=draft({items:[item('beat',twin)],to:['mid@x.test'],revision:(await review([item('beat',twin)],['mid@x.test'])).json.revision});
await sendIt(midway);
onSend=async()=>{onSend=null;eq(await worker(),0,'a second server leaves it alone');};
eq(await worker(),1);same([results(await get(midway.id)),mail.length],[[['mid@x.test','sent',null]],quietCount+1]);
const list=(await call('GET',EMAILS)).json.sends;
same([list[0].id,list.length,Object.keys(list[0]).sort()],[midway.id,(await db.query('SELECT 1 FROM v2_pitch_emails WHERE owner_id=$1',[alice])).rowCount,['createdAt','done','from','id','mode','recipients','subject','titles']]);
await db.query("UPDATE v2_pitch_emails SET created_at=now()-interval '91 days' WHERE id=$1",[old.id]);
await sweepPitchEmails(db);await says(call('GET',EMAILS+'/'+old.id),404,'email_not_found','kept for 90 days');
eq((await call('PUT',EMAILS)).status,405);eq((await call('GET',EMAILS+'/review')).status,405);

// ---------- Disconnect ----------
google.revoke=500;await says(call('DELETE',GMAIL+'/connection'),503,'gmail_disconnect_retry');google.revoke=200;
const drive=email=>db.query(`INSERT INTO google_drive_connections(user_id,google_account_id,account_email,account_name,refresh_cipher,scope,generation) VALUES($1,'g-1',$2,'Alice','sealed','drive.file',gen_random_uuid())`,[alice,email]);
await drive('ME@gmail.t205.invalid');
const before=revoked.length;
same((await call('DELETE',GMAIL+'/connection')).json,{ok:true});
eq(revoked.length,before,'Google Drive uses the same account: its permission must survive');
eq((await call('GET',GMAIL+'/status')).json.suggested.email,'ME@gmail.t205.invalid','the Google Drive account is suggested first');
await db.query('DELETE FROM google_drive_connections');
const back=await connect();await browser(back.back,back.cookie);
google.account={sub:'g-9',email:'second@gmail.t205.invalid',email_verified:true};
const second=await connect({other:true});await browser(second.back,second.cookie);
same([(await call('GET',GMAIL+'/status')).json.account.email,revoked.length],['second@gmail.t205.invalid',before+1],'the account it replaced is let go');
same((await call('DELETE',GMAIL+'/connection')).json,{ok:true});
same([revoked.length,(await call('GET',GMAIL+'/status')).json.connected,(await call('DELETE',GMAIL+'/connection')).json],[before+2,false,{ok:true}]);

same(unsafe,[],'no unexpected address, redirect or crash');
server.close();server.closeAllConnections();await db.end();
console.log(`T205 e-mails from Pitch: ${checks} checks passed`);
