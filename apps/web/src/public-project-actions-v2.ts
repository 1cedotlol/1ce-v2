// Shared public project read and authorized MP3 download. Share-link (token)
// requests live in shared-link-v2.ts.
import {parsePlayableProjectV2,type PlayableTrackV2,type PlayableProjectV2} from './playable-manifest-v2';
import {apiBase,apiRequest} from './api-client-v2';
import {reportDownloadV2,withVisitIdV2} from './listen-report-v2';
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
export function safeMp3NameV2(title:string):string{
 const cleaned=title.replace(/[\\/:*?"<>|\x00-\x1f]/g,'').replace(/[. ]+$/g,'').trim().slice(0,120);
 return (cleaned||'beat')+'.mp3';
}
export async function downloadAuthorizedMp3V2(track:PlayableTrackV2,signal?:AbortSignal):Promise<void>{
 if(!apiBase||!Number.isSafeInteger(track.owner_id)||!Number.isSafeInteger(track.audio_file_id))throw Error('Invalid audio file');
 const response=await apiRequest('/api/public/audio/'+track.owner_id+'/'+track.audio_file_id,{cache:'no-store',signal});
 if(!response.ok)throw Error(response.status===404?'This audio is not available for download':'Unable to download MP3');
 const mime=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
 if(!['audio/mpeg','audio/mp3','audio/x-mpeg','audio/mpeg3','audio/x-mp3'].includes(mime)){
  await response.body?.cancel();
  throw Error('This project does not contain an MP3 file; conversion is not available');
 }
 await saveAudioV2(response,safeMp3NameV2(track.title),signal);
}
/**
 * One track of someone else's project. A person who came through a share link
 * uses the link's download route, and the server counts it by itself.
 */
export async function downloadProjectTrackV2(project:PlayableProjectV2,beatId:string,signedIn:boolean,signal?:AbortSignal):Promise<void>{
 const track=project.tracks.find(item=>item.id===beatId);
 if(!track)throw Error('This audio is not available for download');
 if(!project.link_downloads){
  await downloadAuthorizedMp3V2(track,signal);
  if(signedIn)reportDownloadV2({ownerId:project.owner_id,kind:project.kind,projectId:project.id,beatId});
  return;
 }
 const response=await apiRequest(withVisitIdV2(['/api/activity/download',project.owner_id,project.kind,project.id,beatId].join('/')),{cache:'no-store',signal});
 if(!response.ok){
  const failure=await response.json().catch(()=>null);
  throw Error(typeof failure?.error==='string'?failure.error:'Unable to download MP3');
 }
 const name=safeMp3NameV2(track.title);
 await saveAudioV2(response,/wav/i.test(response.headers.get('content-type')||'')?name.replace(/mp3$/,'wav'):name,signal);
}
async function saveAudioV2(response:Response,name:string,signal?:AbortSignal):Promise<void>{
 const blob=await response.blob();
 if(!blob.size)throw Error('Empty audio file');
 if(signal?.aborted)throw Error('Download cancelled');
 const objectUrl=URL.createObjectURL(blob);
 try{
  const anchor=document.createElement('a');
  anchor.href=objectUrl;anchor.download=name;
  document.body.appendChild(anchor);anchor.click();anchor.remove();
 }finally{setTimeout(()=>URL.revokeObjectURL(objectUrl),30_000)}
}
