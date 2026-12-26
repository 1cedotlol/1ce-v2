import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const css=readFileSync(new URL('../src/notifications-bell-v2.css',import.meta.url),'utf8');

test('the notifications list uses the dark thin scrollbar',()=>{
 assert.match(css,/\.v2-notifications-list::-webkit-scrollbar\{width:6px;height:6px\}/);
 assert.match(css,/\.v2-notifications-list::-webkit-scrollbar-thumb\{background:#ffffff26;border-radius:99px\}/);
 assert.match(css,/\.v2-notifications-list::-webkit-scrollbar-button\{display:none/);
 assert.match(css,/scrollbar-color:#ffffff26 transparent/);
});

test('T198 light themes give the panel a light surface and dark themes keep theirs',()=>{
 const light=css.split('\n').filter(line=>line.includes('[data-theme$="-light"]')).join('\n');
 assert.match(light,/ \.v2-notifications-panel\{[^}]*background:var\(--1ce-n-18171b\)/);
 assert.match(light,/ \.v2-notification-body b\{color:var\(--1ce-text\)\}/);
 assert.match(light,/ \.v2-notification:hover\{background:var\(--1ce-n-302c35\)\}/);
 assert.match(light,/ \.v2-notifications-list::-webkit-scrollbar-thumb\{background:var\(--1ce-border-strong\)\}/);
 assert.match(css,/\n\.v2-notifications-panel\{[^}]*background:#121116f2/);
 assert.match(css,/\n\.v2-notification-body b\{[^}]*color:#fff/);
});
