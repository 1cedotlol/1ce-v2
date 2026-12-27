// T211: publishes the user's own video with its own sound. The picture is copied as
// it is when the destination accepts it, and converted only when it does not.
import {stat} from 'node:fs/promises';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {publicationRendererAvailable,runFfmpeg} from './publication-renderer.js';
import {draftMaxDurationSec} from './tiktok-draft-upload.js';
import {PublishingError} from './youtube-connection.js';

export type VideoDestination='shorts'|'standard'|'reel'|'tiktok';
export type VideoInfo={
 duration:number;codec:string;pixels:string;width:number;height:number;fps:number|null;kbps:number|null;
 audio:{aacLc:boolean;rate:number;channels:string;kbps:number|null}|null;
};
export const maxPublicationVideoBytes=256*1024*1024;
/** Videos share the 'stems' kind in library_files (see library-files.ts). */
export const videoFileSql="kind='stems' AND content_type LIKE 'video/%'";

/** The video of a job, or null for an image and audio job. A video job has the same id in both columns. */
export async function originalVideoOf(db:QueryableV2,owner:number,job:Record<string,unknown>):Promise<{key:string;bytes:number;sha:string|null}|null>{
 if(job.audio_file_id==null||String(job.audio_file_id)!==String(job.cover_file_id))return null;
 const file=(await db.query(`SELECT object_key,byte_size,sha256 FROM library_files WHERE user_id=$1 AND id=$2
  AND status='ready' AND ${videoFileSql}`,[owner,job.audio_file_id])).rows[0];
 if(!file)throw new PublishingError('source_media_missing',404);
 return {key:String(file.object_key),bytes:Number(file.byte_size),sha:typeof file.sha256==='string'?file.sha256:null};
}

/** Reads what `ffmpeg -i` prints about a file. */
export function parseVideoInfo(text:string):VideoInfo{
 const clock=/^ {2}Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/m.exec(text);
 const duration=clock?Number(clock[1])*3600+Number(clock[2])*60+Number(clock[3]):0;
 const streams=text.split(/\r?\n/).filter(line=>/^ +Stream #0:\d+/.test(line));
 // A cover picture inside the file is also listed as a video stream.
 const picture=streams.find(line=>line.includes(': Video: ')&&!/\((?:attached pic|timed thumbnails)\)/.test(line))||'';
 const codec=/: Video: (\w+)/.exec(picture)?.[1]||'';
 const shape=/, (\w+)(?:\([^)]*\))?, (\d{1,5})x(\d{1,5})/.exec(picture);
 if(!(duration>0)||!codec||!shape||!Number(shape[2])||!Number(shape[3]))throw new PublishingError('video_unreadable',422);
 const kbps=(line:string)=>{const found=/, (\d+) kb\/s/.exec(line);return found?Number(found[1]):null;};
 const fps=/, ([\d.]+)(k?) fps/.exec(picture);
 const sound=streams.find(line=>line.includes(': Audio: '));
 const format=sound?/, (\d+) Hz, ([^,]+)/.exec(sound):null;
 return {duration,codec,pixels:shape[1],width:Number(shape[2]),height:Number(shape[3]),
  fps:fps?Number(fps[1])*(fps[2]?1000:1):null,kbps:kbps(picture),
  audio:sound?{aacLc:/: Audio: aac \(LC\)/.test(sound),rate:Number(format?.[1]||0),channels:format?.[2]||'',kbps:kbps(sound)}:null};
}

/** The same limits as image and audio jobs, for the length of the video. */
export function checkVideoDuration(duration:number,destination:VideoDestination):void{
 if(destination==='tiktok'&&(duration<3||duration>draftMaxDurationSec))throw new PublishingError('tiktok_duration_invalid',422);
 if(destination==='reel'&&duration<3)throw new PublishingError('video_must_be_over_3_seconds',422);
 if((destination==='reel'||destination==='shorts')&&duration>180)throw new PublishingError('video_must_be_under_3_minutes',422);
 if(duration>1200)throw new PublishingError('video_must_be_under_20_minutes',422);
}

/** False when the destination takes the picture of this file without any change. */
export function videoNeedsConversion(info:VideoInfo,destination:VideoDestination):boolean{
 const known=info.codec==='h264'&&/^yuvj?420p$/.test(info.pixels)||info.codec==='hevc'&&/^yuv420p(?:10le)?$/.test(info.pixels);
 if(!known)return true;
 if(destination==='shorts'||destination==='standard')return false;
 // Limits from the Instagram Reels and TikTok upload documentation.
 if(info.fps!==null&&(info.fps<23||info.fps>60.5))return true;
 const long=Math.max(info.width,info.height),short=Math.min(info.width,info.height);
 return destination==='reel'?long>1920||(info.kbps??0)>25000:short<360||long>4096;
}

/** FFmpeg arguments for one MP4 without location, camera data or extra tracks. */
export function videoArguments(info:VideoInfo,destination:VideoDestination,convert:boolean,input:string,output:string):string[]{
 const {audio}=info,audioLimit=destination==='reel'?128:192;
 const keepAudio=!!audio&&audio.aacLc&&audio.rate>0&&audio.rate<=48000&&/^(?:mono|stereo)$/.test(audio.channels)&&
  (destination!=='reel'||audio.kbps!==null&&audio.kbps<=130);
 const sound=!audio?[]:keepAudio?['-c:a','copy']:['-c:a','aac','-b:a',audioLimit+'k','-ar','48000','-ac','2'];
 let picture=['-c:v','copy',...(info.codec==='hevc'?['-tag:v','hvc1']:[])];
 if(convert){
  // One factor for both sides keeps the shape, also when the phone stored the video rotated.
  const long=Math.max(info.width,info.height),short=Math.min(info.width,info.height);
  let factor=Math.min(1,1920/long);
  if(destination==='tiktok'&&short*factor<360)factor=Math.min(360/short,4096/long);
  const side=(name:string)=>`2*round(${name}*${factor.toFixed(6)}/2)`;
  // Leaves room under the 256 MiB limit for any allowed length.
  const kbps=Math.min(20000,Math.floor(240*1024*8.192/info.duration)-audioLimit);
  const rate=info.fps===null||info.fps<23?30:info.fps>60.5?60:null;
  picture=['-vf',`scale=w='${side('iw')}':h='${side('ih')}'`,...(rate?['-r',String(rate)]:[]),
   '-c:v','libx264','-preset','veryfast','-crf','20','-maxrate',kbps+'k','-bufsize',kbps*2+'k','-pix_fmt','yuv420p','-threads','2'];
 }
 return ['-hide_banner','-nostdin','-loglevel','error','-y','-max_alloc','67108864',...(convert?['-threads','2']:[]),
  '-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska','-i',input,'-map','0:V:0','-map','0:a:0?',
  '-map_metadata','-1','-map_chapters','-1',...picture,...sound,'-movflags','+faststart','-f','mp4',output];
}

export async function preparePublicationVideo({input,output,destination,signal}:{
 input:string;output:string;destination:VideoDestination;signal:AbortSignal;
}):Promise<void>{
 if(!publicationRendererAvailable())throw new PublishingError('renderer_unavailable',503);
 const probe=await runFfmpeg(['-hide_banner','-nostdin','-max_alloc','67108864','-protocol_whitelist','file,pipe',
  '-format_whitelist','mov,matroska','-i',input],{signal});
 const info=parseVideoInfo(probe.stderr);
 checkVideoDuration(info.duration,destination);
 // A file that cannot be copied as it is still gets one try as a conversion.
 for(const convert of videoNeedsConversion(info,destination)?[true]:[false,true]){
  const result=await runFfmpeg(videoArguments(info,destination,convert,input,output),{signal,output,timeout:30*60*1000});
  if(result.code!==0)continue;
  const size=(await stat(output)).size;
  if(size<1||size>maxPublicationVideoBytes)throw new PublishingError('render_limit_exceeded',422);
  return;
 }
 throw new PublishingError('video_unreadable',422);
}
