// T211: a video published as it is, with its own sound. These are the server's limits,
// checked here so nobody waits for an upload that would be refused.
import {publishingErrorMessage} from './publishing-api-v2.ts';
import {publishingFileType} from './upload-file-v2.ts';

export const replaceAudioUnavailable=publishingErrorMessage('video_audio_replace_unavailable');

/**
 * What stops this video from going to the chosen destinations; empty when nothing does.
 * TikTok has its own shorter limit in tiktok-draft-v2. A length this browser cannot
 * read is not a problem here: the server reads it again before publishing.
 */
export function originalVideoProblems(file:File,seconds:number|null,
 to:{shorts:boolean;standard:boolean;instagram:boolean}):string[]{
 try{publishingFileType(file,'video');}catch(error){return [(error as Error).message];}
 if(seconds===null||!Number.isFinite(seconds))return [];
 const problems:string[]=[];
 if((to.shorts||to.standard)&&seconds>1200)problems.push(publishingErrorMessage('video_must_be_under_20_minutes'));
 else if(to.shorts&&seconds>180)problems.push('YouTube Shorts take videos up to 3 minutes. Choose Standard 16:9 or a shorter video.');
 if(to.instagram&&seconds<3)problems.push(publishingErrorMessage('video_must_be_over_3_seconds'));
 if(to.instagram&&seconds>180)problems.push('Instagram takes videos up to 3 minutes.');
 return problems;
}