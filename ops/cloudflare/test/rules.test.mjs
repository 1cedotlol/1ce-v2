// T241: what the repository says must stay true for the copy on Cloudflare to
// behave like vercel.json, and for publishing to never touch the real domains.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {unstable_readConfig as readConfig} from 'wrangler';
import {PAGES,assetRules} from '../assets.mjs';
import {problemWith} from '../build.mjs';
import {app,json,root} from './runtime.mjs';

const vercelOf=site=>json(app(site,'vercel.json'));

test('publishing either Worker cannot reach 1ce.lol: no route, no domain, no preview address',()=>{
 for(const [site,name] of [['web','1ce-web'],['admin','1ce-admin']]){
  const file=join(root,site,'wrangler.jsonc'),config=readConfig({config:file});
  assert.equal(config.name,name);
  for(const key of ['route','routes','domains','custom_domain','custom_domains'])assert.ok(!config[key]?.length,name+' '+key);
  assert.doesNotMatch(readFileSync(file,'utf8').replace(/\/\/.*$/gm,''),/1ce\.lol|"env"|"routes?"|"vars"/);
  assert.equal(config.workers_dev,true);assert.equal(config.preview_urls,false);
  assert.notEqual(config.observability?.enabled,true,'the addresses of shared links must not be logged');
  // Files and listed pages are answered without running code; the rest reaches the Worker.
  assert.ok(!config.assets.run_worker_first);
  assert.equal(config.assets.html_handling,'none');assert.equal(config.assets.not_found_handling,'none');
 }
});

test('vercel.json only has what the Workers know how to repeat',()=>{
 for(const site of ['web','admin']){
  const {git,headers,redirects=[],rewrites,...rest}=vercelOf(site);
  assert.deepEqual(rest,{},site+': a new kind of rule needs work in ops/cloudflare');
  for(const rule of headers){
   assert.deepEqual(Object.keys(rule).sort(),['headers','source']);
   assert.doesNotMatch(rule.source,/:\w/);new RegExp('^'+rule.source+'$');
   assert.ok(rule.headers.every(header=>header.key&&header.value));
  }
  const page=rewrites.at(-1),own=rewrites.slice(0,-1);
  assert.deepEqual(page,{source:'/((?!assets/).*)',destination:'/index.html'});
  if(site==='admin'){assert.deepEqual([redirects,own],[[],[]]);continue;}
  assert.deepEqual(redirects.map(({destination,...rule})=>rule),[{source:'/d/:token/:beatId',permanent:false}]);
  assert.match(redirects[0].destination,/^https:\/\/[^/]+\/api\/public\/shared\/:token\/download\/:beatId$/);
  const api=own.filter(rule=>rule.destination.startsWith('https://'));
  assert.ok(api.length>=3);
  for(const rule of api){assert.deepEqual(Object.keys(rule).sort(),['destination','source']);assert.match(rule.source,/^\/api\/[a-z/-]+$/);}
  assert.deepEqual(own.filter(rule=>!api.includes(rule)).map(({has,...rule})=>({...rule,robots:has?.map(({type,key})=>type+':'+key)})),[
   {source:'/shared/:token',destination:'/api/share?token=:token',robots:['header:user-agent']},
   {source:'/shared/:token/card.jpg',destination:'/api/share?token=:token&card=1',robots:undefined}]);
 }
});

test('every page of the site is served without running code, except the one that answers robots',()=>{
 const routes=[...readFileSync(app('web','src/main.tsx'),'utf8').matchAll(/<Route path="([^"]+)"/g)].map(match=>match[1]);
 assert.ok(routes.length>15);
 assert.deepEqual([...PAGES.web].sort(),routes.filter(path=>path!=='*'&&path!=='/shared/:token').sort());
});

test('the generated rules fit what Cloudflare accepts and keep noindex to the trial address',()=>{
 const entries=[{name:'assets',folder:true},{name:'logo.png',folder:false}];
 for(const site of ['web','admin']){
  const {headers,redirects}=assetRules(site,vercelOf(site),entries);
  const blocks=headers.split(/\n(?=\S)/),order=blocks.map(block=>block.split('\n')[0]);
  // Cloudflare applies the rules in this order; the local runtime, in the order of the file.
  assert.deepEqual(order,[...order].sort());assert.equal(new Set(order).size,order.length);
  assert.ok(blocks.length<=100);assert.ok(headers.split('\n').every(line=>line.length<=2000));
  assert.equal(redirects.trim().split('\n').length,PAGES[site].length);
  assert.ok(redirects.trim().split('\n').every(line=>/^\/\S* \/index\.html 200$/.test(line)));
  const named=blocks.filter(block=>block.includes('X-Robots-Tag: noindex'));
  assert.equal(named.at(-1).split('\n')[0],'https://:worker.:account.workers.dev/*');
  assert.deepEqual(named.slice(0,-1).map(block=>block.split('\n')[0]),site==='web'?['/send/:token']:['/*']);
 }
});

test('the build refuses a site that could not talk to the API',()=>{
 const good={VITE_API_URL:'https://api.1ce.lol'};
 assert.equal(problemWith(good),null);
 assert.equal(problemWith({...good,VITE_WEB_URL:'https://1ce.lol'}),null);
 for(const VITE_API_URL of [undefined,'','http://localhost:3001','https://api.1ce.lol/','https://1ce.lol'])assert.match(problemWith({VITE_API_URL}),/VITE_API_URL/);
 assert.match(problemWith({...good,VITE_WEB_URL:'http://localhost:5173'}),/VITE_WEB_URL/);
 // Both sites only let the browser talk to addresses on this list.
 for(const site of ['web','admin'])assert.match(vercelOf(site).headers.flatMap(rule=>rule.headers).find(header=>/connect-src/.test(header.value)).value,/connect-src[^;]* https:\/\/api\.1ce\.lol[ ;]/);
});
