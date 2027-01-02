// T241: asks a site the same questions that 1ce.lol and admin.1ce.lol answered on
// Vercel (live-answers.json) and lists every difference. It only reads. An entry's
// `cloudflare` says what is different there, on purpose: docs/cloudflare-workers.md.
//   node compare.mjs web|admin https://address-of-the-copy
import {readFileSync} from 'node:fs';
import {request as http} from 'node:http';
import {request as https} from 'node:https';
import {fileURLToPath} from 'node:url';

const read=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
const HOSTS={web:'1ce.lol',admin:'admin.1ce.lol'};
const COMPARED=['cache-control','content-type','location','refresh','allow','access-control-allow-origin','cross-origin-resource-policy',
 'strict-transport-security','content-security-policy','x-content-type-options','x-frame-options','permissions-policy','referrer-policy','x-robots-tag'];

export const samples=site=>read('live-answers.json').answers.filter(answer=>answer.site===site);

/** The address of a file whose name changes in every build (`/assets/index-*.js`), read from the site's page. */
export const named=(path,page)=>path.includes('*')?new RegExp(path.replace(/\./g,'\\.').replace('*','[\\w-]+')).exec(page)?.[0]??path:path;

/** The differences between a recorded answer and {status, headers} from `host`. */
export function differences({site,path,status,headers,cloudflare={}},answer,host){
 const own=new Map(read('../../apps/'+site+'/vercel.json').headers.flatMap(rule=>rule.headers.map(({key,value})=>[key.toLowerCase(),value])));
 const trial=host.endsWith('.workers.dev'),expected={...headers,...cloudflare.headers};
 if(trial)expected['x-robots-tag']='noindex, nofollow';
 const wanted=name=>{
  const value=expected[name]??null;
  return value==='vercel.json'?own.get(name):value&&(name==='location'||name==='refresh')?value.replace('https://'+HOSTS[site],'https://'+host):value;
 };
 return [...(answer.status===(cloudflare.status??status)?[]:['status '+answer.status+' instead of '+(cloudflare.status??status)]),
  ...COMPARED.filter(name=>wanted(name)!==(answer.headers[name]??null)).map(name=>name+': '+(answer.headers[name]??'(none)')+' instead of '+(wanted(name)??'(none)'))]
  .map(text=>path+' '+text);
}

const ask=({path,method='GET',agent='Mozilla/5.0',http:plain},host)=>new Promise((resolve,reject)=>{
 (plain?http:https)({host,path,method,headers:{'User-Agent':agent},timeout:15000},response=>{
  let body='';
  response.setEncoding('utf8').on('error',reject).on('data',part=>{body+=part;}).on('end',()=>resolve({status:response.statusCode,headers:response.headers,body}));
 }).on('error',reject).on('timeout',function(){this.destroy(Error('no answer: '+path));}).end();
});

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const [site,address]=process.argv.slice(2);
 if(!Object.hasOwn(HOSTS,site??'')||!address)throw Error('Use: node compare.mjs web|admin https://address');
 const {host}=new URL(address),list=samples(site),{body:page}=await ask({path:'/'},host);
 let found=0;
 for(const sample of list)for(const text of differences(sample,await ask({...sample,path:named(sample.path,page)},host),host)){found++;console.log((sample.method??'GET')+' '+text);}
 console.log(list.length+' addresses on '+host+': '+(found?found+' differences':'the same as on Vercel'));
 process.exitCode=found?1:0;
}
