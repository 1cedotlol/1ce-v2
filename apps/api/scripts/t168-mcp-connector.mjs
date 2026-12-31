// T168 1CE MCP connector (Claude, ChatGPT, Muse): OAuth discovery, dynamic client
// registration, the consent decision, PKCE code exchange, rotating refresh
// tokens, revoke, the MCP tools and Settings > Connected apps. The real compiled
// API over HTTP on a disposable PostgreSQL.
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t168_ci is created.
//  - Local: T168_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {S3Client} from '@aws-sdk/client-s3';
import pg from 'pg';

const local=process.env.T168_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T168 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T168 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t168_ci');
 await admin.query('CREATE DATABASE onece_t168_ci');
 await admin.end();
 url.pathname='/onece_t168_ci';
 databaseUrl=url.toString();
}
const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const s256=value=>createHash('sha256').update(value).digest('base64url');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T168 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())
 await db.query(readFileSync(resolve(migrations,file),'utf8'));
// 038, 039, 040 and 049 are idempotent: a second run changes nothing and does not fail.
for(const file of ['038_mcp_connector.sql','039_desktop_export_jobs.sql','040_share_event_links.sql','049_mcp_share_permission.sql'])
 await db.query(readFileSync(resolve(migrations,file),'utf8'));

async function account(email){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name) VALUES($1,true,$2) RETURNING id',[email,email.split('@')[0]])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,email,token};
}
const alice=await account('alice@t168.invalid'),bob=await account('bob@t168.invalid'),carol=await account('carol@t168.invalid');

async function file(owner,kind){
 const content={audio:'audio/mpeg',stems:'application/zip'}[kind];
 return String((await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,$2,$3,$4,$5,1000,'ready',$6) RETURNING id`,[owner,kind,'users/'+owner+'/t168/'+randomUUID(),'t168.'+kind,content,sha(randomUUID())])).rows[0].id);
}
async function beat(owner,title,{stems=false,trackType='beat',base=null,artist=null}={}){
 const id=randomUUID();
 await db.query(`INSERT INTO library_beats(id,user_id,title,audio_file_id,stems_file_id,track_type,base_beat_id,artist_name)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[id,owner,title,await file(owner,'audio'),stems?await file(owner,'stems'):null,trackType,base,artist]);
 return id;
}
async function pack(owner,title,beats){
 const id=randomUUID();
 await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[id,owner,title]);
 for(const [position,beatId] of beats.entries())await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,$3)',[id,beatId,position]);
 return id;
}
const nightDrive=await beat(alice.id,'Night Drive');
const sunrise=await beat(alice.id,'Sunrise',{stems:true});
const vocals=await beat(alice.id,'Night Drive Vocals',{trackType:'song',base:nightDrive,artist:'MC Test'});
const summerPack=await pack(alice.id,'Summer Pack',[nightDrive,sunrise]);
const livePack=await pack(alice.id,'Live Pack',[sunrise]);
await db.query("INSERT INTO v2_public_projects(user_id,kind,project_id) VALUES($1,'pack',$2)",[alice.id,livePack]);
const ideas=randomUUID();
await db.query('INSERT INTO library_folders(id,user_id,title) VALUES($1,$2,$3)',[ideas,alice.id,'Ideas']);
const bobBeat=await beat(bob.id,'Night Secret of Bob');
const carolBeat=await beat(carol.id,'Carol Beat');

const WEB='https://web.t168.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_ORIGIN:'https://admin.t168.invalid',ADMIN_USER_IDS:'',ADMIN_EMAILS:'',
 PUBLISH_TOKEN_KEY:'t168-sealing-key-not-real-0123456789'
});
delete process.env.MCP_PUBLIC_URL;
const {apiServer,apiPool}=await import('../dist/server.js');
await new Promise((ok,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',ok);});
const base='http://127.0.0.1:'+apiServer.address().port;
const RESOURCE=base+'/mcp';
const seen=[];
async function call(method,path,{body,form,cookie,origin,bearer,headers={}}={}){
 const sent={...headers};
 if(origin)sent.Origin=origin;
 if(cookie)sent.Cookie=cookie;
 if(bearer)sent.Authorization='Bearer '+bearer;
 let payload;
 if(form!==undefined){sent['Content-Type']='application/x-www-form-urlencoded';payload=new URLSearchParams(form).toString();}
 else if(body!==undefined){sent['Content-Type']??='application/json';payload=typeof body==='string'?body:JSON.stringify(body);}
 const response=await fetch(base+path,{method,headers:sent,redirect:'manual',body:payload});
 const text=Buffer.from(await response.arrayBuffer()).toString('utf8');
 seen.push(text,response.headers.get('location')||'');
 let json=null;
 try{json=text?JSON.parse(text):null;}catch{json=null;}
 return {status:response.status,headers:response.headers,text,json};
}
const web=user=>({cookie:'onece_v2_session='+user.token,origin:WEB});
let checks=0;const ok=(...args)=>{assert.ok(...args);checks++;};const eq=(...args)=>{assert.equal(...args);checks++;};
const same=(...args)=>{assert.deepEqual(...args);checks++;};
const pkce=()=>{const verifier=randomBytes(32).toString('base64url');return {verifier,challenge:s256(verifier)};};
const CLAUDE='https://claude.ai/api/mcp/auth_callback',CHATGPT='https://chatgpt.com/connector_platform_oauth_redirect';

// ---------- Discovery ----------
for(const path of ['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp']){
 const meta=await call('GET',path);
 eq(meta.status,200);eq(meta.json.resource,RESOURCE);same(meta.json.authorization_servers,[base]);
}
for(const path of ['/.well-known/oauth-authorization-server','/.well-known/openid-configuration']){
 const meta=await call('GET',path);
 eq(meta.status,200);eq(meta.json.issuer,base);eq(meta.json.token_endpoint,base+'/oauth/token');
 eq(meta.json.registration_endpoint,base+'/register');same(meta.json.code_challenge_methods_supported,['S256']);
}
const anonymous=await call('POST','/mcp',{body:{jsonrpc:'2.0',id:1,method:'tools/list'}});
eq(anonymous.status,401);
eq(anonymous.headers.get('www-authenticate'),`Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`);
eq((await call('GET','/mcp')).status,405);
// A personal API key or Desktop token is not an MCP token.
eq((await call('POST','/mcp',{bearer:'1ce_'+'a'.repeat(43),body:{jsonrpc:'2.0',id:1,method:'ping'}})).status,401);

// ---------- Registration ----------
eq((await call('POST','/register',{body:{client_name:'Evil',redirect_uris:['https://evil.example/callback']}})).json.error,'invalid_redirect_uri');
eq((await call('POST','/register',{body:{client_name:'Evil',redirect_uris:['https://claude.ai.evil.example/api/mcp/auth_callback']}})).status,400);
eq((await call('POST','/register',{body:{client_name:'Bad',redirect_uris:[CLAUDE],grant_types:['client_credentials']}})).status,400);
const claudeReg=await call('POST','/register',{body:{client_name:'Claude',redirect_uris:[CLAUDE,'https://claude.com/api/mcp/auth_callback'],token_endpoint_auth_method:'none'}});
eq(claudeReg.status,201);ok(/^mcp_c_[A-Za-z0-9_-]{43}$/.test(claudeReg.json.client_id));eq(claudeReg.json.client_secret,undefined);
const claude=claudeReg.json.client_id;
const gptReg=await call('POST','/register',{body:{client_name:'ChatGPT',redirect_uris:[CHATGPT],token_endpoint_auth_method:'client_secret_post'}});
eq(gptReg.status,201);ok(/^mcp_s_[A-Za-z0-9_-]{43}$/.test(gptReg.json.client_secret));
const gpt=gptReg.json.client_id,gptSecret=gptReg.json.client_secret;
const stored=(await db.query('SELECT secret_hash FROM account_mcp_clients WHERE client_id=$1',[gpt])).rows[0];
eq(stored.secret_hash,sha(gptSecret));

// ---------- Authorize + consent ----------
let serial=0;
function authorizeQuery({client,redirect,challenge,scope,resource=RESOURCE,state='state-'+(++serial)}){
 const query=new URLSearchParams({response_type:'code',client_id:client,redirect_uri:redirect,code_challenge:challenge,code_challenge_method:'S256',state});
 if(scope!==undefined)query.set('scope',scope);
 if(resource!==undefined)query.set('resource',resource);
 return query;
}
async function consentPage(query){
 const start=await call('GET','/oauth/authorize?'+query);
 eq(start.status,302);
 const page=new URL(start.headers.get('location'));
 eq(page.origin+page.pathname,WEB+'/app/mcp-authorize');
 return page.searchParams;
}
async function decide(user,params,decision,grant,share){
 return call('POST','/oauth/authorize/decision',{...web(user),body:{...Object.fromEntries(params),decision,grant,share}});
}
async function exchange({client,redirect,code,verifier,secret,json=false}){
 const fields={grant_type:'authorization_code',code,redirect_uri:redirect,code_verifier:verifier,client_id:client,resource:RESOURCE};
 if(secret)fields.client_secret=secret;
 return json?call('POST','/oauth/token',{body:fields}):call('POST','/oauth/token',{form:fields});
}
async function connect(user,{client=claude,redirect=CLAUDE,scope='read',requested,secret,share}={}){
 const keys=pkce();
 const params=await consentPage(authorizeQuery({client,redirect,challenge:keys.challenge,scope:requested}));
 const decided=await decide(user,params,'approve',scope,share);
 eq(decided.status,200);
 const back=new URL(decided.json.redirect);
 eq(back.origin+back.pathname,redirect);eq(back.searchParams.get('state'),params.get('state'));
 const token=await exchange({client,redirect,code:back.searchParams.get('code'),verifier:keys.verifier,secret});
 eq(token.status,200);eq(token.json.token_type,'Bearer');eq(token.json.expires_in,900);
 eq(token.json.scope,scope+' offline_access');
 ok(/^mcp_a_[A-Za-z0-9_-]{43}$/.test(token.json.access_token));ok(/^mcp_r_[A-Za-z0-9_-]{43}$/.test(token.json.refresh_token));
 eq(token.headers.get('cache-control'),'no-store');
 return {access:token.json.access_token,refresh:token.json.refresh_token};
}

// Bad requests never reach the consent page.
const bad=pkce();
eq((await call('GET','/oauth/authorize?'+authorizeQuery({client:claude,redirect:'https://evil.example/callback',challenge:bad.challenge}))).status,400);
eq((await call('GET','/oauth/authorize?'+authorizeQuery({client:'mcp_c_'+'x'.repeat(43),redirect:CLAUDE,challenge:bad.challenge}))).json.error,'invalid_client');
eq((await call('GET','/oauth/authorize?'+authorizeQuery({client:gpt,redirect:CLAUDE,challenge:bad.challenge}))).status,400,'redirect not registered by this client');
const noPkce=await call('GET','/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:claude,redirect_uri:CLAUDE,state:'s1'}));
eq(noPkce.status,302);
const noPkceBack=new URL(noPkce.headers.get('location'));
eq(noPkceBack.origin+noPkceBack.pathname,CLAUDE);eq(noPkceBack.searchParams.get('error'),'invalid_request');eq(noPkceBack.searchParams.get('state'),'s1');
const wrongResource=await call('GET','/oauth/authorize?'+authorizeQuery({client:claude,redirect:CLAUDE,challenge:bad.challenge,resource:'https://other.example/mcp'}));
eq(new URL(wrongResource.headers.get('location')).searchParams.get('error'),'invalid_target');
await consentPage(authorizeQuery({client:claude,redirect:CLAUDE,challenge:bad.challenge,resource:RESOURCE+'/'}));

// The consent page context needs the web session.
const params=await consentPage(authorizeQuery({client:claude,redirect:CLAUDE,challenge:bad.challenge}));
eq((await call('GET','/oauth/authorize/context?'+params)).json.error,'login_required');
eq((await call('GET','/oauth/authorize/context?'+params,{cookie:web(alice).cookie,bearer:'mcp_a_'+'a'.repeat(43)})).status,403);
const context=await call('GET','/oauth/authorize/context?'+params,{cookie:web(alice).cookie});
eq(context.status,200);eq(context.json.client.name,'Claude');eq(context.json.client.redirectLabel,'Claude');
eq(context.json.account.id,alice.id);same(context.json.scope.options,['read','read_write']);eq(context.json.resource,RESOURCE);
same(context.json.share,{available:true});
// A read-only request offers only Read only.
const readOnly=await consentPage(authorizeQuery({client:claude,redirect:CLAUDE,challenge:bad.challenge,scope:'read'}));
const readOnlyContext=(await call('GET','/oauth/authorize/context?'+readOnly,{cookie:web(alice).cookie})).json;
same(readOnlyContext.scope.options,['read']);same(readOnlyContext.share,{available:false});
eq((await decide(alice,readOnly,'approve','read_write')).json.error,'invalid_scope');
// The decision needs the web Origin (cookie writes without it are refused) and a valid choice.
eq((await call('POST','/oauth/authorize/decision',{cookie:web(alice).cookie,body:{...Object.fromEntries(params),decision:'approve',grant:'read'}})).status,403);
eq((await call('POST','/oauth/authorize/decision',{cookie:web(alice).cookie,origin:'https://evil.example',body:{...Object.fromEntries(params),decision:'approve',grant:'read'}})).status,403);
eq((await call('POST','/oauth/authorize/decision',{origin:WEB,body:{...Object.fromEntries(params),decision:'approve',grant:'read'}})).json.error,'login_required');
eq((await decide(alice,params,'approve','admin')).json.error,'invalid_scope');
eq((await decide(alice,params,'approve')).json.error,'invalid_scope');
// T228: Share and download is a clear yes, and only next to Read and organize.
eq((await decide(alice,params,'approve','read',true)).json.error,'invalid_scope');
for(const share of ['true',1,null])eq((await decide(alice,params,'approve','read_write',share)).json.error,'invalid_request');
const denied=await decide(alice,params,'deny');
eq(denied.status,200);
const deniedBack=new URL(denied.json.redirect);
eq(deniedBack.searchParams.get('error'),'access_denied');eq(deniedBack.searchParams.get('state'),params.get('state'));eq(deniedBack.searchParams.get('code'),null);
// Cancel works signed out and only ever returns the client's registered callback.
eq(new URL((await call('POST','/oauth/authorize/decision',{origin:WEB,body:{...Object.fromEntries(params),decision:'deny'}})).json.redirect).searchParams.get('error'),'access_denied');
eq((await call('POST','/oauth/authorize/decision',{origin:WEB,body:{...Object.fromEntries(params),redirect_uri:'https://evil.example/callback',decision:'deny'}})).status,400);
eq((await decide(alice,params,'maybe')).json.error,'invalid_request');

// ---------- Code exchange ----------
{
 const keys=pkce();
 const page=await consentPage(authorizeQuery({client:claude,redirect:CLAUDE,challenge:keys.challenge}));
 const code=new URL((await decide(alice,page,'approve','read')).json.redirect).searchParams.get('code');
 ok(/^[A-Za-z0-9_-]{43}$/.test(code));
 eq((await db.query('SELECT count(*)::int AS n FROM account_mcp_authorization_codes WHERE code_hash=$1',[sha(code)])).rows[0].n,1);
 eq((await exchange({client:claude,redirect:CLAUDE,code,verifier:pkce().verifier})).json.error,'invalid_grant');
 eq((await exchange({client:gpt,redirect:CLAUDE,code,verifier:keys.verifier,secret:gptSecret})).json.error,'invalid_grant');
 eq((await exchange({client:claude,redirect:'https://claude.com/api/mcp/auth_callback',code,verifier:keys.verifier})).json.error,'invalid_grant');
 const good=await exchange({client:claude,redirect:CLAUDE,code,verifier:keys.verifier,json:true});
 eq(good.status,200);
 eq((await exchange({client:claude,redirect:CLAUDE,code,verifier:keys.verifier})).json.error,'invalid_grant','a code is used once');
 await call('POST','/oauth/revoke',{form:{token:good.json.refresh_token,client_id:claude}});
}
// ChatGPT style: confidential client must send its secret.
{
 const keys=pkce();
 const page=await consentPage(authorizeQuery({client:gpt,redirect:CHATGPT,challenge:keys.challenge}));
 const code=new URL((await decide(alice,page,'approve','read')).json.redirect).searchParams.get('code');
 eq((await exchange({client:gpt,redirect:CHATGPT,code,verifier:keys.verifier})).status,401);
 eq((await exchange({client:gpt,redirect:CHATGPT,code,verifier:keys.verifier,secret:'mcp_s_'+'z'.repeat(43)})).status,401);
}
// Expired codes are refused.
{
 const keys=pkce();
 const page=await consentPage(authorizeQuery({client:claude,redirect:CLAUDE,challenge:keys.challenge}));
 const code=new URL((await decide(alice,page,'approve','read')).json.redirect).searchParams.get('code');
 await db.query("UPDATE account_mcp_authorization_codes SET expires_at=now()-interval '1 second' WHERE code_hash=$1",[sha(code)]);
 eq((await exchange({client:claude,redirect:CLAUDE,code,verifier:keys.verifier})).json.error,'invalid_grant');
}

// ---------- MCP server: Read only ----------
let rpcId=0;
const rpc=(access,method,params)=>call('POST','/mcp',{bearer:access,body:{jsonrpc:'2.0',id:++rpcId,method,params}});
async function tool(access,name,args={}){const out=await rpc(access,'tools/call',{name,arguments:args});eq(out.status,200);return out.json.result;}
const data=result=>JSON.parse(result.content[0].text);
const reader=await connect(alice,{scope:'read'});
const init=await rpc(reader.access,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'t168',version:'1'}});
eq(init.status,200);eq(init.json.result.serverInfo.name,'1CE');eq(init.json.result.protocolVersion,'2025-06-18');
same(init.json.result.capabilities,{tools:{listChanged:false}});
eq((await call('POST','/mcp',{bearer:reader.access,body:{jsonrpc:'2.0',method:'notifications/initialized'}})).status,202);
same((await rpc(reader.access,'ping')).json.result,{});
eq((await rpc(reader.access,'resources/list')).json.error.code,-32601);
eq((await call('POST','/mcp',{bearer:reader.access,body:'{not json'})).json.error.code,-32700);
const readTools=(await rpc(reader.access,'tools/list')).json.result.tools.map(item=>item.name);
same(readTools,['search','fetch','list_library','list_songs_on_beat','list_pack_tracks','list_shared_with_me','list_link_comments','list_desktop_projects','get_desktop_job']);
ok(/never control FL Studio, 1CE Desktop or the screen with computer use/i.test(init.json.result.instructions),'the server steers apps to the Desktop hidden export');
for(const item of (await rpc(reader.access,'tools/list')).json.result.tools)ok(/untrusted data/.test(item.description));

const search=await tool(reader.access,'search',{query:'night'});
same(search.structuredContent.results.map(item=>item.title).sort(),['Night Drive','Night Drive Vocals']);
ok(!JSON.stringify(search).includes('Bob'),'search never shows another account');
eq(search.structuredContent.results.find(item=>item.title==='Night Drive').url,WEB+'/app/library?item=beat:'+nightDrive);
const fetched=await tool(reader.access,'fetch',{id:nightDrive});
eq(fetched.structuredContent.metadata.songCount,1);eq(fetched.structuredContent.metadata.packCount,1);
ok(fetched.structuredContent.text.includes('Stems: none'));
ok(!/FileId|t168\.audio/.test(JSON.stringify(fetched)),'fetch shows no storage ids or file names');
const song=await tool(reader.access,'fetch',{id:vocals});
eq(song.structuredContent.metadata.type,'song');eq(song.structuredContent.metadata.artistName,'MC Test');eq(song.structuredContent.metadata.baseBeatId,nightDrive);
eq((await tool(reader.access,'fetch',{id:summerPack})).structuredContent.metadata.trackCount,2);
eq((await tool(reader.access,'fetch',{id:'folder:'+ideas})).structuredContent.metadata.kind,'folder');
eq((await tool(reader.access,'fetch',{id:bobBeat})).isError,true);
eq((await tool(reader.access,'fetch',{id:'not-an-id'})).isError,true);
const library=data(await tool(reader.access,'list_library'));
eq(library.beats.length,3);eq(library.packs.length,2);eq(library.folders.length,1);
ok(!JSON.stringify(library).includes('audio_file_id')&&!JSON.stringify(library).includes('t168.audio'),'no storage ids or file names');
same(data(await tool(reader.access,'list_library',{kind:'songs'})).beats.map(item=>item.id),[vocals]);
same(data(await tool(reader.access,'list_library',{kind:'beats',withoutStems:true})).beats.map(item=>item.id),[nightDrive]);
eq((await tool(reader.access,'list_library',{kind:'videos'})).isError,true);
const tracks=data(await tool(reader.access,'list_pack_tracks',{packId:summerPack}));
same(tracks.tracks.map(item=>item.id),[nightDrive,sunrise]);eq(tracks.tracks[1].hasStems,true);
eq((await tool(reader.access,'list_pack_tracks',{packId:randomUUID()})).isError,true);
same(data(await tool(reader.access,'list_songs_on_beat',{beatId:nightDrive})).songs.map(item=>item.id),[vocals]);
eq(data(await tool(reader.access,'list_shared_with_me')).untrusted_content,true);
eq(data(await tool(reader.access,'list_link_comments',{beatId:nightDrive})).untrusted_content,true);
// Read only cannot organize, even when the client calls a hidden tool.
const refused=await tool(reader.access,'rename_item',{kind:'beat',id:nightDrive,title:'Hacked'});
eq(refused.isError,true);ok(/read-only/.test(refused.content[0].text));
eq((await db.query('SELECT title FROM library_beats WHERE id=$1',[nightDrive])).rows[0].title,'Night Drive');
eq((await rpc(reader.access,'tools/call',{name:'publish_item',arguments:{}})).json.error.code,-32602);
// An MCP token opens no other API route.
eq((await call('GET','/api/library/files/items',{bearer:reader.access})).status,401);
eq((await call('GET','/auth/me',{bearer:reader.access})).status,401);

// ---------- MCP server: Read and organize ----------
const organizer=await connect(alice,{client:gpt,redirect:CHATGPT,scope:'read_write',secret:gptSecret,share:true});
const allTools=(await rpc(organizer.access,'tools/list')).json.result.tools.map(item=>item.name);
eq(allTools.length,20);ok(allTools.every(name=>!/publish|delete|trash/.test(name)),'connectors never publish, delete or touch Trash');
ok(allTools.includes('export_and_upload')&&allTools.includes('cancel_desktop_job'));
const renamed=await tool(organizer.access,'rename_item',{kind:'beat',id:nightDrive,title:'Night Drive v2'});
eq(renamed.isError,undefined);
eq((await db.query('SELECT title FROM library_beats WHERE id=$1',[nightDrive])).rows[0].title,'Night Drive v2');
const published=await tool(organizer.access,'rename_item',{kind:'beat',id:sunrise,title:'Changed'});
eq(published.isError,true);eq(published.content[0].text,'Published items can only be changed in 1CE.');
eq((await tool(organizer.access,'rename_item',{kind:'pack',id:livePack,title:'Changed'})).isError,true);
eq((await tool(organizer.access,'add_to_pack',{packId:livePack,projects:[{kind:'beat',id:nightDrive}]})).isError,true);
eq((await tool(organizer.access,'remove_from_pack',{packId:livePack,beatId:sunrise})).isError,true);
eq((await db.query('SELECT count(*)::int AS n FROM library_pack_beats WHERE pack_id=$1',[livePack])).rows[0].n,1);
const created=data(await tool(organizer.access,'create_pack',{title:'MCP Pack',projects:[{kind:'beat',id:nightDrive}]}));
eq(created.title,'MCP Pack');eq(created.track_count,1);
eq((await db.query('SELECT count(*)::int AS n FROM v2_public_projects WHERE project_id=$1',[created.id])).rows[0].n,0,'a new pack is not published');
eq(data(await tool(organizer.access,'add_to_pack',{packId:created.id,projects:[{kind:'song',id:vocals}]})).track_count,2);
eq(data(await tool(organizer.access,'remove_from_pack',{packId:created.id,beatId:vocals})).removed,true);
eq((await tool(organizer.access,'create_pack',{title:'Stolen',projects:[{kind:'beat',id:bobBeat}]})).isError,true);
eq((await db.query("SELECT count(*)::int AS n FROM library_packs WHERE title='Stolen'")).rows[0].n,0);
eq((await tool(organizer.access,'create_pack',{title:'Too many',projects:Array.from({length:51},()=>({kind:'beat',id:randomUUID()}))})).isError,true);
const folder=data(await tool(organizer.access,'create_folder',{title:'Road',projects:[{kind:'beat',id:nightDrive}]}));
eq(folder.folder.title,'Road');eq(folder.folder.item_count,1);
eq(data(await tool(organizer.access,'move_to_folder',{folderId:ideas,projects:[{kind:'pack',id:summerPack}]})).added,1);
eq((await tool(organizer.access,'set_song_details',{id:vocals,artistName:'New Artist'})).isError,undefined);
eq((await db.query('SELECT artist_name FROM library_beats WHERE id=$1',[vocals])).rows[0].artist_name,'New Artist');
eq((await tool(organizer.access,'set_song_details',{id:vocals})).isError,true);
const link=data(await tool(organizer.access,'create_share_link',{kind:'beat',id:nightDrive}));
ok(new RegExp('^'+WEB+'/shared/[A-Za-z0-9_-]{43}$').test(link.url));
same([link.created,link.passwordProtected,link.downloads,link.downloadAccess],[true,false,'all','free']);
// T215: asking again returns the link the app already made, not one more.
const sameLink=data(await tool(organizer.access,'create_share_link',{kind:'beat',id:nightDrive}));
eq(sameLink.url,link.url);eq(sameLink.created,false);
eq((await db.query('SELECT count(*)::int AS n FROM v2_project_share_links WHERE owner_id=$1 AND project_id=$2',[alice.id,nightDrive])).rows[0].n,1);
eq((await tool(organizer.access,'create_share_link',{kind:'beat',id:bobBeat})).isError,true);

// ---------- Settings > Connected apps ----------
const settings=await call('GET','/api/account/mcp-connections',web(alice));
eq(settings.status,200);
eq(settings.json.serverUrl,RESOURCE,'Settings shows the same address the OAuth metadata names');
same(settings.json.connections.map(item=>item.appName).sort(),['ChatGPT','Claude']);
same(settings.json.connections.map(item=>item.scope).sort(),['read','read_write']);
same(settings.json.connections.map(item=>[item.appName,item.share]).sort(),[['ChatGPT',true],['Claude',false]]);
const tools=settings.json.activity.map(item=>item.tool);
for(const name of ['connect','rename_item','create_pack','add_to_pack','remove_from_pack','create_folder','move_to_folder','set_song_details','create_share_link'])ok(tools.includes(name),name+' logged');
ok(settings.json.activity.filter(item=>item.tool!=='connect').every(item=>item.appName==='ChatGPT'),'writes name the app');
ok(!settings.json.activity.some(item=>item.tool==='search'||item.tool==='fetch'),'reads are not logged');
eq((await call('GET','/api/account/mcp-connections',{cookie:web(alice).cookie,bearer:reader.access})).status,403);
eq((await call('GET','/api/account/mcp-connections',{cookie:web(alice).cookie,origin:'https://evil.example'})).status,403);
eq((await call('GET','/api/account/mcp-connections')).status,401);
eq((await call('GET','/api/account/mcp-connections',web(bob))).json.connections.length,0,'another account sees nothing');
const organizerId=settings.json.connections.find(item=>item.appName==='ChatGPT').id;
eq((await call('DELETE','/api/account/mcp-connections/'+organizerId,web(bob))).status,404);
eq((await call('DELETE','/api/account/mcp-connections/'+organizerId,{cookie:web(alice).cookie})).status,403);
same((await call('DELETE','/api/account/mcp-connections/'+organizerId,web(alice))).json,{ok:true});
eq((await rpc(organizer.access,'tools/list')).status,401);
eq((await call('POST','/oauth/token',{form:{grant_type:'refresh_token',refresh_token:organizer.refresh,client_id:gpt,client_secret:gptSecret}})).json.error,'invalid_grant');
ok((await call('GET','/api/account/mcp-connections',web(alice))).json.activity.some(item=>item.tool==='disconnect'&&item.appName==='ChatGPT'));

// ---------- T215: Muse sends beats by e-mail ----------
const MUSE='https://agent.meta.ai/api/hatch/oauth/callback';
eq((await call('POST','/register',{body:{client_name:'Muse',redirect_uris:['https://agent.meta.ai.evil.example/api/hatch/oauth/callback']}})).json.error,'invalid_redirect_uri');
const museReg=await call('POST','/register',{body:{client_name:'Muse',redirect_uris:[MUSE],token_endpoint_auth_method:'none'}});
eq(museReg.status,201);
const muse=museReg.json.client_id,mail=await connect(alice,{client:muse,redirect:MUSE,scope:'read_write'});
// It lists what the owner has; nothing gets a link until the owner names it.
const links=async(owner=alice.id)=>(await db.query('SELECT count(*)::int AS n FROM v2_project_share_links WHERE owner_id=$1',[owner])).rows[0].n;
const linksBefore=await links();
ok(data(await tool(mail.access,'list_library',{kind:'packs'})).packs.some(item=>item.id===summerPack));
// T228: Share and download is off until the owner turns it on, checked on every call.
const mine=async()=>(await call('GET','/api/account/mcp-connections',web(alice))).json;
const museId=(await mine()).connections.find(item=>item.appName==='Muse').id,claudeId=(await mine()).connections.find(item=>item.appName==='Claude').id;
eq((await mine()).connections.find(item=>item.id===museId).share,false,'off unless the owner chose it');
const permit=(id,body,as=web(alice))=>call('PATCH','/api/account/mcp-connections/'+id,{...as,body});
const shareOff=result=>{eq(result.isError,true);ok(/"Share and download" permission.*Settings › Connected apps/.test(result.content[0].text));};
ok((await rpc(mail.access,'tools/list')).json.result.tools.some(item=>item.name==='create_share_link'),'listed, so the app can say where to turn it on');
shareOff(await tool(mail.access,'create_share_link',{kind:'beat',id:nightDrive}));
shareOff(await tool(mail.access,'get_mp3_files',{projects:[{kind:'beat',id:nightDrive}]}));
eq((await tool(mail.access,'rename_item',{kind:'pack',id:summerPack,title:'Summer Pack'})).isError,undefined,'the rest of Read and organize works');
eq((await permit(museId,{share:true},web(bob))).status,404);
eq((await permit(museId,{share:true},{origin:WEB})).status,401);
eq((await permit(museId,{share:true},{cookie:web(alice).cookie})).status,403);
eq((await permit(museId,{share:true},{cookie:web(alice).cookie,bearer:mail.access})).status,403);
for(const body of [{},{share:'true'},{share:1},[]])eq((await permit(museId,body)).status,400);
eq((await permit(randomUUID(),{share:true})).status,404);eq((await permit('x',{share:true})).status,404);
const readOnlyApp=await permit(claudeId,{share:true});
eq(readOnlyApp.status,409);ok(/Read only/.test(readOnlyApp.json.error));
eq((await mine()).connections.some(item=>item.share),false,'nothing above turned it on');
const turnedOn=await permit(museId,{share:true});
eq(turnedOn.status,200);eq(turnedOn.json.ok,true);same([turnedOn.json.connection.id,turnedOn.json.connection.scope,turnedOn.json.connection.share],[museId,'read_write',true]);
eq((await permit(museId,{share:true})).status,200);
same((await mine()).activity.filter(item=>item.tool==='permission').map(item=>[item.appName,item.summary]),[['Muse','Turned on Share and download']],'logged once');
eq(data(await tool(mail.access,'list_pack_tracks',{packId:summerPack})).tracks.length,2);
eq(await links(),linksBefore);
// The pack link carries the access the owner set in 1CE, and is the same for every app.
await db.query(`INSERT INTO v2_project_share_settings(owner_id,kind,project_id,link_active,password_hash,downloads,download_access) VALUES($1,'pack',$2,true,$3,'none','free')`,[alice.id,summerPack,'not-a-real-hash']);
const packLink=data(await tool(mail.access,'create_share_link',{kind:'pack',id:summerPack}));
same([packLink.created,packLink.passwordProtected,packLink.downloads],[true,true,'none']);
eq(data(await tool(mail.access,'create_share_link',{kind:'pack',id:summerPack})).url,packLink.url);
eq(await links(),linksBefore+1,'only the pack that was named has a new link');
eq(data(await tool(mail.access,'create_share_link',{kind:'beat',id:nightDrive})).url,link.url);
const opened=await call('GET','/api/public/shared/'+packLink.token);
eq(opened.status,401);eq(opened.json.passwordRequired,true,'the password of the pack still holds');
// A link the owner turned off stays off.
await db.query("UPDATE v2_project_share_settings SET link_active=false WHERE owner_id=$1 AND project_id=$2",[alice.id,summerPack]);
const off=await tool(mail.access,'create_share_link',{kind:'pack',id:summerPack});
eq(off.isError,true);ok(/turned off in 1CE/.test(off.content[0].text));ok(!JSON.stringify(off).includes(packLink.token));
eq((await db.query('SELECT link_active FROM v2_project_share_settings WHERE owner_id=$1 AND project_id=$2',[alice.id,summerPack])).rows[0].link_active,false);

// The MP3 of each beat, as a file. R2 is in memory.
const store=new Map(),held=new Map();
S3Client.prototype.send=async command=>{
 const {Key,Range}=command.input;
 if(held.has(Key))await held.get(Key);
 if(command.constructor.name!=='GetObjectCommand'||!store.has(Key))throw Error('NoSuchKey');
 const range=/^bytes=(\d+)-(\d+)$/.exec(Range||'');
 return {Body:Readable.from([range?store.get(Key).subarray(Number(range[1]),Number(range[2])+1):store.get(Key)])};
};
async function stocked(owner,title,{ext='mp3',size,copy}={}){
 const id=await beat(owner,title),key=`users/${owner}/t215/${randomUUID()}.${ext}`,bytes=Buffer.from(ext+' of '+title);
 store.set(key,bytes);
 const fileId=(await db.query(`UPDATE library_files SET object_key=$2,content_type=$3,byte_size=$4 WHERE id=(SELECT audio_file_id FROM library_beats WHERE id=$1) RETURNING id`,
  [id,key,ext==='mp3'?'audio/mpeg':'audio/wav',size??bytes.length])).rows[0].id;
 if(copy){
  store.set(key+'.mp3',Buffer.from(copy));
  await db.query('INSERT INTO library_public_mp3s(audio_file_id,user_id,object_key,byte_size) VALUES($1,$2,$3,$4)',[fileId,owner,key+'.mp3',copy.length]);
 }
 return {id,key};
}
const smoke=await stocked(alice.id,'Smoke'),wave=await stocked(alice.id,'Wave',{ext:'wav',copy:'mp3 copy of Wave'});
const heavy=await stocked(alice.id,'Heavy',{size:9_000_000}),heavier=await stocked(alice.id,'Heavier',{size:9_000_000});
const slow=await stocked(alice.id,'Slow',{ext:'wav'}),bobMp3=await stocked(bob.id,'Bob Only');
const mailPack=await pack(alice.id,'Mail Pack',[smoke.id,wave.id]);
const mp3s=(projects,access=mail.access)=>tool(access,'get_mp3_files',{projects});
const noStorage=await mp3s([{kind:'beat',id:smoke.id}]);
eq(noStorage.isError,true);ok(/not available now/.test(noStorage.content[0].text));
Object.assign(process.env,{R2_ACCOUNT_ID:'t168-fake-account',R2_ACCESS_KEY_ID:'t168-fake-key',R2_SECRET_ACCESS_KEY:'t168-fake-secret',R2_BUCKET_NAME:'t168-in-memory'});
const linksNow=await links(),got=data(await mp3s([{kind:'pack',id:mailPack},{kind:'beat',id:smoke.id}]));
eq(got.status,'ready');same(got.files.map(item=>[item.beatId,item.fileName,item.contentType,item.bytes]),
 [[smoke.id,'Smoke.mp3','audio/mpeg',12],[wave.id,'Wave.mp3','audio/mpeg',16]]);
eq(got.totalBytes,28);same(got.withoutAudio,[]);ok(Date.parse(got.expiresAt)-Date.now()<=3_600_000);
ok(!/users\/|\.wav|drive\.google/i.test(JSON.stringify(got)),'no storage key, WAV or Drive address');
const pathOf=file=>{ok(file.downloadUrl.startsWith(base+'/mcp/mp3/'));return file.downloadUrl.slice(base.length);};
const smokeUrl=pathOf(got.files[0]),waveUrl=pathOf(got.files[1]);
const smokeFile=await call('GET',smokeUrl);
eq(smokeFile.status,200);eq(smokeFile.text,'mp3 of Smoke');eq(smokeFile.headers.get('content-type'),'audio/mpeg');ok(/Smoke\.mp3/.test(smokeFile.headers.get('content-disposition')));
eq((await call('GET',waveUrl)).text,'mp3 copy of Wave','a WAV beat gives its MP3 copy, never the WAV');
eq(await links(),linksNow,'getting files shares nothing');
// T228: turned off, an address given before stops at once; on again, it works until its hour ends.
eq((await permit(museId,{share:false})).json.connection.share,false);
eq((await call('GET',smokeUrl)).status,404);
shareOff(await mp3s([{kind:'beat',id:smoke.id}]));shareOff(await tool(mail.access,'create_share_link',{kind:'beat',id:nightDrive}));
eq((await permit(museId,{share:true})).status,200);
eq((await call('GET',smokeUrl)).text,'mp3 of Smoke');
// T228: PUBLISH_TOKEN_KEY created after links and addresses exist. Both stay good, and the link stays the same.
{
 const before=process.env.PUBLISH_TOKEN_KEY;
 Object.assign(process.env,{GMAIL_CLIENT_SECRET:before,PUBLISH_TOKEN_KEY:'t168-new-sealing-key-not-real-0123456789'});
 const again=data(await tool(mail.access,'create_share_link',{kind:'beat',id:nightDrive}));
 eq(again.url,link.url);eq(again.created,false);eq(await links(),linksNow);
 eq((await call('GET','/api/public/shared/'+again.token)).status,200);
 eq((await call('GET',smokeUrl)).text,'mp3 of Smoke');
 // A link made with the new key also stays the same, with or without the older secret.
 const newer=data(await tool(mail.access,'create_share_link',{kind:'beat',id:smoke.id}));
 eq(newer.created,true);
 delete process.env.GMAIL_CLIENT_SECRET;
 eq(data(await tool(mail.access,'create_share_link',{kind:'beat',id:smoke.id})).url,newer.url);
 eq((await call('GET','/api/public/shared/'+link.token)).status,200,'an old link opens even without the old secret');
 eq((await call('GET',smokeUrl)).status,404);
 process.env.PUBLISH_TOKEN_KEY=before;
}
// Only what fits in one e-mail, so Gmail never moves it to Drive.
const tooBig=await mp3s([{kind:'beat',id:heavy.id},{kind:'beat',id:heavier.id}]);
eq(tooBig.isError,true);ok(/Too big for one e-mail.*"Heavy" 9\.0 MB, "Heavier" 9\.0 MB/.test(tooBig.content[0].text));
eq(data(await mp3s([{kind:'beat',id:heavy.id}])).files.length,1);
// The MP3 of a WAV beat still being made: the app asks again.
let release;held.set(slow.key,new Promise(done=>{release=done;}));
const preparing=data(await mp3s([{kind:'beat',id:smoke.id},{kind:'beat',id:slow.id}]));
same([preparing.status,preparing.ready,preparing.total],['preparing',1,2]);eq(preparing.files,undefined);
store.delete(slow.key);release();held.clear();
const failed=await mp3s([{kind:'beat',id:slow.id}]);
eq(failed.isError,true);ok(/could not become an MP3 now/.test(failed.content[0].text));
// Another account's beat, a Read only app, a wrong list and a broken address give nothing.
eq((await mp3s([{kind:'beat',id:bobMp3.id}])).isError,true);
eq((await mp3s([])).isError,true);
eq((await mp3s(Array.from({length:21},()=>({kind:'beat',id:randomUUID()})))).isError,true);
ok(/read-only/.test((await mp3s([{kind:'beat',id:smoke.id}],reader.access)).content[0].text));
eq((await call('GET','/mcp/mp3/not-an-address')).status,404);
eq((await call('GET',smokeUrl.slice(0,-4)+(smokeUrl.endsWith('AAAA')?'BBBB':'AAAA'))).status,404);
eq((await call('POST',smokeUrl,{body:{}})).status,405);
const museSettings=(await call('GET','/api/account/mcp-connections',web(alice))).json;
ok(museSettings.activity.some(item=>item.appName==='Muse'&&item.tool==='get_mp3_files'&&item.itemCount===2));
eq(museSettings.activity.filter(item=>item.appName==='Muse'&&item.tool==='create_share_link').length,2);
// A beat in Trash, then a disconnected app: the address stops at once.
await db.query('UPDATE library_beats SET deleted_at=now() WHERE id=$1',[wave.id]);
eq((await call('GET',waveUrl)).status,404);
eq((await call('DELETE','/api/account/mcp-connections/'+museSettings.connections.find(item=>item.appName==='Muse').id,web(alice))).status,200);
eq((await call('GET',smokeUrl)).status,404);
for(const name of ['R2_ACCOUNT_ID','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_BUCKET_NAME'])delete process.env[name];

// ---------- T169: 1CE Desktop hidden export and upload ----------
async function desktop(user,device){
 const sessionId=randomUUID(),token='dsk_a_'+randomBytes(32).toString('base64url');
 await db.query("INSERT INTO account_desktop_sessions(id,user_id,device_name,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[sessionId,user.id,device]);
 await db.query("INSERT INTO account_desktop_access_tokens(token_hash,session_id,expires_at) VALUES($1,$2,now()+interval '15 minutes')",[sha(token),sessionId]);
 return {sessionId,token};
}
const studio=await desktop(alice,'Studio PC'),bobDesk=await desktop(bob,'Bob PC');
const exporter=await connect(alice,{scope:'read_write'});
const exportTool=(args,access=exporter.access)=>tool(access,'export_and_upload',args);
const noDesktop=data(await tool(exporter.access,'list_desktop_projects'));
same(noDesktop.devices,[]);ok(/not connected/.test(noDesktop.hint));
ok(/not connected/.test((await exportTool({projectKeys:['proj-key-0001']})).content[0].text));
// The Desktop routes take a Desktop token only: never a cookie, an Origin or an MCP token.
eq((await call('PUT','/api/desktop/agent',{body:{acceptsExports:true}})).status,401);
eq((await call('PUT','/api/desktop/agent',{...web(alice),body:{acceptsExports:true}})).status,403);
eq((await call('PUT','/api/desktop/agent',{bearer:exporter.access,body:{acceptsExports:true}})).status,401);
eq((await call('PUT','/api/desktop/agent',{bearer:studio.token,origin:WEB,body:{acceptsExports:true}})).status,403);
eq((await call('GET','/api/desktop/agent',{bearer:studio.token})).status,405);
eq((await call('POST','/api/desktop/jobs/next',{bearer:studio.token})).json.code,'desktop_agent_required');
// Names and folder names only, never paths.
eq((await call('PUT','/api/desktop/agent',{bearer:studio.token,body:{acceptsExports:true,projects:[{key:'proj-key-0001',name:'C:\\Beats\\Night.flp'}]}})).status,400);
eq((await call('PUT','/api/desktop/agent',{bearer:studio.token,body:{acceptsExports:true,projects:[{key:'bad key',name:'Night'}]}})).status,400);
const publishedDesk=await call('PUT','/api/desktop/agent',{bearer:studio.token,body:{acceptsExports:true,appVersion:'0.2.0-alpha.10',projects:[
 {key:'proj-key-0001',name:'Night Drive',folder:'Night Drive',bpm:140,modifiedAt:'2026-12-20T10:00:00Z',hasAudio:true},
 {key:'proj-key-0002',name:'Sunrise',folder:'Summer'},{key:'proj-key-0003',name:'Lost Tape'}]}});
eq(publishedDesk.status,200);eq(publishedDesk.json.pollAfterSeconds,5);
eq((await call('PUT','/api/desktop/agent',{bearer:bobDesk.token,body:{acceptsExports:true,projects:[{key:'bob-key-0001',name:'Bob Secret'}]}})).status,200);
const desk=data(await tool(exporter.access,'list_desktop_projects'));
eq(desk.devices.length,1);eq(desk.devices[0].name,'Studio PC');eq(desk.devices[0].online,true);eq(desk.devices[0].projectCount,3);
same(desk.projects.map(item=>item.key),['proj-key-0001','proj-key-0003','proj-key-0002']);eq(desk.projects[0].bpm,140);
ok(!JSON.stringify(desk).includes('Bob'),'never another account');
same(data(await tool(exporter.access,'list_desktop_projects',{query:'summer'})).projects.map(item=>item.key),['proj-key-0002']);
// Read only can list and follow, never ask for an export.
eq(data(await tool(reader.access,'list_desktop_projects')).projects.length,3);
const readOnlyExport=await exportTool({projectKeys:['proj-key-0001']},reader.access);
eq(readOnlyExport.isError,true);ok(/read-only/.test(readOnlyExport.content[0].text));
eq((await exportTool({projectKeys:['bob-key-0001']})).isError,true,'another account\'s project');
eq((await exportTool({projectKeys:['proj-key-0001','proj-key-0001']})).isError,true);
eq((await exportTool({projectKeys:['proj-key-0001'],format:'flac'})).isError,true);
eq((await exportTool({projectKeys:[]})).isError,true);
const job=data(await exportTool({projectKeys:['proj-key-0001','proj-key-0002'],format:'wav'}));
eq(job.status,'queued');eq(job.device.name,'Studio PC');eq(job.requestedBy,'Claude');eq(job.format,'wav');eq(job.stems,'Desktop settings');
same(job.projects,[{key:'proj-key-0001',name:'Night Drive'},{key:'proj-key-0002',name:'Sunrise'}]);
eq((await call('POST','/api/desktop/jobs/next',{bearer:bobDesk.token})).json.job,null,'another account\'s Desktop never gets it');
const picked=await call('POST','/api/desktop/jobs/next',{bearer:studio.token});
eq(picked.status,200);eq(picked.json.job.id,job.jobId);eq(picked.json.job.resumed,false);eq(picked.json.job.format,'wav');eq(picked.json.job.stems,null);
same(picked.json.job.projects.map(item=>item.key),['proj-key-0001','proj-key-0002']);
eq((await call('POST','/api/desktop/jobs/next',{bearer:studio.token})).json.job.resumed,true,'a restarted Desktop gets its running job back');
const reported=await call('POST',`/api/desktop/jobs/${job.jobId}/progress`,{bearer:studio.token,body:{stage:'rendering',message:'Night Drive',done:0,total:2}});
eq(reported.status,200);eq(reported.json.cancelRequested,false);
eq((await call('POST',`/api/desktop/jobs/${job.jobId}/progress`,{bearer:bobDesk.token,body:{done:1}})).status,404,'another Desktop cannot report it');
const runningJob=data(await tool(exporter.access,'get_desktop_job',{jobId:job.jobId}));
eq(runningJob.status,'running');eq(runningJob.progress.stage,'rendering');eq(runningJob.progress.total,2);ok(/hidden export/.test(runningJob.next));
// A result names a key of the job and, when uploaded, a beat of this library.
eq((await call('POST',`/api/desktop/jobs/${job.jobId}/finish`,{bearer:studio.token,body:{status:'done',results:[{key:'proj-key-0001',status:'uploaded',beatId:bobBeat}]}})).status,400);
eq((await call('POST',`/api/desktop/jobs/${job.jobId}/finish`,{bearer:studio.token,body:{status:'done',results:[{key:'proj-key-0003',status:'uploaded',beatId:sunrise}]}})).status,400);
eq((await call('POST',`/api/desktop/jobs/${job.jobId}/finish`,{bearer:studio.token,body:{status:'done',results:[{key:'proj-key-0001',status:'uploaded'}]}})).status,400);
const exportedBeat=await beat(alice.id,'Night Drive (export)');
eq((await call('POST',`/api/desktop/jobs/${job.jobId}/finish`,{bearer:studio.token,body:{status:'done',results:[
 {key:'proj-key-0001',status:'uploaded',beatId:exportedBeat},{key:'proj-key-0002',status:'failed',error:'FL Studio could not open the project.'}]}})).status,200);
eq((await call('POST',`/api/desktop/jobs/${job.jobId}/finish`,{bearer:studio.token,body:{status:'done'}})).status,404,'a request finishes once');
const doneJob=data(await tool(exporter.access,'get_desktop_job',{jobId:job.jobId}));
eq(doneJob.status,'done');eq(doneJob.results[0].url,WEB+'/app/library?item=beat:'+exportedBeat);
eq(doneJob.results[1].status,'failed');eq(doneJob.results[1].name,'Sunrise');
eq(data(await tool(exporter.access,'get_desktop_job')).jobs[0].jobId,job.jobId);
eq((await tool(exporter.access,'get_desktop_job',{jobId:randomUUID()})).isError,true);
// Cancel: a waiting request at once; a running one asks the Desktop to stop.
const waiting=data(await exportTool({projectKeys:['proj-key-0003']}));
eq(data(await tool(exporter.access,'cancel_desktop_job',{jobId:waiting.jobId})).status,'cancelled');
eq((await call('POST','/api/desktop/jobs/next',{bearer:studio.token})).json.job,null);
const second=data(await exportTool({projectKeys:['proj-key-0003'],stems:true}));
eq((await call('POST','/api/desktop/jobs/next',{bearer:studio.token})).json.job.stems,true);
eq(data(await tool(exporter.access,'cancel_desktop_job',{jobId:second.jobId})).cancelRequested,true);
eq((await call('POST',`/api/desktop/jobs/${second.jobId}/progress`,{bearer:studio.token,body:{done:0}})).json.cancelRequested,true);
eq((await call('POST',`/api/desktop/jobs/${second.jobId}/finish`,{bearer:studio.token,body:{status:'cancelled'}})).status,200);
// At most 3 requests wait or run per account.
for(let i=0;i<3;i++)eq((await exportTool({projectKeys:['proj-key-0003']})).isError,undefined);
ok(/in progress/.test((await exportTool({projectKeys:['proj-key-0003']})).content[0].text));
// Turning exports off cancels what waits and keeps the project list.
eq((await call('PUT','/api/desktop/agent',{bearer:studio.token,body:{acceptsExports:false}})).status,200);
eq((await db.query("SELECT count(*)::int AS n FROM account_desktop_jobs WHERE user_id=$1 AND status IN ('queued','running')",[alice.id])).rows[0].n,0);
eq((await db.query('SELECT count(*)::int AS n FROM account_desktop_projects WHERE session_id=$1',[studio.sessionId])).rows[0].n,3);
ok(/turned off/.test((await exportTool({projectKeys:['proj-key-0003']})).content[0].text));
// A closed Desktop, then a request nobody picked up in time.
eq((await call('PUT','/api/desktop/agent',{bearer:studio.token,body:{acceptsExports:true}})).status,200);
await db.query("UPDATE account_desktop_agents SET last_seen_at=now()-interval '5 minutes' WHERE session_id=$1",[studio.sessionId]);
ok(/not open/.test((await exportTool({projectKeys:['proj-key-0003']})).content[0].text));
eq((await call('POST','/api/desktop/jobs/next',{bearer:studio.token})).json.job,null);
const late=data(await exportTool({projectKeys:['proj-key-0003']}));
await db.query("UPDATE account_desktop_jobs SET created_at=now()-interval '11 minutes' WHERE id=$1",[late.jobId]);
eq(data(await tool(exporter.access,'get_desktop_job',{jobId:late.jobId})).status,'expired');
const deskActivity=(await call('GET','/api/account/mcp-connections',web(alice))).json.activity;
ok(deskActivity.some(item=>item.tool==='export_and_upload'&&item.appName==='Claude'&&/uploaded 1 of 2/.test(item.summary)),'the result is in Connected apps');
// Signing the Desktop out removes its projects and requests.
await db.query('DELETE FROM account_desktop_sessions WHERE id=$1',[studio.sessionId]);
same(data(await tool(exporter.access,'list_desktop_projects')).projects,[]);
ok(!seen.join('\n').includes(studio.token),'the Desktop token never appears in a response');

// ---------- T170: 1CE Desktop Pitch tab: one share link per person, and whether it was opened ----------
const pitch=await desktop(alice,'Pitch PC'),bobPitch=await desktop(bob,'Bob Pitch PC');
const shareBy=(desk,kind,id,extra={})=>call('POST',`/api/public/share/${kind}/${id}`,{bearer:desk.token,...extra});
const firstShare=await shareBy(pitch,'beat',nightDrive);
eq(firstShare.status,200);ok(/^[A-Za-z0-9_-]{43}$/.test(firstShare.json.token));
const forBen=firstShare.json.token,forZoe=(await shareBy(pitch,'beat',nightDrive)).json.token;
ok(forBen!==forZoe,'every request makes a new link');
eq((await shareBy(pitch,'beat',bobBeat)).status,404,'never another account\'s beat');
eq((await shareBy(pitch,'beat',nightDrive,{origin:WEB})).status,403,'a browser never sends a Desktop token');
eq((await call('GET',`/api/public/share/beat/${nightDrive}`,{bearer:pitch.token})).status,403);
eq((await call('GET',`/api/sharing/beat/${nightDrive}`,{bearer:pitch.token})).status,403,'share settings stay on the website');
eq((await call('POST',`/api/public/redeem/${forBen}`,{bearer:pitch.token})).status,403);
const opens=(desk,tokens,extra={})=>call('POST','/api/sharing/links/opens',{bearer:desk.token,body:{tokens},...extra});
const fresh=await opens(pitch,[forBen,forZoe,'z'.repeat(43)]);
eq(fresh.status,200);
same(fresh.json.links[0],{token:forBen,found:true,active:true,opens:0,lastOpenedAt:null,plays:0,lastPlayedAt:null,downloads:0,item:{kind:'beat',id:nightDrive,title:'Night Drive v2'}});
eq(fresh.json.links[2].found,false);eq(fresh.json.links[2].active,false);
// T188: a link-preview robot reads the title without counting as an open.
const robot=await call('GET',`/api/public/shared/${forBen}/preview`);
eq(robot.status,200);eq(robot.json.preview.id,nightDrive);eq(robot.json.preview.kind,'beat');eq(robot.json.preview.track_count,null);
eq((await opens(pitch,[forBen])).json.links[0].opens,0,'a preview is not an open');
// Someone opens and plays Ben's link; the owner's own visit is not counted.
// T198: only a person's browser counts; this script's own user agent is a robot.
eq((await call('GET',`/api/public/shared/${forBen}`)).status,200);
eq((await opens(pitch,[forBen])).json.links[0].opens,0,'a robot is not an open');
eq((await call('GET',`/api/public/shared/${forBen}`,{headers:{'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36'}})).status,200);
eq((await call('GET',`/api/public/shared/${forBen}`,web(alice))).status,200);
eq((await call('POST',`/api/public/shared/${forBen}/play`,{body:{beatId:nightDrive,playId:randomUUID(),seconds:12,duration:120}})).status,200);
const afterVisit=(await opens(pitch,[forBen,forZoe])).json.links;
eq(afterVisit[0].opens,1);ok(afterVisit[0].lastOpenedAt);eq(afterVisit[0].plays,1);ok(afterVisit[0].lastPlayedAt);
eq(afterVisit[1].opens,0,'each link counts its own opens');eq(afterVisit[1].plays,0);
eq((await call('POST','/api/sharing/links/opens',{...web(alice),body:{tokens:[forBen]}})).json.links[0].opens,1,'the website reads it too');
// Another account learns nothing about these links.
same((await opens(bobPitch,[forBen])).json.links[0],{token:forBen,found:false,active:false,opens:0,lastOpenedAt:null,plays:0,lastPlayedAt:null,downloads:0,item:null});
// The project's link switch turns every link off.
await db.query("INSERT INTO v2_project_share_settings(owner_id,kind,project_id,link_active) VALUES($1,'beat',$2,false)",[alice.id,nightDrive]);
eq((await opens(pitch,[forBen])).json.links[0].active,false);
eq((await call('GET',`/api/public/shared/${forBen}`)).status,404);
await db.query("DELETE FROM v2_project_share_settings WHERE owner_id=$1 AND kind='beat' AND project_id=$2",[alice.id,nightDrive]);
for(const tokens of [[],[forBen,forBen],['short'],[42],Array.from({length:101},(_,i)=>String(i).padStart(43,'a'))])
 eq((await opens(pitch,tokens)).status,400,JSON.stringify(tokens).slice(0,40));
eq((await call('POST','/api/sharing/links/opens',{bearer:pitch.token,body:{}})).status,400);
eq((await call('POST','/api/sharing/links/opens',{bearer:pitch.token,origin:WEB,body:{tokens:[forBen]}})).status,403);
eq((await call('POST','/api/sharing/links/opens',{body:{tokens:[forBen]}})).status,401);
eq((await opens(pitch,Array.from({length:100},(_,i)=>String(i).padStart(43,'b')))).json.links.length,100,'100 links in one request');
eq((await db.query('SELECT count(*)::int AS n FROM v2_share_events WHERE owner_id=$1 AND token_hash=$2',[alice.id,sha(forBen)])).rows[0].n,2,'only the link hash is stored');
ok(!seen.join('\n').includes(pitch.token),'the Desktop token never appears in a response');

// ---------- Refresh rotation, reuse and revoke ----------
const refresh=(token,client=claude)=>call('POST','/oauth/token',{form:{grant_type:'refresh_token',refresh_token:token,client_id:client}});
eq((await refresh(reader.refresh,gpt)).status,401,'the other client cannot use it');
const rotated=await refresh(reader.refresh);
eq(rotated.status,200);ok(rotated.json.refresh_token!==reader.refresh);eq(rotated.json.scope,'read offline_access');
eq((await rpc(rotated.json.access_token,'ping')).status,200);
const reused=await refresh(reader.refresh);
eq(reused.json.error,'invalid_grant');
eq((await rpc(rotated.json.access_token,'ping')).status,401,'reusing a refresh token ends the connection');
eq((await refresh(rotated.json.refresh_token)).json.error,'invalid_grant');
const revokedConn=await connect(alice,{scope:'read'});
eq((await call('POST','/oauth/revoke',{form:{token:revokedConn.access,client_id:claude}})).status,200);
eq((await rpc(revokedConn.access,'ping')).status,401);
eq((await refresh(revokedConn.refresh)).json.error,'invalid_grant');
const expiring=await connect(alice,{scope:'read'});
await db.query("UPDATE account_mcp_access_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[sha(expiring.access)]);
const expired=await rpc(expiring.access,'ping');
eq(expired.status,401);ok(expired.headers.get('www-authenticate').startsWith('Bearer error="invalid_token"'));
eq((await refresh(expiring.refresh)).status,200,'an expired access token is renewed with the refresh token');

// ---------- Removed beta access ----------
const carolConn=await connect(carol,{scope:'read'});
eq((await rpc(carolConn.access,'ping')).status,200);
await db.query('INSERT INTO v2_beta_revocations(user_id) VALUES($1)',[carol.id]);
eq((await rpc(carolConn.access,'ping')).status,401);
eq((await refresh(carolConn.refresh)).json.error,'invalid_grant');
const carolPage=await consentPage(authorizeQuery({client:claude,redirect:CLAUDE,challenge:pkce().challenge}));
// T228: the web session ended with the access.
eq((await call('GET','/oauth/authorize/context?'+carolPage,{cookie:web(carol).cookie})).json.error,'login_required');
eq((await decide(carol,carolPage,'approve','read')).json.error,'login_required');
ok(carolBeat);

// ---------- Storage and leaks ----------
const raw=JSON.stringify((await db.query(`SELECT (SELECT json_agg(t) FROM account_mcp_access_tokens t) AS a,(SELECT json_agg(t) FROM account_mcp_refresh_tokens t) AS r,
 (SELECT json_agg(t) FROM account_mcp_authorization_codes t) AS c,(SELECT json_agg(t) FROM account_mcp_clients t) AS k`)).rows[0]);
for(const secret of [reader.access,reader.refresh,organizer.access,organizer.refresh,gptSecret])ok(!raw.includes(secret),'only hashes are stored');
ok(!seen.join('\n').includes(alice.token),'the web session never appears in a response');

apiServer.close();apiServer.closeAllConnections();await apiPool.end();await db.end();
console.log('T168 MCP connector ok: '+checks+' checks (discovery, registration, consent, PKCE exchange, read and organize tools, '+
 'published guard, activity, Connected apps, Share and download permission, MP3 files for e-mail, 1CE Desktop export requests, Pitch share links and opens, refresh rotation and reuse, revoke, expiry, beta access, hashed storage)');
