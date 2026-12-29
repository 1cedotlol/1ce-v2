// T192: opening Destinations must not scroll the page (on phones the menu ended up off screen).
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import MultiPlatformUploadV2 from '../../src/multi-platform-upload-v2';

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

it('focuses the first destination without scrolling the page',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({available:true,connected:true,channelTitle:'demo',jobs:[]}),{status:200,headers:{'Content-Type':'application/json'}})));
 const focus=vi.spyOn(HTMLElement.prototype,'focus');
 render(<MultiPlatformUploadV2 userId={7} active initialAudio={null} initialTitle="" onBack={()=>{}}/>);
 fireEvent.click(screen.getByRole('button',{name:/^Destinations/}));
 await waitFor(()=>expect(document.activeElement?.className).toContain('onece-multi-destination-option'));
 const calls=focus.mock.calls.filter((_,i)=>(focus.mock.contexts[i] as HTMLElement).className.includes('onece-multi-destination-option'));
 expect(calls).toEqual([[{preventScroll:true}]]);
});
