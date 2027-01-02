// T241: the two Workers exactly as `wrangler deploy` would send them (bundle,
// configuration, files, _headers and _redirects), running on Cloudflare's own
// runtime on this computer. Nothing is published and no real API is called.
import {execFile} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {unstable_getMiniflareWorkerOptions as workerOptionsOf} from 'wrangler';

const run=promisify(execFile);
export const root=fileURLToPath(new URL('..',import.meta.url));
export const app=(site,path)=>join(root,'../../apps',site,path);
export const json=path=>JSON.parse(readFileSync(path,'utf8'));
export const filesIn=(folder,prefix='')=>readdirSync(folder,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()
 ?filesIn(join(folder,entry.name),prefix+'/'+entry.name):[prefix+'/'+entry.name]);
export const configOf=site=>workerOptionsOf(join(root,site,'wrangler.jsonc')).workerOptions;

/** The code that would be published. Needs the site's normal build in apps/<site>/dist. */
export async function bundle(site){
 const out=mkdtempSync(join(tmpdir(),'t241-'));
 try{
  await run(process.execPath,[join(root,'assets.mjs'),site]);
  await run(process.execPath,[join(root,'node_modules/wrangler/bin/wrangler.js'),'deploy','--dry-run','--outdir',out,'--config',join(root,site,'wrangler.jsonc')],{cwd:root,env:{...process.env,CI:'true'}});
  return readFileSync(join(out,'worker.js'),'utf8');
 }finally{rmSync(out,{recursive:true,force:true});}
}

/** `api(request)` stands in for the API on Railway. */
export async function start(site,script,api){
 const runtime=new Miniflare(convertV4MiniflareOptions({...configOf(site),modules:[{type:'ESModule',path:'worker.js',contents:script}],modulesRules:undefined,outboundService:api}));
 await runtime.ready;
 return {ask:(url,init={})=>runtime.dispatchFetch(url,{redirect:'manual',...init}),stop:()=>runtime.dispose()};
}
