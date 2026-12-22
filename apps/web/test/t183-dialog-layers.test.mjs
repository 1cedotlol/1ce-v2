import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const src=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8');

test('T183 glass dialogs sit above the cards and their play buttons by default',()=>{
 const css=src('glass-dialog-v2.css');
 // :where() keeps the specificity at zero, so a dialog class can still set its own layer.
 assert.match(css,/:where\(\[data-glass-overlay\]\)\{z-index:130\}/);
});

test('T183 an open beat is drawn only while Home or a profile is the current page',()=>{
 // Otherwise "Make video" leaves the beat on top of the Upload editor.
 assert.match(src('library-items-v2.tsx'),/\{openedBeat&&\(active\|\|profileRouteKey!==null\)&&renderSingleBeat\(openedBeat\)\}/);
});
