import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {COVER_TEMPLATES_V2,COVER_TEMPLATE_BASE_CSS_V2} from '../src/cover-templates-v2.ts';
import {
 defaultVideoArtV2,freezeTemplateCssV2,normalizeVideoArtV2,stripReducedMotionCssV2,templateSvgV2,videoArtOptionsV2,videoArtTemplatesV2
} from '../src/video-art-v2.ts';

const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8');
const text={beatName:'Night Drive',credit:'@tof x @edu',bpm:'140',musicalKey:'F#m'};

test('the video editor offers all 34 templates (T164: duplicates merged), CDs first',()=>{
 assert.equal(videoArtTemplatesV2.length,COVER_TEMPLATES_V2.length);
 assert.equal(videoArtTemplatesV2.length,34);
 const firstPack=videoArtTemplatesV2.findIndex(entry=>entry.kind==='pack-frame');
 assert.ok(videoArtTemplatesV2.slice(0,firstPack).every(entry=>entry.kind==='cd'));
 assert.ok(videoArtTemplatesV2.slice(firstPack).every(entry=>entry.kind==='pack-frame'));
});

test('art choice normalizes old or tampered drafts to no template',()=>{
 assert.deepEqual(normalizeVideoArtV2(undefined),defaultVideoArtV2);
 assert.deepEqual(normalizeVideoArtV2({template:'<img onerror=x>',color:'red',showTitle:'yes'}),defaultVideoArtV2);
 assert.deepEqual(normalizeVideoArtV2({template:'edu-pack-scanner',color:'navy',showTitle:false}),{template:'edu-pack-scanner',color:'navy',showTitle:false});
 assert.equal(videoArtOptionsV2(undefined,text),null);
});

test('template options come from the editor fields',()=>{
 const options=videoArtOptionsV2({template:'boss-cd-impresso',color:'auto',showTitle:true},text);
 assert.equal(options.kind,'cd');
 // T164: the merged still id resolves to the kept (animated) template.
 assert.equal(options.templateId,'boss-cd-impresso-giro');
 assert.equal(options.title,'Night Drive');
 assert.equal(options.author,'tof x edu');
 assert.deepEqual(options.fields,{bpm:'140',key:'F#m'});
 assert.equal(options.fit,'full');
 // Auto colour is stable for the same name.
 assert.deepEqual(videoArtOptionsV2({template:'boss-cd-impresso',color:'auto',showTitle:true},text).color,options.color);
 assert.equal(videoArtOptionsV2({template:'edu-pack-obi',color:'wine',showTitle:true},text).color.id,'wine');
});

test('freezing pauses every animation at the requested time',()=>{
 const css='.a{animation:spin var(--spin-duration) linear infinite;animation-play-state:var(--spin-play,var(--play))}'+
  '.b{animation:glint 3s ease-in-out infinite;animation-delay:calc(var(--spin-duration) * -.42)}'+
  '.c{-webkit-animation:x 1s}';
 const frozen=freezeTemplateCssV2(css,2.5);
 assert.match(frozen,/\.a\{animation:spin var\(--spin-duration\) linear infinite;animation-delay:-2\.500s;animation-play-state:paused;animation-play-state:paused\}/);
 assert.match(frozen,/animation-delay:calc\(calc\(var\(--spin-duration\) \* -\.42\) - 2\.500s\)/);
 assert.doesNotMatch(frozen,/running/);
 assert.match(freezeTemplateCssV2(css,0),/animation-delay:-0\.000s/);
});

test('every animated template keeps an animation to freeze, and motion survives reduced-motion',()=>{
 for(const entry of COVER_TEMPLATES_V2.filter(item=>item.animated)){
  const file=read('cover-templates-v2/'+entry.id+'.ts');
  assert.match(file,/animation:/,entry.id);
 }
 const stripped=stripReducedMotionCssV2(COVER_TEMPLATE_BASE_CSS_V2);
 assert.doesNotMatch(stripped,/prefers-reduced-motion/);
 assert.match(stripped,/\.v2-tpl\.is-playing/);
});

test('the SVG wrapper is a sized foreignObject with the CSS in CDATA',()=>{
 const svg=templateSvgV2('<div xmlns="http://www.w3.org/1999/xhtml" class="v2-tpl"></div>','.v2-tpl>i{color:red}',561.6);
 assert.match(svg,/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="562" height="562"/);
 assert.match(svg,/<foreignObject x="0" y="0" width="562" height="562">/);
 assert.match(svg,/<style><!\[CDATA\[\.v2-tpl>i\{color:red\}\]\]><\/style>/);
 assert.ok(templateSvgV2('','a]]>b',10).includes('a]]]]><![CDATA[>b'));
});

test('the editor draws the template in the preview, the PNG and the MP4',()=>{
 const editor=read('video-editor-v2.tsx');
 assert.match(editor,/videoElementIds:VideoElementId\[\]=\['cover','art'/);
 assert.match(editor,/aria-label="Template"/);
 assert.match(editor,/element\('art',<CoverTemplateV2/);
 assert.match(editor,/prepareVideoArtV2\(artOptions,artSize\)/);
 assert.match(editor,/frame\.art\?\.follow\(/);
 assert.match(editor,/art\?\.dispose\(\)/);
});
