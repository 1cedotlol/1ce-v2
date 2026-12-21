import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');

test('every cover holds its absolute template art',()=>{
 const css=read('project-grid-tokens-v2.css');
 assert.match(css,/:where\(\.v2-cover-template\)\{position:relative\}/);
});

test('the profile editor shows the cover style chosen for each project',()=>{
 const covers=read('edit-profile-panel-v2.tsx').match(/<ProjectCoverV2 [^>]*\/>/g)??[];
 assert.equal(covers.length,2);
 for(const cover of covers)assert.match(cover,/coverStyle=\{project\.cover_style\} kind=\{project\.kind\} projectId=\{project\.id\}/);
});

test('glass dialogs use the light surface in light themes',()=>{
 assert.match(read('glass-dialog-v2.css'),/html\[data-theme\$="-light"\] \[data-glass-dialog\]\{background:linear-gradient\(145deg,var\(--1ce-surface-top\),var\(--1ce-surface\)\)/);
});
