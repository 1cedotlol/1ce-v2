// T211: publishing the user's own video with its own sound.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve,basename} from 'node:path';
import {spawnSync} from 'node:child_process';
import {parsePublicationInput} from '../dist/publishing-jobs.js';
import {publicationRendererAvailable} from '../dist/publication-renderer.js';
import {checkVideoDuration,originalVideoOf,parseVideoInfo,preparePublicationVideo,videoArguments,videoNeedsConversion} from '../dist/publication-video.js';

const base={requestId:'11111111-1111-4111-8111-111111111111',title:'Fixture',description:'Beat',hashtags:'#producer',privacy:'private'};
const shorts={platform:'youtube',variant:'shorts'},standard={platform:'youtube',variant:'standard'};
const instagram={platform:'instagram',variant:'default'},tiktok={platform:'tiktok',variant:'default'};
const own={...base,videoFileId:7,videoAudio:'original',targets:[shorts]};

test('image and audio requests keep the exact fingerprint they had before videos',()=>{
 // Both values come from the code in main before T211. A new value would break retries of saved requests.
 const old={...base,audioFileId:1,coverFileId:2};
 const plain=parsePublicationInput({...old,targets:[shorts]});
 assert.equal(plain.fingerprint,'5726fd09f671fc73bf13819765d9e3e57a2bf91659ddec23d857b751a8693c4f');
 assert.equal(plain.videoFileId,null);assert.equal(plain.audioFileId,1);assert.equal(plain.coverFileId,2);
 assert.equal(parsePublicationInput({...old,instagramPublicConsent:true,targets:[standard,instagram]}).fingerprint,
  'f5dad84a1297a3a8045c6630332edc4362912beaa065cdebae0817826f265567');
 assert.equal(parsePublicationInput({...old,targets:[shorts,standard]}).draft.targets.length,2);
 for(const change of [{audioFileId:undefined},{coverFileId:undefined},{audioFileId:0}])
  assert.throws(()=>parsePublicationInput({...old,targets:[shorts],...change}),{code:'audio_and_cover_required'});
});

test('a video needs no image or audio and goes to YouTube, Instagram and TikTok together',()=>{
 const result=parsePublicationInput({...own,instagramPublicConsent:true,targets:[shorts,instagram,tiktok],
  tiktok:{connectionId:'22222222-2222-4222-8222-222222222222',consent:true}});
 assert.equal(result.videoFileId,7);assert.equal(result.audioFileId,7);assert.equal(result.coverFileId,7);
 assert.equal(result.draft.targets.length,3);
 assert.notEqual(parsePublicationInput(own).fingerprint,parsePublicationInput({...own,videoFileId:8}).fingerprint);
 // The same number as image and audio is another request.
 assert.notEqual(parsePublicationInput(own).fingerprint,parsePublicationInput({...base,targets:[shorts],audioFileId:7,coverFileId:7}).fingerprint);
});

test('replaced audio, mixed media and two YouTube formats are refused with a clear code',()=>{
 for(const [change,code] of [
  [{videoAudio:'replace'},'video_audio_replace_unavailable'],
  [{videoAudio:undefined},'video_audio_replace_unavailable'],
  [{videoAudio:'replace',audioFileId:1},'video_audio_replace_unavailable'],
  [{audioFileId:1},'video_with_separate_media'],
  [{coverFileId:2},'video_with_separate_media'],
  [{videoFileId:undefined},'video_required'],
  [{videoFileId:'7'},'video_required'],
  [{videoFileId:0},'video_required'],
  [{targets:[shorts,standard]},'choose_one_youtube_format']
 ])assert.throws(()=>parsePublicationInput({...own,...change}),{code,status:400},JSON.stringify(change));
});

test('workers read the video of the same owner only, and image and audio jobs never look for one',async()=>{
 const calls=[],db=rows=>({async query(sql,args){calls.push({sql,args});return{rows,rowCount:rows.length};}});
 assert.equal(await originalVideoOf(db([]),42,{audio_file_id:31,cover_file_id:32}),null);
 assert.equal(await originalVideoOf(db([]),42,{audio_file_id:null,cover_file_id:null}),null);
 assert.equal(calls.length,0);
 assert.deepEqual(await originalVideoOf(db([{object_key:'k.mp4',byte_size:'9',sha256:'a'}]),42,{audio_file_id:'7',cover_file_id:7}),{key:'k.mp4',bytes:9,sha:'a'});
 assert.deepEqual(calls[0].args,[42,'7']);assert.match(calls[0].sql,/content_type LIKE 'video\/%'/);
 await assert.rejects(originalVideoOf(db([]),42,{audio_file_id:7,cover_file_id:7}),{code:'source_media_missing'});
});

const report=(video,audio='aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s (default)',duration='00:00:30.50')=>
 `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'original.video':\n  Metadata:\n    comment         : Stream #0:9: Video: fake\n  Duration: ${duration}, start: 0.000000, bitrate: 5128 kb/s\n`+
 `  Stream #0:0[0x1](und): Video: ${video}\n`+(audio?`  Stream #0:1[0x2](und): Audio: ${audio}\n`:'')+'At least one output file must be specified\n';
const h264='h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1080x1920 [SAR 1:1 DAR 9:16], 5000 kb/s, 30 fps, 30 tbr, 15360 tbn (default)';
const iphone='hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67), 3840x2160, 52000 kb/s, 59.94 fps, 59.94 tbr, 600 tbn (default)';
const vp9='vp9 (Profile 0), yuv420p(tv, bt709), 1280x720, SAR 1:1 DAR 16:9, 30 fps, 30 tbr, 1k tbn (default)';

test('the report of a file gives its length, picture and sound',()=>{
 assert.deepEqual(parseVideoInfo(report(h264)),{duration:30.5,codec:'h264',pixels:'yuv420p',width:1080,height:1920,fps:30,kbps:5000,
  audio:{aacLc:true,rate:48000,channels:'stereo',kbps:128}});
 const phone=parseVideoInfo(report(iphone,'pcm_s16le (lpcm / 0x6D63706C), 44100 Hz, 1 channels, s16, 705 kb/s','01:02:03.04'));
 assert.equal(phone.duration,3723.04);assert.equal(phone.width,3840);assert.equal(phone.fps,59.94);assert.equal(phone.pixels,'yuv420p10le');
 assert.deepEqual(phone.audio,{aacLc:false,rate:44100,channels:'1 channels',kbps:705});
 assert.equal(parseVideoInfo(report(vp9,null)).audio,null);
 for(const text of ['',report(h264,undefined,'N/A'),"  Duration: 00:00:10.00, start: 0\n  Stream #0:0: Audio: mp3, 44100 Hz, stereo, fltp, 320 kb/s\n",
  "  Duration: 00:00:10.00, start: 0\n  Stream #0:0: Video: mjpeg, yuvj420p, 600x600, 90k tbr (attached pic)\n"])
  assert.throws(()=>parseVideoInfo(text),{code:'video_unreadable',status:422});
});

test('each destination keeps the length limits of today',()=>{
 for(const [duration,destination,code] of [[2.9,'tiktok','tiktok_duration_invalid'],[600.1,'tiktok','tiktok_duration_invalid'],
  [2.9,'reel','video_must_be_over_3_seconds'],[180.1,'reel','video_must_be_under_3_minutes'],[180.1,'shorts','video_must_be_under_3_minutes'],
  [1200.1,'standard','video_must_be_under_20_minutes']])
  assert.throws(()=>checkVideoDuration(duration,destination),{code,status:422},destination+duration);
 for(const [duration,destination] of [[3,'tiktok'],[600,'tiktok'],[3,'reel'],[180,'reel'],[1,'shorts'],[180,'shorts'],[1200,'standard']])
  assert.doesNotThrow(()=>checkVideoDuration(duration,destination));
});

test('the picture is converted only for a destination that does not take it',()=>{
 const all=['shorts','standard','reel','tiktok'],needs=(video,change={})=>all.filter(d=>videoNeedsConversion({...parseVideoInfo(report(video)),...change},d));
 assert.deepEqual(needs(h264),[]);
 assert.deepEqual(needs(iphone),['reel']);
 assert.deepEqual(needs(vp9),all);
 assert.deepEqual(needs(h264,{pixels:'yuv422p'}),all);
 assert.deepEqual(needs(h264,{kbps:26000}),['reel']);
 assert.deepEqual(needs(h264,{fps:15}),['reel','tiktok']);assert.deepEqual(needs(h264,{fps:120}),['reel','tiktok']);
 assert.deepEqual(needs(h264,{width:320,height:240}),['tiktok']);
});

test('the kept picture is copied, private data is dropped and big files keep their shape',()=>{
 const text=(video,destination,convert,audio)=>videoArguments(parseVideoInfo(report(video,audio)),destination,convert,'in','out').join(' ');
 const copy=text(h264,'shorts',false);
 assert.match(copy,/-c:v copy -c:a copy/);assert.match(copy,/-map_metadata -1 -map_chapters -1/);
 assert.match(copy,/-format_whitelist mov,matroska -i in -map 0:V:0 -map 0:a:0\?/);assert.match(copy,/-movflags \+faststart -f mp4 out$/);
 assert.match(text(iphone,'standard',false),/-c:v copy -tag:v hvc1/);
 assert.match(text(h264,'reel',false,'aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 256 kb/s'),/-c:a aac -b:a 128k -ar 48000 -ac 2/);
 assert.match(text(h264,'shorts',false,'aac (HE-AAC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 64 kb/s'),/-c:a aac -b:a 192k/);
 assert.doesNotMatch(text(h264,'shorts',false,null),/-c:a/);
 const converted=text(iphone,'reel',true);
 assert.match(converted,/scale=w='2\*round\(iw\*0\.500000\/2\)':h='2\*round\(ih\*0\.500000\/2\)'/);
 assert.match(converted,/-c:v libx264 .*-maxrate 20000k .*-pix_fmt yuv420p/);
 // A 20 minute conversion still fits under the 256 MiB limit.
 const long=videoArguments({...parseVideoInfo(report(vp9)),duration:1200},'standard',true,'in','out');
 const rate=Number(long[long.indexOf('-maxrate')+1].replace('k',''));
 assert.ok(rate>1000&&(rate+192)*1000/8*1200<256*1024*1024);
});

test('real FFmpeg publishes phone and web videos with their own sound',{skip:!publicationRendererAvailable()},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'onece-video-test-')),signal=new AbortController().signal;
 const ffmpeg=(...args)=>spawnSync(process.env.FFMPEG_PATH||'ffmpeg',['-hide_banner','-nostdin',...args],{encoding:'utf8',windowsHide:true,maxBuffer:1<<24});
 const make=(name,size,seconds,...codec)=>{
  const path=join(dir,name),run=ffmpeg('-loglevel','error','-y','-f','lavfi','-i',`testsrc=size=${size}:rate=30:duration=${seconds}`,
   '-f','lavfi','-i',`sine=frequency=440:duration=${seconds}`,...codec,path);
  assert.equal(run.status,0,run.stderr);return path;
 };
 const about=path=>ffmpeg('-i',path).stderr;
 const packets=(path,stream)=>{const run=ffmpeg('-loglevel','error','-i',path,'-map',stream,'-c','copy','-f','framemd5','-');
  assert.equal(run.status,0,run.stderr);return run.stdout.split('\n').filter(line=>/^\d/.test(line)).map(line=>line.split(',').at(-1).trim());};
 let count=0;
 const prepare=async(input,destination)=>{const output=join(dir,`out-${++count}.mp4`);await preparePublicationVideo({input,output,destination,signal});return output;};
 const h264Args=['-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p'];
 try{
  const mp4=make('phone.mp4','720x1280',4,...h264Args,'-c:a','aac','-ar','48000','-b:a','96k',
   '-metadata','location=+52.2297+021.0122/','-metadata','comment=private-note');
  assert.match(about(mp4),/52\.2297/);
  for(const destination of ['shorts','standard','reel','tiktok']){
   const output=await prepare(mp4,destination),info=about(output);
   assert.deepEqual(packets(output,'0:v'),packets(mp4,'0:v'),destination+' picture is the original one');
   assert.doesNotMatch(info,/52\.2297|private-note/);assert.match(info,/Audio: aac/);assert.match(info,/720x1280/);
   const bytes=await readFile(output);assert.ok(bytes.indexOf('moov')<bytes.indexOf('mdat'),'The index comes first');
  }
  assert.deepEqual(packets(await prepare(mp4,'standard'),'0:a'),packets(mp4,'0:a'),'Its own sound is not touched');

  // A phone stores a vertical video lying down, with a mark to turn it.
  const turned=join(dir,'turned.mov'),turn=ffmpeg('-loglevel','error','-y','-display_rotation','90','-i',
   make('lying.mp4','640x360',4,...h264Args,'-c:a','aac'),'-c','copy',turned);
  assert.equal(turn.status,0,turn.stderr);
  assert.match(about(await prepare(turned,'shorts')),/rotation of (?:-)?90/);

  const mov=await prepare(make('camera.mov','640x360',4,...h264Args,'-c:a','pcm_s16le'),'standard');
  assert.match(about(mov),/Video: h264/);assert.match(about(mov),/Audio: aac/);

  const webm=make('web.webm','320x240',4,'-c:v','libvpx','-deadline','realtime','-cpu-used','8','-c:a','libopus');
  const converted=about(await prepare(webm,'tiktok'));
  assert.match(converted,/Video: h264/);assert.match(converted,/Audio: aac/);assert.match(converted,/480x360/);

  const silent=about(await prepare(make('silent.mp4','640x360',4,...h264Args,'-an'),'reel'));
  assert.match(silent,/Video: h264/);assert.doesNotMatch(silent,/Audio:/);

  const short=make('short.mp4','640x360',2,...h264Args,'-c:a','aac');
  await assert.rejects(prepare(short,'tiktok'),{code:'tiktok_duration_invalid'});
  await assert.rejects(prepare(short,'reel'),{code:'video_must_be_over_3_seconds'});
  await assert.doesNotReject(prepare(short,'shorts'));
  const long=join(dir,'long.mp4');
  assert.equal(ffmpeg('-loglevel','error','-y','-f','lavfi','-i','color=size=64x64:rate=1:duration=181',...h264Args,long).status,0);
  await assert.rejects(prepare(long,'shorts'),{code:'video_must_be_under_3_minutes'});
  await assert.rejects(prepare(join(import.meta.dirname,'..','package.json'),'shorts'),{code:'video_unreadable'});
 }finally{if(dirname(resolve(dir))===resolve(tmpdir())&&basename(dir).startsWith('onece-video-test-'))await rm(dir,{recursive:true,force:true});}
});
