// T121: guest side of a share link — password unlock, per-track downloads,
// time-stamped comments and play reports. The token (plus the unlock key for a
// password link) is the only credential; the server enforces every rule.
import {parseSharedPlayableProjectV2,type PlayableProjectV2} from './playable-manifest-v2';
import {validShareTokenV2} from './shared-project-navigation-v2';
import {apiBase,apiRequest,apiUrl} from './api-client-v2';
import {withVisitIdV2} from './listen-report-v2';
import {downloadAccessV2,downloadFailureV2,withContactKeyV2,type ContactProjectV2,type DownloadAccessV2} from './share-contact-v2';

const keyName=(token:string)=>'onece:share-key:'+token;
const validKey=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type SharedLinkInfoV2={downloads:'all'|'none'|'custom';downloadAccess:DownloadAccessV2;ownerName:string|null;comments:boolean;protected:boolean};
export type SharedLinkV2={project:PlayableProjectV2;link:SharedLinkInfoV2;downloadable:ReadonlySet<string>};
export type SharedCommentV2={id:string;name:string;at:number;body:string;createdAt:string};
export class SharedLinkLockedErrorV2 extends Error{constructor(){super('Password required');this.name='SharedLinkLockedErrorV2';}}
/** Turned off, deleted or never existed: the server gives the same 404 for all of them. */
export class SharedLinkGoneErrorV2 extends Error{constructor(){super('This link does not exist or is no longer available.');this.name='SharedLinkGoneErrorV2';}}

/** The unlock key lives for this browser tab only. */
export function readShareKeyV2(token:string):string|null{
 try{const value=sessionStorage.getItem(keyName(token));return validKey(value)?value:null;}catch{return null;}
}
export function saveShareKeyV2(token:string,key:string|null){
 try{if(validKey(key))sessionStorage.setItem(keyName(token),key);else sessionStorage.removeItem(keyName(token));}catch{/* private mode: unlock again next time */}
}
/** Appends ?k= when this tab unlocked a password link. */
export function withShareKeyV2(url:string,token:string):string{
 const key=readShareKeyV2(token);
 return key?url+(url.includes('?')?'&':'?')+'k='+encodeURIComponent(key):url;
}
const base=(token:string)=>{
 if(!apiBase||!validShareTokenV2(token))throw Error('Invalid share link');
 return '/api/public/shared/'+encodeURIComponent(token);
};
const record=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const failure=async(response:Response,fallback:string)=>{
 const payload=record(await response.json().catch(()=>null));
 return Error(typeof payload?.error==='string'?payload.error:fallback);
};

export function parseSharedLinkV2(payload:unknown):SharedLinkV2{
 const project=parseSharedPlayableProjectV2(payload);
 const root=record(payload),link=record(root?.link),rawTracks=record(root?.project)?.tracks;
 const downloads=link?.downloads==='none'||link?.downloads==='custom'?link.downloads:'all';
 const downloadable=new Set<string>();
 if(Array.isArray(rawTracks))for(const track of rawTracks){
  const item=record(track);
  // Older servers send no per-track flag: then the link-wide mode decides.
  if(item&&typeof item.id==='string'&&(item.download===true||(item.download===undefined&&downloads!=='none')))downloadable.add(item.id);
 }
 const ownerName=record(link?.owner)?.name;
 return {project,downloadable,link:{downloads,downloadAccess:downloadAccessV2(link?.downloadAccess),
  ownerName:typeof ownerName==='string'&&ownerName.trim()?ownerName:null,comments:link?.comments!==false,protected:link?.protected===true}};
}

export async function fetchSharedLinkV2(token:string,signal?:AbortSignal):Promise<SharedLinkV2>{
 const response=await apiRequest(withVisitIdV2(withShareKeyV2(base(token),token)),{cache:'no-store',signal});
 if(response.status===401){saveShareKeyV2(token,null);throw new SharedLinkLockedErrorV2();}
 if(response.status===404)throw new SharedLinkGoneErrorV2();
 if(!response.ok)throw Error('Unable to open this shared project');
 return parseSharedLinkV2(await response.json().catch(()=>null));
}

export async function unlockSharedLinkV2(token:string,password:string):Promise<void>{
 const response=await apiRequest(base(token)+'/unlock',{method:'POST',cache:'no-store',json:{password}});
 if(!response.ok)throw await failure(response,response.status===403?'Wrong password':'Unable to unlock this link');
 const payload=record(await response.json().catch(()=>null));
 saveShareKeyV2(token,validKey(payload?.key)?payload.key:null);
}

export function sharedMediaUrlV2(token:string,kind:'audio'|'cover',fileId:number):string{
 if(!Number.isSafeInteger(fileId)||fileId<1)throw Error('Invalid shared media');
 return apiUrl(withShareKeyV2(base(token)+'/'+kind+'/'+fileId,token));
}
/** Waveform bars of a shared track (T144), same 84-bar JSON as the owner route. */
export function sharedWaveformUrlV2(token:string,fileId:number):string{
 if(!Number.isSafeInteger(fileId)||fileId<1)throw Error('Invalid shared media');
 return apiUrl(withShareKeyV2(base(token)+'/waveform/'+fileId,token));
}
/** Server-checked download (per-track rule, rate limit, Activity event): one track, or null for the whole pack as a ZIP. */
export function sharedDownloadUrlV2(token:string,beatId:string|null,project:ContactProjectV2):string{
 if(beatId!==null&&!uuid.test(beatId))throw Error('Invalid track');
 const url=withShareKeyV2(base(token)+'/download'+(beatId===null?'':'/'+beatId),token);
 return apiUrl(withVisitIdV2(withContactKeyV2(url,project)));
}
/** Asks the server whether the download can start, with the same rules and nothing counted, and returns the address the browser then opens (T207). */
export async function checkSharedDownloadV2(token:string,beatId:string|null,project:ContactProjectV2,signal?:AbortSignal):Promise<string>{
 const url=sharedDownloadUrlV2(token,beatId,project);
 const response=await fetch(url+(url.includes('?')?'&':'?')+'check=1',{credentials:'include',cache:'no-store',signal});
 if(!response.ok)throw await downloadFailureV2(response,project,'Unable to download. Try again.');
 return url;
}
/** Where a guest sends the name and e-mail the owner asked for (T201). */
export const sharedContactPathV2=(token:string):string=>withShareKeyV2(base(token)+'/contact',token);

export async function listSharedCommentsV2(token:string,beatId:string,signal?:AbortSignal):Promise<{enabled:boolean;comments:SharedCommentV2[]}>{
 if(!uuid.test(beatId))throw Error('Invalid track');
 const response=await apiRequest(withShareKeyV2(base(token)+'/comments/'+beatId,token),{cache:'no-store',signal});
 if(!response.ok)throw await failure(response,'Unable to load comments');
 const payload=record(await response.json().catch(()=>null));
 return {enabled:payload?.enabled!==false,comments:parseCommentsV2(payload?.comments)};
}
export async function postSharedCommentV2(token:string,beatId:string,comment:{name:string;body:string;at:number}):Promise<SharedCommentV2>{
 if(!uuid.test(beatId))throw Error('Invalid track');
 const response=await apiRequest(withShareKeyV2(base(token)+'/comments/'+beatId,token),{method:'POST',cache:'no-store',json:comment});
 if(!response.ok)throw await failure(response,'Unable to post the comment');
 const parsed=parseCommentsV2([record(await response.json().catch(()=>null))?.comment]);
 if(!parsed.length)throw Error('Unable to post the comment');
 return parsed[0];
}
export function parseCommentsV2(value:unknown):SharedCommentV2[]{
 if(!Array.isArray(value))return [];
 return value.flatMap(item=>{
  const row=record(item);
  if(!row||typeof row.id!=='string'||typeof row.name!=='string'||typeof row.body!=='string')return [];
  const at=Number(row.at);
  if(!Number.isFinite(at)||at<0)return [];
  return [{id:row.id,name:row.name,body:row.body,at,createdAt:typeof row.createdAt==='string'?row.createdAt:''}];
 }).sort((a,b)=>a.at-b.at);
}

/** Where the page reports how long a guest listened (T199). */
export const sharedListensPathV2=(token:string):string=>withShareKeyV2(base(token)+'/listens',token);

export const formatCommentTimeV2=(seconds:number)=>{
 const total=Math.max(0,Math.floor(seconds));
 return Math.floor(total/60)+':'+String(total%60).padStart(2,'0');
};
