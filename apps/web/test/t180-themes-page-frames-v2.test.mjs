import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const page=readFileSync(new URL('../src/customize-settings-v2.tsx',import.meta.url),'utf8');
const css=readFileSync(new URL('../src/customize-settings-v2.css',import.meta.url),'utf8');
const rule=selector=>{const at=css.indexOf('\n'+selector+'{');assert.ok(at>=0,selector);return css.slice(at,css.indexOf('}',at));};

test('T180: theme miniatures keep their shape and lose every frame',()=>{
 assert.match(rule('.onece-theme-card'),/border:0/);
 assert.match(rule('.otc-mini'),/aspect-ratio:5\/4/);
 assert.doesNotMatch(rule('.otc-mini'),/border:1px/);
 assert.doesNotMatch(css,/\.onece-theme-card\[aria-pressed="true"\]|\.otc-tiles i:first-child/);
 assert.match(css,/\.onece-theme-card:focus-visible\{outline:2px/);
 assert.match(page,/otc-badge/);
});
test('T180: the preview has no outer frame, browser bar or themed play button',()=>{
 assert.doesNotMatch(rule('.onece-customize-stage'),/border|background|padding/);
 assert.doesNotMatch(page,/ocp-chrome|onece-customize-palette/);
 for(const selector of ['.ocp-art-play','.ocp-play'])assert.doesNotMatch(rule(selector),/--1ce-accent/);
});
