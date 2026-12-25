import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css=readFileSync(new URL('../src/video-editor-v2.css',import.meta.url),'utf8');

test('T196 the active Details tab uses the theme text colour, so it stays readable on light themes',()=>{
 const rule=css.match(/\.onece-detail-tabs button\[aria-selected="true"\]\s*\{([^}]*)\}/)?.[1];
 assert.ok(rule,'active tab rule');
 // The background follows the theme and turns light, so the text must follow it too.
 assert.match(rule,/background:\s*var\(--1ce-n-211a30\)/);
 assert.match(rule,/(?:^|[;\s])color:\s*var\(--1ce-text\)/);
 assert.doesNotMatch(rule,/(?:^|[;\s])color:\s*(?:#fff|white)/i);
});
