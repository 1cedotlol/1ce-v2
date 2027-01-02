// T241: 1ce.lol on Cloudflare. The lists come from apps/web/vercel.json, so both
// hosts follow the same file while Vercel stays as the way back.
import vercel from '../../../apps/web/vercel.json' with {type:'json'};
import {handleShare} from '../../../apps/web/api/share.ts';
import {createSite,redirect} from '../site.ts';

const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const [emailDownload]=vercel.redirects;
const API=new URL(emailDownload.destination).origin;
/** Addresses of 1ce.lol that the API answers (Instagram and TikTok call them). */
const forwarded=new Map(vercel.rewrites.filter(rule=>rule.destination.startsWith('https://')).map(rule=>[rule.source,rule.destination]));
const robots=new RegExp(vercel.rewrites.find(rule=>rule.has)!.has![0].value,'i');

/** The finished picture comes from the API; without one the chat gets the plain 1CE picture. */
async function card(url:URL,token:string):Promise<Response>{
 if(TOKEN.test(token))try{
  const answer=await fetch(API+'/api/public/shared/'+token+'/card.jpg',{redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(answer.status===200&&answer.headers.get('content-type')==='image/jpeg')
   return new Response(await answer.arrayBuffer(),{headers:{'Content-Type':'image/jpeg','Cache-Control':'public, max-age=600'}});
  await answer.body?.cancel();
 }catch{}
 return new Response(null,{status:302,headers:{Location:'https://'+url.host+'/landing/og-1200x630.jpg','Cache-Control':'no-store'}});
}

const preview=(url:URL,query:string)=>handleShare(new Request(url.origin+'/api/share'+query,{headers:{'x-forwarded-host':url.host}}));

export default createSite(vercel,(request,url)=>{
 const path=url.pathname,api=forwarded.get(path);
 // The same method, body, query and headers go in; the same answer comes out.
 if(api)return fetch(new Request(api+url.search,request),{redirect:'manual'});
 const email=/^\/d\/([^/]+)\/([^/]+)$/.exec(path);
 if(email)return {bare:redirect(307,emailDownload.destination.replace(':token',()=>email[1]).replace(':beatId',()=>email[2])+url.search)};
 const shared=/^\/shared\/([^/]+)(\/card\.jpg)?$/.exec(path);
 if(shared?.[2])return card(url,shared[1]);
 if(shared&&robots.test(request.headers.get('user-agent')??''))return preview(url,'?token='+encodeURIComponent(shared[1]));
 if(path==='/api/share')return url.searchParams.get('card')==='1'?card(url,url.searchParams.get('token')??''):preview(url,url.search);
 return null;
});
