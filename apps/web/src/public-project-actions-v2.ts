// Shared public project read and MP3 download. Share-link (token)
// requests live in shared-link-v2.ts.
import {parsePlayableProjectV2,type PlayableProjectV2} from './playable-manifest-v2';
import {apiBase,apiRequest} from './api-client-v2';
import {contactKeyV2,DownloadRefusedErrorV2,startDownloadV2,type ContactProjectV2} from './share-contact-v2';
export type {PlayableTrackV2,PlayableProjectV2} from './playable-manifest-v2';
export async function fetchPlayableProjectV2(ownerId:number,kind:'beat'|'pack',id:string,signal?:AbortSignal):Promise<PlayableProjectV2>{
 if(!apiBase||!Number.isSafeInteger(ownerId)||ownerId<1||!['beat','pack'].includes(kind)||!/^[0-9a-f-]{36}$/i.test(id))throw Error('Invalid project');
 const response=await apiRequest('/api/public/play/'+ownerId+'/'+kind+'/'+id,{cache:'no-store',signal});
 const payload:unknown=await response.json().catch(()=>null);
 if(!response.ok){
  const failure=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload as Record<string,unknown>:null;
  throw Error(typeof failure?.error==='string'?failure.error:'Project not available');
 }
 return parsePlayableProjectV2(payload,{ownerId,kind,id});
}
export function publicProjectLinkV2(origin:string,ownerId:number,kind:'beat'|'pack',id:string):string{
 if(!Number.isSafeInteger(ownerId)||ownerId<1||!['beat','pack'].includes(kind)||!/^[0-9a-f-]{36}$/i.test(id))throw Error('Invalid project');
 // Public profile is the existing route. The query is navigation, not an access token.
 const url=new URL('/u/'+ownerId,origin);
 url.searchParams.set('project',kind+':'+id);
 return url.toString();
}
/**
 * One track of someone else's project, as an MP3 (T208). The server applies the
 * rules of the link or invite the person came through, counts those downloads
 * and names the file. Throws a DownloadRefusedErrorV2 when the owner asks for a
 * name and an e-mail first.
 */
export async function downloadProjectTrackV2(project:PlayableProjectV2,beatId:string,signal?:AbortSignal):Promise<void>{
 const track=project.tracks.find(item=>item.id===beatId);
 if(!track)throw Error('This audio is not available for download');
 if(track.download===false)throw Error('Downloads are off for this track');
 const asked:ContactProjectV2={ownerId:project.owner_id,kind:project.kind,projectId:project.id};
 if(project.link_downloads==='contact'&&!contactKeyV2(asked))throw new DownloadRefusedErrorV2('contact');
 await startDownloadV2(['/api/public/download',project.owner_id,project.kind,project.id,beatId].join('/'),asked,signal);
}
