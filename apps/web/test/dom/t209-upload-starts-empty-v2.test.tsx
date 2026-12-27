// T209: 1CE Upload opens empty; only "Make video" on a beat brings its audio, segment and look.
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import MultiPlatformUploadV2 from '../../src/multi-platform-upload-v2';
import LibraryUploadV2 from '../../src/library-upload-v1';

const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const deleteDatabase=vi.fn(),open=vi.fn();
beforeEach(()=>{
 deleteDatabase.mockClear();open.mockClear();
 vi.stubGlobal('indexedDB',{deleteDatabase,open});
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo)=>String(input).includes('/api/public/audio/')?
  new Response(new Blob([new Uint8Array(8)],{type:'audio/mpeg'})):
  reply({available:true,connected:true,jobs:[]})));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

const mp4=(name='clip.mp4')=>new File([new Uint8Array(8)],name,{type:'video/mp4'});
const beat=()=>new File([new Uint8Array(8)],'Loop 140 F#m.mp3',{type:'audio/mpeg'});
const upload=(props:object={})=>render(<MultiPlatformUploadV2 userId={7} active initialAudio={null} initialTitle="" onBack={()=>{}} {...props}/>);
const pick=(kind:'video'|'audio',file:File)=>fireEvent.change(
 document.querySelector('.onece-multi-media-pickers input[accept*="'+kind+'"]')!,{target:{files:[file]}});
const names=()=>[...document.querySelectorAll('.onece-multi-file-button strong')].map(node=>node.textContent);
const drawn=()=>[...document.querySelectorAll<HTMLElement>('[data-element]')].map(node=>node.dataset.element);
const show=(name:string)=>screen.getByRole('checkbox',{name,hidden:true}) as HTMLInputElement;
const cover=()=>document.querySelector<HTMLElement>('[data-element="cover"]')!;
const loaded=(video:HTMLVideoElement,width:number,height:number)=>{
 Object.defineProperty(video,'videoWidth',{configurable:true,value:width});
 Object.defineProperty(video,'videoHeight',{configurable:true,value:height});
 fireEvent.loadedMetadata(video);
};

describe('1CE Upload opens empty',()=>{
 it('has no audio, media, template or element, and removes the old drafts without reading them',()=>{
  upload();
  expect(names()).toEqual(['Choose image or video','Choose audio']);
  expect(drawn()).toEqual([]);
  expect(screen.getByText('No media selected')).toBeTruthy();
  for(const name of ['Title','BPM and key','Waveform','Credits'])expect(show(name).checked).toBe(false);
  expect(screen.getByRole('radio',{name:'None',hidden:true}).getAttribute('aria-checked')).toBe('true');
  expect(deleteDatabase.mock.calls).toEqual([['onece-upload-draft-v2']]);
  expect(open).not.toHaveBeenCalled();
 });

 it('draws an element only after the user turns it on, and Reset goes back to empty',()=>{
  upload();
  pick('audio',beat());
  expect(drawn()).toEqual([]);
  fireEvent.click(show('Title'));
  expect(drawn()).toEqual(['title']);
  expect(document.querySelector('[data-element="title"]')!.textContent).toBe('Loop');
  fireEvent.click(screen.getByRole('button',{name:/Reset/,hidden:true}));
  expect(drawn()).toEqual([]);
 });

 it('does not publish an empty black video',async()=>{
  upload();
  pick('audio',beat());
  fireEvent.change(document.querySelector('.onece-multi-metadata input[maxlength="100"]')!,{target:{value:'Loop'}});
  fireEvent.click(screen.getByRole('button',{name:/^Destinations/}));
  fireEvent.click(document.querySelector('.onece-multi-destination-option')!);
  const publish=()=>screen.getByRole('button',{name:'Publish to YouTube'}) as HTMLButtonElement;
  expect(screen.getByText(/The video is still empty/)).toBeTruthy();
  expect(publish().disabled).toBe(true);
  fireEvent.click(show('Waveform'));
  await waitFor(()=>expect(publish().disabled).toBe(false));
  expect(screen.queryByText(/The video is still empty/)).toBeNull();
 });
});

describe('a chosen MP4',()=>{
 it('shows at once, whole and without darkening, in 9:16 and 16:9',()=>{
  upload();
  fireEvent.click(screen.getByRole('button',{name:/^Destinations/}));
  fireEvent.click(document.querySelector('.onece-multi-destination-option')!);
  fireEvent.click(screen.getByRole('button',{name:'YouTube formats'}));
  pick('video',mp4());
  // T211: one YouTube format per video, so each shape is seen in turn.
  fireEvent.click(screen.getByRole('button',{name:/Standard 16:9/}));
  expect(document.querySelector('.onece-multi-preview-frame.horizontal > video')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Shorts 9:16/}));
  expect(drawn()).toEqual(['cover']);
  expect(document.querySelector<HTMLElement>('.onece-video-dim')!.style.opacity).toBe('0');
  loaded(cover().querySelector('video')!,1080,1920);
  expect(parseFloat(cover().style.width)).toBeCloseTo(100);
  // A wide clip fits the width instead of being cropped; a very tall one fits the height.
  loaded(cover().querySelector('video')!,1920,1080);
  expect(parseFloat(cover().style.width)).toBeCloseTo(100);
  loaded(cover().querySelector('video')!,1080,2400);
  expect(parseFloat(cover().style.width)).toBeCloseTo(80);
 });

 it('starts centred even when the previous media was moved',()=>{
  upload();
  pick('video',mp4('first.mp4'));
  for(let i=0;i<3;i++)fireEvent.keyDown(cover(),{key:'ArrowDown',shiftKey:true});
  expect(cover().style.top).toBe('65%');
  pick('video',mp4('second.mp4'));
  expect(cover().style.top).toBe('50%');
 });

 it('shows a message in place of a file the browser cannot read, until another is chosen',()=>{
  upload();
  pick('video',mp4());
  fireEvent.error(cover().querySelector('video')!);
  expect(screen.getByRole('alert').textContent).toMatch(/cannot read this file/);
  expect(drawn()).toEqual([]);
  pick('video',mp4('other.mp4'));
  expect(screen.queryByRole('alert')).toBeNull();
  // Sound without a picture (codec not supported) counts as unreadable too.
  loaded(cover().querySelector('video')!,0,0);
  expect(screen.getByRole('alert').textContent).toMatch(/cannot read this file/);
 });
});

describe('"Make video" and the Home upload',()=>{
 const home=(state?:object,active=true)=><MemoryRouter initialEntries={[{pathname:'/app/upload',state}]}>
  <LibraryUploadV2 userId={7} active={active} onPackImport={()=>{}}/></MemoryRouter>;
 const loop={oneceVideo:{ownerId:7,audioFileId:3,title:'Night Drive',start:12,end:27}};

 it('keeps the loop audio, title and look, and is gone after Back',async()=>{
  render(home(loop));
  await waitFor(()=>expect(names()).toEqual(['Choose image or video','Night Drive.mp3']));
  expect(drawn()).toEqual(['title','wave']);
  for(const name of ['Title','BPM and key','Waveform','Credits'])expect(show(name).checked).toBe(true);
  fireEvent.click(document.querySelector('.onece-multi-back')??screen.getByRole('button',{name:/Back/}));
  fireEvent.click(await screen.findByRole('button',{name:/1CE Upload/}));
  await waitFor(()=>expect(names()).toEqual(['Choose image or video','Choose audio']));
  expect(drawn()).toEqual([]);
 });

 it('is gone after leaving for another page and coming back',async()=>{
  const view=render(home(loop));
  await waitFor(()=>expect(names()).toContain('Night Drive.mp3'));
  view.rerender(home(loop,false));
  view.rerender(home(loop,true));
  await waitFor(()=>expect(names()).toEqual(['Choose image or video','Choose audio']));
 });

 it('does not take the audio chosen on Home',async()=>{
  render(home());
  await act(async()=>{fireEvent.change(document.querySelector('input[type="file"][accept*="mp3"]')!,{target:{files:[beat()]}});});
  expect(document.querySelector('.library-upload-page, section')!.textContent).toMatch(/Loop 140/);
  fireEvent.click(await screen.findByRole('button',{name:/1CE Upload/}));
  await waitFor(()=>expect(document.querySelector('.onece-multi-upload:not([hidden])')).toBeTruthy());
  expect(names()).toEqual(['Choose image or video','Choose audio']);
 });
});
