import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {VideoEditorPanel,VideoTemplatePreview,emptyVideoLook,isVideoFrameEmpty,type VideoEditorState} from '../../src/video-editor-v2';
import {PrivateTemplatesProviderV2} from '../../src/private-templates-v2';

afterEach(cleanup);
const base:VideoEditorState={font:'script',beatName:'',bpm:'',musicalKey:'',credit:'',start:0,length:20,...emptyVideoLook};
const chosen:VideoEditorState={...base,art:{template:'piropo-logo',color:'auto',showTitle:true}};
const panel=(state:VideoEditorState,onChange=vi.fn(),onSelect=vi.fn())=>{
 render(<PrivateTemplatesProviderV2 value={['piropo-logo']}><VideoEditorPanel audioFile={null} audioUrl="" state={state} onChange={onChange} onPlayback={()=>{}} onWaveform={()=>{}} hasCover={false}
  selected={null} onSelect={onSelect} onClose={()=>{}} cover={null} keepSegment={false} videoStart={0} backgroundFile={null}
  onBackgroundFile={()=>{}} onFrontFile={()=>{}} opening={emptyVideoLook}/></PrivateTemplatesProviderV2>);
 return {onChange,onSelect};
};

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
 await waitFor(()=>expect(art.querySelector('canvas')).not.toBeNull());
 unmount();
 expect(container.querySelector('canvas')).toBeNull();
});
