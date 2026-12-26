// T201: who can download from a share link (T200 contract), browser side.
// `contact` links ask for a name and an e-mail once; the server answers with a
// key that opens the downloads of that project. Only keys are kept here, never
// the name or the e-mail. An expired key still deletes the details it stands for.
import {apiRequest,apiUrl} from './api-client-v2';
import {withVisitIdV2} from './listen-report-v2';

export type DownloadAccessV2='free'|'contact'|'account';
export type ContactProjectV2={ownerId:number;kind:'beat'|'pack';projectId:string};
export const downloadAccessV2=(value:unknown):DownloadAccessV2=>value==='contact'||value==='account'?value:'free';

type SavedV2={live:boolean;keys:string[];link?:string};
const PREFIX='onece:share-contact:',MAX_KEYS=10;
const memory=new Map<string,SavedV2>();
const nameOf=(project:ContactProjectV2)=>PREFIX+[project.ownerId,project.kind,project.projectId].join(':');
const validKey=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);

function parseSaved(raw:string|null):SavedV2|null{
 try{
  const value=JSON.parse(raw||'null');
  const keys=Array.isArray(value?.keys)?value.keys.filter(validKey).slice(-MAX_KEYS):[];
  return keys.length?{live:value.live===true,keys,...(typeof value.link==='string'?{link:value.link}:{})}:null;
 }catch{return null;}
}
function read(name:string):SavedV2|null{
 try{return parseSaved(localStorage.getItem(name))??memory.get(name)??null;}catch{return memory.get(name)??null;}
}
function write(name:string,saved:SavedV2|null){
 memory.delete(name);
 try{if(saved)localStorage.setItem(name,JSON.stringify(saved));else localStorage.removeItem(name);}
 catch{if(saved)memory.set(name,saved);/* storage blocked: this page only */}
}

/** The key that opens the downloads now, or null when the form has to be shown. */
export function contactKeyV2(project:ContactProjectV2):string|null{
 const saved=read(nameOf(project));
 return saved?.live?saved.keys[saved.keys.length-1]:null;
}
/** True while this browser can still delete details sent for the project. */
export const hasContactDetailsV2=(project:ContactProjectV2):boolean=>read(nameOf(project))!==null;
export function saveContactKeyV2(project:ContactProjectV2,key:string,link?:string){
 if(!validKey(key))return;
 const name=nameOf(project),saved=read(name),from=link??saved?.link;
 write(name,{live:true,keys:[...(saved?.keys??[]).filter(item=>item!==key),key].slice(-MAX_KEYS),...(from?{link:from}:{})});
}
/** The server no longer accepts the key: ask again, but keep it to delete the details. */
export function expireContactKeyV2(project:ContactProjectV2){
 const name=nameOf(project),saved=read(name);
 if(saved?.live)write(name,{...saved,live:false});
}
/** Appends ?d= when this browser sent a name and an e-mail for the project. */
export function withContactKeyV2(url:string,project:ContactProjectV2):string{
 const key=contactKeyV2(project);
 return key?url+(url.includes('?')?'&':'?')+'d='+key:url;
}
/** The project whose details were sent through this link, for a link that is gone. */
export function contactProjectOfLinkV2(token:string):ContactProjectV2|null{
 try{
  for(let index=0;index<localStorage.length;index++){
   const name=localStorage.key(index);
   if(!name?.startsWith(PREFIX)||parseSaved(localStorage.getItem(name))?.link!==token)continue;
   const [owner,kind,projectId]=name.slice(PREFIX.length).split(':');
   if(Number(owner)>0&&(kind==='beat'||kind==='pack')&&projectId)return {ownerId:Number(owner),kind,projectId};
  }
 }catch{/* storage blocked: nothing is saved */}
 return null;
}

export async function sendContactV2(path:string,body:Record<string,unknown>):Promise<string>{
 const response=await apiRequest(withVisitIdV2(path),{method:'POST',cache:'no-store',json:{...body,accepted:true}});
 const payload=await response.json().catch(()=>null);
 if(!response.ok||!validKey(payload?.key))throw Error(!response.ok&&typeof payload?.error==='string'?payload.error:'Unable to send your name and e-mail');
 return payload.key;
}
/** Deletes on the server first, so a failure can be tried again. */
export async function deleteContactDetailsV2(project:ContactProjectV2):Promise<void>{
 const name=nameOf(project);
 for(const key of read(name)?.keys??[]){
  const response=await apiRequest('/api/public/share-contact/delete',{method:'POST',cache:'no-store',json:{key}});
  if(!response.ok)throw Error('Unable to delete your details. Try again.');
 }
 write(name,null);
}

/** The owner asks for something before the download. */
export class DownloadRefusedErrorV2 extends Error{
 access:'contact'|'account';
 constructor(access:'contact'|'account'){
  super(access==='account'?'Sign in to 1CE to download':'Enter your name and e-mail to download');
  this.name='DownloadRefusedErrorV2';
  this.access=access;
 }
}
/** Reads a refused download. A refused key is not used again. */
export async function downloadFailureV2(response:Response,project:ContactProjectV2,fallback:string):Promise<Error>{
 const payload=await response.json().catch(()=>null);
 const access=response.status===403?downloadAccessV2(payload?.downloadAccess):'free';
 if(access==='contact')expireContactKeyV2(project);
 return access!=='free'?new DownloadRefusedErrorV2(access):Error(typeof payload?.error==='string'?payload.error:fallback);
}
/**
 * T208: the browser saves the file straight from the server, because a file put
 * together in the page is lost on many phones. The same address with check=1
 * goes first: the same rules, nothing counted, and a refusal stays in the page.
 */
export async function startDownloadV2(path:string,project:ContactProjectV2,signal?:AbortSignal):Promise<void>{
 const url=withVisitIdV2(withContactKeyV2(path,project));
 const response=await apiRequest(url+(url.includes('?')?'&':'?')+'check=1',{cache:'no-store',signal});
 if(!response.ok)throw await downloadFailureV2(response,project,'Unable to download MP3');
 if(signal?.aborted)throw Error('Download cancelled');
 const anchor=document.createElement('a');
 anchor.href=apiUrl(url);anchor.rel='noopener';
 document.body.appendChild(anchor);anchor.click();anchor.remove();
}
