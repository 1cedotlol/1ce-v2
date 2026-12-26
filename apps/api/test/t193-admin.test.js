// T193: unit checks without a database. Routes run on PostgreSQL in scripts/t193-admin.mjs (CI).
import test from 'node:test';
import assert from 'node:assert/strict';
import {base32V2,totpAtV2,matchTotpV2,normalizeRecoveryCodeV2,secondStepRefusalV2} from '../dist/admin-two-factor.js';
import {containsPatternV2} from '../dist/admin-panel.js';

const secret=base32V2(Buffer.from('12345678901234567890'));

test('codes match the RFC 6238 SHA-1 vectors',()=>{
 assert.equal(secret,'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
 for(const [seconds,code] of [[59,'287082'],[1111111109,'081804'],[1111111111,'050471'],[1234567890,'005924'],[2000000000,'279037'],[20000000000,'353130']])
  assert.equal(totpAtV2(secret,Math.floor(seconds/30)),code);
});

test('a code is accepted one step around now and nowhere else',()=>{
 const now=1234567890_000,step=Math.floor(now/30000);
 for(const near of [-1,0,1])assert.equal(matchTotpV2(secret,totpAtV2(secret,step+near),now),step+near);
 for(const far of [-2,2])assert.equal(matchTotpV2(secret,totpAtV2(secret,step+far),now),null);
 for(const bad of ['','12345','1234567','abcdef','٠٠٥٩٢٤'])assert.equal(matchTotpV2(secret,bad,now),null);
});

test('recovery codes accept what people type',()=>{
 assert.equal(normalizeRecoveryCodeV2(' abcde-fgh23 '),'ABCDEFGH23');
 for(const bad of ['','123456','ABCDE-FGH2','ABCDE-FGH20','ABCDE-FGHI2'])assert.equal(normalizeRecoveryCodeV2(bad),null,bad);
});

test('the second step blocks once enabled, and setup is forced only when required',()=>{
 const state=(enabled,verified,required)=>secondStepRefusalV2({enabled,verified,required,recoveryCodesLeft:0})?.code??null;
 assert.equal(state(false,false,false),null);
 assert.equal(state(false,false,true),'two_factor_setup_required');
 assert.equal(state(true,false,false),'two_factor_required');
 assert.equal(state(true,false,true),'two_factor_required');
 assert.equal(state(true,true,true),null);
});

test('search text is literal',()=>assert.equal(containsPatternV2('a_b%c\\'),'%a\\_b\\%c\\\\%'));
