// T195: Destinations names the connected Instagram account, like TikTok does.
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import MultiPlatformUploadV2 from '../../src/multi-platform-upload-v2';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it.each([
 ['the @username when connected',{connected:true,username:'demo.producer'},'Instagram@demo.producer','Disconnect'],
 ['"Connected" when the username is missing',{connected:true,username:null},'InstagramConnected','Disconnect'],
 ['"Not connected" when signed out',{connected:false,username:null},'InstagramNot connected','Connect'],
])('shows %s',async(_,instagram,label,action)=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({available:true,connected:true,channelTitle:'demo',jobs:[],
  instagram:{available:true,publishingEnabled:true,...instagram}}),{status:200,headers:{'Content-Type':'application/json'}})));
 render(<MultiPlatformUploadV2 userId={7} active initialAudio={null} initialTitle="" onBack={()=>{}}/>);
 fireEvent.click(screen.getByRole('button',{name:/^Destinations/}));
 const row=()=>[...document.querySelectorAll('.onece-multi-destination-row')].find(x=>x.textContent?.includes('Instagram'))!;
 await waitFor(()=>expect(row().querySelector('.onece-multi-destination-label')?.textContent).toBe(label));
 expect(row().querySelector('.onece-multi-destination-account')?.textContent).toBe(action);
 const youtube=[...document.querySelectorAll('.onece-multi-destination-row')].find(x=>x.textContent?.includes('YouTube'))!;
 expect(youtube.querySelector('.onece-multi-destination-label')?.textContent).toBe('YouTubeConnected');
});
