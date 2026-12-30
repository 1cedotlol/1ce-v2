// T225: since T223 the profile of an account that is not public answers 404. A
// project shared in private still names its author, and closing it never lands
// on that missing profile.
import React from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {BrowserRouter,useLocation} from 'react-router-dom';
import LibraryItemsV2 from '../../src/library-items-v2';
import DownloadGateDialogV2,{appDownloadGateV2} from '../../src/share-download-gate-v2';
import {ProjectCoverCacheProviderV2} from '../../src/project-cover-v2';
import {ProjectFlagsProviderV2} from '../../src/project-flags-v2';
import {ProjectMergeDragProviderV2} from '../../src/project-merge-drag-v2';

const VIEWER=3,OWNER=7,ID='11111111-1111-4111-8111-111111111111',TRACK='44444444-4444-4444-8444-444444444444';
type Kind='beat'|'pack';
let calls:string[]=[];
function serve(kind:Kind,owner:unknown,profile:unknown){
 const routes:Record<string,unknown>={
  '/api/library/files/items':{packs:[],beats:[]},'/api/public/mine':{saved:[],published:[]},
  ['/api/public/play/'+OWNER+'/'+kind+'/'+ID]:{project:{id:ID,kind,owner_id:OWNER,title:'Private Session',cover_file_id:null,...(owner===undefined?{}:{owner}),
   tracks:[{id:kind==='beat'?ID:TRACK,title:'Private Session',audio_file_id:201,owner_id:OWNER,cover_file_id:null}]}},
  ['/api/public/profile/'+OWNER]:profile
 };
 vi.stubGlobal('fetch',vi.fn(async(input:unknown)=>{
  const path=new URL(String(input)).pathname;calls.push(path);
  const body=routes[path];
  return new Response(JSON.stringify(body??{error:'Not found'}),{status:body?200:404,headers:{'Content-Type':'application/json'}});
 }));
}
const Where=()=><output data-testid="where">{useLocation().pathname}</output>;
const missing=vi.fn();
async function openShared(kind:Kind){
 window.history.replaceState(null,'','/u/'+OWNER+'?project='+kind+':'+ID);
 const tree=(props:object)=><BrowserRouter><ProjectCoverCacheProviderV2 viewerId={VIEWER}><ProjectFlagsProviderV2 viewerId={VIEWER}><ProjectMergeDragProviderV2 viewerId={VIEWER}>
  <Where/><LibraryItemsV2 userId={VIEWER} viewerName="@viewer" onUpload={()=>{}} active={false} profileRouteKey={String(OWNER)} onProfileMissing={missing} {...props}/>
 </ProjectMergeDragProviderV2></ProjectFlagsProviderV2></ProjectCoverCacheProviderV2></BrowserRouter>;
 const view=render(tree({}));
 await act(async()=>view.rerender(tree({openRequest:{ownerId:OWNER,kind,id:ID,nonce:1}})));
 await waitFor(()=>expect(screen.getAllByText('Private Session').length).toBeGreaterThan(0));
}
const where=()=>screen.getByTestId('where').textContent;

beforeEach(()=>{calls=[];missing.mockClear();});
afterEach(()=>{cleanup();vi.unstubAllGlobals();window.history.replaceState(null,'','/');});

it.each<[Kind,unknown,string]>([
 ['pack',{name:'Sample Owner',username:'sample.owner'},'@sample.owner'],
 ['pack',{name:'Sample Owner',username:null},'Sample Owner'],
 ['beat',{name:'Sample Owner',username:'sample.owner'},'@sample.owner'],
 ['beat',{name:'Sample Owner',username:null},'Sample Owner']
])('names the author of a private %s from the project itself',async(kind,owner,shown)=>{
 serve(kind,owner,undefined);
 await openShared(kind);
 expect(await screen.findByText(shown)).toBeTruthy();
});

it('shows no author when the account has neither name, and the API sends an older answer',async()=>{
 serve('pack',{name:null,username:null},undefined);
 await openShared('pack');
 expect(screen.queryByText(/null|undefined|^@/)).toBeNull();
 cleanup();
 serve('pack',undefined,{profile:{id:OWNER,name:'Listed Owner',username:'listed',links:[]}});
 await openShared('pack');
 expect(await screen.findByText('@listed')).toBeTruthy();
});

it.each<Kind>(['pack','beat'])('goes Home when a private %s closes and its owner has no profile',async kind=>{
 serve(kind,{name:'Sample Owner',username:null},undefined);
 await openShared(kind);
 await waitFor(()=>expect(missing).toHaveBeenLastCalledWith(true));
 if(kind==='pack')fireEvent.click(await screen.findByRole('button',{name:'Back to Home'}));
 else fireEvent.keyDown(document,{key:'Escape'});
 await waitFor(()=>expect(where()).toBe('/app/library'));
});

it('returns to the profile when the owner has one without a username',async()=>{
 serve('pack',{name:'Sample Owner',username:null},{profile:{id:OWNER,name:'Sample Owner',username:null,links:[]}});
 await openShared('pack');
 fireEvent.click(await screen.findByRole('button',{name:'Back to Profile'}));
 await waitFor(()=>expect(screen.queryByText('Private Session')).toBeNull());
 await act(async()=>{await new Promise(done=>setTimeout(done,50))});
 expect(where()).toBe('/u/'+OWNER);
 expect(missing).not.toHaveBeenCalledWith(true);
});

it('names the owner in the download request without asking for the profile',()=>{
 serve('pack',null,undefined);
 const project={ownerId:OWNER,kind:'pack' as const,projectId:ID};
 render(<DownloadGateDialogV2 gate={appDownloadGateV2(project,'contact',()=>{},'@viewer',{name:'Sample Owner',username:null})} onClose={()=>{}}/>);
 expect(screen.getByText(/^Sample Owner asks who is downloading/)).toBeTruthy();
 cleanup();
 render(<DownloadGateDialogV2 gate={appDownloadGateV2(project,'contact',()=>{},'@viewer',{name:null,username:null})} onClose={()=>{}}/>);
 expect(screen.getByText(/^The person who made this link asks/)).toBeTruthy();
 expect(calls).toEqual([]);
});
