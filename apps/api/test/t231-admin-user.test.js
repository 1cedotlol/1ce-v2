// T231: unit checks without a database. Routes run on PostgreSQL in scripts/t231-admin-accounts.mjs (CI).
import test from 'node:test';
import assert from 'node:assert/strict';
import {adminCursorV2,adminNextV2} from '../dist/admin-user.js';
import {stoppedKnownV2} from '../dist/admin-accounts.js';

const rows=(...micros)=>micros.map(value=>({micros:String(value)}));

test('a cursor is a date and a count, and nothing else is accepted',()=>{
 assert.deepEqual(adminCursorV2('1798765432100000.3'),{micros:'1798765432100000',skip:3});
 for(const bad of ['','5','1.','.1','-1.0','1.2.3','1.123456','12345678901234567.0',' 1.0','1.0\n','1.0;'])assert.equal(adminCursorV2(bad),null,bad);
});

test('the next page starts after the rows already shown with the same date',()=>{
 assert.equal(adminNextV2(rows(9,8),2,null),null,'no row beyond the page');
 assert.equal(adminNextV2(rows(9,8,7),2,null),'8.1');
 assert.equal(adminNextV2(rows(9,8,8,8),3,null),'8.2');
 assert.equal(adminNextV2(rows(8,8,8),2,{micros:'8',skip:2}),'8.4','a page in the middle of one date adds to the count');
 assert.equal(adminNextV2(rows(8,7,7),2,{micros:'8',skip:4}),'7.1','a new date starts over');
});

test('seven quiet days do not prove that someone stopped',()=>assert.deepEqual([7,30,90].map(stoppedKnownV2),[false,true,true]));
