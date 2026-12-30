// T223: the parts of the login limit that need no database. The whole flow, the 404s
// and the alerts run against PostgreSQL in scripts/t223-login-hardening.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {admitPasswordGuessV2,knownBrowserCookieV2,knownBrowserV2,loginLimitsV2} from '../dist/login-guard.js';
import {passwordWorkPolicy} from '../dist/login-admission.js';
import {noteFailedLoginV2} from '../dist/login-alerts.js';

const DAY=86_400_000,now=Date.UTC(2027,0,1);
const env={GOOGLE_CLIENT_ID:'t223',GOOGLE_CLIENT_SECRET:'t223-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t223.invalid/cb',WEB_ORIGIN:'https://web.t223.invalid'};
const before=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
test.beforeEach(()=>{Object.assign(process.env,env);});
test.after(()=>{for(const [key,value] of Object.entries(before))if(value===undefined)delete process.env[key];else process.env[key]=value;});
const valueOf=cookie=>/^onece_v2_browser=([^;]+); HttpOnly; Secure;/.exec(cookie)[1];

test('the known-browser cookie works for its own account, until it expires, and only as signed',()=>{
 const value=valueOf(knownBrowserCookieV2(undefined,42,now)),[expires,signature]=value.split('.');
 assert.equal(knownBrowserV2(value,42,now),true);
 assert.equal(knownBrowserV2(value,42,now+179*DAY),true);
 assert.equal(knownBrowserV2(value,42,now+180*DAY),false,'expired');
 assert.equal(knownBrowserV2(value,43,now),false,'another account');
 assert.equal(knownBrowserV2((Number(expires)+1)+'.'+signature,42,now),false,'a longer life than signed');
 for(const forged of [undefined,'','x',expires+'.',expires+'.'+'A'.repeat(43),value+'A'])assert.equal(knownBrowserV2(forged,42,now),false);
 process.env.GOOGLE_CLIENT_SECRET='another-client-secret-not-real';
 assert.equal(knownBrowserV2(value,42,now),false,'another server secret');
});
test('the cookie is renewed only in the second half of its life, and never issued without a server secret',()=>{
 const value=valueOf(knownBrowserCookieV2(undefined,42,now));
 assert.equal(knownBrowserCookieV2(value,42,now+89*DAY),null);
 assert.notEqual(valueOf(knownBrowserCookieV2(value,42,now+91*DAY)),value);
 process.env.GOOGLE_CLIENT_SECRET='short';
 assert.equal(knownBrowserCookieV2(undefined,42,now),null);
 assert.equal(knownBrowserV2(value,42,now),false);
});
test('one address alone reaches neither the ceiling of an account nor the shared budget',()=>{
 const {source,origin,account}=loginLimitsV2;
 // The windows that fit in one account window, plus the rest of one already open.
 assert.ok(origin.limit*(account.minutes/origin.minutes)+origin.limit-1<account.limit);
 assert.ok(source.limit<passwordWorkPolicy.burst);
});
test('past the limit a guess is refused by a read alone, with the longest wait',async()=>{
 const calls=[],waits={'login-source':0,'login-origin':700,'login-account':90};
 const db={async query(sql,args){calls.push(sql);const wait=waits[args[0]];return {rowCount:1,rows:[{hits:wait?1000:0,wait}]};}};
 assert.deepEqual(await admitPasswordGuessV2(db,{email:'a@b.invalid',ip:'192.0.2.1',knownUserId:null}),{ok:false,reason:'limited',retryAfter:700});
 assert.ok(calls.length===3&&calls.every(sql=>sql.startsWith('SELECT hits,ceil(')));
});
test('an alert that cannot be written never breaks the login answer',async t=>{
 const logged=t.mock.method(console,'error',()=>{});
 await noteFailedLoginV2({async query(){throw Error('down');},async connect(){throw Error('down');}},42);
 assert.equal(logged.mock.callCount(),1);
});
