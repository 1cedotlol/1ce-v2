// T211: limits, content types and phrases of a video published as it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import {originalVideoProblems} from '../src/original-video-v2.ts';
import {publishingFileType,uploadPublishingFile} from '../src/upload-file-v2.ts';
import {publishingErrorMessage} from '../src/publishing-api-v2.ts';

const clip=(name='clip.mp4',size=8)=>{const file=new File([new Uint8Array(8)],name);Object.defineProperty(file,'size',{value:size});return file;};
const to=(...names)=>({shorts:names.includes('shorts'),standard:names.includes('standard'),instagram:names.includes('instagram')});
const max=256*1024*1024;

test('the content type comes from the file name, up to 256 MB',()=>{
 for(const [name,type] of [['a.mp4','video/mp4'],['a.MOV','video/quicktime'],['a.b.webm','video/webm']])
  assert.equal(publishingFileType(clip(name,max),'video'),type);
 for(const file of [clip('a.mkv'),clip('mp4'),clip('a.mp4',0),clip('a.mp4',max+1)]){
  assert.throws(()=>publishingFileType(file,'video'),/MP4, MOV or WebM video up to 256 MB/);
  assert.deepEqual(originalVideoProblems(file,10,to('shorts')),['Use an MP4, MOV or WebM video up to 256 MB.']);
 }
 assert.throws(()=>publishingFileType(clip('a.mp4'),'audio'),/MP3\/WAV/);
});

test('each destination has its own length, with the limit itself accepted',()=>{
 const count=(seconds,...names)=>originalVideoProblems(clip(),seconds,to(...names)).length;
 assert.equal(count(180,'shorts','instagram'),0);
 assert.equal(count(180.5,'shorts','instagram'),2);
 assert.equal(count(180.5,'standard'),0);
 assert.equal(count(1200,'standard'),0);
 assert.match(originalVideoProblems(clip(),1200.5,to('standard'))[0],/20 minutes/);
 assert.equal(count(3,'instagram'),0);
 assert.match(originalVideoProblems(clip(),2.9,to('instagram'))[0],/at least 3 seconds/);
 assert.equal(count(1,'shorts'),0);
 // Not measured yet, or not readable in this browser: the server has the last word.
 for(const seconds of [null,NaN,Infinity])assert.equal(count(seconds,'shorts','instagram'),0);
});

test('the video goes up in the same three steps, as kind video',async()=>{
 const original=globalThis.fetch,calls=[],stages=[];
 globalThis.fetch=async(url,options)=>{calls.push({url,options});
  return calls.length===1?Response.json({id:21,uploadUrl:'https://fixture-account.r2.cloudflarestorage.com/signed'}):Response.json({ok:true,id:21});};
 try{
  assert.equal(await uploadPublishingFile('https://api.invalid',new File(['video'],'clip.mov'),'video',new AbortController().signal,stage=>stages.push(stage)),21);
  const {sha256,...body}=JSON.parse(calls[0].options.body);
  assert.match(sha256,/^[0-9a-f]{64}$/);
  assert.deepEqual(body,{kind:'video',name:'clip.mov',contentType:'video/quicktime',size:5});
  assert.equal(calls[1].options.headers['Content-Type'],'video/quicktime');
  assert.equal(calls[2].url,'https://api.invalid/api/library/files/21/complete');
  assert.equal(stages.at(-1),'Video ready.');
 }finally{globalThis.fetch=original;}
});

test('every new server code has its own phrase',()=>{
 const generic=publishingErrorMessage('unknown');
 for(const code of ['video_audio_replace_unavailable','video_with_separate_media','video_required','choose_one_youtube_format',
  'video_must_be_over_3_seconds','video_must_be_under_3_minutes','video_must_be_under_20_minutes','video_unreadable'])
  assert.notEqual(publishingErrorMessage(code),generic,code);
});