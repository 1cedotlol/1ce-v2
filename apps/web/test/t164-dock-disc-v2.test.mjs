import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dockDiscV2} from '../src/dock-disc-v2.ts';
import {coverColorCssV2,resolveCoverColorV2} from '../src/cover-templates-v2.ts';

const beat={id:'b1',owner_id:7};
const pack={...beat,queue_pack_id:'p1',queue_pack_cover_file_id:null};

test('T164 dock: a beat without cover art wears its CD template, not the grey vinyl',()=>{
 const disc=dockDiscV2({...beat,cover_file_id:null,cover_style:{template:'boss-cd-cristal-giro',color:'navy'}},'',null);
 assert.equal(disc.mode,'cd');
 assert.equal(disc.templateId,'boss-cd-cristal-giro');
 assert.equal(disc.color.id,'navy');
 // No style at all: the default CD template, as on the Library card (T152).
 assert.equal(dockDiscV2({...beat,cover_file_id:null},'',null).mode,'cd');
 // A merged still id resolves to the kept template.
 assert.equal(dockDiscV2({...beat,cover_style:{template:'boss-cd-cristal'}},'',null).templateId,'boss-cd-cristal-giro');
});

test('T164 dock: cover art keeps the sampled disc colour',()=>{
 assert.deepEqual(dockDiscV2({...beat,cover_file_id:3},'blob:x','rgb(1, 2, 3)'),{mode:'vinyl',discColor:'rgb(1, 2, 3)'});
 assert.deepEqual(dockDiscV2({...pack,queue_pack_cover_file_id:4},'','rgb(1, 2, 3)'),{mode:'vinyl',discColor:'rgb(1, 2, 3)'});
});

test('T164 dock: a pack plays with its own template disc and colour',()=>{
 const disc=dockDiscV2({...pack,cover_style:{template:'beat-only'},queue_pack_cover_style:{template:'edu-pack-jewel',color:'navy'}},'',null);
 assert.equal(disc.mode,'record');
 assert.equal(disc.templateId,'edu-pack-jewel');
 assert.equal(disc.discColor,coverColorCssV2(disc.color));
 // The merged still Matte resolves to the kept Slide & spin disc.
 assert.equal(dockDiscV2({...pack,queue_pack_cover_style:{template:'boss-pack-fosco'}},'',null).templateId,'boss-pack-sai-gira');
 // A case that shows its disc inside, or no template: the item colour, never grey.
 const plain=dockDiscV2({...pack,queue_pack_cover_style:null},'',null);
 assert.deepEqual(plain,{mode:'vinyl',discColor:coverColorCssV2(resolveCoverColorV2('auto','p1:7','pack-frame'))});
 assert.equal(dockDiscV2({...pack,queue_pack_cover_style:{template:'boss-pack-mecanico-giro'}},'',null).mode,'vinyl');
});

test('T164 dock: queue tracks carry the pack style and the dock renders the template disc',()=>{
 const src=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8');
 assert.match(src('playback-queue-v2.ts'),/queue_pack_cover_style\?:unknown/);
 assert.match(src('use-library-player-v2.ts'),/choose\(beats\[0\],beats,p\.id,project\.cover_file_id,project\.cover_style\)/);
 assert.match(src('library-pack-detail-v2.tsx'),/openedPack\.cover_file_id,openedPack\.cover_style\)/);
 assert.match(src('shared-pack-page-v2.tsx'),/queue_pack_cover_style:manifest\.cover_style/);
 const dock=src('player-dock-v2.tsx');
 assert.match(dock,/dockDiscV2\(current,coverUrl,discColor\)/);
 assert.match(dock,/<CoverTemplateV2 kind="pack-frame"[^>]*spin=\{false\} fit="record"\/><\/RecordCoverV2>/);
});

test('T182 landing discs and covers are found by template id, not catalog position',()=>{
 const landing=readFileSync(new URL('../src/landing-v2.tsx',import.meta.url),'utf8');
 const catalog=readFileSync(new URL('../src/cover-templates-catalog-v2.ts',import.meta.url),'utf8');
 assert.doesNotMatch(landing,/COVER_TEMPLATE_CATALOG_V2\[index\]/);
 for(const [name,count] of [['heroDiscs',8],['stripCovers',10]]){
  const list=landing.match(new RegExp(`const ${name}=\\[([\\s\\S]*?)\\] as const`))[1];
  const ids=[...list.matchAll(/\['[\w-]+','([\w-]+)'\]/g)].map(match=>match[1]);
  assert.equal(ids.length,count);
  for(const id of ids)assert.ok(catalog.includes(`'${id}'`)||catalog.includes(`"${id}"`),id);
 }
});
