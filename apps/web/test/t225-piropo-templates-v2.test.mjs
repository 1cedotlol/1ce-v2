import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {COVER_TEMPLATES_V2,isCoverTemplateIdV2} from '../src/cover-templates-v2.ts';
import {VIDEO_LOGOS_V2,getVideoLogoV2,normalizeVideoArtV2,videoArtOptionsV2,videoArtTemplatesV2} from '../src/video-art-v2.ts';
import {PIROPO_ASPECT_V2,PIROPO_LOOP_SECONDS_V2,buildPiropoMeshV2,piropoAngleV2} from '../src/video-logo-piropo-v2.ts';

const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8');
const text={beatName:'Night Drive',credit:'@tof',bpm:'140',musicalKey:'F#m'};

test('the Piropo CD is a still disc with its own fixed colours',async()=>{
 const entry=COVER_TEMPLATES_V2.find(item=>item.id==='edu-cd-piropo');
 assert.deepEqual([entry.name,entry.kind,entry.animated,entry.title],['Piropo','cd',false,'none']);
 const {default:asset}=await import('../src/cover-templates-v2/edu-cd-piropo.ts');
 assert.match(asset.markup,/fill="#0a0a0a"/);
 assert.match(asset.markup,/fill="#f5060b"/);
 assert.doesNotMatch(asset.markup+asset.css,/<image|url\(|var\(--h\)/);
});

test('the Piropo logo is a video template only, and drafts keep it',()=>{
 assert.equal(getVideoLogoV2('piropo-logo').name,'Piropo logo');
 assert.equal(getVideoLogoV2('other'),null);
 assert.equal(getVideoLogoV2(null),null);
 for(const logo of VIDEO_LOGOS_V2){
  assert.equal(isCoverTemplateIdV2(logo.id),false);
  assert.ok(!videoArtTemplatesV2.some(entry=>entry.id===logo.id));
  assert.equal(logo.aspect,PIROPO_ASPECT_V2);
 }
 const art={template:'piropo-logo',color:'auto',showTitle:true};
 assert.deepEqual(normalizeVideoArtV2(art),art);
 // Not a cover template: the CD and pack renderer never receives it.
 assert.equal(videoArtOptionsV2(art,text),null);
});

test('the logo makes one full forward turn per loop and starts almost facing the viewer',()=>{
 const turn=Math.PI*2,start=piropoAngleV2(0);
 assert.ok(Math.abs(start-turn)<.5&&Math.abs(start-turn)>.1,String(start));
 assert.ok(Math.abs(piropoAngleV2(PIROPO_LOOP_SECONDS_V2)-start)<1e-9);
 let before=start,sum=0;
 for(let i=1;i<=320;i++){
  const now=piropoAngleV2(i/320*PIROPO_LOOP_SECONDS_V2),step=(now-before+turn)%turn;
  assert.ok(step>0&&step<.05,'step '+i+': '+step);sum+=step;before=now;
 }
 assert.ok(Math.abs(sum-turn)<1e-6);
 assert.equal(piropoAngleV2(NaN),start);
});

test('the logo mesh is closed, sized and has unit normals',()=>{
 const mesh=buildPiropoMeshV2();
 assert.equal(mesh.length%18,0);
 let volume=0,widest=0;
 for(let i=0;i<mesh.length;i+=18){
  const [a,b,c]=[0,6,12].map(k=>mesh.subarray(i+k,i+k+3));
  volume+=(a[0]*(b[1]*c[2]-b[2]*c[1])-a[1]*(b[0]*c[2]-b[2]*c[0])+a[2]*(b[0]*c[1]-b[1]*c[0]))/6;
  for(const k of [0,6,12]){
   const n=mesh.subarray(i+k+3,i+k+6);
   assert.ok(Math.abs(Math.hypot(...n)-1)<1e-4);
   widest=Math.max(widest,Math.abs(mesh[i+k]));
  }
 }
 assert.ok(volume>0,'faces look outwards');
 assert.ok(widest>.95&&widest<=1.01,String(widest));
});

test('the renderer loads on demand and draws the preview, the PNG and the MP4',()=>{
 const editor=read('video-editor-v2.tsx');
 for(const file of ['video-editor-v2.tsx','video-art-v2.ts','video-logo-v2.tsx','video-art-raster-v2.ts'])
  assert.doesNotMatch(read(file),/^import (?!type).*video-logo-piropo/m,file);
 assert.match(read('video-logo-v2.tsx'),/import\('\.\/video-logo-piropo-v2\.ts'\)/);
 assert.match(editor,/element\('art',<VideoLogoV2 id=\{artLogo\.id\} seconds=\{progress\}\/>/);
 assert.match(editor,/prepareVideoLogoV2\(artSize\)/);
 assert.match(editor,/VIDEO_LOGOS_V2\.filter\(entry=>canChooseTemplateV2\(entry\.id,allowed\)\)\.map/);
});

test('T227: the public pages never list the private templates',()=>{
 for(const file of ['landing-v2.tsx','register-v2.tsx','login.tsx','legal.tsx'])assert.doesNotMatch(read(file),/piropo/i,file);
});
