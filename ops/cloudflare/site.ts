// T241: what Vercel does around vercel.json, for a Cloudflare Worker. Files and
// the known pages never get here: Cloudflare serves them from the lists that
// assets.mjs writes. Only the remaining addresses run this code.
export type Env={ASSETS:{fetch(request:Request):Promise<Response>}};
type Context={passThroughOnException():void};
type Rules={headers:readonly {source:string;headers:readonly {key:string;value:string}[]}[]};
/** An address with its own answer; null leaves it to the page. `bare` answers get none of the vercel.json headers. */
type Route=(request:Request,url:URL)=>Response|{bare:Response}|null|Promise<Response|null>;

const PAGE_CACHE='public, max-age=0, must-revalidate';

/** Vercel's redirect answer: the address, a line of text and nothing else. */
export const redirect=(status:307|308,location:string)=>new Response('Redirecting...\n',{status,headers:{Location:location,'Content-Type':'text/plain','Cache-Control':PAGE_CACHE,...(status===308?{Refresh:'0;url='+location}:{})}});

export function createSite(vercel:Rules,route:Route=()=>null){
 const rules=vercel.headers.map(({source,headers})=>({path:new RegExp('^'+source+'$'),headers}));

 /** The page for any address of the app; assets.mjs gave it the headers of /index.html. */
 async function page(request:Request,url:URL,env:Env):Promise<Response>{
  if(request.method!=='GET'&&request.method!=='HEAD')
   return new Response(null,{status:request.method==='OPTIONS'?204:405,headers:{'Cache-Control':PAGE_CACHE}});
  const file=await env.ASSETS.fetch(new Request(url.origin+'/index.html',{method:request.method,headers:request.headers}));
  const out=new Response(file.body,file);
  for(const rule of rules)for(const {key} of rule.headers)out.headers.delete(key);
  if(out.status===200)out.headers.set('Content-Type','text/html; charset=utf-8');
  return out;
 }

 async function answer(request:Request,url:URL,env:Env):Promise<Response>{
  // Vercel moves people to https itself. Locally there is only http.
  if(url.protocol==='http:'&&url.hostname!=='localhost'&&url.hostname!=='127.0.0.1')return redirect(308,'https://'+url.host+url.pathname+url.search);
  if(url.pathname.includes('//'))return redirect(308,url.pathname.replace(/\/{2,}/g,'/')+url.search);
  const own=await route(request,url);
  if(own&&'bare' in own)return own.bare;
  const out=own?new Response(own.body,own)
   :url.pathname.startsWith('/assets/')?new Response('The page could not be found\n\nNOT_FOUND\n',{status:404,headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':PAGE_CACHE}})
   :await page(request,url,env);
  for(const rule of rules)if(rule.path.test(url.pathname))for(const {key,value} of rule.headers)out.headers.set(key,value);
  return out;
 }

 return {async fetch(request:Request,env:Env,context:Context):Promise<Response>{
  // On a route, an unexpected failure here hands the visitor to the site behind it.
  context.passThroughOnException();
  const url=new URL(request.url),out=await answer(request,url,env);
  out.headers.set('Strict-Transport-Security','max-age=63072000');
  // The trial address must never be found by a search; 1ce.lol is not touched.
  if(url.hostname.endsWith('.workers.dev'))out.headers.set('X-Robots-Tag','noindex, nofollow');
  return out;
 }};
}
