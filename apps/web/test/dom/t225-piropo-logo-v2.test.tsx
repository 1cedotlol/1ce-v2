import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {VideoEditorPanel,VideoTemplatePreview,emptyVideoLook,isVideoFrameEmpty,type VideoEditorState} from '../../src/video-editor-v2';
import {PrivateTemplatesProviderV2} from '../../src/private-templates-v2';
import {clearVideoLogoMeshV2,loadVideoLogoMeshV2,videoLogoMeshStateV2} from '../../src/video-logo-mesh-v2';

// Not the artist's logo: one triangle, drawn twice.
const mesh={units:100,shapes:[{rings:[[0,-40,40,-40,20,40]],tris:[0,1,2]}],repeat:{shape:0,scale:1,x:-60,y:0}};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
let answer=()=>reply(mesh);
const asked=()=>vi.mocked(fetch).mock.calls.filter(([url])=>String(url).endsWith('/api/private-templates/piropo-logo'));
beforeEach(()=>{answer=()=>reply(mesh);vi.stubGlobal('fetch',vi.fn(async()=>answer()));});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const base:VideoEditorState={font:'script',beatName:'',bpm:'',musicalKey:'',credit:'',start:0,length:20,...emptyVideoLook};
const chosen:VideoEditorState={...base,art:{template:'piropo-logo',color:'auto',showTitle:true}};
const panel=(state:VideoEditorState,onChange=vi.fn(),onSelect=vi.fn())=>{
 render(<PrivateTemplatesProviderV2 value={['piropo-logo']}><VideoEditorPanel audioFile={null} audioUrl="" state={state} onChange={onChange} onPlayback={()=>{}} onWaveform={()=>{}} hasCover={false}
  selected={null} onSelect={onSelect} onClose={()=>{}} cover={null} keepSegment={false} videoStart={0} backgroundFile={null}
  onBackgroundFile={()=>{}} onFrontFile={()=>{}} opening={emptyVideoLook}/></PrivateTemplatesProviderV2>);
 return {onChange,onSelect};
};

it('T229: says when the logo did not load, and tries again',async()=>{
 answer=()=>reply({error:'Not found'},404);
 panel(base);
 expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load the Piropo logo. Try again");
 expect(document.querySelector('canvas')).toBeNull();
 answer=()=>reply(mesh);
 fireEvent.click(screen.getByRole('button',{name:'Try again'}));
 await waitFor(()=>expect(document.querySelector('.onece-video-art-logo canvas')).not.toBeNull(),{timeout:4000});
 expect(screen.queryByRole('alert')).toBeNull();
 expect(asked()).toHaveLength(2);
 expect(asked()[1][1]?.credentials).toBe('include');
 expect(asked()[1][1]?.cache).toBeUndefined();
});

it('T229: another account asks again and never gets the outlines kept in memory',async()=>{
 clearVideoLogoMeshV2();
 let late=(_:Response)=>{};
 vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(resolve=>{late=resolve;})));
 const first=loadVideoLogoMeshV2('piropo-logo').catch(()=>'dropped');
 clearVideoLogoMeshV2();
 late(reply(mesh));
 expect(await first).toBe('dropped');
 expect(videoLogoMeshStateV2('piropo-logo')).toBeNull();

 vi.stubGlobal('fetch',vi.fn(async()=>answer()));
 panel(base);
 await waitFor(()=>expect(document.querySelector('.onece-video-art-logo canvas')).not.toBeNull(),{timeout:4000});
 answer=()=>reply({error:'This template is not available for your account'},403);
 act(()=>clearVideoLogoMeshV2());
 expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load the Piropo logo.");
 expect(document.querySelector('.onece-video-art-logo canvas')).toBeNull();
 expect(asked()).toHaveLength(2);
 clearVideoLogoMeshV2();
});

it('T229: an account without access never asks for it',()=>{
 render(<VideoEditorPanel audioFile={null} audioUrl="" state={base} onChange={()=>{}} onPlayback={()=>{}} onWaveform={()=>{}} hasCover={false}
  selected={null} onSelect={()=>{}} onClose={()=>{}} cover={null} keepSegment={false} videoStart={0} backgroundFile={null}
  onBackgroundFile={()=>{}} onFrontFile={()=>{}} opening={emptyVideoLook}/>);
 expect(asked()).toHaveLength(0);
});

it('offers the Piropo logo first and picks it like any template',()=>{
 const {onChange,onSelect}=panel(base);
 const options=Array.from(screen.getByRole('radiogroup',{name:'Template'}).querySelectorAll('button'));
 expect(options[0].textContent).toBe('None');
 expect(options[1].getAttribute('aria-label')).toBe('Piropo logo, animated');
 fireEvent.click(options[1]);
 expect(onChange).toHaveBeenCalledWith({art:{template:'piropo-logo',color:'auto',showTitle:true}});
 expect(onSelect).toHaveBeenCalledWith('art');
});

it('has fixed colours: no palette and no title option',()=>{
 panel(chosen);
 expect(screen.getByRole('radio',{name:'Piropo logo, animated'}).getAttribute('aria-checked')).toBe('true');
 expect(screen.queryByRole('radiogroup',{name:'Template colour'})).toBeNull();
 expect(screen.queryByText('Title on the template')).toBeNull();
 expect((screen.getByRole('radio',{name:'Template'}) as HTMLButtonElement).disabled).toBe(false);
});

it('appears on the preview in its own proportions, even without other media',async()=>{
 expect(isVideoFrameEmpty(chosen,false,false)).toBe(false);
 const {container,unmount}=render(<VideoTemplatePreview state={chosen} coverUrl="" peaks={[]} progress={null} selected={null} onSelect={()=>{}} onLayout={()=>{}}/>);
 const art=container.querySelector<HTMLElement>('[data-element="art"]')!;
 expect(art.style.width).toBe('86%');
 expect(art.style.aspectRatio).toMatch(/^2\.4/);
 await waitFor(()=>expect(art.querySelector('canvas')).not.toBeNull(),{timeout:4000});
 unmount();
 expect(container.querySelector('canvas')).toBeNull();
});
