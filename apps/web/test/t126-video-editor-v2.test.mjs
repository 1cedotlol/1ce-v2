import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8');
const upload=read('multi-platform-upload-v2.tsx');
const library=read('library-upload-v1.tsx');
const editor=read('video-editor-v2.tsx');
const draft=read('upload-draft-v2.ts');
const css=read('video-editor-v2.css');

test('T126/T209 the editor opens without media: nothing inherited from Home and nothing saved',()=>{
 assert.doesNotMatch(upload,/initialCover/);
 assert.doesNotMatch(library,/initialCover/);
 // Only the old database is removed; nothing is stored or read back.
 assert.match(draft,/DATABASE='onece-upload-draft-v2'/);
 assert.match(draft,/indexedDB\.deleteDatabase\(DATABASE\)/);
 assert.doesNotMatch(draft,/indexedDB\.open|objectStore/);
});

test('T126 title, BPM/key, waveform and credits can be turned off in preview and export',()=>{
 assert.match(editor,/export type OptionalVideoElementId='title'\|'info'\|'wave'\|'credit'/);
 assert.match(editor,/hidden\?:OptionalVideoElementId\[\]/);
 assert.match(editor,/aria-label="Show on the video"/);
 // The canvas drawer (PNG and MP4) and the preview both check the same flag.
 assert.match(editor,/if\(shown\('title'\)\)\{g\.font=/);
 assert.match(editor,/if\(info&&shown\('info'\)\)/);
 assert.match(editor,/if\(shown\('wave'\)\)levels\.forEach/);
 assert.match(editor,/if\(state\.credit&&shown\('credit'\)\)/);
 assert.match(editor,/\{shown\('title'\)&&element\('title'/);
 assert.match(editor,/\{shown\('wave'\)&&element\('wave'/);
 assert.match(editor,/\{state\.credit&&shown\('credit'\)&&element\('credit'/);
 assert.match(css,/\.onece-video-show \{/);
});

test('T126 the editor says Title instead of Beat name',()=>{
 assert.doesNotMatch(editor,/Beat name/);
 assert.match(editor,/title:'Title'/);
 assert.match(editor,/<span>Title on the template<\/span>/);
 assert.match(editor,/placeholder="Title"/);
});

test('T126 the background moves by drag or sliders with the same offset in the export',()=>{
 assert.match(editor,/x:number;y:number\};/);
 assert.match(editor,/defaultBackground:VideoBackground=\{mode:'color',color:'#000000',dim:45,blur:40,x:0,y:0\}/);
 assert.match(editor,/aria-label="Background horizontal position"/);
 assert.match(editor,/aria-label="Background vertical position"/);
 assert.match(editor,/onPointerDown=\{startBackground\}/);
 assert.match(editor,/const dx=backgroundShift\(background\.x\)\/100\*W,dy=backgroundShift\(background\.y\)\/100\*H/);
 assert.match(editor,/shiftX=backgroundShift\(state\.background\.x\)\+'cqw',shiftY=\(backgroundShift\(state\.background\.y\)\*16\/9\)\+'cqw'/);
 assert.match(upload,/onBackground=\{background=>patchEditor\(\{background\}\)\}/);
 // The preview draws the whole media at the export size, so a moved background matches the PNG.
 assert.match(editor,/const backWidth=ratio\?112\*Math\.max\(1,16\/9\*ratio\):0/);
 assert.match(editor,/measureBack\(media\.videoWidth,media\.videoHeight\)/);
});

test('T126 backgroundShift clamps untrusted offsets',async()=>{
 const src=editor.match(/export const backgroundShift=(\(value:unknown\)=>[^;]+);/);
 assert.ok(src);
 const fn=new Function('MAX_BACKGROUND_SHIFT','return '+src[1].replace('(value:unknown)','(value)'))(50);
 assert.equal(fn(undefined),0);
 assert.equal(fn('5'),0);
 assert.equal(fn(80),50);
 assert.equal(fn(-12.34),-12.3);
});
