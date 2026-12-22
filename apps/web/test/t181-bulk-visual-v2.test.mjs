import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bulkVisualBodiesV2,saveBulkVisualV2,sharedStyleValueV2} from '../src/bulk-visual-v2.ts';
const read=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
const item=(id,style={},coverFileId=null)=>({id,coverFileId,style:{color:'auto',template:null,showTitle:true,...style}});

test('only touched fields change; mixed values stay per beat',()=>{
 const items=[item('a',{color:'red'}),item('b',{color:'blue'})];
 assert.equal(sharedStyleValueV2(items,{},'color'),undefined);
 assert.equal(sharedStyleValueV2(items,{},'template'),null);
 assert.equal(sharedStyleValueV2(items,{template:null},'template'),null);
 assert.deepEqual(items.map(i=>bulkVisualBodiesV2(i,{template:'cd-x'})),[
  [{coverStyle:{color:'red',template:'cd-x',showTitle:true}}],[{coverStyle:{color:'blue',template:'cd-x',showTitle:true}}]]);
 assert.deepEqual(bulkVisualBodiesV2(items[0],{color:'red'}),[]);
});
test('a cover is replaced or removed only when asked, one field per request',()=>{
 assert.deepEqual(bulkVisualBodiesV2(item('a',{},7),{showTitle:false},null),[{coverFileId:null},{coverStyle:{color:'auto',template:null,showTitle:false}}]);
 assert.deepEqual(bulkVisualBodiesV2(item('a',{},7),{}),[]);
 assert.deepEqual(bulkVisualBodiesV2(item('a'),{},null),[]);
});
test('a failed beat does not stop the others and a retry sends only what is left',async()=>{
 const items=Array.from({length:9},(_,n)=>item('b'+n,{},n));
 let active=0,peak=0,broken=true;const sent=[],steps=[];
 const send=async(id,body)=>{
  active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,2));active--;
  if(broken&&id==='b3'&&'coverStyle' in body)throw Error('offline');
  sent.push(id);
 };
 const options={patch:{color:'red'},cover:null,send};
 const one=await saveBulkVisualV2({...options,items,onProgress:(done,total)=>steps.push([done,total])});
 assert.equal(one.failed,1);assert.equal(one.error,'offline');assert.equal(one.changedIds.length,9);
 assert.ok(peak<=4);assert.deepEqual(steps.at(-1),[9,9]);
 assert.equal(one.items[3].coverFileId,null);assert.equal(one.items[3].style.color,'auto');
 sent.length=0;broken=false;
 const two=await saveBulkVisualV2({...options,items:one.items});
 assert.deepEqual(sent,['b3']);assert.equal(two.failed,0);assert.equal(two.items[3].style.color,'red');
});
test('stops when the window is gone',async()=>{
 let sent=0;
 await saveBulkVisualV2({items:Array.from({length:20},(_,n)=>item('b'+n)),patch:{color:'red'},send:async()=>{sent++},cancelled:()=>sent>=4});
 assert.ok(sent<=8);
});
test('the selection menu offers it only when every project is a beat',()=>{
 const source=read('home-multi-selection-v2.tsx');
 assert.match(source,/item\.action==='visual'\?menu\.projects\.every\(p=>p\.kind==='beat'\)/);
 assert.match(source,/action:'visual',group:1,label:'Edit',Icon:Pencil/);
 assert.match(source,/<BulkVisualDialogV2 beats=\{visualBeats\}/);
});
test('light themes use the single-project menu surface and a visible selection',()=>{
 const css=read('home-multi-selection-v2.css');
 assert.match(css,/html\[data-theme\$="-light"\] :is\(\.v2-multi-menu,\.v2-multi-count\)\{[^}]*background:var\(--1ce-n-18171b\)[^}]*color:var\(--1ce-n-f3f0f5\)/);
 assert.match(css,/html\[data-theme\$="-light"\][^{]*\.v2-multi-selected::before\{[^}]*var\(--1ce-selection\)/);
});
