import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {COVER_TEMPLATE_BASE_CSS_V2,COVER_TEMPLATE_HUB_LOGO_IDS_V2} from '../src/cover-templates-v2.ts';


test('T128/T173 the hole is one see-through opening without rings',()=>{
 assert.ok(COVER_TEMPLATE_BASE_CSS_V2.includes('.v2-tpl .hole{background:none!important;box-shadow:none!important}'));
 assert.match(COVER_TEMPLATE_BASE_CSS_V2,/\.v2-tpl \.cut\{--hub:16%;[^}]*mask:radial-gradient\(circle closest-side,#0000 [^}]*!important\}/);
 const crystal=COVER_TEMPLATE_BASE_CSS_V2.match(/\[data-tpl="boss-cd-cristal-giro"\] \.crystal\{background:([^}]*)\}/);
 assert.ok(crystal);
 assert.doesNotMatch(crystal[1],/#ffffff30 17\.5%/);
 const acrylic=COVER_TEMPLATE_BASE_CSS_V2.match(/\[data-tpl="boss-pack-acrilico-brilho"\] \.crystal\{background:([^}]*)\}/);
 assert.ok(acrylic);
 assert.doesNotMatch(acrylic[1],/#ffffff30 17\.5%/);
});

test('Ice pack keeps a fixed frosty tint; only the disc follows the item colour',()=>{
 const ice=readFileSync(new URL('../src/cover-templates-v2/edu-pack-gelo.ts',import.meta.url),'utf8');
 assert.match(ice,/hsl\(var\(--h\) 30% 94% \/ \.32\)/,'the frame tint reads --h');
 assert.ok(COVER_TEMPLATE_BASE_CSS_V2.includes('.v2-tpl[data-tpl="edu-pack-gelo"] .ice{--h:205}'));
 // The item's disc rests behind the sleeve; an opaque base keeps it from showing through the frost.
 assert.ok(COVER_TEMPLATE_BASE_CSS_V2.includes('.v2-tpl.fit-sleeve[data-tpl="edu-pack-gelo"] .ice{background-color:#5b666e}'));
});

test('T128 the centre logo is printed below the hole, not around it',()=>{
 for(const id of ['boss-cd-anel-luz','boss-pack-mecanico-giro','boss-pack-acrilico-brilho','edu-cd-glitch'])assert.ok(COVER_TEMPLATE_HUB_LOGO_IDS_V2.includes(id),id);
 assert.match(COVER_TEMPLATE_BASE_CSS_V2,/\.cd :is\(\.logo,\.ch,\.sl\)\{translate:0 37%;scale:\.75\}/);
 assert.doesNotMatch(COVER_TEMPLATE_BASE_CSS_V2,/translate:4\.39%/);
});

test('T174 discs without their own hub get the clear plastic ring around the hole',()=>{
 assert.match(COVER_TEMPLATE_BASE_CSS_V2,/\.v2-tpl :is\(\.cut,\.pv,\.orb,\.mt\)::after\{--hub-ring:var\(--hub,16%\);[^}]*radial-gradient\(circle closest-side/);
});
