import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
const multi=read('multi-platform-upload-v2.css'),editor=read('video-editor-v2.css');

// These items sit on a background that follows the theme and turns light, so their text must follow it too.
const items=[
 ['active Details tab',editor,'.onece-detail-tabs button[aria-selected="true"]'],
 ['selected destination',multi,'.onece-multi-destination-option[aria-pressed="true"]'],
 ['open YouTube formats button',multi,'.onece-multi-destination-more[aria-expanded="true"]'],
 ['selected YouTube format',multi,'.onece-multi-youtube-formats button[aria-pressed="true"]'],
 ['selected video audio',multi,'.onece-multi-audio-mode button[aria-pressed="true"]'],
 ['selected element or background',editor,'.onece-video-elements button[aria-checked="true"]'],
 ['selected segment length',editor,'.onece-video-durations button[aria-checked="true"]'],
 ['selected title font',editor,'.onece-video-fonts button[aria-checked="true"]'],
 ['title font sample',editor,'.onece-video-fonts span']
];

for(const [name,css,selector] of items)test('T196 '+name+' uses the theme text colour, so it stays readable on light themes',()=>{
 const rule=[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([,selectors])=>
  selectors.split(',').some(part=>part.replace(/\/\*[\s\S]*?\*\//g,'').trim()===selector))?.[2];
 assert.ok(rule,selector);
 assert.match(rule,/(?:^|[;\s])color:\s*var\(--1ce-text\)/);
 assert.doesNotMatch(rule,/(?:^|[;\s])color:\s*(?:#fff|white)/i);
});
