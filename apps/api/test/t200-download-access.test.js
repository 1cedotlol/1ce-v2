// T200: the options, the form and the refusals that need no database. The full
// flow runs on a real PostgreSQL in scripts/t200-download-access.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {authorizeShareDownloadV2,createShareContactV2,deleteOwnShareContactV2,downloadAccessOptionsV2,isDownloadAccessV2,parseShareContactV2} from '../dist/share-download-access.js';

const none={async query(){throw Error('no query expected');}};
const empty={async query(){return {rows:[],rowCount:0};}};
const project={ownerId:7,kind:'beat',projectId:'bbf80bde-7b6a-4b18-8b1f-4e52eb98f776'};
const body={name:'Nina',email:'nina@example.com',accepted:true};

test('only free is offered until the server switch is on; a stored mode stays',()=>{
 assert.deepEqual(downloadAccessOptionsV2('free',{}),['free']);
 assert.deepEqual(downloadAccessOptionsV2('free',{SHARE_DOWNLOAD_ACCESS:'true'}),['free']);
 assert.deepEqual(downloadAccessOptionsV2('account',{}),['free','account']);
 assert.deepEqual(downloadAccessOptionsV2('free',{SHARE_DOWNLOAD_ACCESS:'on'}),['free','contact','account']);
 for(const value of ['none','',null,undefined,1])assert.equal(isDownloadAccessV2(value),false);
});

test('free links and the owner need no lookup; others are refused with the mode',async()=>{
 assert.deepEqual(await authorizeShareDownloadV2(none,{...project,access:'free'},null,null),{ok:true,contactId:null});
 for(const access of ['contact','account'])assert.equal((await authorizeShareDownloadV2(none,{...project,access},7,null)).ok,true);
 assert.equal((await authorizeShareDownloadV2(none,{...project,access:'account'},9,null)).ok,true);
 for(const [access,viewer,key] of [['contact',null,null],['contact',null,"' OR 1=1"],['contact',9,'z'.repeat(43)],['account',null,'z'.repeat(43)]]){
  const out=await authorizeShareDownloadV2(empty,{...project,access},viewer,key);
  assert.equal(out.ok,false);assert.equal(out.refusal.status,403);assert.equal(out.refusal.data.downloadAccess,access);
 }
});

test('the form keeps one clean line, a plausible e-mail and an explicit yes',()=>{
 assert.deepEqual(parseShareContactV2({...body,name:' Nina\n\tRay ',email:' NINA@Example.com '}),{ok:true,name:'Nina Ray',email:'nina@example.com'});
 for(const bad of [null,{},{...body,name:''},{...body,name:'x'.repeat(81)},{...body,email:'nina@'},{...body,email:'a'.repeat(65)+'@example.com'},{...body,accepted:1}])
  assert.equal(parseShareContactV2(bad).ok,false);
});

test('the wrong mode and an invalid form never reach the database',async()=>{
 const limits={visitor:'v',link:'l'};
 for(const access of ['free','account'])assert.equal((await createShareContactV2(none,{...project,access,tokenHash:null},limits,body)).status,409);
 assert.equal((await createShareContactV2(none,{...project,access:'contact',tokenHash:null},limits,{...body,email:'x'})).status,400);
 for(const value of [null,{},{key:1},{key:'short'}])assert.deepEqual(await deleteOwnShareContactV2(none,value),{status:200,data:{ok:true}});
});
