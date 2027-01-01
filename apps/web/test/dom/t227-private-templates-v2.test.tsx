// T227: artist templates are offered only to accounts listed by GET /auth/me.
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import BulkVisualDialogV2 from '../../src/bulk-visual-dialog-v2';
import MultiPlatformUploadV2 from '../../src/multi-platform-upload-v2';
import {PrivateTemplatesProviderV2,canChooseTemplateV2,usePrivateTemplatesV2,withAllowedVideoArtV2} from '../../src/private-templates-v2';
import ProjectCoverV2,{ProjectCoverCacheProviderV2} from '../../src/project-cover-v2';
import ProjectEditDialogV2 from '../../src/project-edit-dialog-v2';
import type {LibraryBeatV2} from '../../src/project-read-v2';

const both=['edu-cd-piropo','piropo-logo'];
const saved={color:'auto',template:'edu-cd-piropo',showTitle:true};
const reply=(body:unknown)=>new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}});
beforeEach(()=>{
 vi.stubGlobal('indexedDB',{deleteDatabase:vi.fn(),open:vi.fn()});
 vi.stubGlobal('fetch',vi.fn(async()=>reply({available:true,connected:true,jobs:[]})));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const as=(value:unknown,node:React.ReactNode)=><MemoryRouter><PrivateTemplatesProviderV2 value={value}><ProjectCoverCacheProviderV2 viewerId={7}>{node}</ProjectCoverCacheProviderV2></PrivateTemplatesProviderV2></MemoryRouter>;
const noAccess:[string,unknown][]=[['an empty list',[]],['a missing field',undefined],['a malformed field','edu-cd-piropo']];

const beat=(id:string,cover_style:unknown=null)=>({id,title:'Beat '+id,cover_file_id:null,cover_style} as unknown as LibraryBeatV2);
const edit=(cover_style:unknown=null)=><ProjectEditDialogV2 project={{kind:'beat',id:'a',title:'Beat a',cover_file_id:null,cover_style}} userId={7} onClose={()=>{}} onSaved={()=>{}}/>;
const bulk=()=><BulkVisualDialogV2 beats={[beat('a'),beat('b')]} userId={7} onClose={()=>{}} onSaved={()=>{}} onDone={()=>{}}/>;
const covers=()=>within(screen.getByRole('group',{name:'Cover templates'})).getAllByRole('button').map(button=>button.textContent);

describe.each([['Edit',edit],['bulk edit',bulk]] as const)('%s window',(_,dialog)=>{
 it('offers the Piropo cover to the account that has it',()=>{
  render(as(both,dialog()));
  expect(covers()).toHaveLength(26);
  // T230: first of the list; the others keep their order.
  expect(covers().slice(0,3)).toEqual(['Piropo','Light ring','Crystal']);
  expect(screen.getByText('26 options')).toBeTruthy();
 });
 it.each(noAccess)('hides it with %s',(_name,value)=>{
  render(as(value,dialog()));
  expect(covers()).toHaveLength(25);
  expect(covers()).not.toContain('Piropo');
  expect(screen.getByText('25 options')).toBeTruthy();
 });
});

it('still shows a saved Piropo cover to anyone, also in the Edit preview',()=>{
 const {container}=render(as(undefined,<ProjectCoverV2 ownerId={9} fileId={null} title="Beat" className="c" coverStyle={saved} kind="beat" projectId="a"/>));
 expect(container.querySelector('[data-tpl="edu-cd-piropo"]')).not.toBeNull();
 cleanup();
 render(as([],edit(saved)));
 expect(document.querySelector('.v2-edit-art [data-tpl="edu-cd-piropo"]')).not.toBeNull();
});

it('keeps the Piropo cover of a project that has it when an account without access changes the color',async()=>{
 render(as([],edit(saved)));
 const piropo=within(screen.getByRole('group',{name:'Cover templates'})).getByRole('button',{name:'Piropo'});
 expect(piropo.getAttribute('aria-pressed')).toBe('true');
 expect(covers()).toHaveLength(26);
 expect(covers()[0]).toBe('Light ring');
 // Trying another choice does not lose the way back.
 fireEvent.click(screen.getByRole('button',{name:'None (logo)'}));
 fireEvent.click(piropo);
 fireEvent.click(screen.getByRole('button',{name:'Plum'}));
 fireEvent.click(screen.getByRole('button',{name:'Save'}));
 await waitFor(()=>expect(vi.mocked(fetch).mock.calls.filter(([,init])=>init?.method==='PATCH').map(([,init])=>JSON.parse(String(init!.body))))
  .toEqual([{coverStyle:{...saved,color:'plum'}}]));
});

describe('9:16 video editor',()=>{
 const upload=<MultiPlatformUploadV2 userId={7} active initialAudio={null} initialTitle="" onBack={()=>{}}/>;
 const option=(name:string)=>screen.queryByRole('radio',{name,hidden:true});
 const art=()=>document.querySelector('[data-element="art"]');
 it('offers both templates only with access',()=>{
  const {rerender}=render(as(both,upload));
  expect(option('Piropo logo, animated')).not.toBeNull();
  expect(option('Piropo')).not.toBeNull();
  expect(within(screen.getByRole('radiogroup',{name:'Template',hidden:true})).getAllByRole('radio',{hidden:true}).slice(0,4).map(item=>item.getAttribute('aria-label')??item.textContent))
   .toEqual(['None','Piropo logo, animated','Piropo','Light ring, animated']);
  rerender(as([],upload));
  expect(option('Piropo logo, animated')).toBeNull();
  expect(option('Piropo')).toBeNull();
 });
 it.each(['Piropo logo, animated','Piropo'])('takes "%s" back to None when the account has no access',async name=>{
  const {rerender}=render(as(both,upload));
  fireEvent.click(option(name)!);
  await waitFor(()=>expect(art()).not.toBeNull());
  await act(async()=>rerender(as(undefined,upload)));
  expect(art()).toBeNull();
  expect(option('None')!.getAttribute('aria-checked')).toBe('true');
 });
});

it('cleans only the private templates of a video state',()=>{
 const state=(template:string|null)=>({start:3,art:{template,color:'auto',showTitle:true}});
 for(const id of both){
  expect(withAllowedVideoArtV2(state(id),[])).toEqual(state(null));
  const kept=state(id);
  expect(withAllowedVideoArtV2(kept,both)).toBe(kept);
 }
 for(const same of [state(null),state('boss-cd-fosco'),{start:1}])expect(withAllowedVideoArtV2(same,[])).toBe(same);
 expect(canChooseTemplateV2('edu-cd-piropo',['piropo-logo'])).toBe(false);
});

it('keeps the same list while a refreshed account has the same access',()=>{
 const seen:unknown[]=[];
 const Probe=()=>{seen.push(usePrivateTemplatesV2());return null;};
 const {rerender}=render(as([...both],<Probe/>));
 rerender(as([...both],<Probe/>));
 expect(seen.length).toBeGreaterThan(1);
 expect(new Set(seen).size).toBe(1);
});
