import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {THEME_BASE_IDS_V2} from '../src/theme-v2.ts';

const css=readFileSync(new URL('../src/library-items-v2.css',import.meta.url),'utf8');

test('the open beat shows the logo of every theme except Original',()=>{
 for(const base of THEME_BASE_IDS_V2){
  const rule=`html[data-theme^="${base}"] .v2-beat-record .v2-record-brand-logo{content:url("/themes/logos/${base}.webp")}`;
  assert.equal(css.includes(rule),base!=='original',base);
  if(base!=='original')assert.ok(existsSync(new URL(`../public/themes/logos/${base}.webp`,import.meta.url)),base);
 }
});
