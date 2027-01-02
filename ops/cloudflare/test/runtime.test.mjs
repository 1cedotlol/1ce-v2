// T241: each rule of both vercel.json files, and the answers recorded from the
// live sites, against the Workers running on Cloudflare's runtime. Needs both
// normal builds (apps/web/dist and apps/admin/dist).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test,{after,before} from 'node:test';
import {differences,named,samples} from '../compare.mjs';
import {PAGES} from '../assets.mjs';
import {handleShare} from '../../../apps/web/api/share.ts';
import webWorker from '../web/worker.ts';
import adminWorker from '../admin/worker.ts';
import {app,bundle,filesIn,json,start} from './runtime.mjs';

const HOST={web:'https://1ce.lol',admin:'https://admin.1ce.lol'},TRIAL='https://1ce-web.conta.workers.dev';
const API='https://1ce-v2-production.up.railway.app',TOKEN='a'.repeat(43),PHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)';
const PAGE_CACHE='public, max-age=0, must-revalidate';
const sites={},calls=[];
let api;
/** What the real API answers to these addresses without credentials. */
const recorded=request=>{
 const path=new URL(request.url).pathname,answer=(status,body,headers={})=>new Response(body,{status,headers:{'Cache-Control':'no-store',...headers}});
 const type={'Content-Type':'application/json; charset=utf-8'};
 return path.endsWith('/meta-compliance')?answer(405,'{"error":"method_not_allowed"}',{...type,Allow:'POST'})
  :path.endsWith('/tiktok-media')?answer(404,null,{'Cross-Origin-Resource-Policy':'cross-origin'}):answer(404,'{"error":"not_found"}',type);
};
const outside=async request=>{calls.push({url:request.url,method:request.method,headers:Object.fromEntries(request.headers),body:Buffer.from(await request.arrayBuffer())});return api(request);};

before(async()=>{await Promise.all(['web','admin'].map(async site=>{const script=await bundle(site);sites[site]={...await start(site,script,outside),files:new Map(
 filesIn(app(site,'dist')).filter(path=>!['/_headers','/_redirects'].includes(path)).map(path=>[path,readFileSync(app(site,'dist'+path))]))};}));});
after(()=>Promise.all(Object.values(sites).map(site=>site.stop())));
test.beforeEach(()=>{api=recorded;calls.length=0;});

const ask=async(site,path,{agent=PHONE,host=HOST[site],headers,...init}={})=>{
 const response=await sites[site].ask(host+path,{...init,headers:{'User-Agent':agent,...headers}});
 return {status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())};
};
const replay=(site,{path,agent,method},host)=>ask(site,named(path,sites[site].files.get('/index.html').toString()),{agent,method,host});

// A second, independent reading of vercel.json: redirects, then headers, then files, then rewrites.
const pattern=source=>new RegExp('^'+source.replace(/:\w+/g,'([^/]+)')+'$');
const vercel={web:json(app('web','vercel.json')),admin:json(app('admin','vercel.json'))};
function expected(site,path){
 const headers={};
 for(const rule of vercel[site].headers)if(pattern(rule.source).test(path))for(const {key,value} of rule.headers)headers[key.toLowerCase()]=value;
 const redirect=(vercel[site].redirects??[]).find(rule=>pattern(rule.source).test(path));
 if(redirect){const [,...parts]=pattern(redirect.source).exec(path);return {status:redirect.permanent?308:307,headers:{},location:redirect.destination.replace(/:(?:token|beatId)/g,()=>parts.shift())};}
 if(sites[site].files.has(path))return {status:200,headers,file:sites[site].files.get(path),cache:site==='web'&&path!=='/index.html'?'public, max-age=14400, must-revalidate':PAGE_CACHE};
 const rewrite=vercel[site].rewrites.find(rule=>!rule.has&&pattern(rule.source).test(path));
 if(!rewrite)return {status:404,headers,cache:PAGE_CACHE};
 if(rewrite.destination==='/index.html')return {status:200,headers,file:sites[site].files.get('/index.html'),cache:PAGE_CACHE};
 return {own:true,headers};
}
const RULED=[...new Set(Object.values(vercel).flatMap(file=>file.headers.flatMap(rule=>rule.headers.map(({key})=>key.toLowerCase()))))];
function check(site,path,answer,want=expected(site,path)){
 const where=site+' '+path;
 for(const name of RULED)assert.equal(answer.headers[name],want.headers[name],where+' '+name);
 assert.equal(answer.headers['strict-transport-security'],'max-age=63072000',where);
 if(want.own)return;
 assert.equal(answer.status,want.status,where);assert.equal(answer.headers.location,want.location,where);
 if(want.cache)assert.equal(answer.headers['cache-control'],want.cache,where);
 assert.equal(answer.headers['access-control-allow-origin'],want.file?'*':undefined,where);
 if(want.file)assert.ok(answer.body.equals(want.file),where+' has other bytes');
}

test('every answer recorded from the live sites is the same',async()=>{
 const found=[];
 for(const site of ['web','admin'])for(const sample of samples(site)){
  const host=HOST[site].replace('https:',sample.http?'http:':'https:');
  found.push(...differences(sample,await replay(site,sample,host),new URL(host).host));
 }
 assert.deepEqual(found,[]);
});

test('every rule of both vercel.json files gives the same status, headers, page and redirect',async()=>{
 let count=0;
 for(const site of ['web','admin']){
  const named=vercel[site].headers.concat(vercel[site].redirects??[],vercel[site].rewrites).map(rule=>rule.source)
   .filter(source=>!source.includes('(?!')).map(source=>source.replace('(.*)','abc/def').replace(/:\w+/g,'x-Y_9'));
  const paths=new Set(named.concat(PAGES.web.map(path=>path.replace(/:\w+/,'x-Y_9')),'/index.html','/_headers','/_redirects','/favicon.ico','/a.b/c','/%F0%9F%8E%B5','/app/%2e%2e','/u/jo%C3%A3o','/u/a%20b','/send/a%2Fb','/shared/%C3%A3','/SHARED/x','/Assets/x','/assets','/shared','/d','/send'));
  for(const path of [...paths])for(const other of [path+'/',path+'/x',path+'x',path.toUpperCase(),path.slice(0,-1)||'/'])paths.add(other);
  for(const path of paths)if(!path.includes('//')){
   check(site,path,await ask(site,path));count++;
   // A query (sign-in returns, ?v= of a picture) never changes the rule.
   const {location,...want}=expected(site,path);
   check(site,path,await ask(site,path+'?code=a%2Fb&v=1'),{...want,location:location&&location+'?code=a%2Fb&v=1'});
  }
 }
 assert.ok(count>400,String(count));
});

const TYPES={html:'text/html; charset=utf-8',js:'application/javascript; charset=utf-8',css:'text/css; charset=utf-8',txt:'text/plain; charset=utf-8',jpg:'image/jpeg',png:'image/png',webp:'image/webp',ttf:'font/ttf',woff2:'font/woff2'};
const typeOf=path=>TYPES[path.split('.').at(-1)];

test('every published file has the same bytes, type and cache; an unchanged one is not sent again',async()=>{
 for(const site of ['web','admin'])await Promise.all([...sites[site].files.keys()].map(async path=>{
  const answer=await ask(site,path);
  check(site,path,answer);assert.equal(answer.headers['content-type'],typeOf(path),path);
  const again=await ask(site,path,{headers:{'If-None-Match':answer.headers.etag}});
  assert.equal(again.status,304,path);assert.equal(again.body.length,0);
 }));
});

// Cloudflare sends text files without a charset, but the local runtime adds one.
// The next two tests start from what Cloudflare really sends.
test('the published rules give pages, scripts, styles and texts their charset and leave other files alone',()=>{
 const bare={html:'text/html',js:'text/javascript',css:'text/css',txt:'text/plain'};
 for(const site of ['web','admin']){
  const rules=readFileSync(app(site,'dist/_headers'),'utf8').trim().split(/\n(?=\S)/).sort().map(rule=>rule.split(/\n\s*/));
  // As documented: rules in alphabetical order; "!" takes out the earlier value; a second value joins with a comma.
  const published=(path,type)=>{
   let written=false;
   for(const [address,...lines] of rules)if(new RegExp('^'+address.replace(/\./g,'\\.').replace('*','.*').replace(/:\w+/g,'[^/]+')+'$').test(path)){
    if(lines.includes('! Content-Type'))type=null;
    for(const line of lines)if(line.startsWith('Content-Type: ')){const value=line.slice(14);type=written&&type?type+', '+value:value;written=true;}
   }
   return type;
  };
  for(const path of sites[site].files.keys())assert.equal(published(path,bare[path.split('.').at(-1)]??typeOf(path)),typeOf(path),site+' '+path);
  for(const path of PAGES[site].flatMap(path=>path.includes(':')?['x','x.txt','x.js'].map(name=>path.replace(/:\w+/,name)):[path]))assert.equal(published(path,bare.html),TYPES.html,site+' '+path);
 }
});

test('a page that runs code gets its charset back; every other answer keeps the type it has',async()=>{
 const own={passThroughOnException(){}},asked=(worker,path,assets)=>worker.fetch(new Request('https://1ce.lol'+path),{ASSETS:{fetch:async()=>assets}},own);
 const page=(status,headers={})=>new Response(status===304?null:'<html>',{status,headers:{ETag:'"x"',...headers}});
 for(const worker of [webWorker,adminWorker]){
  const answer=await asked(worker,'/other',page(200,{'Content-Type':'text/html'}));
  assert.equal(answer.headers.get('content-type'),TYPES.html);assert.equal(answer.headers.get('etag'),'"x"');assert.equal(await answer.text(),'<html>');
  assert.equal((await asked(worker,'/other',page(304))).headers.get('content-type'),null);
  assert.equal((await asked(worker,'/assets/none')).headers.get('content-type'),TYPES.txt);
  assert.equal((await asked(worker,'//other')).headers.get('content-type'),'text/plain');
 }
 assert.equal((await asked(webWorker,'/shared/'+TOKEN,page(200,{'Content-Type':'text/html'}))).headers.get('content-type'),TYPES.html);
 const real=globalThis.fetch;
 try{
  for(const [path,type] of [['/api/instagram/auth','text/html'],['/api/publishing/tiktok-media','video/mp4'],['/shared/'+TOKEN+'/card.jpg','image/jpeg']]){
   globalThis.fetch=async()=>new Response('x',{headers:{'Content-Type':type}});
   assert.equal((await asked(webWorker,path)).headers.get('content-type'),type,path);
  }
 }finally{globalThis.fetch=real;}
 assert.equal((await asked(webWorker,'/d/x/y')).headers.get('content-type'),'text/plain');
});

test('files and the pages people open do not run code, so they do not count for the daily limit',async()=>{
 const script='export default {fetch:()=>new Response(null,{status:599})}';
 for(const site of ['web','admin']){
  const silent=await start(site,script,outside);
  try{
   await Promise.all([...PAGES[site].map(path=>path.replace(/:\w+/,'x')),...sites[site].files.keys()].map(async path=>{
    const answer=await silent.ask(HOST[site]+path);
    await answer.arrayBuffer();assert.equal(answer.status,200,site+' '+path);
   }));
   for(const path of site==='web'?['/shared/x','/shared/x/card.jpg','/d/x/y','/api/share','/other']:['/other'])
    assert.equal((await silent.ask(HOST[site]+path)).status,599,site+' '+path);
  }finally{await silent.stop();}
 }
});

test('the trial address is hidden from searches on every answer, and 1ce.lol only where vercel.json says',async()=>{
 for(const sample of samples('web').filter(sample=>!sample.http)){
  const answer=await replay('web',sample,TRIAL);
  assert.deepEqual(differences(sample,answer,new URL(TRIAL).host),[]);
  assert.equal(answer.headers['x-robots-tag'],'noindex, nofollow',sample.path);
 }
 for(const path of ['/','/app','/other','/1ce-logo.png','/assets/none','/api/instagram/auth'])assert.equal((await ask('web',path)).headers['x-robots-tag'],undefined,path);
});

test('the three forwarded addresses keep method, body, query, Range, status and headers',async()=>{
 const body=Buffer.from([0,1,2,255,254,10,13,128]);
 api=()=>new Response(body,{status:202,headers:{'Content-Type':'application/x-own','X-From-Api':'yes','Cache-Control':'no-store'}});
 const forwarded=vercel.web.rewrites.filter(rule=>rule.destination.startsWith('https://'));
 for(const {source,destination} of forwarded)for(const method of ['GET','POST','PUT','DELETE','OPTIONS','HEAD']){
  calls.length=0;
  const answer=await ask('web',source+'?a=1&b=%20x&a=2',{method,headers:{'Content-Type':'application/x-test','X-Signature':'sha256=abc'},...(['POST','PUT'].includes(method)?{body}:{})});
  assert.equal(calls.length,1);const [call]=calls;
  assert.equal(call.url,destination+'?a=1&b=%20x&a=2');assert.equal(call.method,method);
  assert.deepEqual(call.body,['POST','PUT'].includes(method)?body:Buffer.alloc(0));
  assert.equal(call.headers['x-signature'],'sha256=abc');assert.equal(call.headers['content-type'],'application/x-test');
  assert.equal(answer.status,202);assert.deepEqual(answer.body,method==='HEAD'?Buffer.alloc(0):body);
  assert.equal(answer.headers['x-from-api'],'yes');assert.equal(answer.headers['content-type'],'application/x-own');
  check('web',source,answer);assert.equal(answer.headers['access-control-allow-origin'],undefined);
 }
 api=request=>new Response(body.subarray(2,5),{status:206,headers:{'Content-Range':'bytes 2-4/8','Accept-Ranges':'bytes','Content-Type':'video/mp4','X-Range':request.headers.get('range')}});
 const part=await ask('web','/api/publishing/tiktok-media?t=1',{headers:{Range:'bytes=2-4'}});
 assert.equal(part.status,206);assert.equal(part.headers['x-range'],'bytes=2-4');assert.equal(part.headers['content-range'],'bytes 2-4/8');
 assert.equal(part.headers['accept-ranges'],'bytes');assert.deepEqual(part.body,body.subarray(2,5));
 // A redirect or a failure of the API goes to the caller, unchanged.
 for(const status of [302,401,404,500,503]){
  api=()=>new Response(null,{status,headers:status===302?{Location:'https://example.com/next'}:{}});
  const answer=await ask('web','/api/instagram/auth',{method:'POST',body:'x'});
  assert.equal(answer.status,status);if(status===302)assert.equal(answer.headers.location,'https://example.com/next');
 }
});

const ROBOTS=['facebookexternalhit/1.1','Facebot','meta-externalagent/1.1','WhatsApp/2.24','Twitterbot/1.0','TelegramBot (like TwitterBot)','Discordbot/2.0','Slackbot-LinkExpanding 1.0','Slack-ImgProxy 1',
 'LinkedInBot/1.0','Pinterestbot/1.0','redditbot/1.0','SkypeUriPreview Preview/0.5','vkShare','Snap URL Preview Service','Cardyb/1.1','http.rb Mastodon/4','Iframely/1.3','Embedly/0.2'];
const preview={id:'7',owner_id:3,kind:'beat',title:'A "B" & <C>',author:'Ana',bpm:'140',track_count:null,cover_file_id:'55',cover_style:null};

test('only the robots on the list get the preview page, the same one Vercel makes',async()=>{
 const listed=vercel.web.rewrites.find(rule=>rule.has).has[0].value.replace(/^\.\*\(|\)\.\*$/g,'').split('|');
 for(const name of listed)assert.ok(ROBOTS.some(robot=>robot.includes(name)),name+' has no test');
 api=()=>Response.json({preview});
 const real=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({preview});
 let page;
 try{page=Buffer.from(await (await handleShare(new Request('https://1ce.lol/api/share?token='+TOKEN,{headers:{'x-forwarded-host':'1ce.lol'}}))).arrayBuffer());}finally{globalThis.fetch=real;}
 assert.ok(page.includes('https://1ce.lol/shared/'+TOKEN+'/card.jpg?v=55'));
 for(const robot of ROBOTS)for(const agent of [robot,'Mozilla/5.0 (compatible; '+robot+')',robot.toUpperCase()]){
  calls.length=0;
  const answer=await ask('web','/shared/'+TOKEN,{agent});
  assert.equal(answer.status,200,agent);assert.ok(answer.body.equals(page),agent);
  assert.equal(answer.headers['content-type'],'text/html; charset=utf-8');assert.equal(answer.headers['cache-control'],'no-store');
  assert.deepEqual(calls.map(call=>call.url),[API+'/api/public/shared/'+TOKEN+'/preview']);
  check('web','/shared/'+TOKEN,answer,{own:true,headers:expected('web','/shared/x/card.jpg').headers});
 }
 calls.length=0;
 for(const agent of [PHONE,'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140','WhatsApp','Googlebot/2.1','',' '])check('web','/shared/'+TOKEN,await ask('web','/shared/'+TOKEN,{agent}));
 assert.equal(calls.length,0,'people open the page without a question to the API');
 // On the trial address the preview points to itself, as Vercel does on any host.
 assert.ok((await ask('web','/shared/'+TOKEN,{agent:'WhatsApp/2',host:TRIAL})).body.includes(TRIAL+'/shared/'+TOKEN+'/card.jpg?v=55'));
});

test('a link that is off, unknown or locked shows only the plain 1CE preview',async()=>{
 for(const answer of [()=>new Response('{}',{status:404}),()=>new Response('no',{status:500}),()=>new Response('not json'),()=>{throw Error('offline');}]){
  api=answer;
  const page=await ask('web','/shared/'+TOKEN,{agent:'WhatsApp/2'});
  assert.equal(page.status,200);assert.match(page.body.toString(),/og:title" content="1CE — Press every beat/);assert.match(page.body.toString(),/https:\/\/1ce\.lol\/landing\/og-1200x630\.jpg/);
 }
 calls.length=0;
 for(const token of ['x','a'.repeat(42),'%22%3E%3Cscript%3E'])assert.equal((await ask('web','/shared/'+token,{agent:'WhatsApp/2'})).status,200);
 assert.equal(calls.length,0);
});

test('the picture of a link comes from the API; any failure gives the plain picture, never an error',async()=>{
 const jpeg=Buffer.from([255,216,255,0,1,2]);
 api=()=>new Response(jpeg,{headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store','X-Railway-Edge':'x'}});
 for(const path of ['/shared/'+TOKEN+'/card.jpg','/shared/'+TOKEN+'/card.jpg?v=55','/api/share?token='+TOKEN+'&card=1']){
  calls.length=0;
  const answer=await ask('web',path,{agent:'WhatsApp/2',headers:{Cookie:'session=private'}});
  assert.equal(answer.status,200);assert.deepEqual(answer.body,jpeg);assert.equal(answer.headers['content-type'],'image/jpeg');
  assert.equal(answer.headers['cache-control'],'public, max-age=600');assert.equal(answer.headers['x-railway-edge'],undefined);
  assert.deepEqual(calls.map(call=>call.url),[API+'/api/public/shared/'+TOKEN+'/card.jpg']);assert.equal(calls[0].headers.cookie,undefined);
 }
 const failures=[()=>new Response(null,{status:302,headers:{Location:'https://1ce.lol/landing/og-1200x630.jpg'}}),()=>new Response('{}',{status:404}),()=>new Response(jpeg,{status:500,headers:{'Content-Type':'image/jpeg'}}),
  ()=>new Response('<html>',{headers:{'Content-Type':'text/html'}}),()=>{throw Error('offline');}];
 for(const failure of failures){
  api=failure;
  const answer=await ask('web','/shared/'+TOKEN+'/card.jpg');
  assert.equal(answer.status,302);assert.equal(answer.headers.location,'https://1ce.lol/landing/og-1200x630.jpg');assert.equal(answer.headers['cache-control'],'no-store');
 }
 calls.length=0;
 assert.equal((await ask('web','/shared/x/card.jpg',{host:TRIAL})).headers.location,TRIAL+'/landing/og-1200x630.jpg');
 assert.equal(calls.length,0);
});

test('addresses in e-mails keep the temporary redirect, the query and every method',async()=>{
 for(const method of ['GET','HEAD','POST'])for(const query of ['','?check=1&x=%2F']){
  const answer=await ask('web','/d/'+TOKEN+'/12'+query,{method});
  assert.equal(answer.status,307);assert.equal(answer.headers.location,API+'/api/public/shared/'+TOKEN+'/download/12'+query);
 }
 // "$&" and the like in an address are text, not a pattern.
 assert.equal((await ask('web','/d/$&/$1')).headers.location,API+'/api/public/shared/$&/download/$1');
 assert.equal(calls.length,0);
});
