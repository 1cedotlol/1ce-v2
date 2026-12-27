// T211: a chosen MP4, MOV or WebM is published as it is, without an image or a separate audio.
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import MultiPlatformUploadV2 from '../../src/multi-platform-upload-v2';

// happy-dom has no canvas: the cover that the server receives is drawn by the real browser.
vi.mock('../../src/video-editor-v2',async load=>({...await load<object>(),
 renderTemplatePng:async()=>new File([new Uint8Array(4)],'frame.png',{type:'image/png'})}));

const reply=(body:unknown)=>new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}});
let posts:{path:string;body:Record<string,unknown>}[]=[];
beforeEach(()=>{
 posts=[];window.localStorage.clear();
 vi.stubGlobal('indexedDB',{deleteDatabase:vi.fn(),open:vi.fn()});
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo,init?:RequestInit)=>{
  const path=String(input).replace('https://api.test','');
  if(init?.method==='POST'){
   posts.push({path,body:JSON.parse(String(init.body))});
   return reply(path.endsWith('/init')?{id:40+posts.length,reused:true}:{id:'job',state:'queued'});
  }
  return reply({available:true,connected:true,jobs:[],
   instagram:{available:true,connected:true,username:'test',publishingEnabled:true},
   tiktok:{available:true,connected:true,publishingEnabled:true,nickname:'Test',connectionId:'generation'}});
 }));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.useRealTimers();});

const original='The original video will be published. Edits from Edit video are only in Download MP4.';
const file=(name:string,type:string)=>new File([new Uint8Array(8)],name,{type});
const pick=(kind:'video'|'audio',chosen:File)=>fireEvent.change(
 document.querySelector('.onece-multi-media-pickers input[accept*="'+kind+'"]')!,{target:{files:[chosen]}});
const measured=(seconds:number)=>{
 const video=document.querySelector<HTMLVideoElement>('video[data-video-length]')!;
 Object.defineProperty(video,'duration',{configurable:true,value:seconds});
 fireEvent.loadedMetadata(video);
};
const publish=()=>document.querySelector<HTMLButtonElement>('.onece-multi-publish > button')!;
const notes=()=>document.querySelector('.onece-multi-publish')!.textContent!;
const press=(name:string|RegExp)=>fireEvent.click(screen.getByRole('button',{name}));
const start=async(...destinations:string[])=>{
 render(<MultiPlatformUploadV2 userId={7} active initialAudio={null} initialTitle="Loop" onBack={()=>{}}/>);
 press(/^Destinations/);
 await screen.findByText('@test');
 for(const name of destinations)press(new RegExp('^'+name+' ?(Connected|@test|Test)'));
};
const jobs=()=>posts.filter(post=>post.path==='/api/publishing/jobs').map(post=>post.body);

describe('original video',()=>{
 it('is published to every destination with only the video file',async()=>{
  await start('YouTube','Instagram','TikTok');
  pick('video',file('clip.mov',''));
  expect(publish().disabled).toBe(true);
  expect(notes()).toContain('Checking video length…');
  measured(30);
  expect(notes()).toContain(original);
  expect(notes()).not.toMatch(/unavailable|Checking|still empty/);
  expect(publish().disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox',{name:/I agree to send this video to TikTok/}));
  expect(publish().disabled).toBe(false);
  await act(async()=>{fireEvent.click(publish());});
  await waitFor(()=>expect(publish().textContent).toBe('Submitted'));
  expect(posts.map(post=>post.path)).toEqual(['/api/library/files/init','/api/publishing/jobs']);
  expect(posts[0].body).toMatchObject({kind:'video',name:'clip.mov',contentType:'video/quicktime',size:8});
  const {requestId,...job}=jobs()[0];
  expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(job).toEqual({title:'Loop',description:'',hashtags:'#shorts #music',privacy:'private',videoFileId:41,videoAudio:'original',
   targets:[{platform:'youtube',variant:'shorts'},{platform:'instagram',variant:'default'},{platform:'tiktok',variant:'default'}],
   instagramPublicConsent:true,tiktok:{connectionId:'generation',consent:true}});
 });

 it('asks for the TikTok agreement again when another video is chosen',async()=>{
  await start('TikTok');
  pick('video',file('one.mp4','video/mp4'));measured(30);
  const agree=()=>screen.getByRole('checkbox',{name:/I agree to send this video to TikTok/}) as HTMLInputElement;
  fireEvent.click(agree());
  expect(publish().disabled).toBe(false);
  pick('video',file('two.mp4','video/mp4'));measured(30);
  expect(agree().checked).toBe(false);
  expect(publish().disabled).toBe(true);
 });

 it('stays off with Replace audio, and says why',async()=>{
  await start('YouTube');
  pick('audio',file('Beat.mp3','audio/mpeg'));
  pick('video',file('clip.mp4','video/mp4'));measured(30);
  expect(publish().disabled).toBe(false);
  press('Replace audio');
  expect(publish().disabled).toBe(true);
  expect(notes()).toContain('Replacing the audio of a video is not available yet. Use the original audio.');
  expect(notes()).not.toContain(original);
  press('Original audio');measured(30);
  expect(publish().disabled).toBe(false);
 });

 it('takes one YouTube format, also when both were on for an image',async()=>{
  await start('YouTube');
  press('YouTube formats');press(/Standard 16:9/);
  const on=()=>['Shorts 9:16','Standard 16:9'].filter(name=>screen.getByRole('button',{name}).getAttribute('aria-pressed')==='true');
  expect(on()).toEqual(['Shorts 9:16','Standard 16:9']);
  pick('video',file('clip.mp4','video/mp4'));
  expect(on()).toEqual(['Shorts 9:16']);
  expect(screen.getByText(/One format per video/)).toBeTruthy();
  measured(200);
  expect(notes()).toContain('YouTube Shorts take videos up to 3 minutes.');
  expect(publish().disabled).toBe(true);
  press('Standard 16:9');
  expect(on()).toEqual(['Standard 16:9']);
  expect(publish().disabled).toBe(false);
  // An image takes both again.
  pick('video',file('cover.png','image/png'));press('Shorts 9:16');
  expect(on()).toEqual(['Shorts 9:16','Standard 16:9']);
  expect(screen.queryByText(/One format per video/)).toBeNull();
 });

 it('refuses a file the server does not take before any upload',async()=>{
  await start('YouTube');
  const heavy=file('clip.mp4','video/mp4');
  Object.defineProperty(heavy,'size',{value:256*1024*1024+1});
  for(const chosen of [heavy,file('clip.mkv','video/x-matroska')]){
   pick('video',chosen);measured(30);
   expect(notes()).toContain('Use an MP4, MOV or WebM video up to 256 MB.');
   expect(publish().disabled).toBe(true);
  }
  expect(posts).toEqual([]);
 });

 it('leaves a length this browser cannot read to the server, but not for TikTok',async()=>{
  await start('YouTube');
  pick('video',file('phone.mov','video/quicktime'));
  fireEvent.error(document.querySelector('video[data-video-length]')!);
  expect(notes()).toContain('This browser cannot read the length of this video.');
  expect(publish().disabled).toBe(false);
  press(/^TikTok/);
  fireEvent.click(screen.getByRole('checkbox',{name:/I agree to send this video to TikTok/}));
  expect(screen.getByText(/TikTok needs a video length this browser can read/)).toBeTruthy();
  expect(publish().disabled).toBe(true);
 });

 it('does not wait forever for a browser that never answers',async()=>{
  await start('YouTube');
  vi.useFakeTimers();
  pick('video',file('clip.mp4','video/mp4'));
  expect(publish().disabled).toBe(true);
  act(()=>{vi.advanceTimersByTime(8000);});
  expect(publish().disabled).toBe(false);
 });
});

it('says what is published before a video is chosen, and only then (T212)',async()=>{
 await start('YouTube');
 const note=()=>document.querySelector('.onece-multi-preview-note')?.textContent;
 const text='An image with an MP3 or WAV is turned into a video on the server. An original MP4, MOV or WebM is the file that gets published.';
 expect(note()).toBe(text);
 pick('audio',file('Beat.mp3','audio/mpeg'));pick('video',file('cover.png','image/png'));
 expect(note()).toBe(text);
 pick('video',file('clip.mp4','video/mp4'));measured(30);
 expect(note()).toBeUndefined();
 expect(notes()).toContain(original);
 // Replacing the audio of a video stays off.
 press('Replace audio');
 expect(publish().disabled).toBe(true);
 expect(document.body.textContent).not.toMatch(/remain previews|publishing is unavailable/);
});

it('an image with audio still sends the audio and the drawn cover, to both formats',async()=>{
 await start('YouTube');
 press('YouTube formats');press('Standard 16:9');
 pick('audio',file('Beat.mp3','audio/mpeg'));
 expect(publish().disabled).toBe(true);
 pick('video',file('cover.png','image/png'));
 expect(publish().disabled).toBe(false);
 expect(notes()).not.toContain(original);
 expect(document.querySelector('video[data-video-length]')).toBeNull();
 await act(async()=>{fireEvent.click(publish());});
 await waitFor(()=>expect(publish().textContent).toBe('Submitted'));
 expect(posts.slice(0,2).map(post=>[post.body.kind,post.body.name])).toEqual([['audio','Beat.mp3'],['cover','frame.png']]);
 const {requestId,...job}=jobs()[0];
 expect(requestId).toBeTruthy();
 expect(job).toEqual({title:'Loop',description:'',hashtags:'#shorts #music',privacy:'private',audioFileId:41,coverFileId:42,
  targets:[{platform:'youtube',variant:'shorts'},{platform:'youtube',variant:'standard'}]});
});