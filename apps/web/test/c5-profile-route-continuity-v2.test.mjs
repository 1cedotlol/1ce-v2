import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
const main=read('main.tsx');
const workspace=read('workspace-v1.tsx');
const profile=read('public-profile-v2.tsx');
const cache=read('project-cover-cache-v2.ts');

test('all /app routes and /u profiles reuse one route component, no route-level Workspace remount',()=>{
 for(const path of ['/app/library','/app/discover','/app/upload','/app/settings','/app/profile','/app/profile/edit','/u/:id'])
  assert.ok(main.includes(`<Route path="${path}" element={<WorkspaceRoute/>}/>`),path);
 assert.match(main,/function WorkspaceRoute\(\)/);
 assert.match(main,/useLocation\(\)/);
 assert.match(main,/const publicProfile=location\.pathname\.startsWith\('\/u\/'\)/);
 assert.match(main,/return <WorkspaceV2 user=\{session\.viewer\} profileId=\{publicProfile\?id:undefined\} initialTheme=\{session\.theme\}\/>/);
 assert.doesNotMatch(main,/function PublicUserPage\(/);
 assert.doesNotMatch(main,/function ProtectedLibrary\(/);
});

test('recent profile views are bounded, target isolated, and revalidate when revisited',()=>{
 assert.match(workspace,/const activeProfileKey=view==='profile'\?\(profileId\?'public:'\+profileId:'own'\):null/);
 assert.match(workspace,/\.slice\(-3\)/);
 assert.match(workspace,/setRecentProfiles\(activeProfileKey\?\[activeProfileKey\]:\[\]\)/);
 assert.match(workspace,/key=\{String\(account\?\.id\|\|'anonymous'\)\+':'\+profileKey\}/);
 assert.match(workspace,/active=\{activeProfileKey===profileKey&&!profilePackVisible&&!profileMissing\}/);
 assert.match(profile,/\[active,requestKey,refreshRevision\]/);
 assert.match(profile,/lastVerifiedProfileKey\.current===requestKey/);
 assert.match(profile,/if\(!active\)return null;/);
 assert.match(profile,/controller\.abort\(\)/);
});
