import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8');
const readAdmin=path=>readFileSync(new URL('../../admin/'+path,import.meta.url),'utf8');
const register=read('register-v2.tsx'),main=read('main.tsx');
const settings=read('account-settings-v2.tsx'),bell=read('notifications-bell-v2.tsx'),legal=read('legal.tsx');
const admin=readAdmin('src/admin.tsx'),adminUsers=readAdmin('src/users.tsx'),adminInvite=readAdmin('src/invite-messages.tsx');

test('invite codes: /register reads ?invite= and shows the approved screen only when the server says so',()=>{
 assert.match(register,/new URLSearchParams\(window\.location\.search\)\.get\('invite'\)/);
 assert.match(register,/setStatus\(data\.approved===true\?'approved':'sent'\)/);
 assert.match(register,/You're in\./);
 assert.match(legal,/invite code, access is given at once/);
});

test('the admin panel is its own site, checked by the server, opened from the owner bell',()=>{
 assert.match(admin,/fetch\(api\+'\/api\/admin\/me'/);
 assert.match(admin,/if\(state==='no'\)return <div className="ad"><HeaderV2\/><main className="ad-main ad-gate">/);
 for(const path of ['/api/admin/beta-requests?status=','/api/admin/beta-requests/'])assert.ok(admin.includes(path),path);
 for(const path of ['/api/admin/users?','/api/admin/beta-accounts','/api/admin/beta-accounts/','/api/admin/invite-codes/'])assert.ok(adminUsers.includes(path),path);
 assert.match(adminInvite,/No e-mail was sent\. \{one\?'Copy this message and send it yourself:'/);
 assert.doesNotMatch(admin,/react-router/);
 const vercel=JSON.parse(readAdmin('vercel.json'));
 const headers=Object.fromEntries(vercel.headers[0].headers.map(item=>[item.key,item.value]));
 assert.match(headers['Content-Security-Policy'],/script-src 'self';/);
 assert.match(headers['Content-Security-Policy'],/frame-ancestors 'none'/);
 assert.equal(headers['X-Robots-Tag'],'noindex, nofollow');
 assert.match(bell,/item\.event==='beta-request'/);
 assert.match(bell,/href=\{adminUrl\+'\/'\} target="_blank" rel="noopener noreferrer"/);
});
