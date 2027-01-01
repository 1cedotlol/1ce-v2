import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
const legal=read('apps/web/src/legal.tsx').replace(/\s+/g,' ');
const constant=(path,name)=>Number(new RegExp(name+' ?= ?(\\d+)').exec(read(path))?.[1]);

test('the privacy policy tells visitors what the owner sees, with the periods the server uses',()=>{
 const days=constant('apps/api/src/share-listens.ts','SHARE_VISIT_RETENTION_DAYS_V2');
 const months=constant('apps/api/src/share-download-access.ts','SHARE_CONTACT_RETENTION_MONTHS_V2');
 assert.ok(days>0&&months>0);
 assert.ok(legal.includes('removed after '+days+' days, and only the totals remain'));
 assert.ok(legal.includes('deleted after '+months+' months, or earlier if you or the person who made the link delete them'));
 assert.match(legal,/gone within 28 days after that/);
 const backup=constant('ops/media-backup/backup.mjs','KEEP_DELETED_DAYS');
 assert.ok(legal.includes('permanently deleted stay in a private backup for about '+backup+' days, and are then removed'));
 assert.match(legal,/choose “Delete my details” on the page of that link/);
});
