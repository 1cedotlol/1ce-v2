import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
 COVER_PALETTE_V2,COVER_TEMPLATES_V2,COVER_TEMPLATE_BASE_CSS_V2,COVER_TEMPLATE_SHARED_CSS_V2,DEFAULT_CD_TEMPLATE_V2,DEFAULT_PACK_TEMPLATE_V2,
 autoCoverColorV2,coverCssStringV2,coverTemplateClassNameV2,coverTemplateFieldTextV2,coverTemplateFitTransformV2,coverTemplateKindForProjectV2,
 coverTemplateStyleV2,coverTemplatesForKindV2,COVER_TEMPLATE_ALIASES_V2,COVER_TEMPLATE_DISC_INSIDE_IDS_V2,COVER_TEMPLATE_RECORD_BOXES_V2,coverTemplateRecordBoxV2,getCoverTemplateV2,isCoverTemplateIdV2,normalizeCoverStyleV2,resolveCoverColorV2,resolveCoverTemplateFitV2,resolveCoverTemplateIdV2
} from '../src/cover-templates-v2.ts';

const src=join(dirname(fileURLToPath(import.meta.url)),'../src');
const read=path=>readFileSync(join(src,path),'utf8');
const assets=new Map();
for(const entry of COVER_TEMPLATES_V2)
 assets.set(entry.id,(await import('../src/cover-templates-v2/'+entry.id+'.ts')).default);
const color=COVER_PALETTE_V2[0];

test('catalog offers 34 templates (40 approved, 6 still duplicates merged), 15 animated, with unique ids',()=>{
 assert.equal(COVER_TEMPLATES_V2.length,34);
 assert.equal(COVER_TEMPLATES_V2.filter(x=>x.animated).length,15);
 assert.equal(new Set(COVER_TEMPLATES_V2.map(x=>x.id)).size,34);
 assert.equal(coverTemplatesForKindV2('cd').length,17);
 assert.equal(coverTemplatesForKindV2('pack-frame').length,17);
 for(const entry of COVER_TEMPLATES_V2){
  assert.match(entry.id,/^(boss|edu)-(cd|pack)-[a-z0-9-]+$/);
  assert.equal(entry.kind,entry.id.includes('-cd-')?'cd':'pack-frame');
  assert.ok(entry.name.length>1);
 }
 assert.ok(isCoverTemplateIdV2(DEFAULT_CD_TEMPLATE_V2,'cd'));
 assert.ok(isCoverTemplateIdV2(DEFAULT_PACK_TEMPLATE_V2,'pack-frame'));
});

test('unknown, removed or wrong-kind templates fall back to the default look',()=>{
 assert.equal(resolveCoverTemplateIdV2('cd',null),DEFAULT_CD_TEMPLATE_V2);
 assert.equal(resolveCoverTemplateIdV2('cd','missing'),DEFAULT_CD_TEMPLATE_V2);
 assert.equal(resolveCoverTemplateIdV2('cd','boss-pack-etiqueta'),DEFAULT_CD_TEMPLATE_V2);
 assert.equal(resolveCoverTemplateIdV2('pack-frame','__proto__'),DEFAULT_PACK_TEMPLATE_V2);
 assert.equal(resolveCoverTemplateIdV2('cd','edu-cd-glitch'),'edu-cd-glitch');
 assert.equal(coverTemplateKindForProjectV2('pack'),'pack-frame');
 assert.equal(coverTemplateKindForProjectV2('beat'),'cd');
});

test('palette is the approved dark matte set and auto colour is stable per item',()=>{
 assert.deepEqual(COVER_PALETTE_V2.map(c=>[c.h,c.s,c.l]),[[268,24,26],[222,30,25],[188,28,22],[152,20,21],[78,16,23],[36,24,28],[14,32,27],[350,28,26],[212,12,28],[0,0,20]]);
 assert.equal(autoCoverColorV2('pack:42'),autoCoverColorV2('pack:42'));
 const used=new Set(Array.from({length:200},(_,i)=>autoCoverColorV2('beat:'+i).id));
 assert.ok(used.size>=8,'auto colours spread across the palette');
 assert.equal(resolveCoverColorV2('wine','x').id,'wine');
 assert.equal(resolveCoverColorV2('neon','x'),autoCoverColorV2('x'));
 assert.equal(resolveCoverColorV2('auto',7),autoCoverColorV2(7));
});

test('saved cover style normalizes untrusted input',()=>{
 assert.deepEqual(normalizeCoverStyleV2(null),{color:'auto',template:null,showTitle:true});
 assert.deepEqual(normalizeCoverStyleV2({color:'moss',template:'edu-pack-obi',showTitle:false},'pack-frame'),{color:'moss',template:'edu-pack-obi',showTitle:false});
 assert.deepEqual(normalizeCoverStyleV2({color:'red;}',template:'edu-pack-obi',showTitle:'no'},'cd'),{color:'auto',template:null,showTitle:true});
 assert.deepEqual(normalizeCoverStyleV2(['moss']),{color:'auto',template:null,showTitle:true});
});

test('user text is only emitted as an escaped CSS string or plain text',()=>{
 assert.equal(coverCssStringV2('night "pack" \\ x'),'"night \\"pack\\" \\\\ x"');
 assert.equal(coverCssStringV2('a\n}b;c'),'"a }b;c"');
 assert.equal(coverCssStringV2(undefined),'""');
 assert.equal(Array.from(JSON.parse(coverCssStringV2('é'.repeat(300)))).length,120);
 assert.equal(coverTemplateFieldTextV2('prod-author',{author:'tofdidthat'}),'prod. tofdidthat');
 assert.equal(coverTemplateFieldTextV2('prod-author',{}),'');
 assert.equal(coverTemplateFieldTextV2('count-fraction',{count:7}),'01 / 07');
 assert.equal(coverTemplateFieldTextV2('count-beats',{count:1}),'1 BEAT');
 assert.equal(coverTemplateFieldTextV2('count-beats',{count:-3}),'');
 assert.equal(coverTemplateFieldTextV2('side-count',{}),'A');
 assert.equal(coverTemplateFieldTextV2('orbit',{title:'axiom',author:'tof'}),'AXIOM ✦ TOF ✦ AXIOM ✦ TOF ✦ ');
});

test('generated CSS is scoped to the component and loads nothing remote',()=>{
 const chunks=[['shared',COVER_TEMPLATE_SHARED_CSS_V2],...[...assets].map(([id,asset])=>[id,asset.css])];
 for(const [id,raw] of chunks){
  // Inline SVG noise textures are data: URLs (their xmlns is not a request).
  const css=raw.replace(/url\("data:image\/svg\+xml,[^"]*"\)/g,'none');
  assert.doesNotMatch(css,/@font-face|@import|\.\.\/|https?:|url\(/,id);
  assert.doesNotMatch(css,/--play\s*:/,id+': playback state belongs to the component');
  const scope=id==='shared'?/^\.v2-tpl(\[data-tpl\^="edu-"\])?([\s:.>[]|$)/:new RegExp('^\\.v2-tpl\\[data-tpl="'+id+'"\\]([\\s:.>[]|$)');
  const withoutKeyframes=css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g,'');
  for(const [,selectors] of withoutKeyframes.matchAll(/(?:^|[{}])\s*([^{}@]+)\{/g))
   for(const selector of selectors.split(/,(?![^(]*\))/))assert.match(selector.trim(),scope,id+': '+selector);
  for(const [,name] of css.matchAll(/@keyframes\s+([\w-]+)/g))assert.match(name,id==='shared'?/^v2tpl-/:new RegExp('^v2tpl-'+id+'-'),id);
 }
 assert.ok(COVER_TEMPLATES_V2.every(x=>assets.get(x.id).css.length>0));
});

test('fit maps the disc/frame box onto the parent and hides the sleeve disc',()=>{
 assert.equal(resolveCoverTemplateFitV2('cd','disc'),'disc');
 assert.equal(resolveCoverTemplateFitV2('cd','sleeve'),'full');
 assert.equal(resolveCoverTemplateFitV2('pack-frame','sleeve'),'sleeve');
 assert.equal(resolveCoverTemplateFitV2('pack-frame','disc'),'full');
 assert.equal(coverTemplateFitTransformV2([4,10,80,80],'full'),null);
 assert.equal(coverTemplateFitTransformV2([4,10,80,80],'sleeve'),'translate(-5%,-12.5%) scale(1.25,1.25)');
 assert.equal(coverTemplateFitTransformV2([6,6,88,88],'sleeve'),'translate(-6.8182%,-6.8182%) scale(1.1364,1.1364)');
 assert.equal(coverTemplateFitTransformV2([4,4,92,92],'disc'),'translate(-4.3478%,-4.3478%) scale(1.087,1.087)');
 for(const entry of COVER_TEMPLATES_V2){
  const [x,y,w,h]=entry.box;
  assert.ok(x>=0&&y>=0&&w>0&&h>0&&x+w<=100&&y+h<=100,entry.id);
  assert.equal(w,h,entry.id+' box is square');
 }
 assert.match(COVER_TEMPLATE_BASE_CSS_V2,/\.v2-tpl\.fit-sleeve \.rec,\.v2-tpl\.fit-sleeve \[data-layer="disc"\]\{display:none!important\}/);
 const style=coverTemplateStyleV2({kind:'pack-frame',templateId:'boss-pack-etiqueta',color,fit:'sleeve'},'u1');
 assert.equal(style.transform,'translate(-6.8182%,-6.8182%) scale(1.1364,1.1364)');
 assert.deepEqual([style['--v2tpl-bx'],style['--v2tpl-by'],style['--v2tpl-bw'],style['--v2tpl-bh']],['6','6','88','88']);
 assert.equal(coverTemplateStyleV2({kind:'cd',color},'u1').transform,undefined);
});

test('spin can be locked for discs only while other effects keep playing',()=>{
 assert.match(coverTemplateClassNameV2({kind:'cd',color,spin:false,playing:true,fit:'disc'},false),/^v2-tpl fit-disc is-playing no-spin$/);
 assert.equal(coverTemplateClassNameV2({kind:'cd',color,showTitle:false},true),'v2-tpl fit-full is-loading is-untitled');
 assert.match(COVER_TEMPLATE_BASE_CSS_V2,/\.v2-tpl\.no-spin\{--spin-play:paused\}/);
 assert.match(COVER_TEMPLATE_SHARED_CSS_V2,/\.v2-tpl \.spin\{animation:v2tpl-spin[^}]*animation-play-state:var\(--spin-play,var\(--play\)\)/);
 const locked=COVER_TEMPLATES_V2.filter(x=>assets.get(x.id).css.includes('--spin-play')).map(x=>x.id);
 for(const id of ['boss-cd-cristal-giro','boss-cd-vinil-giro','boss-pack-sai-gira','edu-cd-texto-orbita'])assert.ok(locked.includes(id),id);
 // Effects are never locked: glitch, shine, holo sticker, scanner, ticker.
 for(const id of ['edu-cd-glitch','edu-pack-holo','edu-pack-scanner','edu-pack-letreiro','boss-pack-acrilico-brilho'])
  assert.doesNotMatch(assets.get(id).css.replace(/[^}]*\.cd\{animation:v2tpl-spin[^}]*\}/g,''),/spin-play/,id);
});

test('every catalog entry has lazy markup without scripts or remote resources',()=>{
 const loaders=read('cover-template-loaders-v2.ts');
 const files=readdirSync(join(src,'cover-templates-v2')).sort();
 // T164: merged still templates are not generated at all.
 assert.deepEqual(files,COVER_TEMPLATES_V2.map(x=>x.id+'.ts').sort());
 for(const old of COVER_TEMPLATE_ALIASES_V2.keys())assert.ok(!loaders.includes('/'+old+'.ts'),old+' has no loader');
 for(const entry of COVER_TEMPLATES_V2){
  assert.ok(loaders.includes(`import('./cover-templates-v2/${entry.id}.ts')`),entry.id);
  const markup=assets.get(entry.id).markup;
  assert.doesNotMatch(markup,/<script|\son[a-z]+\s*=|javascript:|<foreignObject|<iframe|\.\.\//i,entry.id);
  assert.doesNotMatch(markup,/https?:\/\/(?!www\.w3\.org\/)/,entry.id);
  assert.doesNotMatch(markup,/tofdidthat|night pack|markdown/i,entry.id+' has no sample data');
  for(const [,id] of markup.matchAll(/\sid="([^"]+)"/g))assert.match(id,/-__UID__$/,entry.id+' ids are per instance');
  for(const field of entry.fields)assert.ok(markup.includes(`data-field="${field}"`));
  for(const urlId of entry.urlIds)assert.ok(markup.includes(`id="${urlId}-__UID__"`));
 }
});

test('T164: still duplicates resolve to the kept animated template, old saved ids keep working',()=>{
 assert.equal(COVER_TEMPLATE_ALIASES_V2.size,6);
 for(const [old,kept] of COVER_TEMPLATE_ALIASES_V2){
  assert.ok(!COVER_TEMPLATES_V2.some(x=>x.id===old),old+' is not offered');
  const entry=COVER_TEMPLATES_V2.find(x=>x.id===kept);
  assert.ok(entry?.animated,kept+' is kept and animated');
  assert.equal(getCoverTemplateV2(old),entry);
  const kind=entry.kind;
  assert.equal(resolveCoverTemplateIdV2(kind,old),kept);
  assert.ok(isCoverTemplateIdV2(old,kind));
  assert.equal(normalizeCoverStyleV2({template:old},kind).template,kept);
 }
 assert.equal(resolveCoverTemplateIdV2('cd','boss-pack-fosco'),DEFAULT_CD_TEMPLATE_V2,'an alias keeps its kind');
 assert.deepEqual(COVER_TEMPLATES_V2.filter(x=>[...COVER_TEMPLATE_ALIASES_V2.values()].includes(x.id)).map(x=>x.name).sort(),
  ['Acrylic case','Crystal','Engraved vinyl','Matte','Mechanical','Printed']);
 // The generator is the single source: it skips the still twins and names the kept ones.
 const generator=readFileSync(join(src,'../../../scripts/build-cover-templates-v2.mjs'),'utf8');
 for(const [old,kept] of COVER_TEMPLATE_ALIASES_V2)assert.ok(generator.includes('\''+old+'\':\''+kept+'\''),old);
 for(const kind of ['cd','pack-frame']){
  const names=coverTemplatesForKindV2(kind).map(x=>x.name);
  assert.equal(new Set(names).size,names.length,kind+' names are unique');
 }
});

test('T164: the sleeve disc is the pack template disc, and Acrylic case is still with a turning disc',()=>{
 assert.equal(resolveCoverTemplateFitV2('pack-frame','record'),'record');
 assert.equal(resolveCoverTemplateFitV2('cd','record'),'full');
 for(const entry of coverTemplatesForKindV2('pack-frame')){
  const box=coverTemplateRecordBoxV2(entry.id);
  if(entry.id==='boss-pack-etiqueta'||COVER_TEMPLATE_DISC_INSIDE_IDS_V2.includes(entry.id)){assert.equal(box,null,entry.id);continue;}
  assert.ok(box,entry.id+' has a disc box');
  const [x,y,w,h]=box;
  assert.ok(x>=0&&y>=0&&w===h&&x+w<=100&&y+h<=100,entry.id);
 }
 assert.equal(coverTemplateRecordBoxV2('boss-pack-fosco'),COVER_TEMPLATE_RECORD_BOXES_V2.get('boss-pack-sai-gira'));
 assert.equal(coverTemplateRecordBoxV2('boss-cd-fosco'),null);
 const style=coverTemplateStyleV2({kind:'pack-frame',templateId:'edu-pack-jewel',color,fit:'record'},'u1');
 assert.equal(style.transform,'translate(-7.8947%,-15.7895%) scale(1.3158,1.3158)');
 assert.match(COVER_TEMPLATE_BASE_CSS_V2,/\.v2-tpl\.fit-record \*\{visibility:hidden\}/);
 assert.match(COVER_TEMPLATE_BASE_CSS_V2,/\.v2-tpl\.fit-record :is\(\.cd,\.cd \*,\.hole\)\{visibility:visible\}/);
 assert.match(COVER_TEMPLATE_BASE_CSS_V2,/\.v2-tpl\[data-tpl="boss-pack-acrilico-brilho"\] \.sweep\{display:none\}/);
 assert.match(assets.get('boss-pack-acrilico-brilho').css,/\.inner \.cd\{animation:v2tpl-spin/);
 const grid=read('project-grid-tokens-v2.css');
 assert.match(grid,/\.v2-pack-sleeve-vinyl:has\(>\.v2-tpl\)\{background:none/);
 for(const id of COVER_TEMPLATE_DISC_INSIDE_IDS_V2)assert.ok(grid.includes('[data-tpl="'+id+'"]'),id+' hides the second disc');
 const cover=read('project-cover-v2.tsx');
 assert.match(cover,/createPortal\(<CoverTemplateV2[^>]*fit="record"/);
 assert.match(cover,/spin=\{false\} fit="record"/);
});

test('T164: templated packs have no coloured square behind the case',()=>{
 assert.match(read('library-items-v2.css'),/\.onece-v2-library :is\(\.beat-pack-art,\.library-pack-cover\):has\(>\.v2-cover-template\)\{background:transparent\}/);
 assert.match(read('project-edit-dialog-v2.css'),/\.v2-edit-art:has\(>\.v2-cover-template\)\{box-shadow:none\}/);
});
