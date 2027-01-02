// T241: after the normal build, writes Cloudflare's _headers and _redirects into
// apps/<site>/dist from the same vercel.json that Vercel follows. They never go
// into public/, where Vercel would publish them.
//   node assets.mjs web|admin
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const apps=new URL('../../apps/',import.meta.url);

/** Pages served without running code. One that is missing here still works: the
 * Worker answers it, and only then it counts for the daily limit. */
export const PAGES={
 web:['/','/login','/register','/terms','/privacy','/app','/app/desktop-upload','/app/desktop-login','/app/mcp-authorize',
  '/app/desktop-google-drive','/app/desktop-gmail','/app/library','/app/discover','/app/upload','/app/settings','/app/dashboard',
  '/app/profile','/app/profile/edit','/u/:id','/send/:token'],
 admin:['/']
};
/** How long browsers keep files today. 1ce.lol gets the 4 hours from its Cloudflare zone. */
const FILE_CACHE={web:'public, max-age=14400, must-revalidate',admin:null};
/** Cloudflare drops the charset when it stores a file, so the rules give it back, with Vercel's own types. */
export const PAGE_TYPE='text/html; charset=utf-8';
const FILE_TYPES={'/assets/*.css':'text/css; charset=utf-8','/assets/*.js':'application/javascript; charset=utf-8','/*.txt':'text/plain; charset=utf-8'};
const NOINDEX=['X-Robots-Tag','noindex, nofollow'];

const block=(path,lines)=>path+'\n'+lines.map(line=>'  '+line+'\n').join('');
const line=([name,value])=>name+': '+value;
/** Takes the value out before setting it: Cloudflare joins two rules for the same address with a comma. */
const typed=value=>['! Content-Type',line(['Content-Type',value])];

/** Cloudflare's two files for a site, given vercel.json and what the build put in dist. */
export function assetRules(site,vercel,entries){
 const headersOf=path=>new Map(vercel.headers.filter(rule=>new RegExp('^'+rule.source+'$').test(path)).flatMap(rule=>rule.headers.map(({key,value})=>[key,value])));
 const common=headersOf('/');
 const blocks=[block('/*',[...common,['Strict-Transport-Security','max-age=63072000'],['Access-Control-Allow-Origin','*']].map(line))];
 for(const [path,type] of Object.entries(FILE_TYPES))blocks.push(block(path,typed(type)));
 blocks.push(block('/index.html',typed(PAGE_TYPE)));
 for(const page of PAGES[site]){
  const own=headersOf(page);
  const changes=[...new Set([...common.keys(),...own.keys()])].filter(name=>common.get(name)!==own.get(name))
   .flatMap(name=>[...(common.has(name)?['! '+name]:[]),...(own.has(name)?[line([name,own.get(name)])]:[])]);
  blocks.push(block(page,[...changes,...typed(PAGE_TYPE)]));
 }
 if(FILE_CACHE[site])for(const {name,folder} of entries)blocks.push(block('/'+name+(folder?'/*':''),[line(['Cache-Control',FILE_CACHE[site]])]));
 // The trial address must never be found by a search. This rule does not match 1ce.lol.
 blocks.push(block('https://:worker.:account.workers.dev/*',['! '+NOINDEX[0],line(NOINDEX)]));
 // Cloudflare applies them in this order, whatever the order in the file; the local runtime follows the file.
 return {headers:blocks.sort().join(''),redirects:PAGES[site].map(page=>page+' /index.html 200\n').join('')};
}

export const publicEntries=dist=>readdirSync(dist,{withFileTypes:true}).map(entry=>({name:entry.name,folder:entry.isDirectory()}))
 .filter(({name})=>!['index.html','_headers','_redirects'].includes(name)).sort((a,b)=>a.name<b.name?-1:1);

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const site=process.argv[2];
 if(!Object.hasOwn(PAGES,site??''))throw Error('Use: node assets.mjs web|admin');
 const dist=new URL(site+'/dist/',apps);
 readFileSync(new URL('index.html',dist)); // Nothing to publish without a build.
 const {headers,redirects}=assetRules(site,JSON.parse(readFileSync(new URL(site+'/vercel.json',apps),'utf8')),publicEntries(dist));
 writeFileSync(new URL('_headers',dist),headers);writeFileSync(new URL('_redirects',dist),redirects);
 console.log('Cloudflare rules written for '+site);
}
