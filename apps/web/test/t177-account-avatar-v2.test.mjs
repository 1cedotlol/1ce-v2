import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('the account photo stays fully opaque outside edit mode',()=>{
 const css=readFileSync(new URL('../src/account-settings-v2.css',import.meta.url),'utf8');
 assert.match(css,/\.onece-account-settings \.onece-account-avatar:disabled\{opacity:1\}/);
});
